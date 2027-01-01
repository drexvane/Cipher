use super::*;
use url::Url;
use workspace::Workspace;

const SERVICES: [&str; 4] = ["ollama", "h2o", "mlflow", "postgresql"];
const PREF_KEY: &str = "service_urls";
const TEST_SECONDS: u64 = 3;
const LOCAL_OLLAMA: &str = "http://127.0.0.1:11434";
const LOCAL_H2O: &str = "http://127.0.0.1:54321";

fn endpoint_for(id: &str, text: &str, from_installation: bool) -> Res<String> {
    let raw = text.trim();
    if raw.is_empty() || raw.len() > 2048 {
        return Err("Enter a service URL.".into());
    }
    let raw = if from_installation && id == "ollama" && !raw.contains("://") {
        format!("http://{raw}")
    } else {
        raw.to_owned()
    };
    let url = Url::parse(&raw).map_err(|_| "Enter a valid service URL.")?;
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Enter a URL without credentials, query parameters, or a fragment.".into());
    }
    match id {
        "ollama" | "h2o" => {
            if url.scheme() != "http"
                || !matches!(url.host_str(), Some("localhost" | "127.0.0.1"))
                || !matches!(url.path(), "" | "/")
            {
                return Err("Use an HTTP loopback address such as http://127.0.0.1:11434.".into());
            }
            let default_port = if id == "ollama" { 11434 } else { 54321 };
            // URL normalizes explicit port 80. Distinguish it from an omitted port.
            let port = url.port().unwrap_or_else(|| {
                if raw.trim_end_matches('/').ends_with(":80") {
                    80
                } else {
                    default_port
                }
            });
            if port == 0 {
                return Err("Choose a service port from 1 to 65535.".into());
            }
            Ok(format!("http://127.0.0.1:{port}"))
        }
        "mlflow" => {
            let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
            if url.host_str().is_none()
                || url.port() == Some(0)
                || !(url.scheme() == "https" || (loopback && url.scheme() == "http"))
            {
                return Err("Use HTTPS or a loopback HTTP URL for MLflow.".into());
            }
            Ok(url.to_string().trim_end_matches('/').to_owned())
        }
        _ => Err("This service URL is managed by the installation.".into()),
    }
}

fn installation_url(id: &str) -> Res<Option<String>> {
    let setting = match id {
        "ollama" => env::var("OLLAMA_HOST").unwrap_or_else(|_| LOCAL_OLLAMA.to_owned()),
        "h2o" => env::var("CIPHER_H2O_URL").unwrap_or_else(|_| LOCAL_H2O.to_owned()),
        "mlflow" => match env::var("CIPHER_MLFLOW_URL") {
            Ok(url) if !url.trim().is_empty() => url,
            _ => return Ok(None),
        },
        _ => return Ok(None),
    };
    endpoint_for(id, &setting, true).map(Some)
}

pub(super) fn endpoint(w: &Workspace, id: &str) -> Res<Option<String>> {
    if let Some(url) = w.state["preferences"][PREF_KEY][id].as_str() {
        return endpoint_for(id, url, false).map(Some);
    }
    installation_url(id)
}

pub(super) fn local_endpoint(w: &Workspace, id: &str) -> Res<String> {
    endpoint(w, id)?.ok_or_else(|| "No local service URL is configured.".into())
}

pub(super) fn mlflow_endpoint(w: &Workspace) -> Res<String> {
    endpoint(w, "mlflow")?.ok_or_else(|| "Set the MLflow server URL in Settings.".into())
}

pub(super) fn mlflow_token(base: &Url) -> Option<String> {
    // Installation credentials belong to the installation origin. A workspace
    // endpoint or draft test must not send them to a different server.
    let installation = Url::parse(&installation_url("mlflow").ok().flatten()?).ok()?;
    if installation.origin() != base.origin() {
        return None;
    }
    env::var("CIPHER_MLFLOW_TOKEN").ok().filter(|key| !key.is_empty())
}

fn descriptor(id: &str, url: Option<String>) -> V {
    let (label, authentication, disconnected) = match id {
        "ollama" => ("Ollama", "Local service", "Test to check for installed models."),
        "h2o" => ("H2O AutoML", "Local service", "Test to check cluster availability."),
        "mlflow" => {
            let uses_token = url.as_deref()
                .and_then(|value| Url::parse(value).ok())
                .is_some_and(|base| mlflow_token(&base).is_some());
            let authentication = if uses_token {
                "Installation bearer token"
            } else {
                "Unauthenticated connection"
            };
            let disconnected = if url.is_some() {
                "Test to check remote registry access."
            } else {
                "Set a server URL for remote registry access. Local tracking remains available."
            };
            ("MLflow", authentication, disconnected)
        }
        _ => unreachable!("Only configurable services have editable endpoint descriptors"),
    };
    let status = if url.is_some() { "untested" } else { "disconnected" };
    json!({"id":id,"label":label,"url":url,"configurable":true,
        "authentication":authentication,"status":status,"detail":disconnected})
}

