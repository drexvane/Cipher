use super::*;
use table::{cell, number};
use workspace::Workspace;

// A small typed set of operations shared by direct requests and the model planner.
// Model output is never evaluated as executable code.
pub fn local_actions(q: &str) -> Option<V> {
    let q = q.trim_end_matches(['.', '?']);
    if q == "show experiments" {
        return Some(json!([{"op":"experiments"}]));
    }
    for (prefix, op, split) in [
        ("correlation between ", "correlation", " and "),
        ("scatter ", "scatter", " vs "),
        ("train regression ", "regression", " from "),
    ] {
        if let Some((a, b)) = q.strip_prefix(prefix).and_then(|s| s.split_once(split)) {
            let (x, y) = if op == "regression" { (b, a) } else { (a, b) };
            if x.split_whitespace().count() == 1 && y.split_whitespace().count() == 1 {
                return Some(json!([{"op":op,"x":x,"y":y}]));
            }
        }
    }
    if let Some(c) = q.strip_prefix("square ").filter(|s| !s.contains(' ')) {
        return Some(json!([{"op":"square","column":c,"name":format!("{c}_squared")}]));
    }
    None
}

fn pairs(t: &Table, x: &str, y: &str) -> Res<Vec<(f64, f64)>> {
    let (i, j) = (t.index(x)?, t.index(y)?);
    if i == j || !t.numeric(i) || !t.numeric(j) {
        return Err("Choose two different numeric columns".into());
    }
    let points: Vec<_> = t
        .rows
        .iter()
        .filter_map(|r| Some((number(&r[i])?, number(&r[j])?)))
        .collect();
    if points.len() < 2 {
        return Err("Need two complete observations".into());
    }
    Ok(points)
}
fn stats(points: &[(f64, f64)]) -> (f64, f64, f64, f64, f64) {
    let (mut mx, mut my, mut vx, mut vy, mut cov) = (0., 0., 0., 0., 0.);
    for (i, &(x, y)) in points.iter().enumerate() {
        let dx = x - mx;
        let dy = y - my;
        mx += dx / (i + 1) as f64;
        my += dy / (i + 1) as f64;
        vx += dx * (x - mx);
        vy += dy * (y - my);
        cov += dx * (y - my);
    }
    (mx, my, vx, vy, cov)
}
fn regression_chart(
    x: &str,
    y: &str,
    observations: &[(f64, f64)],
    predict: impl Fn(f64) -> f64,
) -> V {
    const MAX_POINTS: usize = 2000;
    let plotted = observations.len().min(MAX_POINTS);
    let points: Vec<_> = (0..plotted)
        .map(|i| observations[i * (observations.len() - 1) / (plotted - 1)])
        .collect();
    let (min, max) = observations
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(min, max), &(x, _)| {
            (min.min(x), max.max(x))
        });
    let observed = if plotted < observations.len() {
        "Observations (sample)"
    } else {
        "Observations"
    };
    json!({
        "data":[
            {"type":"scatter","mode":"markers","name":observed,
             "x":points.iter().map(|p| p.0).collect::<Vec<_>>(),
             "y":points.iter().map(|p| p.1).collect::<Vec<_>>(),
             "marker":{"color":"#579ac9","size":5,"opacity":0.8}},
            {"type":"scatter","mode":"lines","name":"Training fit",
             "x":[min,max],"y":[predict(min),predict(max)],"line":{"color":"#96defc","width":2}}
        ],
        "layout":{"xaxis":{"title":{"text":x}},"yaxis":{"title":{"text":y}}}
    })
}

