#![cfg_attr(windows, windows_subsystem = "windows")]

use std::{
    env, fs, io,
    process::{Command, ExitCode},
};

#[cfg(windows)]
fn alert(message: &str) {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(window: usize, text: *const u16, title: *const u16, flags: u32) -> i32;
    }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    unsafe {
        MessageBoxW(0, wide(message).as_ptr(), wide("Cipher").as_ptr(), 16);
    }
}

#[cfg(not(windows))]
fn alert(message: &str) {
    eprintln!("{message}");
}

fn run() -> io::Result<bool> {
    let exe = env::current_exe()?;
    let dir = exe.parent().unwrap();
    let development = cfg!(debug_assertions);
    let project = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let worker = if development {
        env::var_os("CIPHER_DEV_PYTHON")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|| project.join(".venv/Scripts/python.exe"))
    } else {
        dir.join("CipherRuntime.exe")
    };
    for path in [&worker, &dir.join("cipher_core.dll")] {
        if !path.is_file() {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                path.display().to_string(),
            ));
        }
    }
    let data = std::path::PathBuf::from(
        env::var_os("LOCALAPPDATA")
            .ok_or_else(|| io::Error::other("Missing local application data directory"))?,
    )
    .join("Cipher");
    let workspace = env::var_os("CIPHER_WORKSPACE_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| data.join("workspaces"));
    fs::create_dir_all(&workspace)?;
    let mut app = Command::new(worker);
    if development {
        app.env("CIPHER_DEV_PROFILE", "debug");
        app.current_dir(project).arg(project.join("desktop.py"));
        let mut imports = vec![project.join("src")];
        if let Some(path) = env::var_os("PYTHONPATH") {
            imports.extend(env::split_paths(&path));
        }
        app.env(
            "PYTHONPATH",
            env::join_paths(imports).map_err(io::Error::other)?,
        );
    }
    app.env("CIPHER_WORKSPACE_DIR", workspace)
        .env("CIPHER_NATIVE", "1")
        .env_remove("CIPHER_WORKSPACE_USERS");
    for (key, default) in [
        ("DTP_AGENT_PROVIDER", "local"),
        ("CIPHER_ENABLE_STUDIO", "1"),
    ] {
        if env::var_os(key).is_none() {
            app.env(key, default);
        }
    }
    Ok(app.status()?.success())
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(err) => {
            alert(&format!("Cipher could not start.\n{err}"));
            ExitCode::FAILURE
        }
    }
}
