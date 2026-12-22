use super::*;
use http::Output;
use workspace::{dataset, Workspace};
fn job(v: V) -> V {
    json!({"status":"completed","id":id(),"result":v})
}
impl Workspace {
    pub fn route(
        &mut self,
        m: &str,
        path: &str,
        q: &V,
        b: &V,
        files: Vec<(String, Vec<u8>)>,
        grants: &Grants,
    ) -> Res<Output> {
        let parts: Vec<_> = path.split('/').collect();
        let value = match (m, parts.as_slice()) {
            ("GET", ["status"]) => self.status(),
            ("GET", ["token-quota"]) => self.quota(),
            ("PUT", ["token-quota"]) => {
                let limit = b["limit"]
                    .as_u64()
                    .filter(|n| (1..=1_000_000_000).contains(n))
                    .ok_or("Invalid token limit")?;
                self.quota();
                self.state["quota"]["limit"] = json!(limit);
                self.quota()
            }
            ("GET" | "PUT", ["preferences"]) => {
                if m == "PUT" {
                    if let Some(theme) = b["theme"].as_str() {
                        if !matches!(theme, "light" | "dark" | "system") {
                            return Err("Invalid theme".into());
                        }
                        self.state["preferences"]["theme"] = json!(theme)
                    }
                    if let Some(name) = b["display_name"].as_str() {
                        self.state["preferences"]["display_name"] =
                            json!(name.split_whitespace().collect::<Vec<_>>().join(" "));
                    }
                }
                let mut p = self.state["preferences"].clone();
                if string(&p["display_name"]).is_empty() {
                    p["display_name"] = json!(env::var("USERNAME").unwrap_or_default())
                }
                p
            }
            ("GET", ["workspace", "tree"]) => self.tree()?,
            ("GET", ["workspace", "context"]) => json!({"files":self.context(false)?}),
            ("POST", ["workspace", "folder"]) => {
                let path = grants
                    .lock()
                    .unwrap()
                    .remove(string(&b["ticket"]))
                    .ok_or("Select a folder in the desktop app")?;
                self.folder = Some(path);
                json!({"name":self.tree()?["working_folder"]})
            }
            ("GET", ["workspace", "folder", "datasets"]) => json!({"datasets":self.context(true)?}),
            ("GET", ["workspace", "folder", "tree"]) => {
                let path = q["path"].as_str().unwrap_or("folder");
                let dir = if path == "folder" {
                    self.folder.clone().ok_or("Choose a folder")?
                } else if path.starts_with("folder/") {
                    self.resolve(path)?
                } else {
                    return Err("Invalid folder".into());
                };
                json!({"children":self.nodes(&dir,path)?})
            }
            ("GET", ["workspace", kind @ ("file" | "document-content")]) => {
                let path = string(&q["path"]);
                let p = self.resolve(path)?;
                let size = p.metadata()?.len();
                if size > 52428800 {
                    return Err("File too large".into());
                }
                let data = fs::read(&p)?;
                let mime = http::media(path);
                if *kind == "document-content" {
                    return Ok(Output(mime, data));
                }
                let lower = path.to_lowercase();
                let text = if lower.ends_with(".docx") {
                    workspace::document_text(&data)?
                } else if lower.ends_with(".xlsx") || lower.ends_with(".parquet") {
                    String::from_utf8(Table::read(path, &data, &V::Null)?.csv()?)?
                } else if mime.starts_with("text") {
                    String::from_utf8_lossy(&data[..data.len().min(1024 * 1024)]).into_owned()
                } else {
                    String::new()
                };
                json!({"name":p.file_name().unwrap().to_string_lossy(),"path":path,"extension":p.extension().and_then(|e|e.to_str()),"size":size,"size_formatted":format!("{size} B"),"lines_count":text.lines().count(),"is_tabular":dataset(path),"media_type":mime,"content":text})
            }
            ("POST", ["workspace", "documents"]) => {
                let mut paths = vec![];
                for (name, bytes) in files {
                    paths.push(self.upload(&name, &bytes, true)?)
                }
                json!({"paths":paths})
            }
            ("POST", ["workspace", "load"]) => {
                self.select(vec![b["path"].clone()])?;
                self.status()
            }
            ("POST", ["upload"] | ["jobs", "import"]) => {
                let mut paths = b["existing"].as_array().cloned().unwrap_or_default();
                for (name, bytes) in files {
                    if !dataset(&name) {
                        return Err("Unsupported file".into());
                    }
                    paths.push(json!(self.upload(&name, &bytes, false)?))
                }
                self.state["options"] = b["options"].clone();
                self.select(paths)?;
                if path == "upload" {
                    self.status()
                } else {
                    job(self.status())
                }
            }
            ("POST", ["import", "preview"]) => {
                let (name, bytes) = files.first().ok_or("No upload")?;
                let t = Table::read(name, bytes, &b["options"][name])?;
                let before = Table::read(
                    name,
                    bytes,
                    &json!({"sheet_name":b["options"][name]["sheet_name"]}),
                )?;
                let original: Vec<_> = before
                    .rows
                    .iter()
                    .take(10)
                    .map(|r| before.record(r))
                    .collect();
                let rows: Vec<_> = t
                    .rows
                    .iter()
                    .take(10)
                    .map(|r| t.record(&r.iter().map(|s| s.trim().to_string()).collect::<Vec<_>>()))
                    .collect();
                json!({"columns":t.cols,"rows":t.rows.len(),"sheets":t.sheets,"before":original,"after":rows,"warnings":[]})
            }
            ("PUT", ["table", "active"]) => {
                self.active = self
                    .tables
                    .iter()
                    .position(|t| t.name == b["table_name"])
                    .ok_or("Unknown table")?;
                self.state["active"] = json!(self.table().name);
                self.status()
            }
            ("GET", ["table", "data"]) => self.table_named(&q["table_name"])?.page(q)?,
            ("POST", ["joins", action @ ("preview" | "apply")]) => {
                let (stats, table) = self.table_named(&b["left"])?.join(
                    self.table_named(&b["right"])?,
                    b,
                    *action == "apply",
                )?;
                if *action == "preview" {
                    stats
                } else {
                    let path = self.upload(&format!("{}.csv", table.name), &table.csv()?, false)?;
                    let lineage = json!({"left":b["left"],"right":b["right"],"left_key":b["left_key"],"right_key":b["right_key"],"kind":b["kind"],"sources":self.state["sources"],"rows":table.rows.len()});
                    self.select(vec![json!(path)])?;
                    self.state["join"] = lineage;
                    self.status()
                }
            }
            ("GET", ["pipeline", "dictionary"]) => {
                let mut fields = vec![];
                for t in &self.tables {
                    for mut f in t.profile()["columns"].as_array().unwrap().clone() {
                        f["dtype"] = f["type"].clone();
                        fields.push(f);
                    }
                }
                json!({"fields":fields})
            }
            ("GET", ["pipeline", "profile"]) => self.table_named(&q["table_name"])?.profile_page(q),
            ("GET", ["pipeline", "status"]) => self.state["runs"]
                .as_array()
                .unwrap()
                .iter()
                .find(|r| r["id"] == self.state["latest"])
                .cloned()
                .unwrap_or_else(
                    || json!({"ok":null,"verdict":"No validation run for this dataset."}),
                ),
            ("GET", ["pipeline", "workbench"]) => {
                json!({"dataset":self.status()["dataset_name"],"table":self.table().name,"tables":self.tables.iter().map(|t|&t.name).collect::<Vec<_>>(),"runs":self.state["runs"],"sources":self.state["sources"],"snapshot_id":self.state["snapshot"],"join":self.state["join"]})
            }
            ("GET", ["pipeline", "validation"]) => {
                if self.state["report"].is_object() {
                    self.state["report"].clone()
                } else {
                    json!({"ok":null,"results":[]})
                }
            }
            ("GET", ["analysis", "catalog"]) => analysis::catalog(self.table()),
            ("GET", ["prompts"]) => json!({"prompts":["Count rows"]}),
            ("POST", ["ask"]) => self.ask(b, true)?,
            ("GET", ["sessions"]) => {
                let mut turns = self.state["turns"].clone();
                for t in turns.as_array_mut().unwrap() {
                    t.as_object_mut().unwrap().remove("retry_context");
                    t["saved_analyses"] = self.state["analyses"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .filter(|a| a["answer_id"] == t["id"])
                        .map(|a| json!({"id":a["id"],"name":a["name"]}))
                        .collect();
                }
                json!({"sessions":turns,"chats":self.state["chats"]})
            }
            ("POST", ["sessions", "new"]) => json!({"ok":true}),
            ("POST", ["reset"]) => {
                self.state["turns"] = json!([]);
                self.state["chats"] = json!({});
                json!({"ok":true})
            }
            ("PATCH", ["chats", key]) => {
                if !self.turns().iter().any(|t| t["conversation_id"] == *key) {
                    return Err("Chat not found".into());
                }
                let meta = &mut self.state["chats"][*key];
                for k in [
                    "title", "section", "project", "archived", "pinned", "unread",
                ] {
                    if let Some(v) = b.get(k) {
                        meta[k] = v.clone()
                    }
                }
                meta.clone()
            }
            ("POST", ["chats", key, "branch"]) => {
                let target = id();
                let mut copies: Vec<_> = self
                    .turns()
                    .iter()
                    .filter(|t| t["conversation_id"] == *key)
                    .cloned()
                    .collect();
                for t in &mut copies {
                    t["id"] = json!(id());
                    t["conversation_id"] = json!(target);
                    t["time"] = json!(now());
                    t["result"]["id"] = t["id"].clone();
                    t["result"]["conversation_id"] = json!(target)
                }
                let last = copies.last().ok_or("Chat not found")?["id"].clone();
                let title = self.state["chats"][*key]["title"]
                    .as_str()
                    .unwrap_or(string(&copies[0]["question"]));
                self.state["chats"][&target] = json!({"title":format!("{title} (branch)"),"section":self.state["chats"][*key]["section"],"project":self.state["chats"][*key]["project"]});
                self.turns().extend(copies);
                json!({"id":target,"turn_id":last})
            }
            ("DELETE", ["chats", key]) => {
                self.turns().retain(|t| t["conversation_id"] != *key);
                self.state["chats"].as_object_mut().unwrap().remove(*key);
                json!({"ok":true,"remaining":self.turns().len()})
            }
            ("DELETE", ["sessions", key]) => {
                self.turns().retain(|t| t["id"] != *key);
                json!({"ok":true,"remaining":self.turns().len()})
            }
            ("PATCH", ["sessions", key, "feedback"]) => {
                if !b["rating"].is_null()
                    && !matches!(string(&b["rating"]), "positive" | "negative")
                {
                    return Err("Invalid rating".into());
                }
                let turn = self
                    .turns()
                    .iter_mut()
                    .find(|t| t["id"] == *key)
                    .ok_or("Answer not found")?;
                turn["feedback"] = b["rating"].clone();
                json!({"rating":b["rating"]})
            }
            ("POST", ["sessions", key, "retry"]) => {
                let t = self
                    .turns()
                    .iter()
                    .find(|t| t["id"] == *key)
                    .ok_or("Answer not found")?
                    .clone();
                if t["result"]["source_paths"] != self.state["sources"] {
                    return Err("Reopen the original dataset before retrying".into());
                }
                let mut input = t.clone();
                for k in [
                    "reference_files",
                    "reference_chats",
                    "dataset_names",
                    "web_search",
                ] {
                    input[k] = t["retry_context"][k].clone();
                }
                self.ask(&input, true)?
            }
            ("GET", ["analyses"]) => json!({"analyses":self.state["analyses"]}),
            ("POST", ["analyses"]) => {
                let r = &self
                    .turns()
                    .iter()
                    .find(|t| t["id"] == b["answer_id"])
                    .ok_or("Answer not found")?["result"];
                let a = json!({"id":id(),"name":b["name"],"answer_id":b["answer_id"],"table":r["table_name"],"baseline":r,
                    "question":r["question"],"plan":r["plan"],"chart":r["figure"],"sources":r["sources"]});
                self.state["analyses"]
                    .as_array_mut()
                    .unwrap()
                    .push(a.clone());
                json!({"id":a["id"],"name":a["name"]})
            }
            ("DELETE", ["analyses", key]) => {
                self.state["analyses"]
                    .as_array_mut()
                    .unwrap()
                    .retain(|a| a["id"] != *key);
                json!({"ok":true})
            }
            _ => return self.tools(m, &parts, q, b, files),
        };
        Output::json(value)
    }
    pub fn turns(&mut self) -> &mut Vec<V> {
        self.state["turns"].as_array_mut().unwrap()
    }
}
