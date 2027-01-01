use super::*;
use workspace::Workspace;

pub fn backup_member(path: &str) -> bool {
    let parts = path.split('/').collect::<Vec<_>>();
    if parts.iter().any(|part| workspace::leaf(part).is_err()) {
        return false;
    }
    match parts.as_slice() {
        ["mlruns", "0", "meta.yaml"] => true,
        ["mlruns", "0", run, "meta.yaml"] => run_id(run).is_ok(),
        ["mlruns", "0", run, "params" | "metrics" | "tags", _] => run_id(run).is_ok(),
        ["mlruns", "0", run, "artifacts", "model", "MLmodel" | "model.bin" | "model.json" | "model.onnx"] => {
            run_id(run).is_ok()
        }
        ["mlruns", "models", name, "meta.yaml"] => simple_name(name).is_ok(),
        ["mlruns", "models", name, version, "meta.yaml"] => {
            simple_name(name).is_ok()
                && version
                    .strip_prefix("version-")
                    .is_some_and(|n| n.parse::<u64>().is_ok())
        }
        ["mlruns", "models", name, "aliases", alias] => {
            simple_name(name).is_ok() && simple_name(alias).is_ok()
        }
        _ => false,
    }
}

pub fn simple_name(name: &str) -> Res<&str> {
    workspace::leaf(name)?;
    if name.len() > 96
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    {
        return Err("Use up to 96 letters, digits, periods, hyphens or underscores".into());
    }
    Ok(name)
}

pub fn run_id(value: &str) -> Res<&str> {
    if value.len() != 32 || !value.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Use a 32-character MLflow run ID".into());
    }
    Ok(value)
}

fn root(w: &Workspace) -> PathBuf {
    ml::tracking_root(w).join("models")
}

fn yaml(path: &Path) -> Res<V> {
    if fs::metadata(path)?.len() > 1024 * 1024 {
        return Err("MLflow metadata exceeds 1 MiB".into());
    }
    Ok(serde_yaml_ng::from_slice(&fs::read(path)?)?)
}

fn write_yaml(path: &Path, meta: &V) -> Res<()> {
    atomic(path, serde_yaml_ng::to_string(meta)?.as_bytes())
}

fn model_dir(w: &Workspace, name: &str) -> Res<PathBuf> {
    Ok(root(w).join(simple_name(name)?))
}

fn versions(dir: &Path) -> Res<Vec<(u64, PathBuf)>> {
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut result = Vec::new();
    for entry in dir.read_dir()? {
        let entry = entry?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        if let Some(version) = entry
            .file_name()
            .to_str()
            .and_then(|s| s.strip_prefix("version-"))
            .and_then(|s| s.parse().ok())
        {
            result.push((version, entry.path()));
        }
    }
    result.sort_by_key(|(v, _)| std::cmp::Reverse(*v));
    Ok(result)
}

fn resolve_version(dir: &Path, selector: &str) -> Res<(PathBuf, V)> {
    let path = if let Some(alias) = selector.strip_prefix('@') {
        let file = dir.join("aliases").join(simple_name(alias)?);
        let version: u64 = fs::read_to_string(file)
            .map_err(|_| "Unknown model alias")?
            .trim()
            .parse()?;
        dir.join(format!("version-{version}"))
    } else if let Ok(version) = selector.parse::<u64>() {
        dir.join(format!("version-{version}"))
    } else {
        let mut selected = None;
        for (_, path) in versions(dir)? {
            if !path.join("meta.yaml").is_file() {
                continue;
            }
            let meta = yaml(&path.join("meta.yaml"))?;
            if meta["current_stage"] != "Deleted_Internal"
                && (selector == "latest"
                    || string(&meta["current_stage"]).eq_ignore_ascii_case(selector))
            {
                selected = Some(path);
                break;
            }
        }
        selected.ok_or("No version matches the model selector")?
    };
    let meta = yaml(&path.join("meta.yaml")).map_err(|_| "Model version was not found")?;
    if meta["current_stage"] == "Deleted_Internal" {
        return Err("Model version has been deleted".into());
    }
    Ok((path, meta))
}

fn artifact_dir(w: &Workspace, run: &str) -> Res<PathBuf> {
    let run = run_id(run)?;
    let store = ml::tracking_root(w);
    let model = store
        .join("0")
        .join(run)
        .join("artifacts/model")
        .canonicalize()
        .map_err(|_| "This run has no saved scoring artifact")?;
    if !model.starts_with(store.canonicalize()?) {
        return Err("Model artifact is outside the workspace tracking directory".into());
    }
    Ok(model)
}

