use super::*;
use rusqlite::{types::ValueRef, Connection, OpenFlags};
use workspace::Workspace;
fn active(v: &V) -> bool {
    v["use_active"] == true || v["use_active"] == "true"
}
fn source(w: &Workspace, v: &V) -> Res<Table> {
    if active(v) {
        return Ok(w.table().clone());
    }
    let name = if v["view"] == "pipelines" {
        "dirty_dataset.csv"
    } else {
        "bike_sales_data.csv"
    };
    Table::read(
        name,
        &fs::read(w.assets.join("studio/data").join(name))?,
        &V::Null,
    )
}
fn ident(s: &str) -> String {
    format!("\"{}\"", s.replace('"', "\"\""))
}
fn database(w: &Workspace, v: &V) -> Res<Connection> {
    if active(v) {
        let mut tables = vec![("active_table", w.table())];
        for table in &w.tables {
            if !table.name.eq_ignore_ascii_case("active_table") {
                tables.push((&table.name, table));
            }
        }
        return memory_database(&tables);
    }
    let db = Connection::open_with_flags(
        w.assets.join("studio/data/northwind.db"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    guard_sql(&db)?;
    Ok(db)
}

fn memory_database(tables: &[(&str, &Table)]) -> Res<Connection> {
    let mut db = Connection::open_in_memory()?;
    let tx = db.transaction()?;
    for (name, t) in tables {
        let name = ident(name);
        let defs = t
            .cols
            .iter()
            .enumerate()
            .map(|(i, c)| {
                format!(
                    "{} {}",
                    ident(c),
                    if t.numeric(i) { "REAL" } else { "TEXT" }
                )
            })
            .collect::<Vec<_>>()
            .join(",");
        tx.execute(&format!("CREATE TABLE {name}({defs})"), [])?;
        {
            let mut insert = tx.prepare(&format!(
                "INSERT INTO {name} VALUES({})",
                vec!["?"; t.cols.len()].join(",")
            ))?;
            for row in &t.rows {
                insert.execute(rusqlite::params_from_iter(
                    row.iter().map(|s| (!s.is_empty()).then_some(s)),
                ))?;
            }
        }
    }
    tx.commit()?;
    guard_sql(&db)?;
    Ok(db)
}

fn guard_sql(db: &Connection) -> Res<()> {
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")?;
    let start = std::time::Instant::now();
    db.progress_handler(5000, Some(move || start.elapsed().as_secs() > 5));
    Ok(())
}

pub fn sql_transform(w: &Workspace, table: &Table, step: &V) -> Res<Table> {
    let mut sources = vec![("active_table", table)];
    if let Some(tables) = step["tables"].as_array() {
        for name in tables {
            let input = w.table_named(name)?;
            if input.name.eq_ignore_ascii_case("active_table")
                || sources
                    .iter()
                    .any(|(used, _)| used.eq_ignore_ascii_case(&input.name))
            {
                return Err("Use distinct SQL source tables".into());
            }
            sources.push((&input.name, input));
        }
    }
    let query = string(&step["query"]);
    if query.len() > 16384 {
        return Err("SQL transform exceeds 16 KiB".into());
    }
    let result = self::query(&memory_database(&sources)?, query)?;
    let columns = result["columns"].as_array().ok_or("Missing SQL columns")?;
    let mut seen = std::collections::HashSet::new();
    for label in columns {
        if !seen.insert(string(label).to_lowercase()) {
            return Err("Assign unique SQL result column names".into());
        }
    }
    let mut writer = csv::Writer::from_writer(Vec::new());
    writer.write_record(columns.iter().map(string))?;
    for row in result["data"].as_array().ok_or("Missing SQL result rows")? {
        let cells = row.as_array().ok_or("Invalid SQL result row")?;
        writer.write_record(cells.iter().map(|v| match v {
            V::Null => String::new(),
            V::String(s) => s.clone(),
            v => v.to_string(),
        }))?;
    }
    let bytes = writer.into_inner()?;
    Table::read(&format!("{}.csv", table.name), &bytes, &V::Null)
}
fn schema(db: &Connection) -> Res<Vec<(String, String)>> {
    let mut stmt=db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")?;
    let data = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(data)
}
fn query(db: &Connection, sql: &str) -> Res<V> {
    let first = sql
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(first.as_str(), "select" | "with") {
        return Err("Only read-only SELECT queries are supported".into());
    }
    let mut stmt = db.prepare(sql)?;
    if !stmt.readonly() {
        return Err("Studio cannot write to the source database".into());
    }
    let columns: Vec<String> = stmt.column_names().into_iter().map(String::from).collect();
    let mut cursor = stmt.query([])?;
    let mut data = vec![];
    while let Some(row) = cursor.next()? {
        if data.len() >= 10000 {
            return Err("Use a LIMIT of 10,000 rows or fewer".into());
        }
        let mut values = vec![];
        for i in 0..columns.len() {
            values.push(match row.get_ref(i)? {
                ValueRef::Null => V::Null,
                ValueRef::Integer(n) => json!(n),
                ValueRef::Real(n) => json!(n),
                ValueRef::Text(s) => json!(String::from_utf8_lossy(s)),
                ValueRef::Blob(b) => json!(format!("{} bytes", b.len())),
            });
        }
        data.push(values);
    }
    Ok(json!({"data":data,"columns":columns}))
}
pub fn input(w: &Workspace, v: &V) -> Res<V> {
    if v["view"] == "sql" {
        let db = database(w, v)?;
        let schema = schema(&db)?;
        let tables = schema.iter().map(|s| &s.0).collect::<Vec<_>>();
        let primary = tables
            .iter()
            .find(|t| t.eq_ignore_ascii_case("customers"))
            .or_else(|| tables.first())
            .ok_or("No table")?;
        let preview = query(&db, &format!("SELECT * FROM {} LIMIT 10", ident(primary)))?;
        let n: i64 = db.query_row(
            &format!("SELECT count(*) FROM {}", ident(primary)),
            [],
            |r| r.get(0),
        )?;
        return Ok(
            json!({"name":primary,"columns":preview["columns"],"preview":preview,"tables":tables,"rows":n}),
        );
    }
    let t = source(w, v)?;
    Ok(
        json!({"name":t.name,"rows":t.rows.len(),"columns":t.cols,"fields":t.profile()["columns"],"missing":t.rows.iter().flatten().filter(|s|s.is_empty()).count(),"tables":[t.name],"preview":{"columns":t.cols,"data":t.rows.iter().take(10).collect::<Vec<_>>()}}),
    )
}
pub fn run(w: &mut Workspace, b: &V) -> Res<V> {
    jobs::progress("Loading Studio input")?;
    let text = string(&b["question"]).trim();
    let question = text.to_lowercase();
    let quota = w.quota();
    let used = quota["used"].as_u64().unwrap_or(0);
    if used >= quota["limit"].as_u64().unwrap_or(100000) {
        return Err("Daily token quota reached".into());
    }
    if b["view"] == "sql" {
        let db = database(w, b)?;
        let tables = schema(&db)?;
        let first = &tables.first().ok_or("No table")?.0;
        let sql = if question.starts_with("select ") || question.starts_with("with ") {
            text.to_string()
        } else if question.starts_with("count the rows in the first table") {
            format!("SELECT COUNT(*) AS row_count FROM {}", ident(first))
        } else if question.starts_with("return five rows") {
            let table = tables
                .iter()
                .find(|(name, _)| text.contains(&ident(name)))
                .map(|t| &t.0)
                .unwrap_or(first);
            format!("SELECT * FROM {} LIMIT 5", ident(table))
        } else {
            let (p,_,cost)=analysis::infer(b,"Return JSON with a sql field containing one read-only SQLite SELECT query. Use only the specified tables.".into(),json!({"question":text,"tables":tables}))?;
            w.state["quota"]["used"] = json!(used + cost);
            string(&p["sql"]).to_owned()
        };
        jobs::progress("Running read-only SQL")?;
        let mut result = query(&db, &sql)?;
        let values = result["data"].as_array_mut().unwrap();
        let total = values.len();
        values.truncate(200);
        let chart = if b["charts"] == true && values.first().is_some_and(|row| row[1].is_number()) {
            json!({"data":[{"type":"bar","x":values.iter().map(|r|&r[0]).collect::<Vec<_>>(),"y":values.iter().map(|r|&r[1]).collect::<Vec<_>>()}]})
        } else {
            V::Null
        };
        return Ok(
            json!({"total":total,"table":result,"code":sql,"chart":chart,"steps":["Read database schema","Execute read-only query"]}),
        );
    }
    let mut t = source(w, b)?;
    if b["automl"].is_object() {
        return ml::automl(w, &t, &b["automl"]);
    }
    if let Some(target) = text
        .strip_prefix("H2O AutoML ")
        .or_else(|| text.strip_prefix("automl "))
    {
        return ml::automl(w, &t, &json!({"target":target.trim()}));
    }
    if question == "mlflow runs" {
        return ml::runs(w);
    }
    if b["registry"].is_object() {
        return registry::execute(w, &t, &b["registry"]);
    }
    if let Some(operation) = registry::command(text)? {
        return registry::execute(w, &t, &operation);
    }
    if let Some(tail) = question.strip_prefix("predict using mlflow") {
        let run = if let Some(explicit) = tail.trim_start().strip_prefix("run ") {
            explicit
                .split_whitespace()
                .next()
                .ok_or("Specify an MLflow run ID")?
                .to_owned()
        } else {
            let runs = ml::runs(w)?;
            runs["table"]["data"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|row| string(&row[0]))
                .find(|run| registry::has_artifact(w, run))
                .ok_or("No MLflow runs have a saved scoring artifact")?
                .to_owned()
        };
        return registry::execute(
            w,
            &t,
            &json!({"action":"predict","uri":format!("runs:/{run}/model")}),
        );
    }
    if let Some(model) = text.strip_prefix("h2o predict ") {
        return ml::predict(&t, model.trim());
    }
    if let Some(actions) = workflow::local_actions(&question) {
        return workflow::run(w, t, &actions);
    }
    if b["actions"].is_array() {
        return workflow::run(w, t, &b["actions"]);
    }
    if [
        "train ",
        "regression",
        "correlation",
        "scatter",
        "feature",
        "fill missing",
        "wrangle",
        "drop column",
        "sort by ",
        "transform ",
        "filter ",
        "join ",
        "concat",
        "standardize",
        "one-hot",
        "impute",
        "rename ",
    ]
    .iter()
    .any(|s| question.contains(s))
        || question.starts_with("workflow ")
    {
        let system="Plan only the requested steps in order. Return JSON with up to 8 actions. Available transformations are clean, fill(column,value), filter(column,value), drop(column), sort(column,descending), rename(column,name), square(column,name), multiply(column,other,name), one_hot(column,name), standardize(column,name), impute(column,strategy), join(table,left_key,right_key,kind) and concat(table). Use inner or left joins. Impute with mean or median. Available final steps are scatter(x,y), correlation(x,y), regression(x,y), aggregate(plan) and profile. Only use supplied datasets and real column names. An aggregate plan uses metrics, by and where from the catalog.";
        let mut prompt = json!({"question":text,"catalog":analysis::catalog(&t),"columns":t.cols,
            "datasets":w.tables.iter().map(|table| json!({"name":table.name,"columns":table.cols})).collect::<Vec<_>>()});
        let ops = [
            ("clean", json!({})),
            (
                "fill",
                json!({"column":{"type":"string"},"value":{"type":["string","number","boolean"]}}),
            ),
            (
                "filter",
                json!({"column":{"type":"string"},"value":{"type":["string","number","boolean"]}}),
            ),
            (
                "square",
                json!({"column":{"type":"string"},"name":{"type":"string"}}),
            ),
            ("drop", json!({"column":{"type":"string"}})),
            (
                "sort",
                json!({"column":{"type":"string"},"descending":{"type":"boolean"}}),
            ),
            (
                "rename",
                json!({"column":{"type":"string"},"name":{"type":"string"}}),
            ),
            (
                "multiply",
                json!({"column":{"type":"string"},"other":{"type":"string"},"name":{"type":"string"}}),
            ),
            (
                "one_hot",
                json!({"column":{"type":"string"},"name":{"type":"string"}}),
            ),
            (
                "standardize",
                json!({"column":{"type":"string"},"name":{"type":"string"}}),
            ),
            (
                "impute",
                json!({"column":{"type":"string"},"strategy":{"enum":["mean","median"]}}),
            ),
            (
                "join",
                json!({"table":{"type":"string"},"left_key":{"type":"string"},"right_key":{"type":"string"},"kind":{"enum":["inner","left"]}}),
            ),
            ("concat", json!({"table":{"type":"string"}})),
            (
                "scatter",
                json!({"x":{"type":"string"},"y":{"type":"string"}}),
            ),
            (
                "correlation",
                json!({"x":{"type":"string"},"y":{"type":"string"}}),
            ),
            (
                "regression",
                json!({"x":{"type":"string"},"y":{"type":"string"}}),
            ),
            ("aggregate", json!({"plan":{"type":"object"}})),
            ("profile", json!({})),
        ];
        let items = ops.into_iter().map(|(op, mut fields)| {
            fields["op"] = json!({"const":op});
            let required = fields.as_object().unwrap().keys()
                .filter(|key| key.as_str() != "descending").collect::<Vec<_>>();
            json!({"type":"object","required":required,"properties":fields,"additionalProperties":false})
        }).collect::<Vec<_>>();
        let scatter_requested = question.contains("scatter");
        let explicit_scatter =
            regex::Regex::new(r"^make a scatter chart with (.+?) as x and (.+?) as y[.!]?$")?;
        let explicit_sort = scatter_requested.then(|| {
            let request = question.strip_prefix("workflow ").unwrap_or(&question);
            t.cols.iter().find_map(|column| {
                let prefix = format!("sort by {} in ", column.to_lowercase());
                let tail = request.strip_prefix(&prefix)?;
                ["ascending", "descending"].into_iter().find_map(|direction| {
                    let rest = tail.strip_prefix(&format!("{direction} order, then "))?;
                    let axes = explicit_scatter.captures(rest)?;
                    let x = t.index(&axes[1]).ok()?;
                    let y = t.index(&axes[2]).ok()?;
                    Some((json!({"op":"sort","column":column,"descending":direction == "descending"}),&t.cols[x],&t.cols[y]))
                })
            })
        }).flatten();
        let mut format = json!({
            "type":"object","required":["actions"],"additionalProperties":false,
            "properties":{"actions":{"type":"array","minItems":1,"maxItems":8,"items":{"anyOf":items}}}
        });
        if scatter_requested {
            format["required"] = json!(["actions", "scatter"]);
            format["properties"]["actions"]["minItems"] = json!(0);
            format["properties"]["actions"]["maxItems"] =
                json!(if explicit_sort.is_some() { 0 } else { 7 });
            let transforms = items
                .iter()
                .filter(|item| {
                    !matches!(
                        string(&item["properties"]["op"]["const"]),
                        "scatter" | "correlation" | "regression" | "aggregate" | "profile"
                    )
                })
                .collect::<Vec<_>>();
            format["properties"]["actions"]["items"]["anyOf"] = json!(transforms);
            format["properties"]["scatter"] = json!({
                "type":"object","required":["x","y"],"additionalProperties":false,
                "properties":{"x":{"type":"string"},"y":{"type":"string"}}
            });
            if let Some((_, x, y)) = &explicit_sort {
                format["properties"]["scatter"]["properties"] = json!({
                    "x":{"type":"string","const":x},"y":{"type":"string","const":y}
                });
            }
        }
        let system = if scatter_requested {
            let preprocessing = if explicit_sort.is_some() {
                "Cipher handles the explicit sort. Leave actions empty."
            } else {
                "Put only the requested preprocessing steps in actions."
            };
            format!("{system} {preprocessing} Set the separate scatter object with the x and y columns. Do not put a chart in actions.")
        } else {
            system.to_string()
        };
        let limit = quota["limit"].as_u64().unwrap_or(100000);
        let mut used = used;
        for attempt in 0..2 {
            if used >= limit {
                return Err("Daily token quota reached".into());
            }
            let (plan, model, cost) =
                analysis::infer_with_format(b, system.clone(), prompt.clone(), format.clone())?;
            used = used.saturating_add(cost);
            w.state["quota"]["used"] = json!(used);
            let execute = (|| {
                let mut actions = plan["actions"].clone();
                if scatter_requested {
                    let scatter = plan["scatter"]
                        .as_object()
                        .ok_or("Specify both scatter axes")?;
                    for axis in ["x", "y"] {
                        if scatter
                            .get(axis)
                            .and_then(V::as_str)
                            .is_none_or(str::is_empty)
                        {
                            return Err(
                                format!("Specify a column for the scatter {axis} axis").into()
                            );
                        }
                    }
                    let actions = actions.as_array_mut().ok_or("Provide workflow actions")?;
                    if let Some((sort, x, y)) = &explicit_sort {
                        if scatter["x"].as_str() != Some(x) || scatter["y"].as_str() != Some(y) {
                            return Err(format!("Use {x} for x and {y} for y as specified").into());
                        }
                        actions.clear();
                        actions.push(sort.clone());
                    }
                    actions.push(json!({"op":"scatter","x":scatter["x"],"y":scatter["y"]}));
                }
                workflow::run(w, t.clone(), &actions)
            })();
            match execute {
                Ok(mut result) => {
                    result["planner"] = json!({"model":model,"attempts":attempt + 1});
                    return Ok(result);
                }
                Err(err) if attempt == 0 => {
                    jobs::progress("Revising the Studio workflow")?;
                    prompt["previous_actions"] = plan["actions"].clone();
                    prompt["validation_error"] = json!(err.to_string());
                }
                Err(err) => return Err(err),
            }
        }
        unreachable!();
    }
    let mut steps = vec![];
    let original = t.rows.len();
    if b["view"] == "pipelines" && question.contains("clean") {
        let mut seen = std::collections::HashSet::new();
        for row in &mut t.rows {
            for s in row {
                *s = s.trim().to_owned();
            }
        }
        t.rows
            .retain(|r| r.iter().any(|s| !s.is_empty()) && seen.insert(r.clone()));
        steps.push("Trim whitespace and remove empty and duplicate rows");
    }
    if [
        "describe",
        "missing",
        "profile",
        "summarize the numeric",
        "descriptive statistics",
    ]
    .iter()
    .any(|s| question.contains(s))
    {
        steps.push("Compute column statistics");
        jobs::progress("Profiling columns")?;
        let fields = t.profile();
        let cols = ["name", "type", "missing", "distinct", "min", "mean", "max"];
        let data: Vec<_> = fields["columns"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| cols.iter().map(|k| &f[*k]).collect::<Vec<_>>())
            .collect();
        let chart = if question.contains("visualize") || b["view"] == "explore" {
            json!({"data":[{"type":"bar","x":t.cols,"y":data.iter().map(|r|r[2]).collect::<Vec<_>>() }],"layout":{"title":{"text":"Missing values"}}})
        } else {
            V::Null
        };
        return Ok(
            json!({"steps":steps,"text":format!("{} of {original} rows inspected",t.rows.len()),"total":data.len(),"chart":chart,"table":{"columns":cols,"data":data}}),
        );
    }
    let mut payload = b.clone();
    if question.starts_with("count the rows") {
        payload["question"] = json!("count rows")
    }
    let (plan, _, cost) = analysis::plan(&t, &payload, &V::Null)?;
    w.state["quota"]["used"] = json!(used + cost);
    let r = analysis::execute(&t, &plan)?;
    let data: Vec<_> = r["records"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            r["columns"]
                .as_array()
                .unwrap()
                .iter()
                .map(|c| &row[string(c)])
                .collect::<Vec<_>>()
        })
        .collect();
    Ok(
        json!({"text":r["summary"],"chart":r["figure"],"total":data.len(),"table":{"columns":r["columns"],"data":data}}),
    )
}
