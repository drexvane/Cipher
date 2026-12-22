use super::*;
use workspace::Workspace;

pub fn execute(w: &mut Workspace, op: &V) -> Res<V> {
    if w.state["studio_projects"].is_null() {
        w.state["studio_projects"] = json!({});
    }
    let project = string(&op["id"]);
    match string(&op["action"]) {
        "list" => {
            let projects = w.state["studio_projects"]
                .as_object()
                .ok_or("Invalid project index")?;
            let mut list = projects
                .values()
                .map(|item| {
                    let rev = item["cursor"].as_u64().unwrap_or(0) as usize;
                    json!({"id":item["id"],"name":item["name"],"updated":item["updated"],
                    "revision":rev + 1,"revisions":item["revisions"].as_array().map_or(0,Vec::len)})
                })
                .collect::<Vec<_>>();
            list.sort_by(|a, b| string(&b["updated"]).cmp(string(&a["updated"])));
            Ok(json!({"projects":list}))
        }
        "open" => Ok(project_value(w, project)?.clone()),
        "run" => {
            if project.is_empty() {
                let table = w.table_named(&op["table"])?.clone();
                if op["actions"].to_string().len() > 32 * 1024 {
                    return Err("Workflow exceeds 32 KiB".into());
                }
                return workflow::run(w, table, &op["actions"]);
            }
            let item = project_value(w, project)?;
            let cursor = item["cursor"].as_u64().ok_or("Invalid revision")? as usize;
            let revision = item["revisions"][cursor].clone();
            let table = w.table_named(&revision["table"])?.clone();
            workflow::run(w, table, &revision["actions"])
        }
        "save" => {
            let title = string(&op["name"]).trim();
            if title.is_empty() || title.len() > 100 {
                return Err("Choose a project name of up to 100 bytes".into());
            }
            let table = w.table_named(&op["table"])?.name.clone();
            let actions = &op["actions"];
            if actions.as_array().is_none_or(|steps| {
                steps.is_empty() || steps.len() > 24 || steps.iter().any(|s| !s["op"].is_string())
            }) || actions.to_string().len() > 32 * 1024
            {
                return Err("Save between one and twenty-four structured workflow steps".into());
            }
            let layout = &op["layout"];
            if !layout.is_null() && layout.as_array().is_none_or(|points| {
                points.len() != actions.as_array().unwrap().len() + 1
                    || points.iter().any(|p| p.as_array().is_none_or(|xy|
                        xy.len() != 2 || !xy.iter().all(V::is_number)))
            }) {
                return Err("Invalid canvas coordinates".into());
            }
            let key = if project.is_empty() {
                if w.state["studio_projects"].as_object().unwrap().len() >= 80 {
                    return Err("Workspace project limit reached".into());
                }
                id()
            } else {
                project_value(w, project)?;
                project.to_string()
            };
            let item = &mut w.state["studio_projects"][&key];
            if item.is_null() {
                *item = json!({"id":key,"created":now(),"revisions":[],"cursor":0});
            }
            let cursor = item["cursor"].as_u64().unwrap_or(0) as usize;
            let revisions = item["revisions"]
                .as_array_mut()
                .ok_or("Invalid revisions")?;
            revisions.truncate(cursor + 1);
            revisions.push(json!({"table":table,"actions":actions,"layout":layout,"saved":now()}));
            if revisions.len() > 20 {
                revisions.remove(0);
            }
            item["cursor"] = json!(revisions.len() - 1);
            item["name"] = json!(title);
            item["updated"] = json!(now());
            Ok(item.clone())
        }
        "undo" | "redo" => {
            project_value(w, project)?;
            let item = &mut w.state["studio_projects"][project];
            let cursor = item["cursor"].as_u64().ok_or("Invalid revision")? as usize;
            let revisions = item["revisions"].as_array().ok_or("Invalid revisions")?;
            let next = if op["action"] == "undo" {
                cursor.checked_sub(1)
            } else {
                cursor.checked_add(1).filter(|i| *i < revisions.len())
            }
            .ok_or("No revision in that direction")?;
            item["cursor"] = json!(next);
            item["updated"] = json!(now());
            Ok(item.clone())
        }
        _ => Err("Unknown Studio project action".into()),
    }
}

fn project_value<'a>(w: &'a Workspace, id: &str) -> Res<&'a V> {
    let project = &w.state["studio_projects"][id];
    if project.is_object() {
        Ok(project)
    } else {
        Err("Studio project was not found".into())
    }
}
