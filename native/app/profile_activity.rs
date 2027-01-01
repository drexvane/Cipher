use super::*;
use chrono::{DateTime, Utc};
use std::collections::{HashMap, HashSet};
use std::io::{ErrorKind, Read};
use workspace::Workspace;

type Event = (DateTime<Utc>, V);

fn record(events: &mut Vec<Event>, time: Option<DateTime<Utc>>, mut resource: V) {
    if let Some(time) = time {
        resource["time"] = json!(time.to_rfc3339());
        events.push((time, resource));
    }
}

fn date(value: &V) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value.as_str()?)
        .ok()
        .map(|date| date.with_timezone(&Utc))
}

fn millis(value: &V) -> Option<DateTime<Utc>> {
    DateTime::from_timestamp_millis(value.as_i64()?)
}

fn text_or<'a>(value: &'a V, fallback: &'a str) -> &'a str {
    value
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(fallback)
}

fn regular(path: &Path, directory: bool) -> bool {
    let Ok(meta) = path.symlink_metadata() else {
        return false;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    }
}

fn directories(root: &Path) -> Res<Vec<PathBuf>> {
    if !regular(root, true) {
        return Ok(Vec::new());
    }
    let mut paths = Vec::new();
    for item in root.read_dir()? {
        let path = item?.path();
        if regular(&path, true) {
            paths.push(path);
        }
    }
    Ok(paths)
}

fn ml_metadata(path: &Path) -> Res<Option<V>> {
    let metadata = path.join("meta.yaml");
    if !regular(&metadata, false) {
        return Ok(None);
    }
    const MAX_BYTES: u64 = 1024 * 1024;
    let mut payload = Vec::new();
    let file = match fs::File::open(metadata) {
        Ok(file) => file,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    file.take(MAX_BYTES + 1).read_to_end(&mut payload)?;
    if payload.len() as u64 > MAX_BYTES {
        return Err("MLflow metadata exceeds 1 MiB".into());
    }
    Ok(Some(serde_yaml_ng::from_slice(&payload)?))
}

fn training_runs(tracking: &Path, events: &mut Vec<Event>) -> Res<usize> {
    let mut count = 0;
    for path in directories(&tracking.join("0"))? {
        let Some(id) = path
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| registry::run_id(name).is_ok())
        else {
            continue;
        };
        let Some(run) = ml_metadata(&path)? else {
            continue;
        };
        // Model imports use the same tracker but do not train a model.
        let params = path.join("params");
        if run["run_id"] != id
            || run["lifecycle_stage"] == "deleted"
            || (regular(&params, true) && regular(&params.join("source_uri"), false))
        {
            continue;
        }
        count += 1;
        let tags = path.join("tags");
        let name = tags.join("cipher.model");
        let mut model = String::new();
        if regular(&tags, true) && regular(&name, false) {
            fs::File::open(name)?.take(512).read_to_string(&mut model)?;
        }
        record(
            events,
            millis(&run["end_time"]).or_else(|| millis(&run["start_time"])),
            json!({"kind":"training_run","id":id,"label":text_or(&run["run_name"], "Model training"),"details":{"model":model}}),
        );
    }
    Ok(count)
}

fn registered_models(tracking: &Path, events: &mut Vec<Event>) -> Res<usize> {
    let mut count = 0;
    for path in directories(&tracking.join("models"))? {
        let Some(name) = path
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| registry::simple_name(name).is_ok())
        else {
            continue;
        };

        let mut latest = None;
        for version_dir in directories(&path)? {
            let Some(version) = version_dir
                .file_name()
                .and_then(|name| name.to_str())
                .and_then(|name| name.strip_prefix("version-"))
                .and_then(|version| version.parse::<u64>().ok())
            else {
                continue;
            };
            let Some(meta) = ml_metadata(&version_dir)? else {
                continue;
            };
            if meta["current_stage"] != "Deleted_Internal"
                && meta["name"] == name
                && latest
                    .as_ref()
                    .is_none_or(|(previous, _)| version > *previous)
            {
                latest = Some((version, meta));
            }
        }
        if let Some((version, meta)) = latest {
            count += 1;
            record(
                events,
                millis(&meta["creation_timestamp"]),
                json!({"kind":"registered_model","id":name,"label":name,"details":{"version":version,
                    "stage":meta["current_stage"],"run_id":meta["run_id"]}}),
            );
        }
    }
    Ok(count)
}