fn regression(w: &mut Workspace, t: &Table, x: &str, y: &str, p: &[(f64, f64)]) -> Res<V> {
    if p.len() < 5 {
        return Err("Provide at least five complete rows for training and evaluation".into());
    }
    let (train, test) = p.split_at(p.len() * 4 / 5);
    let (mx, my, vx, _, cov) = stats(train);
    if vx <= 0. {
        return Err("Training feature has no variation".into());
    }
    let slope = cov / vx;
    let intercept = my - slope * mx;
    let predict = |input: f64| input * slope + intercept;
    let mse = test
        .iter()
        .map(|(input, target)| (predict(*input) - target).powi(2))
        .sum::<f64>()
        / test.len() as f64;
    if !mse.is_finite() {
        return Err("Non-finite regression error".into());
    }
    let artifact = json!({"id":id(),"created_at":now(),"table":t.name,"feature":x,"target":y,"slope":slope,
        "intercept":intercept,"trained":train.len(),"evaluated":test.len(),"rmse":mse.sqrt()});
    let manifest = json!({"flavors":{"cipher_linear":{"data":"model.json"}}});
    let bytes = serde_json::to_vec(&artifact)?;
    let run = ml::log_with_artifact(
        w,
        &json!({"experiment":"Linear regression","model":"Cipher linear regression",
        "params":{"dataset":t.name,"feature":x,"target":y,"train_rows":train.len(),"test_rows":test.len()},
        "metrics":{"rmse":mse.sqrt(),"slope":slope,"intercept":intercept}}),
        Some((&manifest, "model.json", &bytes)),
    )?;
    if w.state["experiments"].is_null() {
        w.state["experiments"] = json!([])
    }
    let history = w.state["experiments"]
        .as_array_mut()
        .ok_or("Invalid experiment log")?;
    history.insert(0, artifact.clone());
    history.truncate(500);

    let train_sse: f64 = train
        .iter()
        .map(|&(input, target)| (predict(input) - target).powi(2))
        .sum();
    let residual_sd = (train_sse / (train.len() - 2) as f64).sqrt();
    let intercept_se = residual_sd * (1.0 / train.len() as f64 + mx.powi(2) / vx).sqrt();
    let slope_se = residual_sd / vx.sqrt();
    let (_, _, _, test_variance, _) = stats(test);
    let test_r_squared = (test_variance > 0.0 && test_variance.is_finite())
        .then(|| 1.0 - mse / (test_variance / test.len() as f64));
    let metrics = json!({
        "Training rows": train.len(),
        "Evaluation rows": test.len(),
        "Training RMSE": (train_sse / train.len() as f64).sqrt(),
        "Evaluation RMSE": mse.sqrt(),
        "Evaluation R²": test_r_squared,
    });
    let statistics = json!({
        "columns": ["Term", "Estimate", "Std. error"],
        "data": [["Intercept", intercept, intercept_se], [x, slope, slope_se]],
    });
    Ok(json!({
        "model": artifact,
        "run": run,
        "text": format!("Linear regression of {y} on {x}. Trained on the first {} complete rows. RMSE on the final {} rows: {:.5}.", train.len(), test.len(), mse.sqrt()),
        "total": test.len(),
        "table": {"columns":[x,"actual","prediction","residual"],"data":test.iter().take(200).map(|&(a,b)|json!([a,b,predict(a),b-predict(a)])).collect::<Vec<_>>()},
        "chart": regression_chart(x, y, p, predict),
        "statistics": statistics,
        "metrics": metrics,
    }))
}

const STEP_PREVIEW_ROWS: usize = 25;
const STEP_PREVIEW_COLS: usize = 25;

fn step_text(value: &str) -> String {
    let mut chars = value.chars();
    let mut text = chars.by_ref().take(160).collect::<String>();
    if chars.next().is_some() {
        text.push('…');
    }
    text
}

