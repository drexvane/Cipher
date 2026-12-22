use super::*;
use workspace::Workspace;

struct H2o {
    base: String,
    agent: ureq::Agent,
    frames: Vec<String>,
}

impl H2o {
    fn connect() -> Res<Self> {
        let base = env::var("CIPHER_H2O_URL").unwrap_or_else(|_| "http://127.0.0.1:54321".into());
        let authority = base
            .trim_end_matches('/')
            .strip_prefix("http://")
            .ok_or("CIPHER_H2O_URL must be a local HTTP address")?;
        let (host, port) = authority.rsplit_once(':').ok_or("Specify the H2O port")?;
        if !matches!(host, "localhost" | "127.0.0.1") {
            return Err("Use a loopback H2O server".into());
        }
        Ok(Self {
            base: format!("http://127.0.0.1:{}", port.parse::<u16>()?),
            agent: ureq::Agent::config_builder()
                .max_redirects(0)
                .timeout_global(Some(std::time::Duration::from_secs(60)))
                .build()
                .into(),
            frames: Vec::new(),
        })
    }

    fn form(&self, path: &str, fields: &[(&str, String)]) -> Res<V> {
        let body = fields
            .iter()
            .map(|(k, v)| format!("{k}={}", urlencoding::encode(v)))
            .collect::<Vec<_>>()
            .join("&");
        Ok(self
            .agent
            .post(format!("{}{path}", self.base))
            .header("Content-Type", "application/x-www-form-urlencoded")
            .send(body)?
            .body_mut()
            .read_json()?)
    }

    fn get(&self, path: &str) -> Res<V> {
        Ok(self
            .agent
            .get(format!("{}{path}", self.base))
            .call()?
            .body_mut()
            .read_json()?)
    }

    fn wait_for_job(&self, job: &V, limit: u64, label: &'static str) -> Res<V> {
        let key = job["key"]["name"]
            .as_str()
            .ok_or("H2O did not return a job ID")?;
        let path = format!("/3/Jobs/{}", urlencoding::encode(key));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(limit);
        loop {
            let check = jobs::progress(label).and_then(|_| {
                if std::time::Instant::now() < deadline {
                    Ok(())
                } else {
                    Err("H2O exceeded the job timeout".into())
                }
            });
            if let Err(error) = check {
                let _ = self.form(&format!("{path}/cancel"), &[]);
                return Err(error);
            }
            let status = self.get(&path)?;
            let current = &status["jobs"][0];
            match current["status"].as_str() {
                Some("DONE") => return Ok(current.clone()),
                Some("FAILED" | "CANCELLED" | "CANCELED") => {
                    return Err(format!(
                        "H2O job ended with {}. {}",
                        current["status"],
                        string(&current["exception"])
                    )
                    .into())
                }
                Some("CREATED" | "RUNNING") => (),
                _ => return Err("H2O returned no job status".into()),
            }
            std::thread::sleep(std::time::Duration::from_millis(400));
        }
    }

    fn upload(&mut self, t: &Table, name: &str, categorical_target: Option<usize>) -> Res<String> {
        let csv = t.csv()?;
        if csv.len() > 64 * 1024 * 1024 {
            return Err("H2O AutoML supports CSV input up to 64 MiB in Cipher".into());
        }
        let raw = format!("{name}_upload");
        let parsed = format!("{name}_training");
        let raw = self.post_file(&raw, "data.csv", &csv)?;
        self.frames.push(raw.clone());
        self.frames.push(parsed.clone());
        let sources = json!([raw]).to_string();
        self.parse_csv(t, categorical_target, &parsed, &sources)?;
        Ok(parsed)
    }

