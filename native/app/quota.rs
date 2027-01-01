use super::*;
use std::fmt;

const LIMIT: u64 = 100_000;
const WINDOW_MS: i64 = 5 * 60 * 60 * 1000;
const FILE: &str = "token-window.json";

#[derive(Debug)]
pub(super) struct Exhausted {
    pub reset_at: i64,
}

impl fmt::Display for Exhausted {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Token allowance exhausted. Try again when your 5-hour window resets.")
    }
}

impl std::error::Error for Exhausted {}

#[derive(Debug)]
pub(super) struct SaveError(Box<dyn std::error::Error + Send + Sync>);

impl fmt::Display for SaveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Could not save token usage")
    }
}

impl std::error::Error for SaveError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(self.0.as_ref())
    }
}

#[derive(Default)]
struct Window {
    used: u64,
    reset_at: Option<i64>,
}

impl Window {
    fn read(root: &Path, server_now: i64) -> Res<Self> {
        let saved = load(&root.join(FILE), V::Null)?;
        if saved.is_null() {
            return Ok(Self::default());
        }
        let used = saved["used"].as_u64().ok_or("Invalid token usage record")?;
        let reset_at = saved["reset_at"].as_i64().ok_or("Invalid token reset time")?;
        if reset_at <= server_now {
            return Ok(Self::default());
        }
        Ok(Self {
            used,
            reset_at: Some(reset_at),
        })
    }
}

pub(super) fn server_now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

// Studio jobs work with cloned workspaces and can finish after cancellation.
// Hold this workspace-specific lock from admission until all usage is recorded.
pub(super) struct Admission {
    root: PathBuf,
    _lock: fs::File,
}

impl Admission {
    pub(super) fn require_available(&self) -> Res<()> {
        let window = Window::read(&self.root, server_now())?;
        if let Some(reset_at) = window.reset_at.filter(|_| window.used >= LIMIT) {
            return Err(Exhausted { reset_at }.into());
        }
        Ok(())
    }

    pub(super) fn record(&self, used: u64) -> Res<()> {
        if used == 0 {
            return Ok(());
        }
        let write = || -> Res<()> {
            let now = server_now();
            let window = Window::read(&self.root, now)?;
            let reset_at = window.reset_at.unwrap_or(now + WINDOW_MS);
            // Provider usage is known after inference. An admitted request is
            // charged in full even if its final debit crosses the allowance.
            let total = window.used.saturating_add(used);
            atomic(
                &self.root.join(FILE),
                &serde_json::to_vec(&json!({"used":total,"reset_at":reset_at}))?,
            )
        };
        write().map_err(|error| SaveError(error).into())
    }
}

impl workspace::Workspace {
    pub(super) fn quota(&self) -> Res<V> {
        let now = server_now();
        let window = Window::read(&self.root, now)?;
        Ok(json!({
            "used":window.used,"limit":LIMIT,"reset_at":window.reset_at,
            "server_now":now,"window_ms":WINDOW_MS,"exhausted":window.used >= LIMIT
        }))
    }

    pub(super) fn admit_tokens(&self) -> Res<Admission> {
        let lock = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.root.join("token-window.lock"))?;
        lock.lock()?;
        let admission = Admission {
            root: self.root.clone(),
            _lock: lock,
        };
        admission.require_available()?;
        Ok(admission)
    }
}