fn step_output(t: &Table, result: &V) -> (V, bool) {
    let table = &result["table"];
    if let (Some(columns), Some(rows)) = (table["columns"].as_array(), table["data"].as_array()) {
        let preview: Vec<Vec<V>> = rows
            .iter()
            .take(STEP_PREVIEW_ROWS)
            .filter_map(V::as_array)
            .map(|row| {
                row.iter()
                    .take(STEP_PREVIEW_COLS)
                    .map(|value| {
                        value
                            .as_str()
                            .map_or_else(|| value.clone(), |text| json!(step_text(text)))
                    })
                    .collect()
            })
            .collect();
        return (
            json!({
                "columns": columns.iter().take(STEP_PREVIEW_COLS).map(|value| step_text(string(value))).collect::<Vec<_>>(),
                "data": preview
            }),
            rows.len() > STEP_PREVIEW_ROWS || columns.len() > STEP_PREVIEW_COLS,
        );
    }
    let data: Vec<Vec<V>> = t
        .rows
        .iter()
        .take(STEP_PREVIEW_ROWS)
        .map(|row| {
            row.iter()
                .take(STEP_PREVIEW_COLS)
                .map(|value| cell(&step_text(value)))
                .collect()
        })
        .collect();
    (
        json!({
            "columns": t.cols.iter().take(STEP_PREVIEW_COLS).map(|name| step_text(name)).collect::<Vec<_>>(),
            "data": data
        }),
        t.rows.len() > STEP_PREVIEW_ROWS || t.cols.len() > STEP_PREVIEW_COLS,
    )
}

