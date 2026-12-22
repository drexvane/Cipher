use super::*;
use workspace::Workspace;

pub fn import(w: &mut Workspace, request: &V) -> Res<V> {
    let manifest_path = string(&request["path"]);
    let base = manifest_path
        .strip_suffix("/manifest.json")
        .filter(|path| path.starts_with("folder/") || *path == "folder")
        .ok_or("Select manifest.json inside the open workspace folder")?;
    let source = w.resolve(manifest_path)?;
    if fs::metadata(&source)?.len() > 8 * 1024 * 1024 {
        return Err("Legacy manifest exceeds 8 MiB".into());
    }
    let manifest: V = serde_json::from_slice(&fs::read(source)?)?;
    let team = &manifest["team_state"];
    let datasets = team["datasets"]
        .as_object()
        .ok_or("Invalid legacy Studio manifest")?;
    if datasets.len() > 100 {
        return Err("Legacy manifest has more than 100 dataset records".into());
    }
    let active = team["active_dataset_id"].as_str();
    let mut selected = Vec::new();
    let mut report = Vec::new();
    let mut total_bytes = 0u64;
    for (id, entry) in datasets {
        jobs::progress("Inspecting legacy Studio data")?;
        let saved = string(&entry["data_format"]);
        let data = string(&entry["data_path"]).replace('\\', "/");
        let transform = string(&entry["transform"]["kind"]);
        let mut status = "No portable data saved";
        if saved == "pickle" || data.to_ascii_lowercase().ends_with(".pkl") {
            status = "Export this dataset to Parquet or CSV in its original environment";
        } else if matches!(saved, "parquet" | "csv") && workspace::dataset(&data) {
            if selected.len() >= 10 {
                return Err("Import at most ten legacy datasets at a time".into());
            }
            let parts = data
                .split('/')
                .map(workspace::leaf)
                .collect::<Res<Vec<_>>>()?;
            let file = w.resolve(&format!("{base}/{}", parts.join("/")))?;
            let size = fs::metadata(&file)?.len();
            total_bytes = total_bytes.saturating_add(size);
            if size > 50 * 1024 * 1024 || total_bytes > 150 * 1024 * 1024 {
                return Err("Legacy datasets exceed the import size limit".into());
            }
            let name = file
                .file_name()
                .and_then(|v| v.to_str())
                .ok_or("Invalid dataset filename")?;
            let bytes = fs::read(&file)?;
            let path = w.upload(name, &bytes, false)?;
            if Some(id.as_str()) == active {
                selected.insert(0, json!(path));
            } else {
                selected.push(json!(path));
            }
            status = "Imported saved data";
        }
        report.push(json!([id, saved, transform, status]));
    }
    if !selected.is_empty() {
        w.select(selected.clone())?;
    }
    let name = manifest["name"].as_str().unwrap_or("Legacy Studio project");
    Ok(
        json!({"text":format!("Imported {} portable datasets from {name}",selected.len()),"total":report.len(),
        "paths":selected,"table":{"columns":["dataset","format","legacy_transform","status"],"data":report},
        "steps":["Read the legacy manifest","Import CSV and Parquet data and report entries requiring conversion"]}),
    )
}
