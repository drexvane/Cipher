use super::*;
use workspace::Workspace;

enum ValueRule {
    Choice(&'static [&'static str]),
    Boolean(bool),
    Number { default: u64, min: u64, max: u64 },
    Text { max: usize, model: bool },
    ChatId,
}

impl ValueRule {
    fn default_value(&self) -> V {
        match self {
            Self::Choice(options) => json!(options[0]),
            Self::Boolean(value) => json!(value),
            Self::Number { default, .. } => json!(default),
            Self::Text { .. } => json!(""),
            Self::ChatId => V::Null,
        }
    }

    fn accepts(&self, value: &V) -> bool {
        match self {
            Self::Choice(options) => value.as_str().is_some_and(|text| options.contains(&text)),
            Self::Boolean(_) => value.is_boolean(),
            Self::Number { min, max, .. } => value.as_u64().is_some_and(|n| (*min..=*max).contains(&n)),
            Self::Text { max, model } => value.as_str().is_some_and(|value| {
                value.chars().count() <= *max && (!model || value.bytes().all(|ch| {
                    ch.is_ascii_alphanumeric() || b":-._/".contains(&ch)
                }))
            }),
            Self::ChatId => value.is_null()
                || value.as_str().is_some_and(|id| id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit())),
        }
    }
}

use ValueRule::{Boolean, ChatId, Choice, Number, Text};
const VIEWS: &[&str] = &["home", "datasets", "charts", "pipelines", "studio", "workspace"];
const FIELDS: &[(&str, &str, ValueRule)] = &[
    ("general", "startup_view", Choice(VIEWS)),
    ("general", "restore_view", Boolean(false)),
    ("general", "last_view", Choice(VIEWS)),
    ("general", "restore_chat", Boolean(false)),
    ("general", "last_chat", ChatId),
    ("general", "notifications", Boolean(true)),
    ("appearance", "theme", Choice(&["dark", "light", "system"])),
    ("appearance", "accent", Choice(&["frost", "blue", "violet", "mint"])),
    ("appearance", "density", Choice(&["comfortable", "compact"])),
    ("appearance", "interface_size", Choice(&["default", "small", "large"])),
    ("appearance", "editor_size", Number { default: 13, min: 12, max: 24 }),
    ("appearance", "sidebar", Choice(&["remember", "expanded", "collapsed"])),
    ("appearance", "motion", Choice(&["system", "reduced"])),
    ("ai", "ai_provider", Choice(&["runtime", "ollama", "openai", "anthropic", "nvidia"])),
    ("ai", "ai_cloud_model", Text { max: 200, model: true }),
    ("ai", "ai_instructions", Text { max: 1000, model: false }),
    ("ai", "ollama_temperature", Choice(&["default", "precise", "balanced", "creative"])),
    ("ai", "use_chat_history", Boolean(true)),
    ("ai", "web_default", Boolean(false)),
    ("privacy", "allow_web", Boolean(true)),
    ("privacy", "allow_external_ai", Boolean(true)),
    ("data", "preview_rows", Number { default: 500, min: 25, max: 500 }),
    ("data", "csv_delimiter", Choice(&[",", ";", "tab", "pipe"])),
    ("data", "canvas_grid", Boolean(true)),
    ("data", "canvas_snap", Boolean(false)),
    ("data", "canvas_zoom", Number { default: 100, min: 25, max: 200 }),
];

impl Workspace {
    pub(super) fn setting(&self, key: &str) -> V {
        let Some((_, _, rule)) = FIELDS.iter().find(|(_, name, _)| *name == key) else {
            return V::Null;
        };
        self.state["preferences"]
            .get(key)
            .filter(|value| rule.accepts(value))
            .cloned()
            .unwrap_or_else(|| rule.default_value())
    }

    pub(super) fn settings_preferences(&self) -> V {
        V::Object(FIELDS.iter().map(|(_, key, _)| ((*key).into(), self.setting(key))).collect())
    }

    pub(super) fn set_settings_preferences(&mut self, patch: &V) -> Res<V> {
        let patch = patch.as_object().ok_or("Provide settings as an object")?;
        for (key, value) in patch {
            let (_, _, rule) = FIELDS.iter().find(|(_, name, _)| *name == key)
                .ok_or_else(|| format!("Unknown setting: {key}"))?;
            if !rule.accepts(value) {
                return Err(format!("Invalid value for {key}").into());
            }
        }
        for (key, value) in patch {
            self.state["preferences"][key] = value.clone();
        }
        Ok(self.settings_preferences())
    }

    pub(super) fn reset_settings_preferences(&mut self, tab: &str) -> Res<V> {
        let section = match tab {
            "account" | "account-privacy" => "privacy",
            "data-pipelines" => "data",
            "ai-usage" => "ai",
            other => other,
        };
        if !FIELDS.iter().any(|(group, _, _)| *group == section) {
            return Err("There are no preferences to reset for this tab".into());
        }
        let map = self.state["preferences"].as_object_mut().ok_or("Invalid saved preferences")?;
        for (_, key, _) in FIELDS.iter().filter(|(group, _, _)| *group == section) {
            map.remove(*key);
        }
        Ok(self.settings_preferences())
    }

    pub(super) fn settings_info(&self) -> V {
        let app_data = env::var_os("LOCALAPPDATA").map(|root| PathBuf::from(root).join("CipherRust"));
        #[cfg(target_os = "windows")]
        let webview_version = wry::webview_version().ok();
        #[cfg(not(target_os = "windows"))]
        let webview_version: Option<String> = None;
        json!({
            "application": "Cipher",
            "version": env!("CARGO_PKG_VERSION"),
            "build": if cfg!(debug_assertions) { "Debug" } else { "Release" },
            "platform": env::consts::OS,
            "architecture": env::consts::ARCH,
            "runtime": "Rust",
            "webview_version": webview_version,
            "workspace_path": self.root,
            "working_folder": self.folder,
            "app_data_path": app_data,
            "license_available": self.assets.join("licenses").is_dir(),
            "storage_bytes": workspace_bytes(&self.root).ok()
        })
    }
}

fn workspace_bytes(root: &Path) -> Res<u64> {
    use std::collections::HashSet;

    let root = root.canonicalize()?;
    let mut directories = vec![root.clone()];
    let mut visited = HashSet::new();
    let mut bytes = 0u64;
    let mut entries = 0usize;
    while let Some(dir) = directories.pop() {
        if !visited.insert(dir.clone()) {
            continue;
        }
        for entry in dir.read_dir()? {
            entries += 1;
            if entries > 50_000 {
                return Err("Workspace storage measurement exceeded the entry limit".into());
            }
            let entry = entry?;
            let kind = entry.file_type()?;
            if kind.is_dir() {
                let child = entry.path().canonicalize()?;
                if child.starts_with(&root) {
                    directories.push(child);
                }
            } else if kind.is_file() {
                bytes = bytes.saturating_add(entry.metadata()?.len());
            }
        }
    }
    Ok(bytes)
}
