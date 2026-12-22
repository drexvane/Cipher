use super::*;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

pub(super) fn agent(seconds: u64) -> ureq::Agent {
    ureq::Agent::config_builder()
        .tls_config(
            TlsConfig::builder()
                .provider(TlsProvider::NativeTls)
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .max_redirects(0)
        .timeout_global(Some(std::time::Duration::from_secs(seconds)))
        .build()
        .new_agent()
}
fn clean(s: &str) -> String {
    let mut tag = false;
    s.chars()
        .filter(|c| match *c {
            '<' => {
                tag = true;
                false
            }
            '>' => {
                tag = false;
                false
            }
            _ => !tag,
        })
        .take(400)
        .collect()
}
pub fn search(question: &str) -> Res<V> {
    let key = env::var("BRAVE_SEARCH_API_KEY").unwrap_or_default();
    let brave = !key.is_empty();
    let api = agent(12);
    let query: String = question.chars().take(600).collect();
    let request = if brave {
        api.get("https://api.search.brave.com/res/v1/web/search")
            .header("X-Subscription-Token", &key)
            .query("count", "5")
    } else {
        api.get("https://en.wikipedia.org/w/rest.php/v1/search/page")
            .query("limit", "5")
    };
    let mut response = request
        .header(
            "User-Agent",
            "Cipher/1 (https://github.com/drexvane/Cipher)",
        )
        .query("q", &query)
        .call()
        .map_err(|_| "Web context unavailable. Retry or switch Web off.")?;
    let data: V = response
        .body_mut()
        .with_config()
        .limit(524288)
        .read_json()?;
    let mut sources = vec![];
    let results = if brave {
        &data["web"]["results"]
    } else {
        &data["pages"]
    };
    for item in results.as_array().into_iter().flatten().take(5) {
        let url = if brave {
            string(&item["url"]).to_string()
        } else {
            format!(
                "https://en.wikipedia.org/wiki/{}",
                urlencoding::encode(string(&item["key"]))
            )
        };
        if !url.starts_with("https://") {
            continue;
        }
        sources.push(json!({"title":clean(string(&item["title"])),"url":url,"snippet":clean(string(&item[if brave{"description"}else{"excerpt"}]))}));
    }
    Ok(json!({"provider":if brave{"Brave Search"}else{"Wikipedia"},"sources":sources}))
}
pub fn cloud(b: &V, request: &V) -> Res<(V, String, u64)> {
    let endpoint = match string(&b["provider"]) {
        "Anthropic" => "https://api.anthropic.com/v1/messages",
        "NVIDIA" => "https://integrate.api.nvidia.com/v1/chat/completions",
        "OpenAI" => "https://api.openai.com/v1/chat/completions",
        _ => return Err("Unknown provider".into()),
    };
    let key = string(&b["key"]).trim();
    if key.is_empty() {
        return Err("Provide a model API key".into());
    }
    if b["provider"] == "Anthropic" {
        let body = json!({"model":request["model"],"system":request["messages"][0]["content"],
            "messages":[request["messages"][1]],"max_tokens":1024,"tools":[{"name":"submit_result",
            "description":"Submit the requested JSON object","input_schema":{"type":"object","additionalProperties":true}}],
            "tool_choice":{"type":"tool","name":"submit_result"}});
        let mut response = agent(120)
            .post(endpoint)
            .header("x-api-key", key)
            .header("anthropic-version", "2023-06-01")
            .send_json(body)
            .map_err(|_| "Could not reach Anthropic. Check the selected model and credentials.")?;
        let reply: V = response.body_mut().read_json()?;
        let tool = reply["content"]
            .as_array()
            .and_then(|items| {
                items
                    .iter()
                    .find(|v| v["type"] == "tool_use" && v["name"] == "submit_result")
            })
            .ok_or("No structured model response")?;
        let usage = &reply["usage"];
        return Ok((
            tool["input"].clone(),
            string(&request["model"]).to_owned(),
            usage["input_tokens"]
                .as_u64()
                .unwrap_or(0)
                .saturating_add(usage["output_tokens"].as_u64().unwrap_or(0)),
        ));
    }
    let body = json!({"model":request["model"],"messages":request["messages"],"temperature":0,"max_tokens":1024,"response_format":{"type":"json_object"}});
    let mut response = agent(120)
        .post(endpoint)
        .header("Authorization", format!("Bearer {key}"))
        .send_json(body)
        .map_err(|_| "Could not reach the selected provider. Check its model and credentials.")?;
    let reply: V = response.body_mut().read_json()?;
    let plan = serde_json::from_str(string(&reply["choices"][0]["message"]["content"]))?;
    Ok((
        plan,
        string(&request["model"]).to_string(),
        reply["usage"]["total_tokens"].as_u64().unwrap_or(0),
    ))
}