fn workflow_step_detail(
    step: usize,
    op: &str,
    before: &(usize, Vec<String>),
    t: &Table,
    result: &V,
) -> V {
    let mut changes = vec![
        json!(["Rows", before.0, t.rows.len()]),
        json!(["Columns", before.1.len(), t.cols.len()]),
    ];
    let before_columns: std::collections::HashSet<_> = before.1.iter().collect();
    let after_columns: std::collections::HashSet<_> = t.cols.iter().collect();
    let removed = before_columns.difference(&after_columns).count();
    let added = after_columns.difference(&before_columns).count();
    if removed > 0 {
        changes.push(json!(["Columns removed", removed, 0]));
    }
    if added > 0 {
        changes.push(json!(["Columns added", 0, added]));
    }
    let (output, output_truncated) = step_output(t, result);
    json!({
        "step":step, "operation":op,
        "rows_before":before.0, "rows_after":t.rows.len(),
        "columns_before":before.1.len(), "columns_after":t.cols.len(),
        "changes":{"columns":["Measure","Before","After"],"data":changes},
        "output":output, "output_truncated":output_truncated,
        "log":[format!("Completed {}", op.replace('_', " ")),
               format!("Processed {} input rows. The working table has {} rows and {} columns.", before.0, t.rows.len(), t.cols.len())],
    })
}
pub fn run(w: &mut Workspace, mut t: Table, actions: &V) -> Res<V> {
    let list = actions
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 24)
        .ok_or("Provide one to twenty-four supported workflow steps")?;
    let mut steps = vec![];
    let mut step_details = vec![];
    let mut lineage = vec![];
    let mut result = V::Null;
    let input_table = t.name.clone();
    let mut dataset = w
        .tables
        .iter()
        .position(|table| table.name == input_table)
        .and_then(|index| w.state["sources"][index].as_str())
        .unwrap_or(&input_table)
        .to_owned();
    for (pos, a) in list.iter().enumerate() {
        let op = string(&a["op"]);
        let before = (t.rows.len(), t.cols.clone());
        jobs::progress("Running Studio workflow")?;
        if matches!(
            op,
            "scatter"
                | "correlation"
                | "regression"
                | "experiments"
                | "aggregate"
                | "profile"
                | "score"
        ) && pos + 1 != list.len()
        {
            return Err("Put the analysis or chart last".into());
        }
        steps.push(format!("{}. {op}", pos + 1));
        match op {
            "sql" => {
                t = studio::sql_transform(w, &t, a)?;
            }
            "load" => {
                let source = string(&a["path"]);
                let path = w.resolve(source)?;
                if !workspace::dataset(source) || fs::metadata(&path)?.len() > 50 * 1024 * 1024 {
                    return Err("Select a workspace dataset of up to 50 MiB".into());
                }
                t = Table::read(source, &fs::read(path)?, &V::Null)?;
                dataset = source.to_owned();
            }
            "drop_missing" | "deduplicate" => {
                let columns = a["columns"]
                    .as_array()
                    .ok_or("Choose columns for the cleaning step")?;
                let columns = columns
                    .iter()
                    .map(|name| t.index(string(name)))
                    .collect::<Res<Vec<_>>>()?;
                if columns.is_empty() {
                    return Err("Choose at least one cleaning column".into());
                }
                if op == "drop_missing" {
                    t.rows
                        .retain(|row| columns.iter().all(|index| !row[*index].trim().is_empty()));
                } else {
                    let mut seen = std::collections::HashSet::new();
                    t.rows.retain(|row| {
                        seen.insert(columns.iter().map(|i| row[*i].clone()).collect::<Vec<_>>())
                    });
                }
            }
            "join" | "concat" => {
                let right = w.table_named(&a["table"])?;
                if op == "join" {
                    t = t.join(right, a, true)?.1;
                } else {
                    let indices = t
                        .cols
                        .iter()
                        .map(|name| right.index(name))
                        .collect::<Res<Vec<_>>>()?;
                    if t.cols.len() != right.cols.len() || t.rows.len() + right.rows.len() > 250000
                    {
                        return Err(
                            "Concatenation requires matching columns and at most 250,000 rows"
                                .into(),
                        );
                    }
                    t.rows.extend(
                        right
                            .rows
                            .iter()
                            .map(|row| indices.iter().map(|i| row[*i].clone()).collect()),
                    );
                }
            }
            "rename" => {
                let index = t.index(string(&a["column"]))?;
                let name = new_column(&t, &a["name"])?;
                if let Some(types) = t.types.as_object_mut() {
                    if let Some(ty) = types.remove(&t.cols[index]) {
                        types.insert(name.clone(), ty);
                    }
                }
                t.cols[index] = name;
            }
            "impute" | "standardize" | "multiply" | "one_hot" => {
                feature_step(&mut t, a)?;
            }
            "profile" => {
                let profile = t.profile();
                let fields = profile["columns"].as_array().ok_or("No profile fields")?;
                let cols = ["name", "type", "missing", "distinct", "min", "mean", "max"];
                result = json!({"profile":profile,"total":t.rows.len(),"table":{"columns":cols,
                    "data":fields.iter().map(|f| cols.iter().map(|k| &f[*k]).collect::<Vec<_>>()).collect::<Vec<_>>() }});
            }
            "score" => {
                result = registry::execute(w, &t, &json!({"action":"predict","uri":a["uri"]}))?;
            }
            "clean" => {
                let mut seen = std::collections::HashSet::new();
                for r in &mut t.rows {
                    for s in r {
                        *s = s.trim().to_string();
                    }
                }
                t.rows
                    .retain(|r| r.iter().any(|s| !s.is_empty()) && seen.insert(r.clone()));
            }
            "fill" | "filter" | "drop" | "sort" | "square" => {
                let i = t.index(string(&a["column"]))?;
                match op {
                    "filter" | "fill" => {
                        let v = match &a["value"] {
                            V::String(s) => s.clone(),
                            V::Number(n) => n.to_string(),
                            V::Bool(b) => b.to_string(),
                            _ => return Err("Specify a value".into()),
                        };
                        if v.len() > 1024 || v.len().saturating_mul(t.rows.len()) > 50_000_000 {
                            return Err("Value too large".into());
                        }
                        if op == "filter" {
                            t.rows.retain(|r| r[i] == v)
                        } else {
                            for r in &mut t.rows {
                                if r[i].is_empty() {
                                    r[i] = v.clone()
                                }
                            }
                        }
                    }
                    "drop" => {
                        if t.cols.len() == 1 {
                            return Err("Cannot drop the last column".into());
                        }
                        t.cols.remove(i);
                        for r in &mut t.rows {
                            r.remove(i);
                        }
                    }
                    "sort" => {
                        let numeric = t.numeric(i);
                        t.rows.sort_by(|a, b| {
                            if numeric {
                                number(&a[i])
                                    .partial_cmp(&number(&b[i]))
                                    .unwrap_or(std::cmp::Ordering::Equal)
                            } else {
                                a[i].cmp(&b[i])
                            }
                        });
                        if a["descending"] == true {
                            t.rows.reverse()
                        }
                    }
                    _ => {
                        let name = string(&a["name"]);
                        if name.is_empty() || t.index(name).is_ok() || !t.numeric(i) {
                            return Err("Choose a numeric source and a new feature name".into());
                        }
                        t.cols.push(name.to_owned());
                        for r in &mut t.rows {
                            r.push(
                                number(&r[i])
                                    .map(|n| (n * n).to_string())
                                    .unwrap_or_default(),
                            )
                        }
                    }
                }
            }
            "experiments" => {
                let cols = [
                    "created_at",
                    "table",
                    "feature",
                    "target",
                    "slope",
                    "intercept",
                    "trained",
                    "evaluated",
                    "rmse",
                ];
                let rows: Vec<_> = w.state["experiments"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|r| cols.iter().map(|k| &r[*k]).collect::<Vec<_>>())
                    .collect();
                result = json!({"total":rows.len(),"table":{"columns":cols,"data":rows.iter().take(200).collect::<Vec<_>>()}});
            }
            "scatter" | "correlation" | "regression" => {
                let (x, y) = (string(&a["x"]), string(&a["y"]));
                let p = pairs(&t, x, y)?;
                if op == "regression" {
                    result = regression(w, &t, x, y, &p)?
                } else {
                    let (_, _, vx, vy, cov) = stats(&p);
                    let correlation = (vx > 0. && vy > 0.)
                        .then(|| cov / vx.sqrt() / vy.sqrt())
                        .filter(|value| value.is_finite());
                    let text = if let Some(correlation) = correlation {
                        format!(
                            "Pearson correlation: {correlation:.5} across {} complete rows.",
                            p.len()
                        )
                    } else {
                        "Correlation could not be calculated from these observations.".into()
                    };
                    result = json!({"text":text,"total":p.len(),"metrics":{"Complete rows":p.len(),"Pearson r":correlation},
                        "table":{"columns":[x,y],"data":p.iter().take(200).collect::<Vec<_>>()},
                        "chart":{"data":[{"type":"scatter","mode":"markers","x":p.iter().map(|v|v.0).collect::<Vec<_>>(),"y":p.iter().map(|v|v.1).collect::<Vec<_>>()}],"layout":{"xaxis":{"title":{"text":x}},"yaxis":{"title":{"text":y}}}}});
                }
            }
            "aggregate" => {
                let r = analysis::execute(&t, &a["plan"])?;
                let cols = r["columns"].as_array().unwrap();
                let rows = r["records"].as_array().unwrap();
                result = json!({"text":r["summary"],"chart":r["figure"],"plan":r["plan"],"total":rows.len(),"table":{"columns":cols,
                    "data":rows.iter().take(200).map(|r|cols.iter().map(|k|&r[string(k)]).collect::<Vec<_>>()).collect::<Vec<_>>()}});
            }
            _ => return Err("Unsupported workflow step".into()),
        }
        step_details.push(workflow_step_detail(pos + 1, op, &before, &t, &result));
        lineage.push(json!({"step":pos + 1,"operation":op,"rows_before":before.0,
            "rows_after":t.rows.len(),"columns_before":before.1,"columns_after":t.cols}));
    }
    if result.is_null() {
        result = json!({"total":t.rows.len(),"table":{"columns":t.cols,"data":t.rows.iter().take(200).map(|r|r.iter().map(|s|cell(s)).collect::<Vec<_>>()).collect::<Vec<_>>()}});
    }
    result["steps"] = json!(steps);
    result["step_details"] = json!(step_details);
    result["code"] = json!(serde_json::to_string_pretty(actions)?);
    result["actions"] = actions.clone();
    result["input_table"] = json!(input_table);
    result["dataset_name"] = json!(dataset.rsplit('/').next().unwrap_or(&dataset));
    result["lineage"] = json!(lineage);
    Ok(result)
}

