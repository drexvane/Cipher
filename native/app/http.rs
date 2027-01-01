use super::*;
use std::io::Read;
use tiny_http::{Header, Request, Response};
use workspace::Workspace;
pub struct Engine {
    home: PathBuf,
    assets: PathBuf,
    grants: Grants,
    origin: String,
    secret: String,
    auth: auth::Accounts,
    ws: Option<Workspace>,
    job: Option<jobs::Job>,
    legacy: PathBuf,
}
pub struct Output(pub &'static str, pub Vec<u8>);
impl Output {
    pub fn json(v: V) -> Res<Self> {
        Ok(Self("application/json", serde_json::to_vec(&v)?))
    }
}
fn header<'a>(req: &'a Request, key: &'static str) -> &'a str {
    req.headers()
        .iter()
        .find(|h| h.field.equiv(key))
        .map(|h| h.value.as_str())
        .unwrap_or("")
}
fn query(raw: &str) -> Res<V> {
    let mut q = json!({});
    for part in raw.split('&') {
        if let Some((key, v)) = part.split_once('=') {
            q[key] = json!(urlencoding::decode(&v.replace('+', " "))?);
        }
    }
    Ok(q)
}
pub fn media(name: &str) -> &'static str {
    match name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpeg" | "jpg" => "image/jpeg",
        "pdf" => "application/pdf",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "text/plain; charset=utf-8",
    }
}
impl Engine {
    pub fn desktop_claim(&self) -> Option<(String, String)> {
        self.auth.desktop_claim()
    }
    pub fn new(
        home: PathBuf,
        assets: PathBuf,
        grants: Grants,
        origin: String,
        secret: String,
        old: PathBuf,
    ) -> Res<Self> {
        let auth = auth::Accounts::new(&home, &old)?;
        Ok(Self {
            home,
            assets,
            grants,
            origin,
            secret,
            auth,
            ws: None,
            job: None,
            legacy: old.join("workspaces"),
        })
    }
    pub fn serve(mut self, server: tiny_http::Server) {
        for mut req in server.incoming_requests() {
            let url = req.url().to_owned();
            let (path, qs) = url.split_once('?').unwrap_or((&url, ""));
            let home = path == "/" && query(qs).is_ok_and(|q| q["start"] == self.secret);
            let cookie = format!("cipher_{}={}", &self.secret[..10], self.secret);
            let authorized = header(&req, "Cookie")
                .split(';')
                .any(|part| part.trim() == cookie);
            let origin = header(&req, "Origin");
            let allowed = header(&req, "Host") == &self.origin[7..]
                && (origin.is_empty() || origin == self.origin)
                && (req.method().as_str() == "GET"
                    || origin == self.origin
                    || header(&req, "X-Cipher") == self.secret);
            if !allowed || (!home && !authorized) {
                let _ = req.respond(Response::empty(403));
                continue;
            }
            let (output, status) = match self.request(&mut req) {
                Ok(out) => (
                    out,
                    if req.method().as_str() == "POST" && path.starts_with("/api/jobs/") {
                        202
                    } else if req.method().as_str() == "POST" && path == "/api/workspace/documents"
                    {
                        201
                    } else {
                        200
                    },
                ),
                Err(err) if err.is::<quota::Exhausted>() => {
                    let exhausted = err.downcast_ref::<quota::Exhausted>().unwrap();
                    (
                        Output::json(json!({"detail":err.to_string(),
                            "reset_at":exhausted.reset_at,"server_now":quota::server_now()}))
                            .unwrap(),
                        429,
                    )
                }
                Err(err) => (
                    Output::json(json!({"detail":err.to_string()})).unwrap(),
                    422,
                ),
            };
            let mut response = Response::from_data(output.1).with_status_code(status);
            let mut set = |name: &str, value: &str| {
                response.add_header(Header::from_bytes(name, value).unwrap())
            };
            set("Content-Type", output.0);
            set("Cache-Control", "no-store");
            set("X-Content-Type-Options", "nosniff");
            set("Referrer-Policy", "no-referrer");
            set("Content-Security-Policy","default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'");
            if home {
                set(
                    "Set-Cookie",
                    &format!("{cookie}; HttpOnly; SameSite=Strict; Path=/"),
                )
            }
            if output.0 == "application/zip" {
                set("Content-Disposition", "attachment; filename=cipher.zip")
            } else if path.starts_with("/api/export/") {
                let ext = match output.0 {
                    "application/json" => "json",
                    "text/html" => "html",
                    "text/csv" => "csv",
                    _ => "md",
                };
                set(
                    "Content-Disposition",
                    &format!("attachment; filename=answer.{ext}"),
                )
            }
            let _ = req.respond(response);
        }
    }
    fn request(&mut self, req: &mut Request) -> Res<Output> {
        let url = req.url().to_owned();
        let (path, qs) = url.split_once('?').unwrap_or((&url, ""));
        let q = query(qs)?;
        if !path.starts_with("/api/") {
            let (file, mime) = match path {
                "/" => ("index.html", "text/html; charset=utf-8"),
                "/style.css" => ("style.css", "text/css"),
                "/app.js" | "/config.js" | "/plotly.min.js" | "/cipher-delimited.js" | "/cipher-match.mjs" => {
                    (&path[1..], "application/javascript")
                }
                "/cipher-logo.svg" => ("cipher-logo.svg", "image/svg+xml"),
                "/ocean-reflection.svg" => ("ocean-reflection.svg", "image/svg+xml"),
                "/PublicSans-Variable-latin.woff2" | "/GeistMono-Variable.woff2" => {
                    (&path[1..], "font/woff2")
                }
                _ => return Err("Unknown asset".into()),
            };
            return Ok(Output(
                mime,
                fs::read(self.assets.join("cipher-ui").join(file))?,
            ));
        }
        let method = req.method().to_string();
        let kind = header(req, "Content-Type").to_string();
        let key_provider = path.strip_prefix("/api/settings/api-keys/");
        let max_body = if key_provider.is_some() {
            8192
        } else if path == "/api/profile" {
            1_100_000
        } else {
            54_000_000
        };
        let mut buf = vec![];
        req.as_reader().take(max_body + 1).read_to_end(&mut buf)?;
        if buf.len() as u64 > max_body {
            return Err("Request too large".into());
        }
        let mut body = json!({});
        let mut files = vec![];
        if let Some((_, boundary)) = kind.split_once("boundary=") {
            let stream = futures_lite::stream::once(Ok::<_, std::io::Error>(buf));
            let mut form = multer::Multipart::new(stream, boundary.trim_matches('"'));
            while let Some(field) = futures_lite::future::block_on(form.next_field())? {
                let key = field.name().unwrap_or("").to_owned();
                let filename = field.file_name().map(str::to_owned);
                let bytes = futures_lite::future::block_on(field.bytes())?.to_vec();
                if let Some(name) = filename {
                    workspace::leaf(&name)?;
                    files.push((name, bytes));
                } else {
                    let key = key.as_str();
                    let text = String::from_utf8(bytes)?;
                    if key == "options" {
                        body[key] = serde_json::from_str(&text)?
                    } else if key == "existing" {
                        body.as_object_mut()
                            .unwrap()
                            .entry(key)
                            .or_insert(json!([]))
                            .as_array_mut()
                            .ok_or("Invalid form")?
                            .push(json!(text))
                    } else {
                        body[key] = json!(text)
                    }
                }
            }
        } else if !buf.is_empty() {
            body = serde_json::from_slice(&buf)?;
        }
        if let Some(action) = path.strip_prefix("/api/auth/") {
            if method == "POST" && matches!(action, "logout" | "signup" | "password") {
                self.job = None;
                self.ws = None;
                self.grants.lock().unwrap().clear()
            }
            return Output::json(self.auth.handle(&method, action, &body)?);
        }
        let key = self.auth.key()?;
        if self.ws.is_none() {
            let root = self.home.join("workspaces").join(key);
            if self.auth.enabled()
                && !root.exists()
                && self.legacy.join(key).join("workspace.json").is_file()
            {
                Workspace::migrate(&self.legacy.join(key), &root, &self.assets)?;
            }
            self.ws = Some(Workspace::open(root, self.assets.clone())?);
        }
        let ws = self.ws.as_mut().unwrap();
        match (method.as_str(), path, key_provider) {
            ("GET", "/api/settings/api-keys", _) => return Output::json(provider_keys::inventory(ws)?),
            ("PUT", _, Some(provider)) => return Output::json(provider_keys::save(ws, provider, &body)?),
            ("DELETE", _, Some(provider)) => return Output::json(provider_keys::remove(ws, provider)?),
            _ => {}
        }
        if let Some(job) = self.job.as_mut() {
            if path.strip_prefix("/api/jobs/") == Some(&job.id)
                && matches!(method.as_str(), "GET" | "DELETE")
            {
                return Output::json(job.poll(ws, method == "DELETE"));
            }
            if method != "GET" && job.poll(ws, false)["status"] == "running" {
                return Err("Wait for the current job or cancel it first.".into());
            }
        }
        if method == "POST" && matches!(path, "/api/upload" | "/api/pipeline/run") {
            let route = if path == "/api/upload" {
                "jobs/import"
            } else {
                "jobs/pipeline"
            };
            let mut job = jobs::Job::start(ws, route, body, files)?;
            loop {
                let mut state = job.poll(ws, false);
                match string(&state["status"]) {
                    "running" => std::thread::sleep(std::time::Duration::from_millis(5)),
                    "completed" => return Output::json(state["result"].take()),
                    _ => return Err(string(&state["detail"]).to_owned().into()),
                }
            }
        }
        if method == "POST"
            && matches!(
                path,
                "/api/jobs/pipeline"
                    | "/api/jobs/studio"
                    | "/api/jobs/import"
                    | "/api/jobs/studio-project"
                    | "/api/jobs/studio-legacy"
            )
        {
            let job = jobs::Job::start(ws, &path[5..], body, files)?;
            let initial = job.status();
            self.job = Some(job);
            return Output::json(initial);
        }
        let connection_path = path.strip_prefix("/api/settings/connections");
        let result = match (method.as_str(), connection_path) {
            ("GET", Some("")) => Output::json(settings_connections::list(ws, &self.auth)),
            ("POST", Some("/postgresql/test")) => Output::json(self.auth.settings_connection(true)),
            ("POST", Some(suffix)) if suffix.ends_with("/test") => {
                settings_connections::test(ws, suffix.trim_matches('/').trim_end_matches("/test"), &body)
                    .and_then(Output::json)
            }
            ("PUT", Some(suffix)) => {
                settings_connections::save(ws, suffix.trim_matches('/'), &body).and_then(Output::json)
            }
            _ => ws.route(&method, &path[5..], &q, &body, files, &self.grants),
        };
        if method != "GET" && result.is_err() {
            // Discard partial in-memory changes before the next request.
            self.ws = None;
            return result;
        }
        if method != "GET" {
            if let Err(error) = ws.save() {
                self.ws = None;
                return Err(error);
            }
        }
        result
    }
}
