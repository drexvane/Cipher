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
pub(super) fn cloud(
    workspace: &workspace::Workspace,
    b: &V,
    request: &V,
    analyst_table: Option<&Table>,
    admission: &quota::Admission,
) -> Res<(V, String, u64)> {
    let (provider, endpoint) = match string(&b["provider"]) {
        "Anthropic" => ("anthropic", "https://api.anthropic.com/v1/messages"),
        "NVIDIA" => ("nvidia", "https://integrate.api.nvidia.com/v1/chat/completions"),
        "OpenAI" => ("openai", "https://api.openai.com/v1/chat/completions"),
        _ => return Err("Unknown provider".into()),
    };
    let supplied = string(&b["key"]).trim();
    let saved;
    let key = if supplied.is_empty() {
        saved = provider_keys::resolve(workspace, provider)?
            .ok_or("Add an API key for the selected provider in Settings → Integrations.")?;
        saved.as_str()
    } else {
        supplied
    };
    let anthropic = provider == "anthropic";
    let transport = agent(120);
    let send = |body: &V| -> Res<V> {
        let post = transport.post(endpoint);
        let post = if anthropic {
            post.header("x-api-key", key).header("anthropic-version", "2023-06-01")
        } else {
            post.header("Authorization", format!("Bearer {key}"))
        };
        let mut response = post.send_json(body).map_err(|error| {
            let reason = match error {
                ureq::Error::StatusCode(401 | 403) => "Check the saved API key and model access.",
                ureq::Error::StatusCode(400 | 404 | 422) if analyst_table.is_some() =>
                    "Check the selected model and whether it supports function tools.",
                ureq::Error::StatusCode(429) => "The provider’s rate limit or usage limit was reached.",
                _ => "Check the connection and selected model.",
            };
            format!("{} could not complete the request. {reason}", string(&b["provider"]))
        })?;
        Ok(response.body_mut().read_json()?)
    };
    if let Some(table) = analyst_table {
        return cloud_analyst(provider, request, table, admission, send);
    }

    let body = if anthropic {
        json!({"model":request["model"],"system":request["messages"][0]["content"],
            "messages":[request["messages"][1]],"max_tokens":1024,"tools":[{"name":"submit_result",
            "description":"Submit the requested JSON object","input_schema":{"type":"object","additionalProperties":true}}],
            "tool_choice":{"type":"tool","name":"submit_result"}})
    } else {
        json!({"model":request["model"],"messages":request["messages"],"temperature":0,"max_tokens":1024,
            "response_format":{"type":"json_object"}})
    };
    let reply = send(&body)?;
    let used = cloud_usage(&reply);
    admission.record(used)?;
    let result = if anthropic {
        let tool = reply["content"]
            .as_array()
            .and_then(|items| items.iter().find(|item| item["type"] == "tool_use" && item["name"] == "submit_result"))
            .ok_or("No structured model response")?;
        tool["input"].clone()
    } else {
        serde_json::from_str(string(&reply["choices"][0]["message"]["content"]))?
    };
    Ok((result, string(&request["model"]).to_owned(), used))
}

fn cloud_usage(reply: &V) -> u64 {
    let usage = &reply["usage"];
    usage["total_tokens"].as_u64().unwrap_or_else(|| {
        ["input_tokens", "output_tokens", "prompt_tokens", "completion_tokens",
            "cache_creation_input_tokens", "cache_read_input_tokens"]
            .iter()
            .filter_map(|field| usage[*field].as_u64())
            .fold(0, u64::saturating_add)
    })
}

