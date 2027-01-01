use serde_json::{json, Value as V};
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use table::Table;
mod analysis;
mod analyst;
mod api;
mod auth;
mod chart_history;
mod chat_options;
pub mod cli;
mod http;
mod jobs;
mod legacy_studio;
mod ml;
mod onnx;
mod profile;
mod profile_activity;
mod projects;
mod provider_keys;
mod providers;
mod quota;
mod registry;
mod remote_artifacts;
mod rules;
mod settings;
mod settings_connections;
#[cfg(windows)]
mod shell;
mod studio;
mod studio_history;
mod table;
#[cfg(test)]
mod tests;
mod tools;
mod workflow;
mod workspace;

type Res<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;
fn string(v: &V) -> &str {
    v.as_str().unwrap_or_default()
}
fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}
fn id() -> String {
    let mut b = [0; 16];
    getrandom::fill(&mut b).expect("Windows random source");
    format!("{:032x}", u128::from_le_bytes(b))
}
fn atomic(path: &Path, data: &[u8]) -> Res<()> {
    let parent = path.parent().ok_or("Invalid file path")?;
    fs::create_dir_all(parent)?;
    let tmp = parent.join(format!(".{}.tmp", id()));
    let mut out = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)?;
    let result = (|| -> Res<()> {
        out.write_all(data)?;
        out.sync_all()?;
        drop(out);
        fs::rename(&tmp, path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(tmp);
    }
    result
}
fn load(path: &Path, default: V) -> Res<V> {
    match fs::read(path) {
        Ok(b) => Ok(serde_json::from_slice(
            b.strip_prefix(&[239, 187, 191]).unwrap_or(&b),
        )?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(default),
        Err(e) => Err(e.into()),
    }
}
type Grants = Arc<Mutex<std::collections::HashMap<String, PathBuf>>>;
pub fn run() -> Res<()> {
    let base = PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("Missing LOCALAPPDATA")?);
    let home = base.join("CipherRust");
    fs::create_dir_all(&home)?;
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(home.join("desktop.lock"))?;
    lock.try_lock()
        .map_err(|_| "Cipher Rust is already running.")?;
    let app = env::current_exe()?.parent().unwrap().to_owned();
    let assets = if app.join("cipher-ui/index.html").is_file() {
        app
    } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
    };
    let grants = Grants::default();
    let server = tiny_http::Server::http("127.0.0.1:0")?;
    let origin = format!("http://{}", server.server_addr());
    let secret = format!("{}{}", id(), id());
    let url = format!("{origin}/?start={secret}");
    let engine = http::Engine::new(
        home.clone(),
        assets.clone(),
        grants.clone(),
        origin,
        secret,
        base.join("Cipher"),
    )?;
    #[cfg(windows)]
    let claim = engine.desktop_claim();
    std::thread::spawn(move || engine.serve(server));
    if env::args().any(|s| s == "--serve") {
        println!("{url}");
        std::io::stdout().flush()?;
        let mut line = String::new();
        std::io::stdin().read_line(&mut line)?;
        return Ok(());
    }
    #[cfg(windows)]
    return shell::open(url, home, assets.join("licenses"), grants, claim);
    #[cfg(not(windows))]
    Err("Use --serve on this platform".into())
}
