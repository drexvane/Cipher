use super::*;
use tract_onnx::prelude::*;

fn input_columns(table: &Table, manifest: &V, requested: &V) -> Res<Vec<usize>> {
    let declared = &manifest["flavors"]["onnx"]["input_columns"];
    let signature = manifest["signature"]["inputs"]
        .as_str()
        .map(serde_json::from_str::<V>)
        .transpose()?;
    let named = signature.as_ref().and_then(V::as_array).filter(|inputs| {
        !inputs.is_empty()
            && inputs
                .iter()
                .all(|spec| spec["name"].is_string() && spec["type"] != "tensor")
    });
    let from_signature =
        named.map(|inputs| V::Array(inputs.iter().map(|spec| spec["name"].clone()).collect()));
    let inputs = requested
        .as_array()
        .or_else(|| declared.as_array())
        .or_else(|| from_signature.as_ref().and_then(V::as_array));
    let result = if let Some(fields) = inputs {
        fields
            .iter()
            .map(|field| table.index(string(field)))
            .collect::<Res<Vec<_>>>()?
    } else {
        (0..table.cols.len()).collect()
    };
    let unique = result.iter().collect::<std::collections::HashSet<_>>();
    if result.is_empty() || result.len() > 512 || unique.len() != result.len() {
        return Err("Provide up to 512 distinct input columns in the ONNX feature order".into());
    }
    Ok(result)
}

fn value(output: &Tensor, index: usize) -> Res<V> {
    match output.datum_type() {
        DatumType::F32 => Ok(json!(output.as_slice::<f32>()?[index] as f64)),
        DatumType::F64 => Ok(json!(output.as_slice::<f64>()?[index])),
        DatumType::I64 => Ok(json!(output.as_slice::<i64>()?[index])),
        DatumType::I32 => Ok(json!(output.as_slice::<i32>()?[index])),
        DatumType::Bool => Ok(json!(output.as_slice::<bool>()?[index])),
        _ => Err("Unsupported ONNX prediction type".into()),
    }
}

pub fn score(table: &Table, bytes: &[u8], manifest: &V, requested: &V) -> Res<V> {
    jobs::progress("Loading the ONNX graph")?;
    if table.rows.is_empty() {
        return Err("The scoring table has no rows".into());
    }
    let input_columns = input_columns(table, manifest, requested)?;
    let model = tract_onnx::onnx()
        .model_for_read(&mut std::io::Cursor::new(bytes))
        .map_err(|e| format!("Cannot load this ONNX export. {e}"))?;
    if model.input_outlets()?.len() != 1 {
        return Err("Use a tabular ONNX export with one numeric input tensor".into());
    }
    let typed = model
        .into_optimized()
        .map_err(|e| format!("Cannot compile this ONNX graph. {e}"))?;
    let fact = typed.input_fact(0)?;
    if fact.shape.rank() != 2 || fact.datum_type != DatumType::F32 {
        return Err("Use an ONNX model with a rank-two float32 input tensor".into());
    }
    if fact.shape[1]
        .as_i64()
        .is_some_and(|width| width as usize != input_columns.len())
    {
        return Err("The model input width does not match the selected columns. Specify the ONNX feature order.".into());
    }
    let batch = fact.shape[0].as_i64().map(|rows| rows as usize);
    if batch.is_some_and(|rows| rows == 0 || rows > 2048 || table.rows.len() % rows != 0) {
        return Err("Use a dynamic-batch export, or a table whose row count matches the model’s fixed batch size".into());
    }
    let batch = batch.unwrap_or(256);
    let runnable = typed.into_runnable()?;
    let mut rows = Vec::new();
    let mut names = Vec::new();
    for (page, chunk) in table.rows.chunks(batch).enumerate() {
        jobs::progress("Scoring table rows with ONNX")?;
        let mut values = Vec::with_capacity(chunk.len() * input_columns.len());
        for (offset, row) in chunk.iter().enumerate() {
            for index in &input_columns {
                let v = table::number(&row[*index])
                    .map(|v| v as f32)
                    .filter(|v| v.is_finite())
                    .ok_or_else(|| {
                        format!(
                            "Row {} requires a finite number in {}",
                            page * batch + offset + 1,
                            table.cols[*index]
                        )
                    })?;
                values.push(v);
            }
        }
        let input = Tensor::from_shape(&[chunk.len(), input_columns.len()], &values)?;
        let out = runnable.run(tvec!(input.into()))?;
        let widths = out
            .iter()
            .map(|tensor| {
                if tensor.shape().first().copied() != Some(chunk.len()) {
                    return Err("Each ONNX output must return one result per input row".into());
                }
                Ok(tensor.len() / chunk.len())
            })
            .collect::<Res<Vec<_>>>()?;
        let width = widths.iter().sum::<usize>();
        if width == 0 || width > 256 {
            return Err("ONNX preview supports up to 256 result columns".into());
        }
        if page == 0 {
            names.push("row".to_string());
            for (output, count) in widths.iter().enumerate() {
                for i in 0..*count {
                    names.push(format!("output_{}_{}", output + 1, i + 1));
                }
            }
        } else if names.len() != width + 1 {
            return Err("ONNX returned inconsistent output widths".into());
        }
        for offset in 0..chunk.len().min(200_usize.saturating_sub(rows.len())) {
            let mut row = vec![json!(page * batch + offset + 1)];
            for (output, width) in out.iter().zip(&widths) {
                for i in 0..*width {
                    row.push(value(output, offset * width + i)?);
                }
            }
            rows.push(row);
        }
    }
    Ok(json!({"total":table.rows.len(),"scored":table.rows.len(),
        "input_columns":input_columns.iter().map(|i| &table.cols[*i]).collect::<Vec<_>>(),
        "text":format!("Scored {} rows with ONNX",table.rows.len()),
        "table":{"columns":names,"data":rows},"steps":["Resolve the MLflow model artifact","Evaluate the ONNX graph in Rust"]}))
}
