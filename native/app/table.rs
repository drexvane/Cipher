use super::*;
use calamine::{Reader, Xlsx};
use std::collections::{HashMap, HashSet};

#[derive(Clone)]
pub struct Table {
    pub name: String,
    pub cols: Vec<String>,
    pub rows: Vec<Vec<String>>,
    pub sheets: Vec<String>,
    pub(super) types: V,
}
pub fn number(s: &str) -> Option<f64> {
    s.trim().parse::<f64>().ok().filter(|n| n.is_finite())
}
pub fn cell(s: &str) -> V {
    if s.is_empty() {
        V::Null
    } else if s.len() > 1 && s.starts_with('0') && !s.starts_with("0.") {
        json!(s)
    } else if let Ok(i) = s.parse::<i64>() {
        json!(i)
    } else if let Some(x) = number(s) {
        json!(x)
    } else {
        json!(s)
    }
}
impl Table {
    pub fn read(path: &str, bytes: &[u8], opts: &V) -> Res<Self> {
        let name = Path::new(path)
            .file_stem()
            .and_then(|s| s.to_str())
            .ok_or("Missing table name")?
            .to_string();
        let name = name
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("_")
            .to_lowercase();
        let name = if name.is_empty() {
            "table".into()
        } else {
            name
        };
        let mut sheets = vec![];
        let mut rows: Vec<Vec<String>> = vec![];
        if path.to_lowercase().ends_with(".parquet") {
            use parquet::{
                basic::{LogicalType, TimeUnit},
                file::reader::{FileReader, SerializedFileReader},
                record::Field,
            };
            let reader = SerializedFileReader::new(bytes::Bytes::copy_from_slice(bytes))?;
            let metadata = reader.metadata().file_metadata();
            let schema = metadata.schema_descr();
            if metadata.num_rows() < 0
                || metadata
                    .num_rows()
                    .saturating_mul(schema.num_columns() as i64)
                    > 10_000_000
                || schema.num_columns() != metadata.schema().get_fields().len()
                || schema
                    .columns()
                    .iter()
                    .any(|c| c.path().parts().len() != 1 || c.max_rep_level() != 0)
            {
                return Err("Expected a flat Parquet table with up to ten million cells".into());
            }
            rows.push(
                schema
                    .columns()
                    .iter()
                    .map(|c| c.name().to_owned())
                    .collect(),
            );
            let mut remaining = 200_000_000usize;
            for (index, record) in reader.get_row_iter(None)?.enumerate() {
                if index % 4096 == 0 {
                    jobs::progress("Reading Parquet rows")?;
                }
                let mut values = vec![];
                for (i, (_, value)) in record?.get_column_iter().enumerate() {
                    let v = match value {
                        Field::Null => String::new(),
                        Field::Str(s) => s.clone(),
                        Field::Long(n)
                            if matches!(
                                schema.column(i).logical_type_ref(),
                                Some(LogicalType::Timestamp {
                                    unit: TimeUnit::NANOS,
                                    ..
                                })
                            ) =>
                        {
                            chrono::DateTime::from_timestamp_nanos(*n)
                                .naive_utc()
                                .to_string()
                        }
                        Field::Double(x) => x.to_string(),
                        Field::Float(x) => x.to_string(),
                        _ => value.to_string(),
                    };
                    remaining = remaining
                        .checked_sub(v.len())
                        .ok_or("Expanded Parquet data too large")?;
                    values.push(v);
                }
                if values.len() != schema.num_columns() {
                    return Err("Unexpected Parquet row width".into());
                }
                rows.push(values);
            }
        } else if path.to_lowercase().ends_with(".xlsx") {
            let mut book = Xlsx::new(std::io::Cursor::new(bytes))?;
            sheets = book.sheet_names().to_vec();
            let sheet = opts["sheet_name"]
                .as_str()
                .filter(|s| !s.is_empty())
                .or_else(|| sheets.first().map(String::as_str))
                .ok_or("Empty workbook")?;
            let range = book.worksheet_range(sheet)?;
            rows.extend(
                range
                    .rows()
                    .map(|r| r.iter().map(|v| v.to_string()).collect()),
            );
        } else {
            let sep = if path.to_lowercase().ends_with(".tsv") {
                b'\t'
            } else {
                match opts["delimiter"].as_str() {
                    None | Some(",") => b',',
                    Some(";") => b';',
                    Some("tab") => b'\t',
                    Some("pipe") => b'|',
                    _ => return Err("Invalid CSV delimiter".into()),
                }
            };
            let mut csv = csv::ReaderBuilder::new()
                .has_headers(false)
                .delimiter(sep)
                .from_reader(bytes);
            for (index, record) in csv.records().enumerate() {
                if index % 4096 == 0 {
                    jobs::progress("Reading delimited rows")?;
                }
                rows.push(record?.iter().map(str::to_owned).collect());
            }
        }
        if rows.is_empty() {
            return Err("Missing column headings".into());
        }
        let mut cols = rows.remove(0);
        let mut seen = HashSet::new();
        for (i, c) in cols.iter_mut().enumerate() {
            *c = c.trim().to_string();
            if c.is_empty() {
                *c = format!("column_{}", i + 1)
            }
            let base = c.clone();
            let mut n = 2;
            while !seen.insert(c.to_lowercase()) {
                *c = format!("{base}_{n}");
                n += 1;
            }
        }
        let types = opts["column_types"].clone();
        for (i, c) in cols.iter().enumerate() {
            let kind = string(&types[c]);
            if kind.is_empty() || kind == "text" {
                continue;
            }
            for row in &mut rows {
                let s = row[i].trim();
                if s.is_empty() {
                    continue;
                }
                row[i] = match kind {
                    "number" => number(&s.replace(',', ""))
                        .ok_or_else(|| format!("Invalid number in {c}"))?
                        .to_string(),
                    "date" => ["%Y-%m-%d", "%d/%m/%Y", "%m/%d/%Y"]
                        .iter()
                        .find_map(|fmt| chrono::NaiveDate::parse_from_str(s, fmt).ok())
                        .ok_or_else(|| format!("Invalid date in {c}"))?
                        .to_string(),
                    _ => return Err("Unknown column type".into()),
                };
            }
        }
        Ok(Self {
            name,
            cols,
            rows,
            sheets,
            types,
        })
    }
    pub fn csv(&self) -> Res<Vec<u8>> {
        let mut out = csv::Writer::from_writer(vec![]);
        out.write_record(&self.cols)?;
        for r in &self.rows {
            out.write_record(r)?
        }
        Ok(out.into_inner()?)
    }
    pub fn index(&self, col: &str) -> Res<usize> {
        self.cols
            .iter()
            .position(|s| s.eq_ignore_ascii_case(col))
            .or_else(|| {
                let normalize = |s: &str| {
                    s.split(|c: char| !c.is_alphanumeric())
                        .filter(|v| !v.is_empty())
                        .collect::<Vec<_>>()
                        .join("_")
                        .to_lowercase()
                };
                let target = normalize(col);
                let mut found = self
                    .cols
                    .iter()
                    .enumerate()
                    .filter(|(_, s)| normalize(s) == target);
                let (i, _) = found.next()?;
                found.next().is_none().then_some(i)
            })
            .ok_or_else(|| format!("Unknown column {col}").into())
    }
    pub fn record(&self, row: &[String]) -> V {
        self.cols
            .iter()
            .zip(row)
            .map(|(c, v)| {
                (
                    c.clone(),
                    if self.types[c] == "text" {
                        json!(v)
                    } else {
                        cell(v)
                    },
                )
            })
            .collect()
    }
    pub fn page(&self, q: &V) -> Res<V> {
        let term = string(&q["search"]).to_lowercase();
        let mut rows: Vec<_> = self
            .rows
            .iter()
            .filter(|r| term.is_empty() || r.iter().any(|v| v.to_lowercase().contains(&term)))
            .collect();
        if let Some(key) = q["sort_col"].as_str() {
            let i = self.index(key)?;
            rows.sort_by(|a, b| match (number(&a[i]), number(&b[i])) {
                (Some(x), Some(y)) => x.total_cmp(&y),
                _ => a[i].cmp(&b[i]),
            });
            if q["sort_dir"] == "desc" {
                rows.reverse()
            }
        }
        let size = string(&q["page_size"])
            .parse::<usize>()
            .unwrap_or(50)
            .clamp(1, 500);
        let pages = rows.len().div_ceil(size).max(1);
        let page = string(&q["page"])
            .parse::<usize>()
            .unwrap_or(1)
            .clamp(1, pages);
        let data: Vec<_> = rows
            .iter()
            .skip((page - 1) * size)
            .take(size)
            .map(|r| self.record(r))
            .collect();
        Ok(
            json!({"columns":self.cols,"rows":data,"table_name":self.name,"total_rows":rows.len(),"page":page,"total_pages":pages,"page_size":size}),
        )
    }
    pub fn numeric(&self, i: usize) -> bool {
        if self.types[&self.cols[i]] == "text" {
            return false;
        }
        let mut values = self
            .rows
            .iter()
            .map(|r| &r[i])
            .filter(|s| !s.is_empty())
            .peekable();
        values.peek().is_some() && values.all(|v| number(v).is_some())
    }
    pub fn profile_page(&self, q: &V) -> V {
        let pages = self.cols.len().div_ceil(24).max(1);
        let page = string(&q["page"])
            .parse::<usize>()
            .unwrap_or(1)
            .clamp(1, pages);
        let start = (page - 1) * 24;
        let end = (start + 24).min(self.cols.len());
        let preview = Self {
            name: self.name.clone(),
            cols: self.cols[start..end].to_vec(),
            rows: self
                .rows
                .iter()
                .take(20000)
                .map(|row| row[start..end].to_vec())
                .collect(),
            sheets: vec![],
            types: self.types.clone(),
        };
        let mut result = preview.profile();
        result["row_count"] = json!(self.rows.len());
        result["table"] = json!(self.name);
        result["page"] = json!(page);
        result["pages"] = json!(pages);
        for c in result["columns"].as_array_mut().unwrap() {
            c["missing_pct"] = json!((c["missing_pct"].as_f64().unwrap() * 100.).round() / 100.);
        }
        result
    }
    pub fn profile(&self) -> V {
        let cols:Vec<_>=self.cols.iter().enumerate().map(|(i,name)|{
        let mut distinct=HashSet::new();let mut missing=0;
        let mut low=f64::INFINITY;let mut high=f64::NEG_INFINITY;let mut sum=0.;
        let numeric=self.numeric(i);
        for row in &self.rows{let v=&row[i];if v.is_empty(){missing+=1;continue}
            distinct.insert(v);if let Some(x)=number(v){low=low.min(x);high=high.max(x);sum+=x}
        }
        json!({"name":name,"table":self.name,"role":if numeric{"measure"}else{"dimension"},"type":if numeric{"number"}else{"text"},"missing":missing,"missing_pct":100.*missing as f64/self.rows.len().max(1) as f64,"distinct":distinct.len(),"min":numeric.then_some(low),"max":numeric.then_some(high),"mean":numeric.then(||sum/(self.rows.len()-missing) as f64)})
    }).collect();
        json!({"page":1,"pages":1,"columns":cols,"row_count":self.rows.len(),"inspected_rows":self.rows.len()})
    }
    pub fn join(&self, right: &Table, spec: &V, apply: bool) -> Res<(V, Table)> {
        if !matches!(string(&spec["kind"]), "" | "inner" | "left") {
            return Err("Select an inner or left join".into());
        }
        let a = self.index(string(&spec["left_key"]))?;
        let b = right.index(string(&spec["right_key"]))?;
        let mut map = HashMap::new();
        for row in &right.rows {
            if !row[b].is_empty() {
                map.entry(&row[b]).or_insert_with(Vec::new).push(row)
            }
        }
        let mut result = Self {
            name: format!("{}_{}", self.name, right.name),
            cols: self.cols.clone(),
            rows: vec![],
            sheets: vec![],
            types: self.types.clone(),
        };
        for col in &right.cols {
            let mut c = col.clone();
            while result.cols.contains(&c) {
                c.push_str("_right")
            }
            result.cols.push(c)
        }
        let mut count = 0usize;
        let mut unmatched = 0;
        let mut matched = HashSet::new();
        let mut many = HashSet::new();
        let mut repeated = false;
        for row in &self.rows {
            let matches = map.get(&row[a]);
            let left = spec["kind"] == "left";
            if matches.is_none() {
                unmatched += 1
            } else {
                let seen = !matched.insert(&row[a]);
                if matches.is_some_and(|group| group.len() > 1) {
                    repeated = true;
                    if seen {
                        many.insert(&row[a]);
                    }
                }
            }
            count += matches.map_or(left as usize, Vec::len);
            if !apply {
                continue;
            }
            if count > 250000 {
                return Err("Join would exceed 250,000 rows".into());
            }
            if let Some(group) = matches {
                for r in group {
                    let mut v = row.clone();
                    v.extend_from_slice(r);
                    result.rows.push(v)
                }
            } else if left {
                let mut v = row.clone();
                v.resize(result.cols.len(), String::new());
                result.rows.push(v)
            }
        }
        let other = right
            .rows
            .iter()
            .filter(|r| !matched.contains(&r[b]))
            .count();
        if apply && count == 0 {
            return Err("Join has no matching rows".into());
        }
        Ok((
            json!({"output_rows":count,"inner_rows":count-if spec["kind"]=="left"{unmatched}else{0},
                "unmatched_left":unmatched,"unmatched_right":other,"many_to_many_keys":many.len(),"left_rows_repeated":repeated}),
            result,
        ))
    }
}