fn new_column(t: &Table, field: &V) -> Res<String> {
    let name = string(field).trim();
    if name.is_empty() || name.len() > 128 || t.index(name).is_ok() {
        return Err("Choose an unused column name of up to 128 bytes".into());
    }
    Ok(name.to_owned())
}

fn feature_step(t: &mut Table, action: &V) -> Res<()> {
    let i = t.index(string(&action["column"]))?;
    match string(&action["op"]) {
        "one_hot" => {
            let mut categories = std::collections::BTreeSet::new();
            for row in &t.rows {
                if !row[i].is_empty() {
                    categories.insert(row[i].clone());
                }
                if categories.len() > 32 {
                    return Err("One-hot encoding supports up to 32 categories".into());
                }
            }
            let prefix = new_column(t, &action["name"])?;
            let features = categories
                .into_iter()
                .enumerate()
                .map(|(n, value)| {
                    let name = new_column(t, &json!(format!("{prefix}_{}", n + 1)))?;
                    Ok((name, value))
                })
                .collect::<Res<Vec<_>>>()?;
            for row in &mut t.rows {
                for (_, value) in &features {
                    row.push(if &row[i] == value { "1" } else { "0" }.into());
                }
            }
            t.cols.extend(features.into_iter().map(|(name, _)| name));
        }
        "multiply" => {
            let j = t.index(string(&action["other"]))?;
            let name = new_column(t, &action["name"])?;
            for row in &mut t.rows {
                let value = number(&row[i]).zip(number(&row[j])).map(|(a, b)| a * b);
                row.push(
                    value
                        .filter(|v| v.is_finite())
                        .map(|v| v.to_string())
                        .unwrap_or_default(),
                );
            }
            t.cols.push(name);
        }
        op => {
            let mut observed = t
                .rows
                .iter()
                .filter(|row| !row[i].is_empty())
                .map(|row| number(&row[i]).ok_or("Choose a numeric column"))
                .collect::<Result<Vec<_>, _>>()?;
            if observed.is_empty() {
                return Err("No numeric observations".into());
            }
            let mean = observed.iter().sum::<f64>() / observed.len() as f64;
            if op == "standardize" {
                let dev = (observed.iter().map(|v| (v - mean).powi(2)).sum::<f64>()
                    / observed.len() as f64)
                    .sqrt();
                if !dev.is_finite() || dev == 0. {
                    return Err("Standardization requires a varying numeric column".into());
                }
                let name = new_column(t, &action["name"])?;
                for row in &mut t.rows {
                    row.push(
                        number(&row[i])
                            .map(|v| ((v - mean) / dev).to_string())
                            .unwrap_or_default(),
                    );
                }
                t.cols.push(name);
            } else {
                let fill = match action["strategy"].as_str().unwrap_or("median") {
                    "mean" => mean,
                    "median" => {
                        observed.sort_by(f64::total_cmp);
                        let mid = observed.len() / 2;
                        (observed[(observed.len() - 1) / 2] / 2.) + (observed[mid] / 2.)
                    }
                    _ => return Err("Choose mean or median imputation".into()),
                };
                if !fill.is_finite() {
                    return Err("Non-finite imputation value".into());
                }
                for row in &mut t.rows {
                    if row[i].is_empty() {
                        row[i] = fill.to_string();
                    }
                }
            }
        }
    }
    Ok(())
}