    fn post_file(&self, raw: &str, filename: &str, bytes: &[u8]) -> Res<String> {
        let boundary = format!("cipher-{}", id());
        let mut body = format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
        ).into_bytes();
        body.extend_from_slice(bytes);
        body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
        let upload: V = self
            .agent
            .post(format!("{}/3/PostFile.bin", self.base))
            .query("destination_frame", raw)
            .header(
                "Content-Type",
                format!("multipart/form-data; boundary={boundary}"),
            )
            .send(body)?
            .body_mut()
            .read_json()?;
        Ok(upload["destination_frame"].as_str().unwrap_or(raw).into())
    }

    fn parse_csv(
        &self,
        t: &Table,
        categorical_target: Option<usize>,
        parsed: &str,
        sources: &str,
    ) -> Res<()> {
        let setup = self.form(
            "/3/ParseSetup",
            &[
                ("source_frames", sources.into()),
                ("check_header", "1".into()),
            ],
        )?;
        let mut types = setup["column_types"]
            .as_array()
            .cloned()
            .ok_or("Missing H2O column types")?;
        if let Some(target) = categorical_target {
            *types
                .get_mut(target)
                .ok_or("Target column missing after H2O import")? = json!("Enum");
        }
        let parse = self.form(
            "/3/Parse",
            &[
                ("destination_frame", parsed.into()),
                ("source_frames", sources.into()),
                ("parse_type", string(&setup["parse_type"]).into()),
                ("separator", setup["separator"].to_string()),
                ("check_header", "1".into()),
                ("number_columns", t.cols.len().to_string()),
                ("column_names", json!(t.cols).to_string()),
                ("column_types", json!(types).to_string()),
                ("delete_on_done", "true".into()),
            ],
        )?;
        self.wait_for_job(&parse["job"], 120, "Parsing H2O training data")?;
        Ok(())
    }

    fn download_model(&self, model: &str) -> Res<Vec<u8>> {
        use std::io::Read;
        let mut bytes = Vec::new();
        self.agent
            .get(format!(
                "{}/3/Models.fetch.bin/{}",
                self.base,
                urlencoding::encode(model)
            ))
            .call()?
            .body_mut()
            .as_reader()
            .take(MAX_MODEL_BYTES + 1)
            .read_to_end(&mut bytes)?;
        if bytes.is_empty() || bytes.len() as u64 > MAX_MODEL_BYTES {
            return Err("H2O model artifact is missing or exceeds 128 MiB".into());
        }
        Ok(bytes)
    }
}

pub const MAX_MODEL_BYTES: u64 = 128 * 1024 * 1024;

impl Drop for H2o {
    fn drop(&mut self) {
        for frame in self.frames.iter().rev() {
            let _ = self
                .agent
                .delete(format!(
                    "{}/3/Frames/{}",
                    self.base,
                    urlencoding::encode(frame)
                ))
                .call();
        }
    }
}

pub fn automl(w: &Workspace, t: &Table, options: &V) -> Res<V> {
    let target = string(&options["target"]);
    let target_index = t.index(target)?;
    let target = &t.cols[target_index];
    let classification = match options["task"].as_str() {
        Some("classification") => true,
        Some("regression") if t.numeric(target_index) => false,
        Some("regression") => return Err("Choose a numeric regression target".into()),
        None | Some("auto") => !t.numeric(target_index),
        _ => return Err("Choose auto, classification or regression".into()),
    };
    let models = options["max_models"].as_u64().unwrap_or(5).clamp(1, 20);
    let folds = options["nfolds"].as_u64().unwrap_or(5);
    if folds == 1 || folds > 10 {
        return Err("Choose zero or two to ten cross-validation folds".into());
    }
    let seconds = options["max_seconds"].as_u64().unwrap_or(90).clamp(10, 300);
    let mut h2o = H2o::connect()?;
    jobs::progress("Connecting to H2O AutoML")?;
    h2o.get("/3/Cloud")
        .map_err(|e| format!("H2O is unavailable at {}. {e}", h2o.base))?;
    let name = format!("cipher_{}", id());
    let training_frame = h2o.upload(t, &name, classification.then_some(target_index))?;
    let mut spec = json!({
        "input_spec":{"training_frame":training_frame,"response_column":target},
        "build_control":{"project_name":name,"nfolds":folds,
            "stopping_criteria":{"max_models":models,"max_runtime_secs":seconds,"seed":42}},
    });
    if let Some(algos) = options["include_algos"].as_array() {
        spec["build_models"]["include_algos"] = json!(algos);
    }
    let started: V = h2o
        .agent
        .post(format!("{}/99/AutoMLBuilder", h2o.base))
        .send_json(&spec)?
        .body_mut()
        .read_json()?;
    let finished = h2o.wait_for_job(&started["job"], seconds + 120, "Training H2O models")?;
    let destination = finished["dest"]["name"].as_str().unwrap_or(&name);
    let result = h2o.get(&format!("/99/AutoML/{}", urlencoding::encode(destination)))?;
    let leaderboard = result["leaderboard_table"]
        .as_object()
        .ok_or("H2O returned no leaderboard")?;
    let columns: Vec<&str> = leaderboard["columns"]
        .as_array()
        .ok_or("Missing H2O metric columns")?
        .iter()
        .map(|c| c["name"].as_str().unwrap_or("rank"))
        .collect();
    let series = leaderboard["data"]
        .as_array()
        .ok_or("Missing H2O leaderboard data")?;
    let count = series.first().and_then(V::as_array).map_or(0, Vec::len);
    if count == 0 || series.len() != columns.len() {
        return Err("H2O did not train any usable models".into());
    }
    let rows = (0..count)
        .map(|i| series.iter().map(|col| &col[i]).collect::<Vec<_>>())
        .collect::<Vec<_>>();
    let leader = result["leaderboard"]["models"][0]["name"]
        .as_str()
        .ok_or("H2O returned no leader model")?;
    let metrics = columns
        .iter()
        .zip(&rows[0])
        .filter_map(|(k, v)| v.as_f64().map(|n| (*k, n)))
        .collect::<std::collections::BTreeMap<_, _>>();
    let binary = h2o.download_model(leader)?;
    let runtime = h2o.get("/3/Cloud")?["version"].clone();
    let manifest = json!({"flavors":{"h2o":{"data":"model.bin","h2o_version":runtime}}});
    let run = log_with_artifact(
        w,
        &json!({"experiment":"H2O AutoML","model":leader,"params":{"dataset":t.name,
        "target":target,"classification":classification,"nfolds":folds,"max_models":models},"metrics":metrics}),
        Some((&manifest, "model.bin", &binary)),
    )?;
    Ok(json!({
        "text":format!("H2O ranked {count} models. The leader is {leader}."),
        "total":count,"model":leader,"table":{"columns":columns,"data":rows},"run":run,
        "steps":["Upload training table to local H2O","Train and rank candidate models","Save experiment metrics"]
    }))
}

