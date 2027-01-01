use super::*;
use workspace::Workspace;

const VIEWS: [&str; 4] = ["pipelines", "explore", "data", "sql"];
const RUNS_PER_VIEW: usize = 12;
const RESULT_LIMIT: usize = 512 * 1024;

struct Budget(usize);

impl Write for Budget {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.0 = self
            .0
            .checked_sub(data.len())
            .ok_or_else(|| std::io::Error::other("Studio history preview limit"))?;
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn add_preview(snapshot: &mut V, budget: &mut usize, key: &str, value: &V) -> bool {
    if value.is_null() {
        return true;
    }
    let Some(remaining) = budget.checked_sub(key.len() + 5) else {
        return false;
    };
    let mut writer = Budget(remaining);
    if serde_json::to_writer(&mut writer, value).is_err() {
        return false;
    }
    snapshot[key] = value.clone();
    *budget = writer.0;
    true
}

fn preview(view: &str, result: &V) -> V {
    let mut snapshot = json!({
        "studio_run_id": result["studio_run_id"],
        "duration_ms": result["duration_ms"],
    });
    let mut budget = RESULT_LIMIT;
    let mut complete = true;
    // Only retain display data from the result. Native requests can contain provider API keys.
    for field in [
        "chart_id",
        "total",
        "text",
        "dataset_name",
        "input_table",
        "aggregation",
        "steps",
        "metrics",
        "statistics",
        "table",
        "profile",
        "lineage",
        "step_details",
    ] {
        complete &= add_preview(&mut snapshot, &mut budget, field, &result[field]);
    }
    if view == "sql" {
        complete &= add_preview(&mut snapshot, &mut budget, "code", &result["code"]);
    }
    if let Some(run_id) = result["run"]["run_id"].as_str() {
        complete &= add_preview(
            &mut snapshot,
            &mut budget,
            "run",
            &json!({"run_id": run_id}),
        );
    }
    if !complete {
        snapshot["history_limited"] = json!(true);
    }
    snapshot
}

pub(super) fn record(
    workspace: &mut Workspace,
    view: &str,
    question: &str,
    fallback_source: &str,
    elapsed: std::time::Duration,
    result: &mut V,
) -> Res<()> {
    if !VIEWS.contains(&view) || !result.is_object() {
        return Ok(());
    }
    let key = id();
    result["studio_run_id"] = json!(key);
    result["duration_ms"] = json!(elapsed.as_millis().min(u64::MAX as u128) as u64);
    let dataset = string(&result["dataset_name"]).trim();
    let source = if dataset.is_empty() { fallback_source } else { dataset };
    let question = question.trim();
    let label = if question.is_empty() { "Studio run" } else { question };
    let metadata = json!({
        "id": key,
        "view": view,
        "question": label.chars().take(4000).collect::<String>(),
        "created_at": now(),
        "source": source.chars().take(256).collect::<String>(),
        "duration_ms": result["duration_ms"],
    });
    let entry = json!({"metadata": metadata, "result": preview(view, result)});
    if workspace.state["studio_runs"].is_null() {
        workspace.state["studio_runs"] = json!([]);
    }
    let runs = workspace.state["studio_runs"]
        .as_array_mut()
        .ok_or("Invalid Studio run history")?;
    runs.insert(0, entry);
    let mut count = 0;
    runs.retain(|entry| {
        if entry["metadata"]["view"] != view {
            return true;
        }
        count += 1;
        count <= RUNS_PER_VIEW
    });
    Ok(())
}

fn entries(workspace: &Workspace) -> impl Iterator<Item = &V> {
    workspace.state["studio_runs"].as_array().into_iter().flatten()
}

pub(super) fn list(workspace: &Workspace, view: &str) -> Res<V> {
    if !view.is_empty() && !VIEWS.contains(&view) {
        return Err("Unknown Studio view".into());
    }
    let runs = entries(workspace)
        .map(|entry| &entry["metadata"])
        .filter(|entry| view.is_empty() || entry["view"] == view)
        .collect::<Vec<_>>();
    Ok(json!({"runs": runs}))
}

pub(super) fn fetch(workspace: &Workspace, key: &str) -> Res<V> {
    let entry = entries(workspace)
        .find(|entry| entry["metadata"]["id"] == key)
        .ok_or("Studio run is no longer available")?;
    let mut detail = entry["metadata"].clone();
    let mut result = entry["result"].clone();
    let chart_id = string(&result["chart_id"]);
    if !chart_id.is_empty() {
        let chart = &workspace.state["studio_charts"][chart_id]["result"]["chart"];
        if !chart.is_null() {
            result["chart"] = chart.clone();
        }
    }
    detail["result"] = result;
    Ok(detail)
}