fn cloud_analyst(
    provider: &str,
    request: &V,
    table: &Table,
    admission: &quota::Admission,
    mut send: impl FnMut(&V) -> Res<V>,
) -> Res<(V, String, u64)> {
    const MAX_TOOL_ROUNDS: usize = 4;
    const MAX_CALLS_PER_ROUND: usize = 8;
    const TOOL_LIMIT_ERROR: &str = "The model reached Cipher’s tool-call limit. Try a narrower question.";
    let anthropic = provider == "anthropic";
    let model = string(&request["model"]);
    let registered = analyst::tool_catalog(table)?;
    let tools: Vec<_> = registered.iter().map(|tool| {
        let d = tool.definition();
        if anthropic {
            json!({"name":d.name,"description":d.description,"input_schema":d.parameters})
        } else {
            json!({"type":"function","function":{"name":d.name,"description":d.description,"parameters":d.parameters}})
        }
    }).collect();
    let mut system = string(&request["messages"][0]["content"]).to_owned();
    analyst::append_tool_instructions(&mut system);
    let user = &request["messages"][1];
    let mut body = if anthropic {
        json!({"model":model,"system":system,"messages":[user],"max_tokens":2048,"tools":tools})
    } else {
        json!({"model":model,"messages":[{"role":"system","content":system},user],"tools":tools,"tool_choice":"auto"})
    };
    let effort = request["thinking_effort"].as_str();
    if provider == "openai" {
        body["max_completion_tokens"] = json!(if effort.is_some() {8192} else {2048});
    } else if provider == "nvidia" {
        body["max_tokens"] = json!(if effort == Some("high") {8192} else {4096});
        if model == "nvidia/nemotron-3-ultra-550b-a55b" {
            let mode = effort.unwrap_or("medium");
            body["chat_template_kwargs"] = json!({"enable_thinking":mode != "none",
                "medium_effort":mode == "medium","force_nonempty_content":true});
        }
    }
    if let Some(effort) = effort {
        if anthropic {
            body["max_tokens"] = json!(8192);
            body["thinking"] = json!({"type":"adaptive"});
            body["output_config"] = json!({"effort":effort});
        } else {
            body["reasoning_effort"] = json!(effort);
        }
    }

    let mut total_used = 0u64;
    for round in 0..=MAX_TOOL_ROUNDS {
        admission.require_available()?;
        let reply = send(&body)?;
        let used = cloud_usage(&reply);
        admission.record(used)?;
        total_used = total_used.saturating_add(used);
        let message = &reply["choices"][0]["message"];
        let blocks = reply["content"].as_array().map(Vec::as_slice).unwrap_or_default();
        let calls: Vec<_> = if anthropic {
            blocks.iter().filter(|block| block["type"] == "tool_use").collect()
        } else {
            message["tool_calls"].as_array().into_iter().flatten().collect()
        };
        if calls.is_empty() {
            let text = if anthropic {
                blocks.iter().filter(|block| block["type"] == "text")
                    .filter_map(|block| block["text"].as_str()).collect::<Vec<_>>().join("\n")
            } else {
                string(&message["content"]).to_owned()
            };
            let text = text.trim();
            if text.is_empty() {
                return Err("The model did not return an answer. Check the selected model or try again.".into());
            }
            let json_text = text.strip_prefix("```json").or_else(|| text.strip_prefix("```"))
                .and_then(|value| value.strip_suffix("```")).map(str::trim).unwrap_or(text);
            let result = match serde_json::from_str(json_text) {
                Ok(V::Object(object)) => V::Object(object),
                _ if json_text.starts_with('{') => return Err("The model returned an invalid structured answer. Try again.".into()),
                _ => json!({"reply":text}),
            };
            return Ok((result, format!("{model} · Cipher Analyst"), total_used));
        }
        if round == MAX_TOOL_ROUNDS || calls.len() > MAX_CALLS_PER_ROUND {
            return Err(TOOL_LIMIT_ERROR.into());
        }

        jobs::progress("Cipher Analyst is inspecting the dataset")?;
        let mut results = Vec::with_capacity(calls.len());
        for call in calls {
            let call_id = call["id"].as_str().filter(|id| !id.is_empty()).ok_or("Missing model tool call ID")?;
            let (name, args) = if anthropic {
                (string(&call["name"]), call["input"].clone())
            } else {
                (string(&call["function"]["name"]),
                    serde_json::from_str(string(&call["function"]["arguments"])).unwrap_or(V::Null))
            };
            let result = match registered.iter().find(|tool| tool.name().as_str() == name) {
                Some(tool) => match futures_lite::future::block_on(tool.run(args)) {
                    Ok(output) => output.render(),
                    Err(_) => json!({"error":"Invalid arguments for the tool"}).to_string(),
                },
                None => json!({"error":"Unknown Cipher tool"}).to_string(),
            };
            results.push(if anthropic {
                json!({"type":"tool_result","tool_use_id":call_id,"content":result})
            } else {
                json!({"role":"tool","tool_call_id":call_id,"content":result})
            });
        }
        let messages = body["messages"].as_array_mut().unwrap();
        if anthropic {
            messages.push(json!({"role":"assistant","content":blocks}));
            messages.push(json!({"role":"user","content":results}));
        } else {
            let mut assistant = json!({"role":"assistant","content":message["content"],"tool_calls":message["tool_calls"]});
            if provider == "nvidia" {
                if let Some(reasoning) = message["reasoning_content"].as_str() {
                    assistant["reasoning_content"] = json!(reasoning);
                }
            }
            messages.push(assistant);
            messages.extend(results);
        }
    }
    Err(TOOL_LIMIT_ERROR.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cloud_models_call_every_registered_analyst_tool() {
        let table = Table::read("tool-test.csv", b"region,amount\nEast,10\nEast,20\nWest,30\n", &V::Null).unwrap();
        let tools = ["cipher_describe_dataset", "cipher_profile_column", "cipher_count_values"];
        for provider in ["nvidia", "openai", "anthropic"] {
            let anthropic = provider == "anthropic";
            let root = env::temp_dir().join(format!("cipher-cloud-tools-{}", id()));
            let workspace = workspace::Workspace::open(root.clone(), env!("CARGO_MANIFEST_DIR").into()).unwrap();
            let admission = workspace.admit_tokens().unwrap();
            let model = if provider == "nvidia" {"nvidia/nemotron-3-ultra-550b-a55b"} else {"mock-model"};
            let request = json!({"model":model,"thinking_effort":"high","messages":[{"role":"system","content":"Return one JSON object."},
                {"role":"user","content":"Inspect the dataset and explain what you found."}]});
            let mut round = 0;
            let (result, _, used) = cloud_analyst(provider, &request, &table, &admission, |body| {
                round += 1;
                let names: Vec<_> = body["tools"].as_array().unwrap().iter().map(|tool|
                    string(if anthropic {&tool["name"]} else {&tool["function"]["name"]})
                ).collect();
                assert_eq!(names, tools);
                if anthropic {
                    assert_eq!(body["thinking"]["type"], "adaptive");
                    assert_eq!(body["output_config"]["effort"], "high");
                } else {
                    assert_eq!(body["reasoning_effort"], "high");
                }
                if provider == "nvidia" {
                    assert_eq!(body["chat_template_kwargs"]["force_nonempty_content"], true);
                    assert_eq!(body["chat_template_kwargs"]["medium_effort"], false);
                }
                let usage = if anthropic {json!({"input_tokens":5,"output_tokens":2})} else {json!({"total_tokens":7})};
                if round == 1 {
                    let calls: Vec<_> = tools.iter().zip([json!({}),json!({"column":"amount"}),json!({"column":"region"})])
                        .enumerate().map(|(index, (name, args))| if anthropic {
                            json!({"type":"tool_use","id":format!("call_{index}"),"name":name,"input":args})
                        } else {
                            json!({"type":"function","id":format!("call_{index}"),
                                "function":{"name":name,"arguments":args.to_string()}})
                        }).collect();
                    return Ok(if anthropic {json!({"usage":usage,"content":calls})} else {
                        json!({"usage":usage,"choices":[{"message":{"role":"assistant","content":null,"tool_calls":calls}}]})
                    });
                }
                assert_eq!(round, 2);
                let messages = body["messages"].as_array().unwrap();
                let results = if anthropic {messages.last().unwrap()["content"].as_array().unwrap().as_slice()}
                    else {&messages[messages.len()-3..]};
                assert_eq!(results.len(), 3);
                let id_key = if anthropic {"tool_use_id"} else {"tool_call_id"};
                let output: Vec<V> = results.iter().enumerate().map(|(index, result)| {
                    assert_eq!(result[id_key], format!("call_{index}"));
                    serde_json::from_str(string(&result["content"])).unwrap()
                }).collect();
                assert_eq!(output[0]["total_rows"], 3);
                assert_eq!(output[1]["numeric"]["mean"], 20.0);
                assert_eq!(output[2]["values"][0]["value"], "East");
                assert_eq!(output[2]["values"][0]["count"], 2);
                let text = json!({"reply":"The average amount is 20."}).to_string();
                Ok(if anthropic {json!({"usage":usage,"content":[{"type":"text","text":text}]})} else {
                    json!({"usage":usage,"choices":[{"message":{"role":"assistant","content":text}}]})
                })
            }).unwrap();
            assert_eq!(result["reply"], "The average amount is 20.");
            assert_eq!(used, 14);
            drop(admission);
            assert_eq!(workspace.quota().unwrap()["used"], 14);
            drop(workspace);
            fs::remove_dir_all(root).unwrap();
        }
    }
}
