use super::{json, workspace::Workspace, Res, V};

struct Provider {
    id: &'static str,
    label: &'static str,
    env_var: &'static str,
}

const PROVIDERS: &[Provider] = &[
    Provider {
        id: "openai",
        label: "OpenAI",
        env_var: "OPENAI_API_KEY",
    },
    Provider {
        id: "anthropic",
        label: "Anthropic",
        env_var: "ANTHROPIC_API_KEY",
    },
    Provider {
        id: "nvidia",
        label: "NVIDIA",
        env_var: "NVIDIA_API_KEY",
    },
];

const MAX_KEY_BYTES: usize = 1024;

impl Provider {
    fn find(id: &str) -> Res<&'static Self> {
        PROVIDERS
            .iter()
            .find(|provider| provider.id == id)
            .ok_or_else(|| "Unknown API key provider".into())
    }

    fn environment_key(&self) -> Option<String> {
        std::env::var(self.env_var).ok().and_then(|value| {
            let trimmed = value.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_owned())
        })
    }

    fn status(&self, workspace: &Workspace) -> Res<V> {
        let stored = vault::read(workspace, self.id)?.is_some();
        let source = if stored {
            "saved"
        } else if self.environment_key().is_some() {
            "environment"
        } else {
            "none"
        };
        Ok(json!({"id": self.id, "label": self.label, "stored": stored, "source": source}))
    }
}

pub(super) fn inventory(workspace: &Workspace) -> Res<V> {
    let providers = PROVIDERS
        .iter()
        .map(|provider| provider.status(workspace))
        .collect::<Res<Vec<_>>>()?;
    Ok(json!({"available": cfg!(windows), "providers": providers}))
}

pub(super) fn save(workspace: &Workspace, id: &str, body: &V) -> Res<V> {
    let provider = Provider::find(id)?;
    let key = body["key"].as_str().unwrap_or_default().trim();
    if key.is_empty()
        || key.len() > MAX_KEY_BYTES
        || !key.bytes().all(|byte| byte.is_ascii_graphic())
    {
        return Err("Enter an API key of 1 to 1024 characters without spaces.".into());
    }
    vault::write(workspace, provider.id, key)?;
    provider.status(workspace)
}

pub(super) fn remove(workspace: &Workspace, id: &str) -> Res<V> {
    let provider = Provider::find(id)?;
    vault::remove(workspace, provider.id)?;
    provider.status(workspace)
}

pub(super) fn resolve(workspace: &Workspace, id: &str) -> Res<Option<String>> {
    let provider = Provider::find(id)?;
    let stored = vault::read(workspace, provider.id);
    match stored {
        Ok(Some(key)) => Ok(Some(key)),
        result => provider
            .environment_key()
            .map_or(result, |key| Ok(Some(key))),
    }
}

#[cfg(windows)]
mod vault {
    use super::{Res, Workspace};
    use sha2::{Digest, Sha256};
    use std::{io, os::windows::ffi::OsStrExt, ptr, slice};
    use windows_sys::Win32::{
        Foundation::ERROR_NOT_FOUND,
        Security::Credentials::{
            CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
            CRED_TYPE_GENERIC,
        },
    };

    fn target(workspace: &Workspace, provider: &str) -> Res<Vec<u16>> {
        let root = workspace.root.canonicalize()?;
        let mut digest = Sha256::new();
        for unit in root.as_os_str().encode_wide() {
            digest.update(unit.to_le_bytes());
        }
        let scope = digest.finalize();
        Ok(format!("Cipher:provider:{scope:x}:{provider}")
            .encode_utf16()
            .chain([0])
            .collect())
    }

    fn missing() -> bool {
        io::Error::last_os_error().raw_os_error() == Some(ERROR_NOT_FOUND as i32)
    }

    pub(super) fn read(workspace: &Workspace, provider: &str) -> Res<Option<String>> {
        let target = target(workspace, provider)?;
        let mut credential = ptr::null_mut();
        // CredReadW owns the buffer layout and allocates it on success.
        if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut credential) } == 0 {
            return if missing() {
                Ok(None)
            } else {
                Err("Could not read the API key from Windows Credential Manager.".into())
            };
        }
        // The blob is part of the returned allocation and remains valid until CredFree.
        let result = unsafe {
            let entry = &*credential;
            let size = entry.CredentialBlobSize as usize;
            if size == 0 || size > super::MAX_KEY_BYTES || entry.CredentialBlob.is_null() {
                None
            } else {
                let bytes = slice::from_raw_parts(entry.CredentialBlob, size);
                bytes
                    .iter()
                    .all(u8::is_ascii_graphic)
                    .then(|| String::from_utf8_lossy(bytes).into_owned())
            }
        };
        unsafe { CredFree(credential.cast()) };
        result
            .map(Some)
            .ok_or_else(|| "The saved API key is invalid. Replace it in Integrations.".into())
    }

    pub(super) fn write(workspace: &Workspace, provider: &str, key: &str) -> Res<()> {
        let mut target = target(workspace, provider)?;
        let mut bytes = key.as_bytes().to_vec();
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_mut_ptr(),
            CredentialBlobSize: bytes.len() as u32,
            CredentialBlob: bytes.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        // CredWriteW copies the pointed-to data synchronously.
        if unsafe { CredWriteW(&credential, 0) } == 0 {
            return Err("Could not save the API key in Windows Credential Manager.".into());
        }
        Ok(())
    }

    pub(super) fn remove(workspace: &Workspace, provider: &str) -> Res<()> {
        let target = target(workspace, provider)?;
        if unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 && !missing() {
            return Err("Could not remove the API key from Windows Credential Manager.".into());
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod vault {
    use super::{Res, Workspace};

    pub(super) fn read(_: &Workspace, _: &str) -> Res<Option<String>> {
        Ok(None)
    }

    pub(super) fn write(_: &Workspace, _: &str, _: &str) -> Res<()> {
        Err("Saving API keys is available in the Windows desktop app.".into())
    }

    pub(super) fn remove(_: &Workspace, _: &str) -> Res<()> {
        Err("Removing saved API keys is available in the Windows desktop app.".into())
    }
}