pub fn has_artifact(w: &Workspace, run: &str) -> bool {
    artifact_dir(w, run)
        .and_then(|dir| artifact_spec(&dir))
        .is_ok()
}

fn register(w: &Workspace, name: &str, run: &str, description: &str) -> Res<V> {
    let artifact = artifact_dir(w, run)?;
    artifact_spec(&artifact)?;
    let dir = model_dir(w, name)?;
    let mut version = versions(&dir)?
        .first()
        .map_or(1, |(v, _)| v.saturating_add(1));
    let stamp = chrono::Utc::now().timestamp_millis();
    fs::create_dir_all(&dir)?;
    let model_meta = dir.join("meta.yaml");
    let mut registered = if model_meta.is_file() {
        yaml(&model_meta)?
    } else {
        json!({"name":name,"description":"","creation_timestamp":stamp})
    };
    registered["last_updated_timestamp"] = json!(stamp);
    write_yaml(&model_meta, &registered)?;
    let path = loop {
        let version_path = dir.join(format!("version-{version}"));
        match fs::create_dir(&version_path) {
            Ok(()) => break version_path,
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                version = version.checked_add(1).ok_or("Model version overflow")?;
            }
            Err(err) => return Err(err.into()),
        }
    };
    let source = format!("runs:/{run}/model");
    // Prefer a relocatable run URI in the metadata. Cipher resolves it against
    // the current workspace, including after restore.
    let location =
        url::Url::from_file_path(&artifact).map_err(|_| "Invalid model artifact path")?;
    let meta = json!({"name":name,"version":version,"run_id":run,"source":source,
        "storage_location":location.as_str(),"creation_timestamp":stamp,"last_updated_timestamp":stamp,
        "description":description,"current_stage":"None","status":"READY","status_message":null,
        "run_link":null,"user_id":"cipher","aliases":[]});
    write_yaml(&path.join("meta.yaml"), &meta)?;
    Ok(meta)
}

fn mutate(w: &Workspace, op: &V, kind: &str) -> Res<V> {
    let dir = model_dir(w, string(&op["name"]))?;
    let (path, mut meta) = resolve_version(&dir, &selector(&op["version"]))?;
    let stamp = json!(chrono::Utc::now().timestamp_millis());
    if kind == "alias" {
        let alias = simple_name(string(&op["alias"]))?;
        if alias.starts_with('v') && alias[1..].parse::<u64>().is_ok() {
            return Err("Aliases in the form v<number> are reserved".into());
        }
        atomic(
            &dir.join("aliases").join(alias),
            meta["version"].to_string().as_bytes(),
        )?;
    } else {
        let stage = match string(&op["stage"]).to_ascii_lowercase().as_str() {
            "none" => "None",
            "staging" => "Staging",
            "production" => "Production",
            "archived" => "Archived",
            _ => return Err("Choose None, Staging, Production or Archived".into()),
        };
        meta["current_stage"] = json!(stage);
        meta["last_updated_timestamp"] = stamp.clone();
        write_yaml(&path.join("meta.yaml"), &meta)?;
    }
    let mut registered = yaml(&dir.join("meta.yaml"))?;
    registered["last_updated_timestamp"] = stamp;
    write_yaml(&dir.join("meta.yaml"), &registered)?;
    Ok(meta)
}

fn selector(value: &V) -> String {
    value
        .as_u64()
        .map(|v| v.to_string())
        .unwrap_or_else(|| value.as_str().unwrap_or("latest").to_owned())
}