impl Workspace {
    pub(super) fn profile_activity(&self) -> Res<V> {
        let mut events = Vec::new();
        let mut dataset_paths = HashSet::new();
        for file in self.context(false)? {
            let path = string(&file["path"]);
            if file["kind"] != "dataset" || path.starts_with("data/sample_datasets/") {
                continue;
            }
            let Ok(resolved) = self.resolve(path) else {
                continue;
            };
            if dataset_paths.insert(resolved.clone()) {
                let modified = resolved.metadata().and_then(|meta| meta.modified()).ok();
                record(
                    &mut events,
                    modified.map(DateTime::<Utc>::from),
                    json!({"kind":"dataset","id":path,"label":file["name"]}),
                );
            }
        }

        let mut conversations = HashMap::new();
        for turn in self.state["turns"].as_array().into_iter().flatten() {
            let turn_id = string(&turn["id"]);
            if !turn_id.is_empty() {
                let chat = text_or(&turn["conversation_id"], turn_id);
                conversations
                    .entry(chat)
                    .and_modify(|(_, latest)| *latest = turn)
                    .or_insert((turn, turn));
            }
        }
        for (chat, (first, latest)) in &conversations {
            let title = text_or(
                &self.state["chats"][*chat]["title"],
                text_or(&first["question"], "Conversation"),
            );
            let label: String = title.chars().take(160).collect();
            record(
                &mut events,
                date(&latest["time"]),
                json!({"kind":"conversation","id":latest["id"],"label":label,"details":{"conversation_id":chat}}),
            );
        }

        let mut saved_pipelines = 0;
        if let Some(projects) = self.state["studio_projects"].as_object() {
            for (id, project) in projects {
                if project["revisions"].as_array().is_none_or(Vec::is_empty) {
                    continue;
                }
                saved_pipelines += 1;
                record(
                    &mut events,
                    date(&project["updated"]).or_else(|| date(&project["created"])),
                    json!({"kind":"pipeline","id":id,"label":text_or(&project["name"], "Saved pipeline")}),
                );
            }
        }

        let analyses = self.state["analyses"]
            .as_array()
            .map_or(&[][..], Vec::as_slice);
        for analysis in analyses {
            if let Some(id) = analysis["id"].as_str() {
                record(
                    &mut events,
                    date(&analysis["created_at"]),
                    json!({"kind":"analysis","id":id,"label":text_or(&analysis["name"], "Saved analysis"),
                        "details":{"answer_id":analysis["answer_id"],"table":analysis["table"]}}),
                );
            }
        }

        // Tracking resources are local to this workspace. Shared MLflow stores
        // can contain resources outside it.
        let tracking = ml::tracking_root(self);
        let (training, models) = if regular(&tracking, true) {
            (
                training_runs(&tracking, &mut events)?,
                registered_models(&tracking, &mut events)?,
            )
        } else {
            (0, 0)
        };
        events.sort_unstable_by(|(left, a), (right, b)| {
            right
                .cmp(left)
                .then_with(|| string(&a["id"]).cmp(string(&b["id"])))
        });
        let recent: Vec<_> = events.into_iter().take(8).map(|(_, item)| item).collect();
        Ok(
            json!({"counts":{"datasets":dataset_paths.len(),"saved_pipelines":saved_pipelines,
            "conversations":conversations.len(),"saved_analyses":analyses.len(),
            "model_training_runs":training,"registered_models":models},"recent":recent}),
        )
    }
}
