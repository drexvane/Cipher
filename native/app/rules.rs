use super::*;
use regex::Regex;
use rusqlite::{types::Value as Sql, Connection};
use std::collections::{HashMap, HashSet};

pub struct Rules {
    cleaning: V,
    validation: V,
}
fn parse_yaml(v: &V) -> Res<V> {
    if v.is_null() || v == "" {
        return Ok(json!({}));
    }
    let text = v.as_str().ok_or("Expected YAML text")?;
    if text.len() > 1_048_576 {
        return Err("Rule file exceeds 1 MiB".into());
    }
    let doc: V = serde_yaml_ng::from_str(text.trim_start_matches('\u{feff}'))?;
    if !doc.is_object() || (!doc["version"].is_null() && doc["version"] != 1) {
        return Err("Expected version 1 YAML mapping".into());
    }
    Ok(doc)
}
fn array(v: &V) -> Res<&[V]> {
    if v.is_null() {
        Ok(&[])
    } else {
        Ok(v.as_array().ok_or("Expected a YAML list")?)
    }
}
fn scalar(v: &V) -> String {
    v.as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| v.to_string())
}
fn indices(t: &Table, key: &V) -> Res<Vec<usize>> {
    if let Some(k) = key.as_str() {
        return Ok(vec![t.index(k)?]);
    }
    let cols = array(key)?;
    if cols.is_empty() {
        return Err("Missing column name".into());
    }
    cols.iter().map(|c| t.index(string(c))).collect()
}

