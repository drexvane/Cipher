use super::{analysis, json, provider_keys, settings_connections, string, workspace::Workspace, Res, V};
use std::{env, time::Duration};

const NVIDIA_ULTRA: &str = "nvidia/nemotron-3-ultra-550b-a55b";
const NVIDIA_SUPER: &str = "nvidia/nemotron-3-super-120b-a12b";
const OPENAI_MINI: &str = "gpt-5.4-mini";
const CLAUDE_SONNET: &str = "claude-sonnet-5";
const CLAUDE_SONNET_LATEST: &str = "claude-sonnet-5-6";

fn provider_defaults(id: &str) -> Res<(&'static str, &'static str)> {
    match id {
        "anthropic" | "Anthropic" => Ok(("Anthropic", CLAUDE_SONNET)),
        "openai" | "OpenAI" => Ok(("OpenAI", "gpt-4o-mini")),
        "nvidia" | "NVIDIA" => Ok(("NVIDIA", NVIDIA_ULTRA)),
        "" | "local" | "ollama" | "Ollama" => Ok(("Ollama", "qwen3:4b")),
        "keyword" | "stub" => Err("Question requires a model. Choose a local Ollama model or configure a provider.".into()),
        _ => Err("Unknown configured model provider".into()),
    }
}

pub(super) fn configured(workspace: &Workspace, home: bool) -> Res<(&'static str, String)> {
    let setting = workspace.setting("ai_provider");
    let saved_local = &workspace.state["preferences"]["chat_model"];
    if home && setting == "runtime" && saved_local.as_str().is_some_and(analysis::valid_local_model) {
        return Ok(("Ollama", string(saved_local).to_owned()));
    }
    let selected = if setting == "runtime" {
        env::var("DTP_AGENT_PROVIDER").unwrap_or_default().to_lowercase()
    } else {
        string(&setting).to_owned()
    };
    let (provider, default) = provider_defaults(&selected)?;
    let model = if provider == "Ollama" { saved_local.clone() } else { workspace.setting("ai_cloud_model") };
    let model = if string(&model).is_empty() {
        env::var("DTP_AGENT_MODEL")
            .or_else(|_| env::var(format!("{}_MODEL", provider.to_uppercase())))
            .unwrap_or_else(|_| default.to_owned())
    } else {
        string(&model).to_owned()
    };
    Ok((provider, model))
}

fn valid_selection(provider: &str, model: &str) -> bool {
    if provider == "Ollama" {
        return analysis::valid_local_model(model);
    }
    !model.is_empty() && model.len() <= 200 && model.as_bytes()[0].is_ascii_alphanumeric()
        && model.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"._/:-".contains(&byte))
}

pub(super) fn apply(workspace: &Workspace, request: &mut V) -> Res<()> {
    let (provider, model) = if request["model"].is_null() && request["provider"].is_null() {
        configured(workspace, true)?
    } else {
        let requested = request["provider"].as_str().ok_or("Choose a model provider.")?;
        let model = request["model"].as_str().ok_or("Choose a model.")?;
        let (provider, _) = provider_defaults(requested)?;
        if requested.is_empty() || !valid_selection(provider, model) {
            return Err("Choose a valid chat model.".into());
        }
        (provider, model.to_owned())
    };
    let effort = &request["thinking_effort"];
    if !effort.is_null() {
        let supported = if provider == "Ollama" {
            effort.is_boolean() || effort.as_str().is_some_and(valid_effort_name)
        } else {
            effort.as_str().is_some_and(|level| cloud_efforts(provider, &model).contains(&level))
        };
        if !supported {
            return Err("Choose a thinking effort supported by the selected model.".into());
        }
    }
    request["provider"] = json!(provider);
    request["model"] = json!(model);
    request["key"] = V::Null;
    request["chat"] = json!(true);
    Ok(())
}

fn cloud_efforts(provider: &str, model: &str) -> &'static [&'static str] {
    match (provider, model) {
        ("NVIDIA", NVIDIA_ULTRA) => &["none", "medium", "high"],
        ("NVIDIA", NVIDIA_SUPER) => &["none", "low", "high"],
        ("OpenAI", model) if model == OPENAI_MINI || model.starts_with("gpt-5.4-mini-") =>
            &["none", "low", "medium", "high", "xhigh"],
        ("Anthropic", CLAUDE_SONNET | CLAUDE_SONNET_LATEST) =>
            &["low", "medium", "high", "xhigh", "max"],
        _ => &[],
    }
}

fn model_option(provider: &str, model: &str) -> V {
    let label = match (provider, model) {
        ("NVIDIA", NVIDIA_ULTRA) => "Nemotron 3 Ultra",
        ("NVIDIA", NVIDIA_SUPER) => "Nemotron 3 Super",
        ("OpenAI", "gpt-4o-mini") => "GPT-4o mini",
        ("OpenAI", OPENAI_MINI) => "GPT-5.4 mini",
        ("Anthropic", CLAUDE_SONNET) => "Claude Sonnet 5",
        ("Anthropic", CLAUDE_SONNET_LATEST) => "Claude Sonnet 5.6",
        _ => model,
    };
    json!({"provider":provider,"model":model,"label":label,
        "efforts":if provider == "Ollama" { V::Null } else { json!(cloud_efforts(provider, model)) }})
}

pub(super) fn list(workspace: &Workspace) -> V {
    let default = configured(workspace, true).ok().map(|(provider, model)| model_option(provider, &model));
    let mut models: Vec<_> = analysis::local_models(workspace).unwrap_or_default().iter()
        .map(|model| model_option("Ollama", model)).collect();
    if workspace.setting("allow_external_ai") == true {
        let inventory = provider_keys::inventory(workspace).unwrap_or(V::Null);
        for entry in inventory["providers"].as_array().into_iter().flatten().filter(|entry| entry["source"] != "none") {
            let choices = match string(&entry["id"]) {
                "nvidia" => [NVIDIA_ULTRA, NVIDIA_SUPER],
                "openai" => ["gpt-4o-mini", OPENAI_MINI],
                "anthropic" => [CLAUDE_SONNET, CLAUDE_SONNET_LATEST],
                _ => continue,
            };
            for choice in choices {
                models.push(model_option(string(&entry["label"]), choice));
            }
        }
    }
    json!({"default":default,"models":models})
}

fn valid_effort_name(level: &str) -> bool {
    !level.is_empty() && level.len() <= 32
        && level.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte))
}

fn local_efforts(info: &V) -> V {
    if let Some(values) = info["thinking"]["values"].as_array() {
        return if values == &[json!(false)] {
            json!([])
        } else {
            json!(values.iter().filter(|value| value.is_boolean()
                || value.as_str().is_some_and(valid_effort_name)).collect::<Vec<_>>())
        };
    }
    if info["capabilities"].as_array().is_some_and(|values| values.contains(&json!("thinking"))) {
        return if info["details"]["family"] == "gptoss" {
            json!(["low","medium","high"])
        } else {
            json!([false,true])
        };
    }
    json!([])
}

pub(super) fn efforts(workspace: &Workspace, query: &V) -> Res<V> {
    let model = string(&query["model"]);
    if !analysis::valid_local_model(model) {
        return Err("Choose a valid local model.".into());
    }
    let url = format!("{}/api/show", settings_connections::local_endpoint(workspace, "ollama")?);
    let info = ureq::post(url)
        .config()
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(2)))
        .build()
        .send_json(json!({"model":model}))
        .and_then(|mut response| response.body_mut().read_json::<V>());
    Ok(json!({"efforts":info.as_ref().map(local_efforts).unwrap_or_else(|_| json!([]))}))
}