fn list(w: &Workspace, name: Option<&str>) -> Res<V> {
    let mut rows = Vec::new();
    let root = root(w);
    if root.is_dir() {
        for entry in root.read_dir()? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            if let Some(name) = name {
                if entry.file_name().to_str() != Some(name) {
                    continue;
                }
            }
            let aliases = entry.path().join("aliases");
            for (version, path) in versions(&entry.path())? {
                if !path.join("meta.yaml").is_file() {
                    continue;
                }
                let meta = yaml(&path.join("meta.yaml"))?;
                if meta["current_stage"] == "Deleted_Internal" {
                    continue;
                }
                let mut matched = Vec::new();
                if aliases.is_dir() {
                    for alias in aliases.read_dir()? {
                        let alias = alias?;
                        if alias.file_type()?.is_file()
                            && fs::read_to_string(alias.path())?.trim().parse::<u64>().ok()
                                == Some(version)
                        {
                            matched.push(alias.file_name().to_string_lossy().into_owned());
                        }
                    }
                }
                matched.sort();
                rows.push(json!([
                    meta["name"],
                    version,
                    meta["current_stage"],
                    matched.join(", "),
                    meta["run_id"],
                    meta["description"]
                ]));
            }
        }
    }
    if let Ok(location) = env::var("CIPHER_MLFLOW_SQLITE") {
        rows.extend(sqlite_versions(Path::new(&location), name)?);
    }
    rows.sort_by(|a, b| {
        string(&a[0])
            .cmp(string(&b[0]))
            .then_with(|| b[1].as_u64().cmp(&a[1].as_u64()))
    });
    Ok(
        json!({"total":rows.len(),"table":{"columns":["name","version","stage","aliases","run_id","description"],"data":rows}}),
    )
}

