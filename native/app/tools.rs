use super::*;
use http::Output;
use std::{
    collections::HashSet,
    io::{Cursor, Read},
    time::Instant,
};
use workspace::Workspace;
use zip::{write::SimpleFileOptions, ZipArchive, ZipWriter};

fn completed(v: V) -> V {
    json!({"status":"completed","id":id(),"result":v})
}
fn export(r: &V, fmt: &str) -> Res<Output> {
    let mut writer = csv::Writer::from_writer(vec![]);
    let cols = r["columns"].as_array().ok_or("No columns")?;
    writer.write_record(cols.iter().map(string))?;
    for row in r["records"].as_array().ok_or("No rows")? {
        writer.write_record(cols.iter().map(|k| {
            let v = &row[string(k)];
            if let Some(s) = v.as_str() {
                if s.starts_with(['=', '+', '-', '@', '\t', '\r']) {
                    format!("'{s}")
                } else {
                    s.into()
                }
            } else if v.is_null() {
                String::new()
            } else {
                v.to_string()
            }
        }))?;
    }
    let csv = writer.into_inner()?;
    let text = format!(
        "{}\n\n## Calculation details\n\n{}\n\n{}",
        string(&r["summary"]),
        string(&r["plan_summary"]),
        String::from_utf8_lossy(&csv)
    );
    match fmt {
        "csv" => Ok(Output("text/csv", csv)),
        "json" => Output::json(r.clone()),
        "markdown" => Ok(Output("text/markdown", text.into_bytes())),
        "html" => Ok(Output(
            "text/html",
            format!(
                "<meta charset=utf-8><pre>{}</pre>",
                text.replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;")
            )
            .into_bytes(),
        )),
        _ => Err("Unsupported format".into()),
    }
}
impl Workspace {
    fn answer_export(&self, turn: &V, fmt: &str) -> Res<Output> {
        let (ext, mime) = match fmt {
            "csv" => ("csv", "text/csv"),
            "markdown" => ("md", "text/markdown"),
            "html" => ("html", "text/html"),
            "json" => ("json", "application/json"),
            _ => return Err("Unsupported export".into()),
        };
        let name = format!("{}.{ext}", string(&turn["id"]));
        let file = self.root.join("answers").join(&name);
        if workspace::answer_name(&name) && file.is_file() && !file.is_symlink() {
            return Ok(Output(mime, fs::read(file)?));
        }
        export(&turn["result"], fmt)
    }
    fn bundle(&self, backup: bool) -> Res<Output> {
        let mut writer = ZipWriter::new(Cursor::new(vec![]));
        let options = SimpleFileOptions::default();
        if backup {
            writer.start_file("session.json", options)?;
            writer.write_all(&serde_json::to_vec(&self.state)?)?;
            for turn in self.state["turns"].as_array().unwrap() {
                for ext in ["md", "html", "csv", "json"] {
                    let name = format!("{}.{ext}", string(&turn["id"]));
                    let file = self.root.join("answers").join(&name);
                    if workspace::answer_name(&name) && file.is_file() && !file.is_symlink() {
                        writer.start_file(format!("answers/{name}"), options)?;
                        writer.write_all(&fs::read(file)?)?;
                    }
                }
            }
            for (prefix, _, dir) in self.groups().into_iter().skip(1) {
                for entry in self.nodes(&dir, prefix)? {
                    if entry["type"] != "file" {
                        continue;
                    }
                    let name = string(&entry["path"]);
                    writer.start_file(name, options)?;
                    writer.write_all(&fs::read(self.resolve(name)?)?)?;
                }
            }
            let tracking = ml::tracking_root(self);
            if tracking.is_dir() {
                let mut directories = vec![tracking];
                let mut bytes = 0;
                let mut count = 0;
                while let Some(dir) = directories.pop() {
                    for item in dir.read_dir()? {
                        let item = item?;
                        let path = item.path();
                        if item.file_type()?.is_dir() {
                            directories.push(path);
                        } else if item.file_type()?.is_file() {
                            let relative = path
                                .strip_prefix(&self.root)?
                                .to_string_lossy()
                                .replace('\\', "/");
                            if registry::backup_member(&relative) {
                                count += 1;
                                bytes += item.metadata()?.len();
                                if count > 1500 || bytes > 150 * 1024 * 1024 {
                                    return Err(
                                        "Tracking data exceeds the workspace backup limit".into()
                                    );
                                }
                                writer.start_file(relative, options)?;
                                std::io::copy(&mut fs::File::open(path)?, &mut writer)?;
                            }
                        }
                    }
                }
            }
        } else {
            for t in &self.tables {
                writer.start_file(format!("{}.csv", t.name), options)?;
                writer.write_all(&t.csv()?)?;
            }
        }
        Ok(Output("application/zip", writer.finish()?.into_inner()))
    }
    fn restore(&mut self, bytes: &[u8]) -> Res<()> {
        let mut zip = ZipArchive::new(Cursor::new(bytes))?;
        let legacy = zip.file_names().any(|n| n == "workspace.json");
        let mut temp = self.root.with_file_name(id());
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        fs::create_dir(&temp)?;
        let _extract = Cleanup(temp.clone());
        let mut remaining = 200 * 1024 * 1024u64;
        let mut names = HashSet::new();
        for i in 0..zip.len() {
            let mut file = zip.by_index(i)?;
            let name = file.name().to_string();
            if !names.insert(name.to_lowercase()) || names.len() > 2000 {
                return Err("Duplicate or excessive archive entries".into());
            }
            let parts: Vec<_> = name.split('/').map(workspace::leaf).collect::<Res<_>>()?;
            match parts.as_slice() {
                ["workspace.json"] if legacy => (),
                ["session.json"] if !legacy => (),
                ["documents", _] => (),
                ["answers", n] if workspace::answer_name(n) => (),
                ["data", "raw", _] if !legacy => (),
                ["mlruns", ..] if !legacy && registry::backup_member(&name) => (),
                ["uploads", n] if legacy && workspace::dataset(n) => (),
                ["snapshots", _, n]
                    if legacy
                        && (matches!(*n, "manifest.json" | "dataset.json")
                            || n.ends_with(".parquet")) =>
                {
                    ()
                }
                _ => return Err("Unexpected workspace backup member".into()),
            }
            let mut data = vec![];
            file.by_ref().take(remaining + 1).read_to_end(&mut data)?;
            remaining = remaining
                .checked_sub(data.len() as u64)
                .ok_or("Archive too large")?;
            atomic(&temp.join(name), &data)?;
        }
        if legacy {
            let converted = self.root.with_file_name(id());
            Self::migrate(&temp, &converted, &self.assets)?;
            temp = converted;
        } else if !names.contains("session.json") {
            return Err("Missing workspace manifest".into());
        }
        let mut next = Self::open(temp.clone(), self.assets.clone())?;
        let previous = self.root.with_file_name(format!("backup-{}", id()));
        fs::rename(&self.root, &previous)?;
        if let Err(e) = fs::rename(&temp, &self.root) {
            fs::rename(previous, &self.root)?;
            return Err(e.into());
        }
        next.root = self.root.clone();
        *self = next;
        Ok(())
    }
    pub(super) fn pipeline(&mut self, options: &V) -> Res<V> {
        let stages = ["clean", "validate", "snapshot", "dictionary", "monitor"];
        let mut last = if options["stop_after"].is_null() {
            4
        } else {
            stages
                .iter()
                .position(|s| options["stop_after"] == *s)
                .ok_or("Unknown pipeline stage")?
        };
        let mut checks = vec![];
        let mut changes = vec![];
        let mut monitor = vec![];
        let mut tables = vec![];
        let rules = rules::Rules::parse(options)?;
        for source in &self.tables {
            jobs::progress("Cleaning rows")?;
            let Some(mut t) = rules.clean(source)? else {
                continue;
            };
            let mut seen = HashSet::new();
            let duplicates = t.rows.iter().filter(|r| !seen.insert(*r)).count();
            drop(seen);
            if last >= 1 {
                jobs::progress("Validating columns")?;
                let mut empty = vec![];
                let mut sparse = vec![];
                let mut mixed = vec![];
                for (i, col) in t.cols.iter().enumerate() {
                    let mut present = 0usize;
                    let mut numeric = 0;
                    for row in &t.rows {
                        if !row[i].is_empty() {
                            present += 1;
                            if table::number(&row[i]).is_some() {
                                numeric += 1;
                            }
                        }
                    }
                    if present == 0 {
                        empty.push(col.as_str())
                    } else if 4 * (t.rows.len() - present) >= t.rows.len() {
                        sparse.push(col.as_str())
                    }
                    if numeric > 0 && numeric < present {
                        mixed.push(col.as_str())
                    }
                }
                let mut check = |rule: &str,
                                 severity: &str,
                                 checked: usize,
                                 n: usize,
                                 detail: String| {
                    checks.push(json!({"table":t.name,"rule":rule,"id":rule,"severity":severity,"checked":checked,
                        "violations":n,"status":if n==0{"pass"}else if severity=="error"{"FAIL"}else{"warn"},"detail":detail}));
                };
                check(
                    "nonempty",
                    "error",
                    1,
                    usize::from(t.cols.is_empty() || t.rows.is_empty()),
                    "Table contains rows and columns".into(),
                );
                check(
                    "complete_columns",
                    "error",
                    t.cols.len(),
                    empty.len(),
                    if empty.is_empty() {
                        "Every column has observed values".into()
                    } else {
                        format!("Empty columns: {}", empty.join(", "))
                    },
                );
                check(
                    "missing_values",
                    "warn",
                    t.cols.len(),
                    sparse.len(),
                    if sparse.is_empty() {
                        "No partially filled column is 25% missing".into()
                    } else {
                        format!("At least 25% missing: {}", sparse.join(", "))
                    },
                );
                check(
                    "duplicate_rows",
                    "warn",
                    t.rows.len(),
                    duplicates,
                    "Duplicate rows".into(),
                );
                check(
                    "mixed_numbers",
                    "warn",
                    t.cols.len(),
                    mixed.len(),
                    if mixed.is_empty() {
                        "No mixed numeric columns".into()
                    } else {
                        format!("Mixed values preserved: {}", mixed.join(", "))
                    },
                );
            }
            if options["deduplicate"] == true {
                let mut unique = HashSet::new();
                t.rows.retain(|r| unique.insert(r.clone()));
            }
            tables.push(t);
        }
        if tables.is_empty() {
            return Err("No tables remain after cleaning".into());
        }
        if last >= 1 {
            checks.extend(rules.validate(&tables)?);
        }
        if last == 0
            && options["write_clean"] == true
            && self.folder.is_some()
            && self.state["sources"][0]
                .as_str()
                .is_some_and(|s| s.starts_with("folder/"))
        {
            self.tables = tables;
            return Ok(
                json!({"ok":true,"tables":self.tables.iter().map(|t|json!({"name":t.name,"rows":t.rows.len()})).collect::<Vec<_>>()}),
            );
        }
        let count = |label: &str| checks.iter().filter(|r| r["status"] == label).count();
        let failed = count("FAIL");
        let warned = count("warn");
        let counts = json!({"failed":failed,"warned":warned,"passed":count("pass")});
        if failed > 0 && options["force"] != true {
            last = 1;
        }
        let verdict = if last == 0 {
            "unvalidated"
        } else if failed > 0 {
            "failed"
        } else if warned > 0 {
            "warning"
        } else {
            "passed"
        };
        let key = id();
        let mut outputs = vec![];
        let mut dictionary = vec![];
        if last >= 2 {
            jobs::progress("Writing snapshot")?;
            for t in &tables {
                let filename = format!("{}-{}.csv", t.name, &key[..8]);
                let path = self.upload(&filename, &t.csv()?, false)?;
                if t.types.is_object() {
                    self.state["options"][&filename] = json!({"column_types":t.types});
                }
                self.state["aliases"][&path] = json!(t.name);
                outputs.push(path);
            }
        }
        if last >= 3 {
            jobs::progress("Building column dictionary")?;
            dictionary = tables.iter().map(Table::profile).collect();
        }
        if last >= 4 {
            jobs::progress("Comparing snapshots")?;
            for (t, prev) in tables.iter().zip(&self.tables) {
                let missing = t.rows.iter().flatten().filter(|s| s.is_empty()).count();
                monitor.push(json!({"table":t.name,"removed_rows":prev.rows.len()-t.rows.len(),
                    "retained_pct":100.*t.rows.len() as f64/prev.rows.len().max(1) as f64,"missing_cells":missing}));
                changes.push(json!({"table":t.name,"rows_before":prev.rows.len(),"rows_after":t.rows.len(),
                    "columns_added":[],"columns_removed":[],"status":if t.rows==prev.rows{"unchanged"}else{"cleaned"}}));
            }
        }
        let snap = (last >= 2).then_some(&key);
        let mut run = json!({
            "id":key,"run_id":key,"created_at":now(),"snapshot_id":snap,"version_id":snap,
            "snapshot_available":snap.is_some(),"sources":self.state["sources"],"outputs":outputs,
            "join":self.state["join"],"changes":changes,"monitor":monitor,"dictionary":dictionary,
            "ok":failed==0,"verdict":verdict,"validation_status":verdict,
            "rows":tables.iter().map(|t|t.rows.len()).sum::<usize>(),"validation_counts":counts,
            "validation":{"ok":failed==0,"forced":failed>0&&last>=2,"counts":counts,"results":checks},
            "stages":stages[..=last].iter().map(|s|json!({"name":s,"ok":*s!="validate"||failed==0})).collect::<Vec<_>>()
        });
        if last >= 2 {
            let primary = self.active.min(tables.len() - 1);
            self.select(run["outputs"].as_array().unwrap().clone())?;
            self.active = primary;
            self.state["active"] = json!(self.table().name);
            self.state["snapshot"] = json!(key);
            self.state["join"] = run["join"].clone();
        }
        run["active_snapshot_id"] = self.state["snapshot"].clone();
        if last >= 1 {
            self.state["validation"] = json!(verdict);
            self.state["report"] = run["validation"].clone();
        }
        self.state["latest"] = json!(key);
        self.state["runs"]
            .as_array_mut()
            .unwrap()
            .insert(0, run.clone());
        Ok(run)
    }
    pub fn tools(
        &mut self,
        m: &str,
        path: &[&str],
        q: &V,
        b: &V,
        files: Vec<(String, Vec<u8>)>,
    ) -> Res<Output> {
        let value = match (m, path) {
            ("POST", ["jobs", "pipeline"]) => completed(self.pipeline(b)?),
            ("POST", ["pipeline", "run"]) => self.pipeline(b)?,
            ("GET", ["snapshots"]) => {
                let list: Vec<_> = self.state["runs"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|r| r["snapshot_id"].is_string() && r["outputs"].is_array())
                    .cloned()
                    .map(|mut r| {
                        r["id"] = r["snapshot_id"].clone();
                        r["active"] = json!(self.state["snapshot"] == r["id"]);
                        r
                    })
                    .collect();
                json!({"snapshots":list})
            }
            ("POST", ["snapshots", key, "open"]) => {
                self.open_snapshot(key)?;
                self.status()
            }
            ("GET", ["workspace", "storage"]) => {
                let mut items = vec![];
                let mut total = 0;
                for (prefix, _, dir) in self.groups().into_iter().skip(1) {
                    for entry in self.nodes(&dir, prefix)? {
                        if entry["type"] != "file" {
                            continue;
                        }
                        let size = entry["size"].as_u64().unwrap();
                        total += size;
                        let deps: Vec<_> = self.state["runs"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .filter(|r| {
                                ["sources", "outputs"].iter().any(|k| {
                                    r[*k].as_array().is_some_and(|a| a.contains(&entry["path"]))
                                })
                            })
                            .map(|r| &r["id"])
                            .collect();
                        items.push(json!({"name":entry["name"],"group":if prefix=="documents"{"documents"}else{"uploads"},"bytes":size,"active":entry["is_active"],"dependencies":deps}))
                    }
                }
                json!({"items":items,"bytes":total})
            }
            ("DELETE", ["workspace", "storage", group, file]) => {
                let file = urlencoding::decode(file)?;
                let prefix = match *group {
                    "documents" => "documents",
                    "uploads" => "data/raw",
                    _ => return Err("Invalid storage group".into()),
                };
                let path = format!("{prefix}/{}", workspace::leaf(&file)?);
                let needle = path.to_lowercase();
                if self.state.to_string().to_lowercase().contains(&needle) {
                    return Err("File in use".into());
                }
                fs::remove_file(self.resolve(&path)?)?;
                json!({"ok":true})
            }
            ("GET", ["workspace", "backup"]) => return self.bundle(true),
            ("POST", ["workspace", "restore"]) => {
                self.restore(&files.first().ok_or("Select a ZIP")?.1)?;
                json!({"ok":true})
            }
            ("GET", ["export", fmt]) => {
                let turn = self.state["turns"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .rev()
                    .find(|t| t["result"].is_object() && (q["answer_id"].is_null() || q["answer_id"] == t["id"]))
                    .ok_or("Answer not found")?;
                if *fmt == "data-bundle" {
                    let mut zip = ZipWriter::new(Cursor::new(vec![]));
                    for (name, format) in [("result.csv", "csv"), ("calculation.json", "json")] {
                        zip.start_file(name, SimpleFileOptions::default())?;
                        zip.write_all(&self.answer_export(turn, format)?.1)?;
                    }
                    return Ok(Output("application/zip", zip.finish()?.into_inner()));
                }
                return self.answer_export(turn, fmt);
            }
            ("POST", ["analyses", key, "refresh"]) => {
                let a = self.state["analyses"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|a| a["id"] == *key)
                    .ok_or("Unknown analysis")?
                    .clone();
                let old = &a["baseline"];
                let current = self.ask(&json!({"plan":old["plan"],"question":a["name"]}), true)?;
                let plan = &current["plan"];
                let (group_columns, metrics): (Vec<&str>, Vec<&str>) = match plan["kind"].as_str() {
                    Some("dataset_profile") => (vec!["column"], vec!["blank_cells", "filled_cells"]),
                    Some("column_profile") => (vec!["statistic"], vec!["value"]),
                    Some("value_frequencies") => (vec!["value"], vec!["count"]),
                    _ => (
                        plan["grain"].as_str().into_iter()
                            .chain(plan["by"].as_array().into_iter().flatten().map(string)).collect(),
                        plan["metrics"].as_array().ok_or("Saved analysis has no metrics")?.iter().map(string).collect(),
                    ),
                };
                let mut changes = vec![];
                for row in current["records"].as_array().unwrap() {
                    let group: serde_json::Map<_, _> = group_columns.iter()
                        .map(|&column| (column.to_owned(), row[column].clone())).collect();
                    let baseline = old["records"].as_array().and_then(|rs| {
                        rs.iter()
                            .find(|r| group.iter().all(|(k, v)| r[k] == *v))
                    });
                    for &metric in &metrics {
                        let start = baseline.and_then(|r| r[metric].as_f64());
                        let end = row[metric].as_f64();
                        changes.push(json!({"group":group,"metric":metric,"baseline":start,"current":end,"change":start.zip(end).map(|(x,y)|y-x)}))
                    }
                }
                json!({"ok":true,"changes":changes,"baseline_snapshot":old["snapshot_id"],"current_snapshot":current["snapshot_id"]})
            }
            ("GET", ["studio"]) => {
                json!({"ready":true,"available":true,"views":[{"id":"pipelines","name":"Pipeline Studio"},{"id":"explore","name":"Data Explorer"},{"id":"data","name":"Data Analyst"},{"id":"sql","name":"SQL Analyst"}]})
            }
            ("GET", ["studio", "input"]) => studio::input(self, q)?,
            ("GET", ["studio", "runs"]) => studio_history::list(self, string(&q["view"]))?,
            ("GET", ["studio", "runs", key]) => studio_history::fetch(self, key)?,
            ("GET", ["studio", "charts"]) => chart_history::catalog(self),
            ("GET", ["studio", "charts", key]) => chart_history::fetch(self, key)?,
            ("GET", ["studio", "projects"]) => projects::execute(self, &json!({"action":"list"}))?,
            ("POST", ["studio", "projects"]) => {
                if b["action"] == "run" {
                    return Err("Run projects as a background job".into());
                }
                projects::execute(self, b)?
            }
            ("POST", ["jobs", "studio-project"]) => {
                if b["action"] != "run" {
                    return Err("Use the project editor to save revisions".into());
                }
                let started = Instant::now();
                let mut result = projects::execute(self, b)?;
                let name = self.state["studio_projects"][string(&b["id"])]["name"]
                    .as_str()
                    .or_else(|| b["name"].as_str())
                    .unwrap_or("Pipeline output")
                    .to_owned();
                chart_history::record(self, "pipelines", &name, &mut result)?;
                studio_history::record(self, "pipelines", &name, "Active dataset", started.elapsed(), &mut result)?;
                completed(result)
            }
            ("POST", ["jobs", "studio"]) => {
                let started = Instant::now();
                let mut result = studio::run(self, b)?;
                let view = string(&b["view"]);
                let question = string(&b["question"]);
                let active_path = string(&self.state["sources"][self.active]);
                let source = studio::chart_source(b, &json!({
                    "dataset_name": active_path.rsplit('/').next(),
                }));
                if result["chart"].is_object() {
                    if result["dataset_name"].is_null() {
                        result["dataset_name"] = source.clone();
                    }
                    chart_history::record(self, view, question, &mut result)?;
                }
                studio_history::record(self, view, question, string(&source), started.elapsed(), &mut result)?;
                completed(result)
            }
            ("POST", ["jobs", "studio-legacy"]) => {
                let started = Instant::now();
                let mut result = legacy_studio::import(self, b)?;
                studio_history::record(
                    self, "pipelines", "Import legacy Studio project", "Workspace files",
                    started.elapsed(), &mut result,
                )?;
                completed(result)
            }
            _ => return Err("Feature is not available in the Rust build".into()),
        };
        Output::json(value)
    }
}