pub(super) fn list(w: &Workspace, accounts: &auth::Accounts) -> V {
    let services = SERVICES.into_iter().map(|id| {
        if id == "postgresql" {
            return accounts.settings_connection(false);
        }
        match endpoint(w, id) {
            Ok(url) => descriptor(id, url),
            Err(_) => {
                let mut entry = descriptor(id, None);
                entry["status"] = json!("unavailable");
                entry["detail"] = json!("The configured service URL is invalid.");
                entry
            }
        }
    }).collect::<Vec<_>>();
    json!({"services":services})
}

fn parse_draft(id: &str, value: &V) -> Res<Option<String>> {
    let raw = value.as_str().filter(|_| id != "postgresql");
    match raw {
        Some(text) if !text.trim().is_empty() => endpoint_for(id, text, false).map(Some),
        Some(_) | None if id != "postgresql" && (value.is_null() || raw.is_some()) => {
            installation_url(id)
        }
        _ => Err("Enter a service URL.".into()),
    }
}

pub(super) fn save(w: &mut Workspace, id: &str, body: &V) -> Res<V> {
    if !matches!(id, "ollama" | "h2o" | "mlflow") {
        return Err("This connection is managed by the installation.".into());
    }
    let input = body.get("url").ok_or("Enter a service URL.")?;
    // An empty value clears the workspace override, even if the fallback is
    // misconfigured. It is then reported by the connection list/test.
    if input.is_null() || input.as_str().is_some_and(|s| s.trim().is_empty()) {
        if let Some(urls) = w.state["preferences"][PREF_KEY].as_object_mut() {
            urls.remove(id);
        }
    } else {
        let url = input.as_str().ok_or("Enter a service URL.")?;
        let url = endpoint_for(id, url, false)?;
        if !w.state["preferences"][PREF_KEY].is_object() {
            w.state["preferences"][PREF_KEY] = json!({});
        }
        w.state["preferences"][PREF_KEY][id] = json!(url);
    }
    Ok(list_entry(w, id))
}

fn list_entry(w: &Workspace, id: &str) -> V {
    match endpoint(w, id) {
        Ok(url) => descriptor(id, url),
        Err(_) => {
            let mut entry = descriptor(id, None);
            entry["status"] = json!("unavailable");
            entry["detail"] = json!("The configured service URL is invalid.");
            entry
        }
    }
}

pub(super) fn test(w: &Workspace, id: &str, body: &V) -> Res<V> {
    if !matches!(id, "ollama" | "h2o" | "mlflow") {
        return Err("Unknown service.".into());
    }
    let url = match body.get("url") {
        Some(draft) => parse_draft(id, draft)?,
        None => match endpoint(w, id) {
            Ok(url) => url,
            Err(_) => return Ok(list_entry(w, id)),
        },
    };
    let mut entry = descriptor(id, url.clone());
    let Some(url) = url else {
        return Ok(entry);
    };
    let outcome: Res<&str> = match id {
        "ollama" => analysis::models_at(&url, TEST_SECONDS).map(|models| {
            let detail = if models.is_empty() {
                "Ollama responded. No eligible local models are installed."
            } else {
                "Ollama responded with its installed models."
            };
            entry["models"] = json!(models);
            detail
        }),
        "h2o" => ml::test_connection(&url, TEST_SECONDS).map(|_| "The H2O cluster responded and is healthy."),
        "mlflow" => remote_artifacts::Client::at(&url, TEST_SECONDS)
            .and_then(|client| client.test_registry())
            .map(|_| "The MLflow registry responded."),
        _ => unreachable!(),
    };
    match outcome {
        Ok(detail) => {
            entry["status"] = json!("connected");
            entry["detail"] = json!(detail);
        }
        Err(_) => {
            entry["status"] = json!("unavailable");
            entry["detail"] = json!(match id {
                "ollama" => "Ollama did not return a valid model list at this address.",
                "h2o" => "H2O did not report a healthy cluster at this address.",
                _ => "The MLflow registry was unreachable or rejected the request.",
            });
        }
    }
    Ok(entry)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_urls_reject_credentials_and_keep_local_engines_on_loopback() {
        assert_eq!(endpoint_for("ollama", "localhost", true).unwrap(), LOCAL_OLLAMA);
        assert_eq!(endpoint_for("h2o", "http://localhost:80/", false).unwrap(), "http://127.0.0.1:80");
        assert!(endpoint_for("ollama", "https://example.com", false).is_err());
        assert!(endpoint_for("h2o", "http://127.0.0.1:54321/other", false).is_err());
        assert!(endpoint_for("mlflow", "http://example.com", false).is_err());
        assert!(endpoint_for("mlflow", "https://user:pass@example.com", false).is_err());
        assert!(endpoint_for("mlflow", "https://example.com?token=abc", false).is_err());
        assert_eq!(endpoint_for("mlflow", "https://example.com/mlflow/", false).unwrap(), "https://example.com/mlflow");
    }
}
