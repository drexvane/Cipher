use super::*;
use std::collections::BTreeMap;
use workspace::Workspace;

const HELP: &str =
    "cipher-cli <profile|schema|risks|audit|synthetic|clean|validate|dict|pipeline|versions|ask|studio>
  --raw DIR         Directory of input CSV, TSV, XLSX or Parquet files
  --config FILE     YAML cleaning rules
  --rules FILE      YAML validation rules
  --versions DIR    Local CLI workspace containing snapshots
  --out DIR         Write the JSON report to DIR
  --clean DIR       Destination for cleaned CSV files
  --stop-after STEP Stop a pipeline after clean, validate, snapshot, dictionary or monitor
  --force           Allow a failed validation to produce a flagged snapshot
  --deduplicate     Remove duplicate rows during cleaning
  --table NAME      Choose the active table
  --snapshot ID     Open a specific snapshot before asking a question
  --diff OLD NEW    Compare two saved snapshots
  --repl            Read follow-up questions from standard input
  --rows N --outdir DIR  Generate a sample CSV";

fn shape(tables: &[Table]) -> V {
    let mut schema = BTreeMap::new();
    for t in tables {
        for name in &t.cols {
            schema.entry(name).or_insert_with(Vec::new).push(&t.name);
        }
    }
    json!(schema)
}
fn delta(before: &[Table], after: &[Table]) -> V {
    let names: std::collections::BTreeSet<_> =
        before.iter().chain(after).map(|t| &t.name).collect();
    let mut changes = vec![];
    for name in names {
        let a = before.iter().find(|t| t.name == *name);
        let b = after.iter().find(|t| t.name == *name);
        let old = a.map(|t| t.cols.as_slice()).unwrap_or_default();
        let new = b.map(|t| t.cols.as_slice()).unwrap_or_default();
        changes.push(json!({"table":name,"rows_before":a.map(|t|t.rows.len()),"rows_after":b.map(|t|t.rows.len()),
            "columns_added":new.iter().filter(|k|!old.contains(k)).collect::<Vec<_>>(),
            "columns_removed":old.iter().filter(|k|!new.contains(k)).collect::<Vec<_>>(),
            "changed":a.map(|t|&t.rows)!=b.map(|t|&t.rows)||old!=new}));
    }
    json!(changes)
}
fn synthetic(rows: usize, dir: &Path) -> Res<V> {
    if !(1..=250000).contains(&rows) {
        return Err("Choose 1 to 250000 rows".into());
    }
    fs::create_dir_all(dir)?;
    let path = dir.join("sample.csv");
    let file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&path)?;
    let mut out = csv::Writer::from_writer(file);
    out.write_record(["id", "region", "amount"])?;
    for i in 0..rows {
        out.write_record([
            i.to_string(),
            ["East", " West ", "South", "North"][i % 4].to_owned(),
            if i % 11 == 0 {
                String::new()
            } else {
                ((i * 37) % 500).to_string()
            },
        ])?;
    }
    out.flush()?;
    Ok(json!({"file":path,"rows":rows}))
}
pub fn run() -> Res<()> {
    let mut args = env::args().skip(1);
    let cmd = args.next().unwrap_or_default();
    if matches!(cmd.as_str(), "" | "-h" | "--help") {
        println!("{HELP}");
        return Ok(());
    }
    let mut opts = BTreeMap::new();
    let mut words = vec![];
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--raw" | "--versions" | "--clean" | "--out" | "--reports" | "--docs"
            | "--snapshot" | "--table" | "--outdir" | "--rows" | "--stop-after" | "--notes"
            | "--model" | "--rules" | "--config" => {
                opts.insert(arg, args.next().ok_or("Missing option value")?);
            }
            "--diff" => {
                opts.insert(arg, args.next().ok_or("Supply two snapshot IDs")?);
                opts.insert("new".into(), args.next().ok_or("Supply two snapshot IDs")?);
            }
            "--force" | "--deduplicate" | "--repl" | "--stub" => {
                opts.insert(arg, String::new());
            }
            flag if flag.starts_with('-') => {
                return Err(format!("Unsupported option {flag}").into())
            }
            _ => words.push(arg),
        }
    }
    let dir = |key: &str, default: &str| {
        opts.get(key)
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(default))
    };
    if cmd == "synthetic" {
        let rows = opts
            .get("--rows")
            .map(|s| s.parse())
            .transpose()?
            .unwrap_or(500);
        println!("{}", synthetic(rows, &dir("--outdir", "data/_synthetic"))?);
        return Ok(());
    }
    let exe = env::current_exe()?;
    let assets = exe.parent().ok_or("Unable to locate app")?;
    let assets = if assets.join("data/sample_datasets").is_dir() {
        assets
    } else {
        Path::new(env!("CARGO_MANIFEST_DIR"))
    };
    let versions = dir("--versions", "data/versions");
    let root = versions.join("cipher-cli");
    fs::create_dir_all(&root)?;
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(root.join("cli.lock"))?;
    lock.try_lock()
        .map_err(|_| "Another command is using this workspace")?;
    let mut ws = Workspace::open(root, assets.to_owned())?;
    if opts.contains_key("--raw") || !matches!(cmd.as_str(), "ask" | "versions" | "studio") {
        let raw = dir("--raw", "data/raw").canonicalize()?;
        let mut paths = vec![];
        for item in raw.read_dir()? {
            let entry = item?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| "Invalid filename")?;
            if entry.file_type()?.is_file() && workspace::dataset(&name) {
                paths.push(format!("folder/{}", workspace::leaf(&name)?));
            }
        }
        paths.sort();
        ws.folder = Some(raw);
        let paths: Vec<_> = paths.into_iter().map(V::String).collect();
        ws.load_tables(&paths)?;
        ws.state["sources"] = json!(paths);
        ws.state["snapshot"] = V::Null;
    } else if let Some(key) = opts.get("--snapshot") {
        ws.open_snapshot(key)?
    } else if cmd == "ask" && ws.state["snapshot"].is_null() {
        return Err("Create a pipeline snapshot or specify --raw".into());
    }
    if let Some(name) = opts.get("--table") {
        ws.active = ws
            .tables
            .iter()
            .position(|t| &t.name == name)
            .ok_or("Unknown table")?;
    }
    let mut pipeline_options = json!({});
    for (key, field) in [
        ("--config", "cleaning_yaml"),
        ("--rules", "validation_yaml"),
    ] {
        if let Some(path) = opts.get(key) {
            if fs::metadata(path)?.len() > 1_048_576 {
                return Err("Rule file exceeds 1 MiB".into());
            }
            pipeline_options[field] = json!(fs::read_to_string(path)?);
        }
    }
    let mut failed = false;
    let result = match cmd.as_str() {
        "studio" => {
            let question = words.join(" ");
            if question.is_empty() {
                return Err("Supply Studio instructions".into());
            }
            let mut request = json!({"view":"data","use_active":true,"question":question});
            if let Some(model) = opts.get("--model") {
                request["provider"] = json!("Ollama");
                request["model"] = json!(model);
            }
            studio::run(&mut ws, &request)?
        }
        "versions" => {
            if let Some(old) = opts.get("--diff") {
                ws.open_snapshot(old)?;
                let before = std::mem::take(&mut ws.tables);
                ws.open_snapshot(&opts["new"])?;
                delta(&before, &ws.tables)
            } else {
                ws.state["runs"].clone()
            }
        }
        "ask" => {
            if opts.contains_key("--stub") {
                env::set_var("DTP_AGENT_PROVIDER", "keyword");
            }
            if let Some(model) = opts.get("--model") {
                env::set_var("DTP_AGENT_MODEL", model);
            }
            let chat = id();
            let mut ask = |q: &str| ws.ask(&json!({"question":q,"conversation_id":chat}), true);
            if opts.contains_key("--repl") {
                if !words.is_empty() {
                    println!("{}", ask(&words.join(" "))?);
                }
                for line in std::io::stdin().lines() {
                    let line = line?;
                    if line.trim().is_empty() {
                        break;
                    }
                    match ask(&line) {
                        Ok(v) => println!("{v}"),
                        Err(e) => eprintln!("{e}"),
                    }
                }
                return Ok(());
            }
            if words.is_empty() {
                return Err("Supply a question".into());
            }
            ask(&words.join(" "))?
        }
        "schema" => shape(&ws.tables),
        "dict" | "profile" => json!(ws.tables.iter().map(Table::profile).collect::<Vec<_>>()),
        "risks" | "audit" | "validate" => {
            pipeline_options["stop_after"] = json!("validate");
            let run = ws.pipeline(&pipeline_options)?;
            let risks: Vec<_> = run["validation"]["results"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|v| v["status"] != "pass")
                .collect();
            match cmd.as_str() {
                "risks" => json!(risks),
                "audit" => {
                    json!({"profile":ws.tables.iter().map(Table::profile).collect::<Vec<_>>(),"schema":shape(&ws.tables),"risks":risks})
                }
                _ => {
                    failed = run["ok"] == false;
                    run["validation"].clone()
                }
            }
        }
        "clean" | "pipeline" => {
            let mut opt = pipeline_options;
            opt["stop_after"] = json!(opts.get("--stop-after"));
            opt["force"] = json!(opts.contains_key("--force"));
            opt["deduplicate"] = json!(opts.contains_key("--deduplicate"));
            if cmd == "clean" {
                opt["stop_after"] = json!("clean");
                opt["write_clean"] = json!(true);
            }
            let mut run = ws.pipeline(&opt)?;
            if cmd == "clean" {
                let target = dir("--clean", "data/clean");
                for t in &ws.tables {
                    atomic(
                        &target.join(format!("{}.csv", workspace::leaf(&t.name)?)),
                        &t.csv()?,
                    )?;
                }
            } else {
                failed = run["ok"] == false;
                if run["version_id"].is_string() {
                    run["notes"] = json!(opts.get("--notes"));
                    ws.state["runs"][0] = run.clone();
                    ws.save()?;
                }
            }
            run
        }
        _ => return Err(format!("Unknown command {cmd}. Use --help.").into()),
    };
    let bytes = serde_json::to_vec_pretty(&result)?;
    if let Some(out) = opts
        .get("--out")
        .or(opts.get("--reports"))
        .or(opts.get("--docs"))
    {
        atomic(&Path::new(out).join(format!("{cmd}.json")), &bytes)?;
    }
    println!("{}", String::from_utf8(bytes)?);
    if failed {
        return Err("Validation failed".into());
    }
    Ok(())
}
