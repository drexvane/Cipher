use super::*;
pub fn document_text(data: &[u8]) -> Res<String> {
    use quick_xml::events::Event;
    use std::io::{Cursor, Read};
    let mut archive = zip::ZipArchive::new(Cursor::new(data))?;
    let mut xml = String::new();
    archive
        .by_name("word/document.xml")?
        .take(16_777_217)
        .read_to_string(&mut xml)?;
    if xml.len() > 16_777_216 {
        return Err("Document text exceeds 16 MB".into());
    }
    let mut reader = quick_xml::Reader::from_str(&xml);
    let mut output = String::new();
    loop {
        match reader.read_event()? {
            Event::Start(e) if e.local_name().as_ref() == b"t" => {
                let raw = reader.read_text(e.name())?;
                output.push_str(&quick_xml::escape::unescape(&raw)?);
            }
            Event::End(e) if e.local_name().as_ref() == b"p" => output.push('\n'),
            Event::Empty(e) if e.local_name().as_ref() == b"tab" => output.push('\t'),
            Event::Empty(e) if e.local_name().as_ref() == b"br" => output.push('\n'),
            Event::DocType(_) => return Err("Unsupported document type".into()),
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(output.trim_end().to_owned())
}
#[derive(Clone)]
pub struct Workspace {
    pub staging: Option<PathBuf>,
    pub root: PathBuf,
    pub assets: PathBuf,
    pub folder: Option<PathBuf>,
    pub state: V,
    pub tables: Vec<Table>,
    pub active: usize,
}
pub fn leaf(s: &str) -> Res<&str> {
    let stem = s.split('.').next().unwrap_or("").trim_end().to_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (["COM", "LPT"].iter().any(|p| {
            stem.strip_prefix(p)
                .is_some_and(|v| v.len() == 1 && v.as_bytes()[0].is_ascii_digit())
        }))
    {
        return Err("Reserved device name".into());
    }
    if s.is_empty()
        || s.starts_with('.')
        || s.ends_with(['.', ' '])
        || s.contains(['/', '\\', ':', '*', '?', '|', '<', '>', '"'])
        || s.chars().any(char::is_control)
    {
        return Err("Invalid filename".into());
    }
    Ok(s)
}
pub fn answer_name(s: &str) -> bool {
    s.split_once('.').is_some_and(|(k, ext)| {
        k.len() == 32
            && k.bytes().all(|b| b.is_ascii_hexdigit())
            && matches!(ext, "md" | "html" | "json" | "csv")
    })
}
pub fn dataset(s: &str) -> bool {
    [".csv", ".tsv", ".xlsx", ".parquet"]
        .iter()
        .any(|e| s.to_lowercase().ends_with(e))
}
fn safe(root: &Path, relative: &str) -> Res<PathBuf> {
    let base = root.canonicalize()?;
    let mut path = base.clone();
    for part in relative.split('/') {
        path.push(leaf(part)?);
        let m = path.symlink_metadata()?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if m.file_attributes() & 0x400 != 0 {
                return Err("Linked files are outside the workspace".into());
            }
        }
        if m.is_symlink() {
            return Err("Invalid link".into());
        }
    }
    let path = path.canonicalize()?;
    if !path.starts_with(base) {
        return Err("Invalid workspace path".into());
    }
    Ok(path)
}
impl Workspace {
    pub fn open_snapshot(&mut self, key: &str) -> Res<()> {
        let run = self.state["runs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["snapshot_id"] == key && r["outputs"].is_array())
            .ok_or("Unknown snapshot")?
            .clone();
        self.select(run["outputs"].as_array().unwrap().clone())?;
        self.state["snapshot"] = json!(key);
        self.state["report"] = run["validation"].clone();
        self.state["latest"] = run["id"].clone();
        self.state["join"] = run["join"].clone();
        self.state["validation"] = run["validation_status"].clone();
        Ok(())
    }
    fn import_history(&mut self, old: &Path, data: &V) -> Res<()> {
        let mut runs = data["pipeline_runs"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        for r in &mut runs {
            if !r.is_object() {
                return Err("Malformed pipeline history".into());
            }
            r["snapshot_available"] = json!(false);
            r["outputs"] = V::Null;
        }
        if old.join("snapshots").is_dir() {
            let snapshots = safe(old, "snapshots")?;
            for entry in snapshots.read_dir()? {
                let key = entry?
                    .file_name()
                    .into_string()
                    .map_err(|_| "Invalid snapshot folder")?;
                let dir = safe(&snapshots, &key)?;
                if !dir.join("manifest.json").is_file() {
                    continue;
                }
                let manifest = load(&safe(&dir, "manifest.json")?, V::Null)?;
                if manifest["version_id"] != key {
                    return Err("Snapshot folder does not match manifest".into());
                }
                let meta = if dir.join("dataset.json").is_file() {
                    load(&safe(&dir, "dataset.json")?, V::Null)?
                } else {
                    V::Null
                };
                let mut outputs = vec![];
                let mut rows = 0usize;
                for item in manifest["tables"]
                    .as_array()
                    .ok_or("Missing snapshot tables")?
                {
                    let name = leaf(string(&item["file"]))?;
                    if !name.ends_with(".parquet") {
                        return Err("Invalid snapshot table".into());
                    }
                    let source = safe(&dir, name)?;
                    if source.metadata()?.len() > 52428800 {
                        return Err("Snapshot table exceeds 50 MB".into());
                    }
                    let bytes = fs::read(source)?;
                    let table = Table::read(name, &bytes, &V::Null)?;
                    if item["rows"] != table.rows.len() || item["columns"] != table.cols.len() {
                        return Err("Snapshot dimensions do not match manifest".into());
                    }
                    rows += table.rows.len();
                    let path = self.upload(&format!("{key}-{name}"), &bytes, false)?;
                    self.state["aliases"][&path] = json!(leaf(string(&item["table"]))?);
                    outputs.push(path);
                }
                let validation = &manifest["validation"];
                let verdict = if validation["ok"] == false || validation["forced"] == true {
                    "failed"
                } else if validation["counts"]["warned"].as_u64().unwrap_or(0) > 0 {
                    "warning"
                } else if validation.as_object().is_none_or(|v| v.is_empty()) {
                    "unvalidated"
                } else {
                    "passed"
                };
                let pos=runs.iter().position(|r|r["snapshot_id"]==key).unwrap_or_else(||{
                    let prior=&meta["latest_pipeline"];
                    runs.push(json!({"id":prior["run_id"].as_str().unwrap_or(&key),"snapshot_id":key,
                        "created_at":manifest["created_at"],"stages":prior["stages"],"changes":prior["changes"],
                        "sources":meta["source_paths"].as_array().cloned().unwrap_or_default(),"verdict":verdict,
                        "validation_counts":validation["counts"]}));
                    runs.len()-1
                });
                let r = &mut runs[pos];
                r["outputs"] = json!(outputs);
                r["rows"] = json!(rows);
                r["snapshot_available"] = json!(true);
                r["validation_status"] = json!(verdict);
                r["validation"] = validation.clone();
            }
        }
        runs.sort_by(|a, b| string(&b["created_at"]).cmp(string(&a["created_at"])));
        self.state["runs"] = json!(runs);
        Ok(())
    }
    pub fn migrate(old: &Path, root: &Path, assets: &Path) -> Res<()> {
        let mut data = load(&safe(old, "workspace.json")?, V::Null)?;
        if data["version"] != 1 {
            return Err(
                "Unsupported workspace version. The original workspace remains unchanged.".into(),
            );
        }
        let temp = root.with_file_name(id());
        let mut next = Self::open(temp.clone(), assets.to_owned())?;
        for (from, to) in [
            ("uploads", "data/raw"),
            ("documents", "documents"),
            ("answers", "answers"),
        ] {
            if !old.join(from).is_dir() {
                continue;
            }
            let source = safe(old, from)?;
            fs::create_dir_all(temp.join(to))?;
            for e in source.read_dir()? {
                let name = e?
                    .file_name()
                    .into_string()
                    .map_err(|_| "Invalid workspace filename")?;
                let p = safe(&source, &name)?;
                if p.is_file() && (from != "answers" || answer_name(&name)) {
                    fs::copy(p, temp.join(to).join(name))?;
                }
            }
        }
        let sources = data["dataset"]["source_paths"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        next.import_history(old, &data)?;
        if let Some(active) = data["dataset"]["active_snapshot_id"].as_str() {
            next.open_snapshot(active)?;
        } else if !sources.is_empty() {
            next.select(sources)?;
        }
        next.state["active"] = data["dataset"]["active_table_name"].clone();
        for k in ["preferences", "turns", "chats"] {
            if !data[k].is_null() {
                next.state[k] = data[k].take();
            }
        }
        for t in next.turns() {
            if !t["conversation_id"].is_string() {
                t["conversation_id"] = t["id"].clone()
            }
        }
        if let Some(saved) = data["analyses"].as_object() {
            next.state["analyses"] = V::Array(saved.values().cloned().collect());
        }
        next.save()?;
        Self::open(temp.clone(), assets.to_owned())?;
        fs::rename(temp, root)?;
        Ok(())
    }
    pub fn open(root: PathBuf, assets: PathBuf) -> Res<Self> {
        for d in ["data/raw", "documents", "snapshots"] {
            fs::create_dir_all(root.join(d))?;
        }
        let state = load(
            &root.join("session.json"),
            json!({"turns":[],"chats":{},"analyses":[],"runs":[],"preferences":{},"sources":["data/sample_datasets/education_students.csv"]}),
        )?;
        if !state["chats"].is_object()
            || !state["preferences"].is_object()
            || ["turns", "analyses", "runs"].iter().any(|k| {
                !state[*k].is_array()
                    || state[*k].as_array().unwrap().iter().any(|t| !t.is_object())
            })
        {
            return Err("Invalid workspace manifest".into());
        }
        let mut ws = Self {
            staging: None,
            root,
            assets,
            state,
            tables: vec![],
            folder: None,
            active: 0,
        };
        let paths = ws.state["sources"]
            .as_array()
            .ok_or("Invalid saved sources")?
            .clone();
        ws.load_tables(&paths)?;
        ws.active = ws
            .tables
            .iter()
            .position(|t| t.name == ws.state["active"])
            .unwrap_or(0);
        Ok(ws)
    }
    pub fn save(&self) -> Res<()> {
        atomic(
            &self.root.join("session.json"),
            &serde_json::to_vec(&self.state)?,
        )
    }
    pub fn table(&self) -> &Table {
        &self.tables[self.active]
    }
    pub fn table_named(&self, name: &V) -> Res<&Table> {
        if string(name).is_empty() {
            return Ok(self.table());
        }
        self.tables
            .iter()
            .find(|t| t.name == *name)
            .ok_or("Unknown table".into())
    }
    pub fn groups(&self) -> [(&'static str, &'static str, PathBuf); 3] {
        [
            (
                "data/sample_datasets",
                "Sample datasets",
                self.assets.join("data/sample_datasets"),
            ),
            ("data/raw", "Uploads", self.root.join("data/raw")),
            ("documents", "Documents", self.root.join("documents")),
        ]
    }
    pub fn resolve(&self, path: &str) -> Res<PathBuf> {
        if let Some(rest) = path.strip_prefix("folder/") {
            return safe(self.folder.as_ref().ok_or("Choose a folder")?, rest);
        }
        for (prefix, _, dir) in self.groups() {
            if let Some(name) = path.strip_prefix(&format!("{prefix}/")) {
                return safe(&dir, leaf(name)?);
            }
        }
        Err("Unknown file".into())
    }
    pub fn nodes(&self, dir: &Path, prefix: &str) -> Res<Vec<V>> {
        let mut rows = vec![];
        for e in dir.read_dir()?.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let Ok(p) = safe(dir, &name) else { continue };
            let path = format!("{prefix}/{name}");
            let meta = p.metadata()?;
            let ext = p
                .extension()
                .map(|v| format!(".{}", v.to_string_lossy().to_lowercase()))
                .unwrap_or_default();
            rows.push(json!({"name":name,"path":path,"type":if meta.is_dir(){"directory"}else{"file"},"extension":ext,"size":meta.len(),"size_formatted":format!("{} B",meta.len()),"is_active":self.state["sources"].as_array().unwrap().contains(&json!(path))}));
        }
        rows.sort_by_key(|e| (e["type"] == "file", string(&e["name"]).to_lowercase()));
        Ok(rows)
    }
    pub fn tree(&self) -> Res<V> {
        let mut groups = vec![];
        let mut tree = vec![];
        let folder = self
            .folder
            .as_ref()
            .and_then(|p| p.file_name())
            .map(|s| s.to_string_lossy());
        if let Some(ref n) = folder {
            tree.push(json!({"name":n,"type":"directory","path":"folder"}))
        }
        for (prefix, label, dir) in self.groups() {
            groups.push(json!({"name":label,"path":prefix,"type":"directory","children":self.nodes(&dir,prefix)?}))
        }
        tree.push(json!({"name":"Cipher","type":"directory","path":".","children":groups}));
        Ok(
            json!({"tree":tree,"working_folder":folder,"active_file":self.state["sources"][self.active],"folder_source":self.state["folder_source"]}),
        )
    }
    pub fn context(&self, folder_only: bool) -> Res<Vec<V>> {
        self.workspace_files(folder_only, false).map(|(files, _)| files)
    }
    pub(super) fn search_index(&self) -> Res<V> {
        let (files, limited) = self.workspace_files(false, true)?;
        Ok(json!({"files": files, "limited": limited}))
    }
    fn workspace_files(&self, folder_only: bool, index: bool) -> Res<(Vec<V>, bool)> {
        let mut files = vec![];
        let mut scanned = 0;
        let mut limited = false;
        let mut stack = Vec::new();
        if let Some(dir) = &self.folder {
            stack.push((dir.clone(), "folder".to_string()))
        }
        if !folder_only {
            for (prefix, _, dir) in self.groups() {
                stack.push((dir, prefix.to_string()));
            }
        }
        'folders: while let Some((dir, prefix)) = stack.pop() {
            for entry in self.nodes(&dir, &prefix)? {
                scanned += 1;
                if index && (scanned > 20_000 || files.len() >= 10_000) {
                    limited = true;
                    break 'folders;
                }
                let path = string(&entry["path"]);
                if entry["type"] == "directory" {
                    if path.starts_with("folder/") {
                        stack.push((self.resolve(path)?, path.to_string()))
                    }
                    continue;
                }
                let data = dataset(path);
                if folder_only && !data {
                    continue;
                }
                let extension = string(&entry["extension"]);
                let media = index && matches!(extension, ".pdf" | ".png" | ".jpg" | ".jpeg" | ".webp" | ".gif");
                if !data
                    && !media
                    && !matches!(
                        extension,
                        ".md"
                            | ".txt"
                            | ".docx"
                            | ".json"
                            | ".sql"
                            | ".toml"
                            | ".yaml"
                            | ".yml"
                            | ".log"
                            | ".py"
                            | ".rs"
                    )
                {
                    continue;
                }
                files.push(json!({"name":entry["name"],"path":path,"directory":prefix.trim_start_matches("folder/"),"kind":if data{"dataset"}else{"file"}}))
            }
        }
        Ok((files, limited))
    }
    pub fn upload(&self, name: &str, bytes: &[u8], document: bool) -> Res<String> {
        let root = self.staging.as_ref().unwrap_or(&self.root);
        let dir = if document { "documents" } else { "data/raw" };
        let mut path = format!("{dir}/{}", leaf(name)?);
        if self.root.join(&path).exists() || root.join(&path).exists() {
            path = format!("{dir}/{}-{name}", &id()[..8]);
        }
        atomic(&root.join(&path), bytes)?;
        Ok(path)
    }
    pub fn load_tables(&mut self, paths: &[V]) -> Res<()> {
        if paths.is_empty() || paths.len() > 10 {
            return Err("Choose 1–10 datasets".into());
        }
        let mut tables = vec![];
        for p in paths {
            let name = string(p);
            if !dataset(name) {
                return Err("Expected CSV, TSV, Parquet or XLSX".into());
            }
            jobs::progress("Reading dataset")?;
            let file = match &self.staging {
                Some(dir)
                    if name.starts_with("data/raw/")
                        && leaf(&name[9..]).is_ok()
                        && dir.join(name).is_file() =>
                {
                    safe(dir, name)?
                }
                _ => self.resolve(name)?,
            };
            if file.metadata()?.len() > 52428800 {
                return Err("Dataset exceeds 50 MB".into());
            }
            let mut table = Table::read(
                name,
                &fs::read(file)?,
                &self.state["options"][name.rsplit('/').next().unwrap()],
            )?;
            if let Some(alias) = self.state["aliases"][name].as_str() {
                table.name = leaf(alias)?.to_owned();
            }
            while tables.iter().any(|t: &Table| t.name == table.name) {
                table.name.push_str("_2");
            }
            tables.push(table);
        }
        self.tables = tables;
        self.active = 0;
        Ok(())
    }
    pub fn select(&mut self, mut paths: Vec<V>) -> Res<()> {
        let mut source = V::Null;
        for p in &mut paths {
            if string(p).starts_with("folder/") {
                let file = self.resolve(string(p))?;
                if file.metadata()?.len() > 52428800 {
                    return Err("Dataset exceeds 50 MB".into());
                }
                source = p.clone();
                let name = file
                    .file_name()
                    .unwrap()
                    .to_str()
                    .ok_or("Invalid filename")?;
                let content = fs::read(&file)?;
                let existing = format!("data/raw/{name}");
                *p = if self
                    .resolve(&existing)
                    .and_then(|f| Ok(fs::read(f)?))
                    .is_ok_and(|b| b == content)
                {
                    json!(existing)
                } else {
                    json!(self.upload(name, &content, false)?)
                };
            }
        }
        self.load_tables(&paths)?;
        self.state["sources"] = json!(paths);
        self.state["folder_source"] = source;
        self.state["active"] = json!(self.table().name);
        self.state["snapshot"] = V::Null;
        self.state["validation"] = V::Null;
        self.state["report"] = V::Null;
        self.state["latest"] = V::Null;
        self.state["join"] = V::Null;
        Ok(())
    }
    pub fn status(&self) -> V {
        let t = self.table();
        let total = t.cols.len() * t.rows.len();
        let missing = t.rows.iter().flatten().filter(|s| s.is_empty()).count();
        let tables: Vec<_> = self.tables.iter().map(|t| &t.name).collect();
        let mut joins = vec![];
        for (i, left) in self.tables.iter().enumerate() {
            for right in self.tables.iter().skip(i + 1) {
                for col in &left.cols {
                    if joins.len() >= 8 {
                        break;
                    }
                    if let Ok(j) = right.index(col) {
                        joins.push(json!({"left":left.name,"right":right.name,"left_key":col,"right_key":right.cols[j],
                            "label":format!("{}.{} ↔ {}.{}",left.name,col,right.name,right.cols[j]),"reason":"Matching column names"}));
                    }
                }
            }
        }
        json!({"success":true,"dataset_name":self.state["sources"][self.active].as_str().unwrap_or("").rsplit('/').next(),
            "table_name":t.name,"source_paths":self.state["sources"],"file_path":self.state["sources"][self.active],
            "snapshot_id":self.state["snapshot"],"row_count":t.rows.len(),"col_count":t.cols.len(),
            "profile":{"tables":tables,"active_rows":t.rows.len(),"active_columns":t.cols.len(),"import_warnings":[]},
            "quality_score":100-100*missing/total.max(1),"validation_status":self.state["validation"].as_str().unwrap_or("unvalidated"),
            "candidate_joins":joins,"starter_prompts":[]})
    }
}
