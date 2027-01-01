use super::*;
use workspace::Workspace;

pub(super) fn record(w: &mut Workspace, view: &str, question: &str, result: &mut V) -> Res<()> {
    let Some(traces) = result["chart"]["data"]
        .as_array()
        .filter(|data| !data.is_empty())
    else {
        return Ok(());
    };
    let layout_title = &result["chart"]["layout"]["title"];
    let name = layout_title
        .as_str()
        .or_else(|| layout_title["text"].as_str())
        .filter(|name| !name.trim().is_empty() && string(&result["aggregation"]) == *name)
        .unwrap_or(question);
    let name = if name.trim().is_empty() {
        "Studio chart"
    } else {
        name.trim()
    };
    let key = id();
    let metadata = json!({
        "id": key, "name": name, "view": view, "question": question, "created_at": now(),
        "dataset": result["dataset_name"], "types": traces.iter()
            .map(|trace| json!({"type": trace["type"], "mode": trace["mode"], "orientation": trace["orientation"]}))
            .collect::<Vec<_>>(),
    });
    result["chart_id"] = json!(key);
    if w.state["studio_charts"].is_null() {
        w.state["studio_charts"] = json!({});
    }
    let history = w.state["studio_charts"]
        .as_object_mut()
        .ok_or("Invalid Studio chart history")?;
    history.insert(key, json!({"metadata": metadata, "result": result}));
    Ok(())
}

pub(super) fn catalog(w: &Workspace) -> V {
    let charts = w.state["studio_charts"]
        .as_object()
        .into_iter()
        .flat_map(|entries| entries.values())
        .map(|entry| &entry["metadata"])
        .collect::<Vec<_>>();
    json!({"charts": charts})
}

pub(super) fn fetch(w: &Workspace, key: &str) -> Res<V> {
    w.state["studio_charts"]
        .get(key)
        .cloned()
        .ok_or_else(|| "Chart is no longer available".into())
}