pub fn predict(t: &Table, model: &str) -> Res<V> {
    if model.is_empty() || model.len() > 256 {
        return Err("Enter the H2O model ID from the leaderboard".into());
    }
    score(&mut H2o::connect()?, t, model)
}

pub fn predict_binary(t: &Table, binary: &[u8], expected_runtime: &str) -> Res<V> {
    let mut h2o = H2o::connect()?;
    let running = h2o.get("/3/Cloud")?;
    if !expected_runtime.is_empty() && running["version"].as_str() != Some(expected_runtime) {
        return Err(format!("This H2O model requires H2O {expected_runtime}").into());
    }
    jobs::progress("Loading the saved H2O model")?;
    let frame = h2o.post_file(&format!("cipher_model_{}", id()), "model.bin", binary)?;
    h2o.frames.push(frame.clone());
    let imported = h2o.form("/99/Models.upload.bin/", &[("dir", frame)])?;
    let model = imported["models"][0]["model_id"]["name"]
        .as_str()
        .ok_or("H2O did not return an imported model ID")?;
    score(&mut h2o, t, model)
}

fn score(h2o: &mut H2o, t: &Table, model: &str) -> Res<V> {
    jobs::progress("Preparing H2O scoring input")?;
    let name = format!("cipher_{}", id());
    let frame = h2o.upload(t, &name, None)?;
    let predictions = format!("{name}_predictions");
    h2o.frames.push(predictions.clone());
    let predictions_response = h2o.form(
        &format!(
            "/3/Predictions/models/{}/frames/{}",
            urlencoding::encode(model),
            urlencoding::encode(&frame)
        ),
        &[("predictions_frame", predictions.clone())],
    )?;
    let output = h2o.get(&format!("/3/Frames/{predictions}?row_count=200"))?;
    let frame = &output["frames"][0];
    let cols = frame["columns"]
        .as_array()
        .ok_or("Missing prediction columns")?;
    let labels = cols.iter().map(|c| &c["label"]).collect::<Vec<_>>();
    let count = cols
        .first()
        .and_then(|c| c["data"].as_array().or_else(|| c["string_data"].as_array()))
        .map_or(0, Vec::len);
    let rows = (0..count)
        .map(|i| {
            cols.iter()
                .map(|c| {
                    if let Some(strings) = c["string_data"].as_array() {
                        return strings.get(i).cloned().unwrap_or(V::Null);
                    }
                    let value = &c["data"][i];
                    if let (Some(domain), Some(index)) = (c["domain"].as_array(), value.as_f64()) {
                        return domain.get(index as usize).cloned().unwrap_or(V::Null);
                    }
                    value.clone()
                })
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    let total = frame["rows"]
        .as_u64()
        .ok_or("Missing H2O prediction row count")?;
    let metrics = [
        "RMSE",
        "MSE",
        "AUC",
        "logloss",
        "r2",
        "mae",
        "mean_per_class_error",
    ]
    .into_iter()
    .filter_map(|key| {
        predictions_response["model_metrics"][0][key]
            .as_f64()
            .map(|v| (key, v))
    })
    .collect::<std::collections::BTreeMap<_, _>>();
    Ok(
        json!({"total":total,"model":model,"metrics":metrics,"table":{"columns":labels,"data":rows},
        "text":format!("Scored {total} rows using {model}."),"steps":["Upload scoring data","Score using the H2O model"]}),
    )
}

pub fn tracking_root(w: &Workspace) -> PathBuf {
    w.root.join("mlruns")
}

#[cfg(test)]
pub fn log(w: &Workspace, record: &V) -> Res<V> {
    log_with_artifact(w, record, None)
}

pub fn log_with_artifact(w: &Workspace, record: &V, artifact: Option<(&V, &str, &[u8])>) -> Res<V> {
    let name = string(&record["experiment"]).trim();
    if name.is_empty() || name.len() > 100 {
        return Err("Provide an experiment name of up to 100 bytes".into());
    }
    // Each workspace owns one FileStore experiment. Individual runs retain their
    // display name and provenance in tags.
    let experiment = tracking_root(w).join("0");
    let stamp = chrono::Utc::now().timestamp_millis();
    let experiment_meta = experiment.join("meta.yaml");
    if !experiment_meta.is_file() {
        let meta = json!({"experiment_id":"0","name":"Cipher","artifact_location":uri(&experiment)?,
            "lifecycle_stage":"active","creation_time":stamp,"last_update_time":stamp});
        atomic(
            &experiment_meta,
            serde_yaml_ng::to_string(&meta)?.as_bytes(),
        )?;
    }
    let run = id();
    let path = experiment.join(&run);
    let artifact_dir = path.join("artifacts");
    for folder in ["artifacts", "tags", "params", "metrics"] {
        fs::create_dir_all(path.join(folder))?;
    }
    for (bucket, entries) in [
        ("params", &record["params"]),
        ("metrics", &record["metrics"]),
    ] {
        if let Some(entries) = entries.as_object() {
            for (key, value) in entries {
                if key.is_empty()
                    || key.len() > 80
                    || !key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
                {
                    return Err(format!("Unsupported tracking key {key}").into());
                }
                let contents = if bucket == "metrics" {
                    format!(
                        "{stamp} {} 0\n",
                        value.as_f64().ok_or("Metrics must be numeric")?
                    )
                } else {
                    value
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| value.to_string())
                };
                atomic(&path.join(bucket).join(key), contents.as_bytes())?;
            }
        }
    }
    atomic(&path.join("tags/mlflow.runName"), name.as_bytes())?;
    atomic(
        &path.join("tags/cipher.model"),
        string(&record["model"]).as_bytes(),
    )?;
    if let Some((manifest, filename, bytes)) = artifact {
        let model = artifact_dir.join("model");
        atomic(&model.join(filename), bytes)?;
        atomic(
            &model.join("MLmodel"),
            serde_yaml_ng::to_string(manifest)?.as_bytes(),
        )?;
    }
    let meta = json!({"artifact_uri":uri(&artifact_dir)?,"end_time":stamp,"entry_point_name":"",
        "experiment_id":"0","lifecycle_stage":"active","run_id":run,"run_name":name,"run_uuid":run,
        "source_name":"","source_type":4,"source_version":"","start_time":stamp,"status":3,"tags":[],"user_id":"cipher"});
    atomic(
        &path.join("meta.yaml"),
        serde_yaml_ng::to_string(&meta)?.as_bytes(),
    )?;
    Ok(meta)
}

fn uri(path: &Path) -> Res<String> {
    Ok(url::Url::from_file_path(path)
        .map_err(|_| "Tracking path must be absolute")?
        .to_string())
}

pub fn runs(w: &Workspace) -> Res<V> {
    let dir = tracking_root(w).join("0");
    let mut rows = Vec::new();
    if dir.is_dir() {
        for entry in fs::read_dir(dir)? {
            let path = entry?.path();
            if !path.join("meta.yaml").is_file() {
                continue;
            }
            let run: V = serde_yaml_ng::from_str(&fs::read_to_string(path.join("meta.yaml"))?)?;
            rows.push(json!([
                run["run_id"],
                run["run_name"],
                fs::read_to_string(path.join("tags/cipher.model")).unwrap_or_default(),
                run["start_time"]
            ]));
        }
    }
    if let Ok(location) = env::var("CIPHER_MLFLOW_SQLITE") {
        rows.extend(sqlite_runs(Path::new(&location))?);
    }
    rows.sort_by_key(|r| std::cmp::Reverse(r[3].as_i64().unwrap_or_default()));
    Ok(
        json!({"total":rows.len(),"table":{"columns":["run_id","name","model","start_time_ms"],"data":rows},
        "steps":["Read MLflow-compatible workspace runs"]}),
    )
}

pub(super) fn sqlite_runs(path: &Path) -> Res<Vec<V>> {
    use rusqlite::{Connection, OpenFlags};
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")?;
    let mut statement = db.prepare(
        "SELECT r.run_uuid, COALESCE(r.name,e.name), COALESCE(t.value,''), r.start_time
         FROM runs r JOIN experiments e ON e.experiment_id = r.experiment_id
         LEFT JOIN tags t ON t.run_uuid = r.run_uuid AND t.key = 'cipher.model'
         WHERE r.lifecycle_stage = 'active' ORDER BY r.start_time DESC LIMIT 500",
    )?;
    let records = statement.query_map([], |row| {
        Ok(json!([
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, Option<i64>>(3)?
        ]))
    })?;
    Ok(records.collect::<rusqlite::Result<_>>()?)
}
