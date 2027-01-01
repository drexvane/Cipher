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
pub(super) fn chart_source(request: &V, status: &V) -> V {
    if active(request) {
        return status["dataset_name"].clone();
    }
    json!(match string(&request["view"]) {
        "sql" => "northwind.db",
        "pipelines" => "dirty_dataset.csv",
        _ => "bike_sales_data.csv",
    })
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
fn studio_schema(db: &Connection, tables: &[&String]) -> Res<Vec<V>> {
    let mut stmt =
        db.prepare("SELECT name, type FROM pragma_table_xinfo(?1) WHERE hidden != 1 ORDER BY cid")?;
    let mut schema = Vec::with_capacity(tables.len());
    for name in tables {
        let columns = stmt
            .query_map([name.as_str()], |row| {
                Ok(json!({"name":row.get::<_, String>(0)?,"type":row.get::<_, String>(1)?}))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        schema.push(json!({"name":name,"columns":columns}));
    }
    Ok(schema)
}

fn dataset_name(w: &Workspace, v: &V) -> V {
    if !active(v) {
        return chart_source(v, &V::Null);
    }
    json!(w.state["sources"][w.active]
        .as_str()
        .and_then(|source| Path::new(source).file_name())
        .map(|name| name.to_string_lossy()))
}

const PROFILE_MAX_COLUMNS: usize = 256;
const PROFILE_TOP_VALUES: usize = 20;

fn percentage(count: usize, total: usize) -> f64 {
    100. * count as f64 / total.max(1) as f64
}

fn profile_label(value: &str) -> String {
    let retained: String = value.chars().take(160).collect();
    if retained.len() < value.len() {
        format!("{retained}…")
    } else {
        retained
    }
}

fn histogram_number(value: f64) -> String {
    let magnitude = value.abs();
    if magnitude >= 1_000_000. || (magnitude > 0. && magnitude < 0.0001) {
        format!("{value:.4e}")
    } else {
        format!("{value:.4}")
            .trim_end_matches('0')
            .trim_end_matches('.')
            .to_owned()
    }
}

fn profile_histogram(
    counts: &std::collections::HashMap<&str, usize>,
    low: f64,
    high: f64,
) -> (Vec<String>, Vec<usize>) {
    const BIN_COUNT: usize = 10;
    let mut edges = vec![low];
    for bin in 1..BIN_COUNT {
        let weight = bin as f64 / BIN_COUNT as f64;
        let next = low * (1. - weight) + high * weight;
        if next > *edges.last().unwrap_or(&low) && next < high {
            edges.push(next);
        }
    }
    edges.push(high);
    let mut frequencies = vec![0; edges.len() - 1];
    for (value, count) in counts {
        if let Some(n) = table::number(value) {
            let edge = edges.partition_point(|value| *value <= n);
            let bin = edge.saturating_sub(1).min(frequencies.len() - 1);
            frequencies[bin] += count;
        }
    }
    let labels = edges
        .windows(2)
        .enumerate()
        .map(|(i, range)| {
            let end = if i + 2 == edges.len() { "]" } else { ")" };
            let low = histogram_number(range[0]);
            let high = histogram_number(range[1]);
            if low == high {
                format!("[{}, {}{end}", range[0], range[1])
            } else {
                format!("[{low}, {high}{end}")
            }
        })
        .collect();
    (labels, frequencies)
}

fn profile_column(t: &Table, column: usize, distribution: bool) -> Res<V> {
    let name = &t.cols[column];
    let declared = string(&t.types[name]);
    let mut numeric = !matches!(declared, "text" | "date");
    let mut integer = true;
    let mut low = f64::INFINITY;
    let mut high = f64::NEG_INFINITY;
    let mut mean = 0.;
    let mut present = 0;
    let mut counts = std::collections::HashMap::new();
    for (row, record) in t.rows.iter().enumerate() {
        if row % 16_384 == 0 {
            jobs::progress("Profiling selected columns")?;
        }
        let value = record[column].as_str();
        if value.is_empty() {
            continue;
        }
        *counts.entry(value).or_insert(0) += 1;
        present += 1;
        if numeric {
            if let Some(n) = table::number(value) {
                low = low.min(n);
                high = high.max(n);
                let weight = 1. / present as f64;
                mean = mean * (1. - weight) + n * weight;
                integer &= n.fract() == 0.;
            } else {
                numeric = false;
            }
        }
    }
    numeric &= present > 0;
    let kind = match (declared, numeric, integer) {
        ("date", _, _) => "date",
        (_, true, true) => "integer",
        (_, true, false) => "number",
        _ => "text",
    };
    let missing = t.rows.len() - present;
    let mut common = counts
        .iter()
        .map(|(value, count)| (*value, *count))
        .collect::<Vec<_>>();
    let order = |a: &(&str, usize), b: &(&str, usize)| b.1.cmp(&a.1).then(a.0.cmp(b.0));
    if common.len() > PROFILE_TOP_VALUES {
        common.select_nth_unstable_by(PROFILE_TOP_VALUES, order);
        common.truncate(PROFILE_TOP_VALUES);
    }
    common.sort_unstable_by(order);
    let values = common.iter().map(|(value, count)| {
        json!({"value":profile_label(value),"count":count,"frequency":percentage(*count, present)})
    }).collect::<Vec<_>>();
    let chart = if distribution && present > 0 {
        let (labels, frequencies) = if numeric && counts.len() > 10 && low < high {
            profile_histogram(&counts, low, high)
        } else {
            common
                .iter()
                .take(12)
                .map(|(label, count)| (profile_label(label), *count))
                .unzip()
        };
        json!({"data":[{"type":"bar","x":labels,"y":frequencies}],
            "layout":{"title":{"text":format!("{name} distribution")},"xaxis":{"type":"category","title":{"text":name}},"yaxis":{"title":{"text":"Records"}}}})
    } else {
        V::Null
    };
    Ok(
        json!({"name":name,"type":kind,"missing":missing,"missing_pct":percentage(missing,t.rows.len()),
        "non_missing":present,"distinct":counts.len(),"min":numeric.then_some(low),
        "max":numeric.then_some(high),"mean":numeric.then_some(mean),"values":values,"chart":chart}),
    )
}

fn profile_selection(w: &Workspace, request: &V) -> Res<V> {
    let t = source(w, request)?;
    let spec = &request["profile"];
    let columns = spec
        .get("columns")
        .map(|columns| columns.as_array().ok_or("Profile columns must be a list"))
        .transpose()?;
    let indices = if let Some(columns) = columns.filter(|columns| !columns.is_empty()) {
        let mut added = std::collections::HashSet::new();
        let mut indices = Vec::with_capacity(columns.len().min(PROFILE_MAX_COLUMNS));
        for column in columns {
            let index = t.index(column.as_str().ok_or("Profile columns must be names")?)?;
            if added.insert(index) {
                indices.push(index);
            }
            if indices.len() > PROFILE_MAX_COLUMNS {
                return Err("Select at most 256 columns to profile".into());
            }
        }
        indices
    } else {
        if t.cols.len() > PROFILE_MAX_COLUMNS {
            return Err("Select at most 256 columns to profile".into());
        }
        (0..t.cols.len()).collect()
    };
    let mut columns = Vec::with_capacity(indices.len());
    for index in indices {
        columns.push(profile_column(&t, index, spec["distributions"] == true)?);
    }
    let selected_missing = columns
        .iter()
        .filter_map(|column| column["missing"].as_u64())
        .sum::<u64>() as usize;
    let missing = if columns.len() == t.cols.len() {
        selected_missing
    } else {
        let mut missing = 0;
        for (index, row) in t.rows.iter().enumerate() {
            if index % 16_384 == 0 {
                jobs::progress("Checking dataset completeness")?;
            }
            missing += row.iter().filter(|value| value.is_empty()).count();
        }
        missing
    };
    let dataset = dataset_name(w, request);
    let headers = ["name", "type", "missing", "distinct", "min", "mean", "max"];
    let data = columns
        .iter()
        .map(|column| {
            headers
                .iter()
                .map(|name| &column[*name])
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    let chart = columns
        .iter()
        .find_map(|column| column["chart"].is_object().then_some(&column["chart"]));
    Ok(
        json!({"dataset_name":dataset, "text":format!("Profiled {} of {} columns across {} rows.",columns.len(),t.cols.len(),t.rows.len()),
        "steps":["Profile selected columns"],"total":columns.len(),"table":{"columns":headers,"data":data},"chart":chart,
        "profile":{"dataset":dataset,"rows":t.rows.len(),"column_count":t.cols.len(),"selected_count":columns.len(),
            "missing":missing,"missing_pct":percentage(missing,t.rows.len().saturating_mul(t.cols.len())),
            "selected_missing":selected_missing,"selected_missing_pct":percentage(selected_missing,t.rows.len().saturating_mul(columns.len())),
            "columns":columns}}),
    )
}

pub fn input(w: &Workspace, v: &V) -> Res<V> {
    if v["view"] == "sql" {
        let db = database(w, v)?;
        let schema = schema(&db)?;
        let tables = schema.iter().map(|s| &s.0).collect::<Vec<_>>();
        let primary = tables
            .iter()
            .find(|table| {
                table.eq_ignore_ascii_case(if active(v) {
                    "active_table"
                } else {
                    "customers"
                })
            })
            .or_else(|| tables.first())
            .ok_or("No table")?;
        let preview = query(&db, &format!("SELECT * FROM {} LIMIT 10", ident(primary)))?;
        let n: i64 = db.query_row(
            &format!("SELECT count(*) FROM {}", ident(primary)),
            [],
            |r| r.get(0),
        )?;
        return Ok(
            json!({"name":primary,"dataset_name":dataset_name(w,v),"columns":preview["columns"],"preview":preview,"tables":tables,"schema":studio_schema(&db,&tables)?,"rows":n}),
        );
    }
    let t = source(w, v)?;
    Ok(
        json!({"name":t.name,"dataset_name":dataset_name(w,v),"rows":t.rows.len(),"columns":t.cols,"fields":t.profile()["columns"],"missing":t.rows.iter().flatten().filter(|s|s.is_empty()).count(),"tables":[t.name],"preview":{"columns":t.cols,"data":t.rows.iter().take(10).collect::<Vec<_>>()}}),
    )
}
pub fn run(w: &mut Workspace, b: &V) -> Res<V> {
    jobs::progress("Loading Studio input")?;
    if b["view"] == "explore" && !b["profile"].is_null() {
        if !b["profile"].is_object() {
            return Err("Profile settings must be an object".into());
        }
        return profile_selection(w, b);
    }
    let text = string(&b["question"]).trim();
    let question = text.to_lowercase();
    let admission = w.admit_tokens()?;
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
            let (p,_,_)=analysis::infer(w, b,"Return JSON with a sql field containing one read-only SQLite SELECT query. Use only the specified tables.".into(),json!({"question":text,"tables":tables}),&admission)?;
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
        return ml::predict(w, &t, model.trim());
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
        for attempt in 0..2 {
            let (plan, model, _) =
                analysis::infer_with_format(w, b, system.clone(), prompt.clone(), format.clone(), &admission)?;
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
            json!({"steps":steps,"text":format!("{} of {original} rows inspected",t.rows.len()),"total":data.len(),"chart":chart,"aggregation":"Missing values by column","table":{"columns":cols,"data":data}}),
        );
    }
    let mut payload = b.clone();
    if question.starts_with("count the rows") {
        payload["question"] = json!("count rows")
    }
    let (plan, _, _) = analysis::plan(w, &t, &payload, &V::Null, &admission)?;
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
        json!({"text":r["summary"],"chart":r["figure"],"plan":r["plan"],"total":data.len(),"table":{"columns":r["columns"],"data":data}}),
    )
}