fn sqlite_versions(path: &Path, name: Option<&str>) -> Res<Vec<V>> {
    use rusqlite::{Connection, OpenFlags};
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")?;
    let has_table = |table| {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name=?1 AND type='table')",
            [table],
            |row| row.get::<_, bool>(0),
        )
    };
    if !has_table("model_versions")? {
        return Ok(Vec::new());
    }
    let column = if has_table("registered_model_aliases")? {
        "COALESCE((SELECT group_concat(a.alias, ', ') FROM registered_model_aliases a WHERE a.name=v.name AND a.version=v.version),'')"
    } else {
        "''"
    };
    let mut statement = db.prepare(&format!("SELECT v.name,v.version,v.current_stage,{column},v.run_id,v.description
        FROM model_versions v WHERE v.current_stage != 'Deleted_Internal' AND (?1 IS NULL OR v.name = ?1)
        ORDER BY v.name,v.version DESC LIMIT 1000"))?;
    let records = statement.query_map([name], |row| {
        Ok(json!([
            row.get::<_, String>(0)?,
            row.get::<_, u64>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, Option<String>>(5)?
        ]))
    })?;
    Ok(records.collect::<rusqlite::Result<Vec<_>>>()?)
}

fn artifact_spec(dir: &Path) -> Res<(String, PathBuf, V)> {
    let metadata = dir.join("MLmodel").canonicalize()?;
    if !metadata.starts_with(dir) || !metadata.is_file() {
        return Err("The MLmodel manifest must be inside the model directory".into());
    }
    let manifest = yaml(&metadata)?;
    let (flavor, file) = portable_flavor(&manifest)?;
    let mut relative = PathBuf::new();
    for part in file.split('/') {
        relative.push(workspace::leaf(part)?);
    }
    let artifact = dir.join(relative).canonicalize()?;
    if !artifact.starts_with(dir)
        || !artifact.is_file()
        || fs::metadata(&artifact)?.len() > ml::MAX_MODEL_BYTES
    {
        return Err("Invalid or oversized model artifact".into());
    }
    Ok((flavor.into(), artifact, manifest))
}

fn portable_flavor(manifest: &V) -> Res<(&'static str, &str)> {
    for flavor in ["onnx", "cipher_linear", "h2o"] {
        if let Some(path) = manifest["flavors"][flavor]["data"].as_str() {
            return Ok((flavor, path));
        }
    }
    if manifest["flavors"]["python_function"].is_object() {
        return Err("This pyfunc artifact contains no supported portable flavor. Export its prediction pipeline as ONNX before scoring without Python.".into());
    }
    Err("This artifact has no supported scoring flavor".into())
}

fn score(w: &Workspace, table: &Table, uri: &str, columns: &V) -> Res<V> {
    if uri.starts_with("remote-runs:/") || uri.starts_with("remote-models:/") {
        let client = remote_artifacts::Client::connect(w)?;
        let (directory, manifest) = client.model(uri)?;
        let (flavor, path) = portable_flavor(&manifest)?;
        let content = client.payload(directory, path)?;
        let mut result = score_payload(w, table, flavor, &content, &manifest, columns)?;
        result["model_uri"] = json!(uri);
        return Ok(result);
    }
    let run = if let Some(path) = uri.strip_prefix("runs:/") {
        path.strip_suffix("/model").unwrap_or(path).to_owned()
    } else if let Some(path) = uri.strip_prefix("models:/") {
        let (name, selection) = path
            .rsplit_once('/')
            .map(|(n, s)| (n, s.to_owned()))
            .or_else(|| path.rsplit_once('@').map(|(n, a)| (n, format!("@{a}"))))
            .unwrap_or((path, "latest".to_owned()));
        let (_, version) = resolve_version(&model_dir(w, name)?, &selection)?;
        string(&version["run_id"]).to_owned()
    } else {
        return Err("Use a runs:/ or models:/ URI for MLflow scoring".into());
    };
    let (flavor, path, manifest) = artifact_spec(&artifact_dir(w, &run)?)?;
    let mut result = score_payload(w, table, &flavor, &fs::read(path)?, &manifest, columns)?;
    result["model_uri"] = json!(uri);
    result["run_id"] = json!(run);
    Ok(result)
}

fn score_payload(w: &Workspace, table: &Table, flavor: &str, content: &[u8], manifest: &V, columns: &V) -> Res<V> {
    Ok(if flavor == "onnx" {
        onnx::score(table, content, manifest, columns)?
    } else if flavor == "h2o" {
        ml::predict_binary(
            w,
            table,
            content,
            string(&manifest["flavors"]["h2o"]["h2o_version"]),
        )?
    } else {
        let model: V = serde_json::from_slice(content)?;
        let feature = table.index(string(&model["feature"]))?;
        let slope = model["slope"].as_f64().ok_or("Missing linear slope")?;
        let intercept = model["intercept"]
            .as_f64()
            .ok_or("Missing linear intercept")?;
        let mut missing = 0;
        let mut preview = Vec::new();
        let target = table.index(string(&model["target"])).ok();
        let mut observations = 0;
        let mut squared_error = 0.;
        let mut absolute_error = 0.;
        for (i, row) in table.rows.iter().enumerate() {
            if i % 4096 == 0 {
                jobs::progress("Scoring with the saved linear model")?;
            }
            let prediction = table::number(&row[feature])
                .map(|n| slope * n + intercept)
                .filter(|v| v.is_finite());
            missing += usize::from(prediction.is_none());
            let actual = target.and_then(|index| table::number(&row[index]));
            let residual = actual
                .zip(prediction)
                .map(|(actual, predicted)| actual - predicted);
            if let Some(error) = residual.filter(|v| v.is_finite()) {
                observations += 1;
                squared_error += error * error;
                absolute_error += error.abs();
            }
            if i < 200 {
                preview.push(if target.is_some() {
                    json!([i + 1, prediction, actual, residual])
                } else {
                    json!([i + 1, prediction])
                });
            }
        }
        let metrics = if observations == 0 {
            V::Null
        } else {
            json!({"evaluated_rows":observations,"rmse":(squared_error / observations as f64).sqrt(),
                "mae":absolute_error / observations as f64})
        };
        let columns = if target.is_some() {
            vec!["row", "prediction", "actual", "residual"]
        } else {
            vec!["row", "prediction"]
        };
        json!({"total":table.rows.len(),"scored":table.rows.len() - missing,"unscored":missing,
            "text":format!("Scored {} of {} rows",table.rows.len() - missing,table.rows.len()),
            "metrics":metrics,"table":{"columns":columns,"data":preview}})
    })
}

fn import(w: &Workspace, uri: &str) -> Res<V> {
    let (flavor, manifest, content) = if let Some(directory) = uri.strip_prefix("local-model:/") {
        let root = PathBuf::from(
            env::var("CIPHER_MLFLOW_MODEL_ROOT")
                .map_err(|_| "Set CIPHER_MLFLOW_MODEL_ROOT to import a local model export")?,
        )
        .canonicalize()?;
        let mut path = root.clone();
        for part in directory.split('/') {
            path.push(workspace::leaf(part)?);
        }
        let path = path.canonicalize()?;
        if !path.starts_with(&root) {
            return Err("Model export is outside the configured directory".into());
        }
        let (flavor, artifact, manifest) = artifact_spec(&path)?;
        (flavor, manifest, fs::read(artifact)?)
    } else {
        let client = remote_artifacts::Client::connect(w)?;
        let (directory, manifest) = client.model(uri)?;
        let (flavor, path) = portable_flavor(&manifest)?;
        let content = client.payload(directory, path)?;
        (flavor.to_owned(), manifest, content)
    };
    let filename = match flavor.as_str() {
        "onnx" => "model.onnx",
        "h2o" => "model.bin",
        _ => "model.json",
    };
    let mut spec = manifest["flavors"][&flavor].clone();
    spec["data"] = json!(filename);
    let normalized = json!({"flavors":{(&flavor):spec},"signature":manifest["signature"]});
    let run = ml::log_with_artifact(
        w,
        &json!({"experiment":"Portable model import","model":flavor,
        "params":{"source_uri":uri}}),
        Some((&normalized, filename, &content)),
    )?;
    Ok(json!({"text":format!("Imported {flavor} model"),"run":run}))
}

fn publish(w: &Workspace, local: &str, remote_run: &str) -> Res<V> {
    let (flavor, path, manifest) = artifact_spec(&artifact_dir(w, local)?)?;
    let file = match flavor.as_str() {
        "onnx" => "model.onnx",
        "h2o" => "model.bin",
        _ => "model.json",
    };
    let mut spec = manifest["flavors"][&flavor].clone();
    spec["data"] = json!(file);
    let normalized = json!({"flavors":{(flavor):spec},"signature":manifest["signature"]});
    let client = remote_artifacts::Client::connect(w)?;
    let uri = client.publish(
        remote_run,
        local,
        file,
        &fs::read(path)?,
        serde_yaml_ng::to_string(&normalized)?.as_bytes(),
    )?;
    Ok(json!({"text":format!("Published model at {uri}"),"model_uri":uri}))
}

pub fn execute(w: &Workspace, table: &Table, op: &V) -> Res<V> {
    match string(&op["action"]) {
        "list" => list(w, op["name"].as_str()),
        "register" => Ok(json!({"text":"Model version registered","version":register(
            w,string(&op["name"]),string(&op["run_id"]),string(&op["description"]))?})),
        "alias" => Ok(json!({"text":"Model alias updated","version":mutate(w, op, "alias")?})),
        "stage" => Ok(json!({"text":"Model stage updated","version":mutate(w, op, "stage")?})),
        "inspect" => {
            let (_, meta) = resolve_version(
                &model_dir(w, string(&op["name"]))?,
                &selector(&op["version"]),
            )?;
            Ok(
                json!({"text":format!("{} version {} · {}",meta["name"],meta["version"],meta["current_stage"]), "version":meta}),
            )
        }
        "predict" => score(w, table, string(&op["uri"]), &op["columns"]),
        "remote-list" => {
            remote_artifacts::Client::connect(w)?.list(string(&op["run_id"]), string(&op["path"]))
        }
        "import" => import(w, string(&op["uri"])),
        "publish" => publish(w, string(&op["run_id"]), string(&op["remote_run"])),
        _ => Err("Unknown model registry action".into()),
    }
}

pub fn command(question: &str) -> Res<Option<V>> {
    let Some(rest) = question.strip_prefix("mlflow ") else {
        return Ok(None);
    };
    if rest == "runs" {
        return Ok(None);
    }
    let fields: Vec<_> = rest.split_whitespace().collect();
    Ok(Some(match fields.as_slice() {
        ["models"] => json!({"action":"list"}),
        ["models", name] => json!({"action":"list","name":name}),
        ["register", run, name] => json!({"action":"register","name":name,"run_id":run}),
        ["inspect", name] => json!({"action":"inspect","name":name}),
        ["inspect", name, version] => json!({"action":"inspect","name":name,"version":version}),
        ["alias", name, version, alias] => {
            json!({"action":"alias","name":name,"version":version,"alias":alias})
        }
        ["stage", name, version, stage] => {
            json!({"action":"stage","name":name,"version":version,"stage":stage})
        }
        ["predict", uri] => json!({"action":"predict","uri":uri}),
        ["predict", uri, "columns", columns] => {
            json!({"action":"predict","uri":uri,"columns":columns.split(',').collect::<Vec<_>>()})
        }
        ["artifacts", run] => json!({"action":"remote-list","run_id":run}),
        ["artifacts", run, path] => json!({"action":"remote-list","run_id":run,"path":path}),
        ["import", uri] => json!({"action":"import","uri":uri}),
        ["publish", local, remote_run] => json!({"action":"publish","run_id":local,"remote_run":remote_run}),
        ["predict", "run", run] => json!({"action":"predict","uri":format!("runs:/{run}/model")}),
        _ => return Err("Enter mlflow models, register, inspect, alias, stage, predict, artifacts, import or publish".into()),
    }))
}
