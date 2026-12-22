use super::*;
use url::Url;

pub struct Client {
    base: Url,
    token: Option<String>,
    agent: ureq::Agent,
}

fn segments(path: &str) -> Res<Vec<&str>> {
    let parts = path.split('/').collect::<Vec<_>>();
    if parts.len() > 32
        || path.len() > 2048
        || parts
            .iter()
            .any(|part| workspace::leaf(part).is_err() || part.contains('%'))
    {
        return Err("Invalid MLflow artifact path".into());
    }
    Ok(parts)
}

fn with_path(mut url: Url, path: &str) -> Res<Url> {
    url.path_segments_mut()
        .map_err(|_| "Invalid MLflow URL")?
        .pop_if_empty()
        .extend(segments(path)?);
    Ok(url)
}

impl Client {
    pub fn connect() -> Res<Self> {
        let base = Url::parse(
            &env::var("CIPHER_MLFLOW_URL")
                .map_err(|_| "Set CIPHER_MLFLOW_URL to use a remote MLflow server")?,
        )?;
        let local = matches!(base.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        if !(base.scheme() == "https" || (local && base.scheme() == "http"))
            || !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
        {
            return Err("Use an HTTPS MLflow URL, or loopback HTTP for local development, with no embedded credentials".into());
        }
        Ok(Self {
            base,
            token: env::var("CIPHER_MLFLOW_TOKEN")
                .ok()
                .filter(|value| !value.is_empty()),
            agent: providers::agent(60),
        })
    }

    fn fetch(&self, url: Url, limit: u64) -> Res<Vec<u8>> {
        use std::io::Read;
        if url.origin() != self.base.origin()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(
                "MLflow returned a URL outside its configured origin. Enable its artifact proxy."
                    .into(),
            );
        }
        jobs::progress("Reading remote MLflow artifacts")?;
        let mut request = self.agent.get(url.as_str());
        if let Some(token) = &self.token {
            request = request.header("Authorization", format!("Bearer {token}"));
        }
        let mut response = request.call().map_err(|err| match err {
            ureq::Error::StatusCode(status) => format!("MLflow returned HTTP {status}"),
            _ => "Could not reach the configured MLflow server".into(),
        })?;
        let mut data = Vec::new();
        let mut reader = response.body_mut().as_reader().take(limit + 1);
        let mut buffer = [0u8; 32768];
        loop {
            let n = reader.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            jobs::progress("Reading remote MLflow artifacts")?;
            data.extend_from_slice(&buffer[..n]);
        }
        if data.len() as u64 > limit {
            return Err("Remote artifact exceeds the size limit".into());
        }
        Ok(data)
    }

    fn api(&self, route: &str, parameters: &[(&str, &str)]) -> Res<V> {
        let mut url = with_path(self.base.clone(), route)?;
        url.query_pairs_mut()
            .extend_pairs(parameters.iter().copied());
        Ok(serde_json::from_slice(&self.fetch(url, 1024 * 1024)?)?)
    }

    fn directory(&self, artifact: &str) -> Res<Url> {
        if artifact.starts_with("mlflow-artifacts:") {
            let suffix = artifact
                .strip_prefix("mlflow-artifacts:/")
                .ok_or("Invalid MLflow artifact URI")?;
            let path = if suffix.starts_with('/') {
                let (authority, path) = suffix
                    .trim_start_matches('/')
                    .split_once('/')
                    .ok_or("Invalid MLflow artifact authority")?;
                let host = self.base.host_str().unwrap_or_default();
                let port = self.base.port();
                let configured = port.map_or_else(|| host.to_owned(), |p| format!("{host}:{p}"));
                if authority != configured {
                    return Err("MLflow returned a different artifact host".into());
                }
                path
            } else {
                suffix
            };
            let decoded = urlencoding::decode(path)?;
            let proxy = with_path(self.base.clone(), "api/2.0/mlflow-artifacts/artifacts")?;
            return if decoded.is_empty() {
                Ok(proxy)
            } else {
                with_path(proxy, decoded.trim_end_matches('/'))
            };
        }
        if ["s3:", "gs:", "wasbs:", "abfss:", "file:"]
            .iter()
            .any(|scheme| artifact.starts_with(scheme))
        {
            return Err("This artifact store requires a server-side MLflow artifact proxy".into());
        }
        let url = Url::parse(artifact)?;
        if url.origin() != self.base.origin() || url.query().is_some() || url.fragment().is_some() {
            return Err("Use an artifact URL on the configured MLflow server".into());
        }
        Ok(url)
    }