// Translate only the expression grammar. Column names and literals become bound
// parameters on a private, empty SQLite connection. No user SQL is executed.
fn expression(t: &Table, expr: &str) -> Res<Vec<Sql>> {
    if expr.len() > 2048 {
        return Err("Expression too long".into());
    }
    let tokens =
        Regex::new(r"^([a-zA-Z_]\w*|[0-9]+(?:\.[0-9]+)?|'[^']*'|==|!=|<=|>=|[+*/()<>,-]|\[|\])")?;
    let mut sql = String::from("SELECT ");
    let mut rest = expr.trim();
    let mut args = vec![];
    while !rest.is_empty() {
        let token = tokens
            .find(rest)
            .ok_or("Unexpected expression token")?
            .as_str();
        rest = rest[token.len()..].trim_start();
        match token {
            "and" | "or" | "not" | "in" | "==" | "!=" | "<" | ">" | "<=" | ">=" | "(" | ")"
            | "," | "+" | "-" | "*" | "/" => sql.push_str(token),
            "[" => sql.push('('),
            "]" => sql.push(')'),
            "true" | "false" => sql.push_str(if token == "true" { "1" } else { "0" }),
            _ => {
                let (column, value) = if token.starts_with('\'') {
                    (None, Sql::Text(token[1..token.len() - 1].into()))
                } else if let Ok(n) = token.parse::<f64>() {
                    (None, Sql::Real(n))
                } else {
                    (Some(t.index(token)?), Sql::Null)
                };
                args.push((column, value));
                sql.push('?');
            }
        }
        sql.push(' ');
    }
    let db = Connection::open_in_memory()?;
    let mut statement = db.prepare(&sql)?;
    let mut values = Vec::with_capacity(t.rows.len());
    for r in &t.rows {
        let params = args.iter().map(|(i, literal)| match i {
            None => literal.clone(),
            Some(i) => match r[*i].as_str() {
                "" => Sql::Null,
                "true" => Sql::Integer(1),
                "false" => Sql::Integer(0),
                s if t.types[&t.cols[*i]] == "text" => Sql::Text(s.to_owned()),
                s => table::number(s)
                    .map(Sql::Real)
                    .unwrap_or_else(|| Sql::Text(s.to_owned())),
            },
        });
        values.push(statement.query_row(rusqlite::params_from_iter(params), |r| r.get(0))?);
    }
    Ok(values)
}
fn numeric(x: &Sql) -> Option<f64> {
    match x {
        Sql::Integer(n) => Some(*n as f64),
        Sql::Real(n) => Some(*n),
        _ => None,
    }
}
impl Rules {
    pub fn parse(options: &V) -> Res<Self> {
        let cleaning = parse_yaml(&options["cleaning_yaml"])?;
        let validation = parse_yaml(&options["validation_yaml"])?;
        for (doc, section) in [(&cleaning, "sources"), (&validation, "tables")] {
            if !doc[section].is_null() && !doc[section].is_object() {
                return Err(format!("{section} must be a mapping").into());
            }
        }
        if options["validation_yaml"]
            .as_str()
            .is_some_and(|v| !v.trim().is_empty())
            && !validation["tables"].is_object()
        {
            return Err("Missing validation tables".into());
        }
        Ok(Self {
            cleaning,
            validation,
        })
    }
    pub fn clean(&self, source: &Table) -> Res<Option<Table>> {
        let mut t = source.clone();
        let d = &self.cleaning["defaults"];
        if array(&self.cleaning["skip"])?
            .iter()
            .any(|s| string(&s["source"]).eq_ignore_ascii_case(&t.name))
        {
            return Ok(None);
        }
        let spec = self.cleaning["sources"]
            .as_object()
            .and_then(|m| m.iter().find(|(n, _)| n.eq_ignore_ascii_case(&t.name)))
            .map(|(_, s)| s)
            .unwrap_or(&V::Null);
        if let Some(name) = spec["table"].as_str() {
            t.name = workspace::leaf(name)?.into()
        }
        for row in &mut t.rows {
            for s in row {
                if d["trim_whitespace"] != false {
                    *s = s.trim().to_owned()
                }
                if d["collapse_internal_spaces"] == true {
                    *s = s.split_whitespace().collect::<Vec<_>>().join(" ")
                }
                if d["sentinel_nulls_to_null"] == true
                    && matches!(
                        s.to_ascii_lowercase().as_str(),
                        "n/a" | "na" | "unknown" | "null" | "none" | "-"
                    )
                {
                    s.clear()
                }
            }
        }
        t.rows.retain(|r| r.iter().any(|s| !s.is_empty()));
        for c in array(&spec["columns"])? {
            let i = t.index(string(&c["source"]))?;
            if let Some(alias) = c["clean"].as_str() {
                if alias.is_empty()
                    || t.cols
                        .iter()
                        .enumerate()
                        .any(|(j, v)| j != i && v.eq_ignore_ascii_case(alias))
                {
                    return Err("Empty or duplicate cleaned column".into());
                }
                t.cols[i] = alias.to_owned();
            }
        }
        for fix in array(&spec["row_fixes"])? {
            let cond = Regex::new(r"^(\w+) is blank and (\w+) matches (.+)$")?;
            let m = cond
                .captures(string(&fix["where"]))
                .ok_or("Unsupported repair condition")?;
            if fix["do"] != "shift_right" {
                return Err("Unsupported row repair".into());
            }
            let (empty, test, pattern) = (t.index(&m[1])?, t.index(&m[2])?, Regex::new(&m[3])?);
            let ids = indices(&t, &fix["columns"])?;
            for r in &mut t.rows {
                if r[empty].is_empty() && pattern.is_match(&r[test]) {
                    for pair in ids.windows(2).rev() {
                        r[pair[1]] = r[pair[0]].clone()
                    }
                    r[ids[0]].clear();
                }
            }
        }
        if let Some(maps) = spec["value_maps"].as_object() {
            for (name, mapping) in maps {
                let (to, from) = name.split_once("_by_").unwrap_or((name, name));
                let (dst, src) = (t.index(to)?, t.index(from)?);
                for r in &mut t.rows {
                    if let Some(mapped) = mapping.get(&r[src]) {
                        r[dst] = scalar(mapped)
                    }
                }
            }
        }
        for c in array(&spec["columns"])? {
            let name = c["clean"].as_str().unwrap_or(string(&c["source"]));
            let i = t.index(name)?;
            let kind = string(&c["type"]);
            if matches!(kind, "text" | "category" | "url") {
                t.types[name] = json!("text")
            }
            for r in &mut t.rows {
                let v = &mut r[i];
                if v.is_empty() {
                    continue;
                }
                match kind {
                    "money" | "ratio" | "coordinate" | "number" | "float" | "integer" => {
                        let n = table::number(&v.replace(',', ""))
                            .ok_or_else(|| format!("Invalid number in {name}"))?;
                        if kind == "integer" && n.fract() != 0. {
                            return Err(format!("Non-integer in {name}").into());
                        }
                        *v = if let Some(dp) = d[format!("{kind}_dp")].as_u64() {
                            format!("{:.*}", dp.min(15) as usize, n)
                        } else {
                            n.to_string()
                        };
                    }
                    "datetime" | "date" => {
                        let parsed = array(&spec["date_formats"])?
                            .iter()
                            .map(string)
                            .chain(["%Y-%m-%d", "%Y-%m-%d %H:%M:%S"])
                            .find_map(|fmt| {
                                chrono::NaiveDateTime::parse_from_str(v, fmt)
                                    .map(|v| v.to_string())
                                    .ok()
                                    .or_else(|| {
                                        chrono::NaiveDate::parse_from_str(v, fmt)
                                            .map(|v| v.to_string())
                                            .ok()
                                    })
                            });
                        *v = parsed.ok_or_else(|| format!("Invalid date in {name}"))?;
                    }
                    "boolean" => {
                        *v = match v.to_ascii_lowercase().as_str() {
                            "1" | "true" | "yes" => "true",
                            "0" | "false" | "no" => "false",
                            _ => return Err(format!("Invalid boolean in {name}").into()),
                        }
                        .into()
                    }
                    "text" | "category" | "url" | "" => (),
                    _ => return Err(format!("Unknown cleaning type {kind}").into()),
                }
                if c["transform"] == "zero_pad" {
                    let width = c["width"]
                        .as_u64()
                        .filter(|n| *n <= 256)
                        .ok_or("Invalid padding width")? as usize;
                    *v = format!("{:0>width$}", v.trim_end_matches(".0"));
                } else if !c["transform"].is_null() {
                    return Err("Unknown column transform".into());
                }
            }
        }
        for drop in array(&spec["drop"])? {
            let index = t.index(drop.as_str().unwrap_or(string(&drop["source"])))?;
            t.cols.remove(index);
            for r in &mut t.rows {
                r.remove(index);
            }
        }
        if spec["deduplicate"]["strategy"] == "exact_rows" {
            let mut seen = HashSet::new();
            t.rows.retain(|r| seen.insert(r.clone()));
        }
        for c in array(&spec["derived"])? {
            let name = string(&c["name"]);
            let expr = string(&c["expr"]);
            if name.is_empty() || t.index(name).is_ok() {
                return Err("Invalid derived column name".into());
            }
            let values = if expr == "row_number" {
                (1..=t.rows.len()).map(|i| Sql::Integer(i as i64)).collect()
            } else {
                expression(&t, expr)?
            };
            for (row, v) in t.rows.iter_mut().zip(values) {
                row.push(match v {
                    Sql::Null => String::new(),
                    Sql::Text(s) => s,
                    Sql::Integer(n) if c["type"] == "boolean" => (n != 0).to_string(),
                    Sql::Integer(n) => n.to_string(),
                    Sql::Real(n) => n.to_string(),
                    _ => return Err("Unsupported derived value".into()),
                })
            }
            t.cols.push(name.to_owned())
        }
        if t.cols.is_empty() {
            return Err("Cleaning removed every column".into());
        }
        Ok(Some(t))
    }
    pub fn validate(&self, tables: &[Table]) -> Res<Vec<V>> {
        let mut out = vec![];
        let Some(specs) = self.validation["tables"].as_object() else {
            return Ok(out);
        };
        let mut applied = false;
        for t in tables {
            let Some(spec) = specs.get(&t.name).or_else(|| specs.get("*")) else {
                continue;
            };
            applied = true;
            let mut rules = array(&spec["rules"])?.to_vec();
            if let Some(n) = spec["min_rows"].as_u64() {
                rules.push(json!({"type":"min_rows","min_rows":n}))
            }
            if spec["no_duplicate_rows"] == true {
                rules.push(json!({"type":"no_duplicate_rows"}))
            }
            for r in rules {
                jobs::progress("Applying custom YAML checks")?;
                let kind = string(&r["type"]);
                let id = r["id"].as_str().unwrap_or(kind);
                let severity = r["severity"].as_str().unwrap_or("error");
                if !matches!(severity, "warn" | "error") {
                    return Err("Unknown rule severity".into());
                }
                let (checked, n) =
                    check(t, &r, tables).map_err(|e| format!("{}.{}: {e}", t.name, id))?;
                let expected = r["expect_violations"].as_u64().unwrap_or(0);
                let status = if n as u64 == expected {
                    "pass"
                } else if severity == "warn" {
                    "warn"
                } else {
                    "FAIL"
                };
                out.push(json!({"id":id,"rule":kind,"table":t.name,"checked":checked,"violations":n,"severity":severity,"status":status,
                    "detail":format!("{id} · {n} violations, {expected} expected"),"reason":r["reason"]}));
            }
        }
        if !applied {
            return Err("No YAML validation table matches the cleaned inputs".into());
        }
        Ok(out)
    }
}
fn check(t: &Table, r: &V, tables: &[Table]) -> Res<(usize, usize)> {
    let kind = string(&r["type"]);
    let mut total = 0;
    let mut bad = 0;
    match kind {
        "min_rows" => {
            return Ok((
                t.rows.len(),
                usize::from(t.rows.len() < r["min_rows"].as_u64().unwrap_or(1) as usize),
            ))
        }
        "no_duplicate_rows" => {
            return Ok((
                t.rows.len(),
                t.rows.len() - t.rows.iter().collect::<HashSet<_>>().len(),
            ))
        }
        "expression" => {
            for v in expression(t, string(&r["expr"]))? {
                if let Some(x) = numeric(&v) {
                    total += 1;
                    bad += usize::from(x == 0.)
                }
            }
        }
        "identity" => {
            let a = expression(t, string(&r["lhs"]))?;
            let b = expression(t, string(&r["rhs"]))?;
            for (x, y) in a.iter().zip(b.iter()) {
                if let (Some(x), Some(y)) = (numeric(x), numeric(y)) {
                    total += 1;
                    let diff = (x - y).abs();
                    bad += usize::from(
                        diff > r["tol_abs"].as_f64().unwrap_or(0.)
                            && diff / y.abs().max(1e-9) > r["tol_rel"].as_f64().unwrap_or(0.),
                    );
                }
            }
        }
        "consistency" => {
            let det = t.index(string(&r["determinant"]))?;
            for i in indices(t, &r["dependent"])? {
                let mut seen = HashMap::<_, HashSet<_>>::new();
                for row in &t.rows {
                    if !row[det].is_empty() {
                        seen.entry(&row[det]).or_default().insert(&row[i]);
                    }
                }
                total = seen.len();
                bad += seen.values().filter(|set| set.len() > 1).count();
            }
        }
        "referential" => {
            let (name, key) = string(&r["references"])
                .split_once('.')
                .ok_or("Expected table.column")?;
            let target = tables
                .iter()
                .find(|s| s.name == name)
                .ok_or("Missing reference table")?;
            let labels = |tab: &Table, i: usize| {
                tab.rows
                    .iter()
                    .filter(|row| !row[i].is_empty())
                    .map(|row| {
                        if r["casefold"] == true {
                            row[i].to_lowercase()
                        } else {
                            row[i].clone()
                        }
                    })
                    .collect::<HashSet<_>>()
            };
            let left = labels(t, t.index(string(&r["column"]))?);
            let right = labels(target, target.index(key)?);
            total = left.len();
            bad = left.difference(&right).count()
        }
        "unique" | "not_null" | "range" | "allowed_values" | "regex" => {
            let cols = indices(t, r.get("columns").unwrap_or(&r["column"]))?;
            let mut seen = HashSet::new();
            let allowed = array(&r["values"])?
                .iter()
                .map(scalar)
                .collect::<HashSet<_>>();
            let pattern = Regex::new(&format!("^(?:{})$", string(&r["pattern"])))?;
            for row in &t.rows {
                if kind == "unique" {
                    total += 1;
                    bad += usize::from(
                        !seen.insert(cols.iter().map(|i| &row[*i]).collect::<Vec<_>>()),
                    );
                    continue;
                }
                for i in &cols {
                    let s = &row[*i];
                    if kind != "not_null" && s.is_empty() {
                        continue;
                    }
                    total += 1;
                    bad += usize::from(match kind {
                        "not_null" => s.is_empty(),
                        "regex" => !pattern.is_match(s),
                        "allowed_values" => !allowed.contains(s),
                        _ => table::number(s).is_none_or(|x| {
                            r["min"].as_f64().is_some_and(|n| x < n)
                                || r["max"].as_f64().is_some_and(|n| x > n)
                        }),
                    });
                }
            }
        }
        _ => return Err(format!("Unknown rule type {kind}").into()),
    }
    Ok((total, bad))
}