    pub fn list(&self, run: &str, path: &str) -> Res<V> {
        registry::run_id(run)?;
        if !path.is_empty() {
            segments(path)?;
        }
        let data = self.api(
            "api/2.0/mlflow/artifacts/list",
            &[("run_id", run), ("path", path)],
        )?;
        let rows = data["files"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|item| json!([item["path"], item["is_dir"], item["file_size"]]))
            .collect::<Vec<_>>();
        Ok(
            json!({"total":rows.len(),"table":{"columns":["path","directory","bytes"],"data":rows},
            "next_page_token":data["next_page_token"]}),
        )
    }

    pub fn model(&self, uri: &str) -> Res<(Url, V)> {
        let directory = if let Some(address) = uri.strip_prefix("remote-runs:/") {
            let (run, path) = address.split_once('/').unwrap_or((address, "model"));
            registry::run_id(run)?;
            let response = self.api("api/2.0/mlflow/runs/get", &[("run_id", run)])?;
            with_path(
                self.directory(string(&response["run"]["info"]["artifact_uri"]))?,
                path,
            )?
        } else if let Some(address) = uri.strip_prefix("remote-models:/") {
            let (name, selection) = address
                .rsplit_once('/')
                .map(|(name, v)| (name, v.to_owned()))
                .or_else(|| {
                    address
                        .rsplit_once('@')
                        .map(|(name, alias)| (name, format!("@{alias}")))
                })
                .ok_or("Specify a remote model version or alias")?;
            registry::simple_name(name)?;
            let version = if let Some(alias) = selection.strip_prefix('@') {
                registry::simple_name(alias)?;
                let data = self.api(
                    "api/2.0/mlflow/registered-models/alias",
                    &[("name", name), ("alias", alias)],
                )?;
                match &data["model_version"]["version"] {
                    V::String(version) => version.clone(),
                    V::Number(version) => version.to_string(),
                    _ => return Err("MLflow did not resolve that alias".into()),
                }
            } else {
                selection
            };
            version
                .parse::<u64>()
                .map_err(|_| "Specify a numeric remote model version or an alias")?;
            let data = self.api(
                "api/2.0/mlflow/model-versions/get-download-uri",
                &[("name", name), ("version", &version)],
            )?;
            self.directory(string(&data["artifact_uri"]))?
        } else {
            return Err("Use remote-runs:/ or remote-models:/ for remote artifacts".into());
        };
        let meta = serde_yaml_ng::from_slice(
            &self.fetch(with_path(directory.clone(), "MLmodel")?, 1024 * 1024)?,
        )?;
        Ok((directory, meta))
    }

    pub fn payload(&self, directory: Url, path: &str) -> Res<Vec<u8>> {
        self.fetch(with_path(directory, path)?, ml::MAX_MODEL_BYTES)
    }

    pub fn publish(
        &self,
        run: &str,
        local: &str,
        filename: &str,
        content: &[u8],
        manifest: &[u8],
    ) -> Res<String> {
        registry::run_id(run)?;
        registry::run_id(local)?;
        let data = self.api("api/2.0/mlflow/runs/get", &[("run_id", run)])?;
        let root = self.directory(string(&data["run"]["info"]["artifact_uri"]))?;
        let folder = format!("cipher-models/{local}");
        let directory = with_path(root, &folder)?;
        // The manifest is committed last so a failed payload upload cannot
        // create a complete-looking model bundle.
        for (name, bytes) in [(filename, content), ("MLmodel", manifest)] {
            jobs::progress("Publishing a portable model artifact")?;
            let url = with_path(directory.clone(), name)?;
            if url.origin() != self.base.origin() {
                return Err("Artifact upload is outside the configured MLflow origin".into());
            }
            let mut request = self
                .agent
                .put(url.as_str())
                .header("Content-Type", "application/octet-stream");
            if let Some(token) = &self.token {
                request = request.header("Authorization", format!("Bearer {token}"));
            }
            request.send(bytes).map_err(|error| match error {
                ureq::Error::StatusCode(status) => format!("MLflow upload returned HTTP {status}"),
                _ => "Could not publish the artifact to the configured MLflow server".into(),
            })?;
        }
        Ok(format!("remote-runs:/{run}/{folder}"))
    }
}
