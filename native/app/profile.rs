use super::*;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use workspace::Workspace;

const AVATAR_MAX_BYTES: usize = 1024 * 1024;
const AVATAR_MAX_EDGE: u32 = 512;

fn is_profile_png(data: &[u8]) -> bool {
    if data.len() < 45
        || data.len() > AVATAR_MAX_BYTES
        || !data.starts_with(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
        || !matches!(data[24..29], [8, 2 | 6, 0, 0, 0])
    {
        return false;
    }

    let width = u32::from_be_bytes(data[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(data[20..24].try_into().unwrap());
    if !(1..=AVATAR_MAX_EDGE).contains(&width) || !(1..=AVATAR_MAX_EDGE).contains(&height) {
        return false;
    }

    let mut chunks = &data[33..];
    let mut has_image_data = false;
    while chunks.len() >= 12 {
        let size = u32::from_be_bytes(chunks[..4].try_into().unwrap()) as usize;
        if size > chunks.len() - 12 || !chunks[4..8].iter().all(u8::is_ascii_alphabetic) {
            return false;
        }
        let rest = &chunks[12 + size..];
        match &chunks[4..8] {
            b"IHDR" | b"acTL" | b"fcTL" | b"fdAT" => return false,
            b"IDAT" => has_image_data |= size > 0,
            b"IEND" => return has_image_data && size == 0 && rest.is_empty(),
            _ => {}
        }
        chunks = rest;
    }
    false
}

impl Workspace {
    pub(super) fn profile_identity(&self) -> V {
        json!({
            "display_name": string(&self.state["preferences"]["display_name"]),
            "has_avatar": self.state.get("profile_avatar").and_then(V::as_str).is_some(),
            "avatar_version": self.state["profile_avatar_version"],
        })
    }

    pub(super) fn set_profile_identity(
        &mut self,
        body: &V,
        files: Vec<(String, Vec<u8>)>,
    ) -> Res<V> {
        let name = body
            .get("display_name")
            .map(|value| {
                let name = value.as_str().ok_or("Enter a display name as text.")?;
                if name.chars().count() > 80 || name.chars().any(char::is_control) {
                    return Err("Use up to 80 characters for your display name.");
                }
                Ok(name.split_whitespace().collect::<Vec<_>>().join(" "))
            })
            .transpose()?;
        let remove_avatar = body
            .get("remove_avatar")
            .map(|value| {
                value
                    .as_bool()
                    .ok_or("Choose whether to remove the avatar.")
            })
            .transpose()?
            .unwrap_or(false);

        let avatar = match files.as_slice() {
            [] => None,
            [(_, data)] if !remove_avatar && is_profile_png(data) => Some(STANDARD.encode(data)),
            _ => {
                return Err(
                    "Choose one static PNG avatar, up to 512 × 512 pixels and 1 MiB.".into(),
                )
            }
        };

        if let Some(name) = name {
            self.state["preferences"]["display_name"] = json!(name);
        }
        if let Some(avatar) = avatar {
            self.state["profile_avatar"] = json!(avatar);
            self.state["profile_avatar_version"] = json!(id());
        } else if remove_avatar {
            let profile = self.state.as_object_mut().unwrap();
            profile.remove("profile_avatar");
            profile.remove("profile_avatar_version");
        }
        Ok(self.profile_identity())
    }

    pub(super) fn profile_avatar(&self) -> Res<http::Output> {
        let encoded = self.state["profile_avatar"]
            .as_str()
            .ok_or("No profile avatar is set.")?;
        if encoded.len() > 4 * AVATAR_MAX_BYTES.div_ceil(3) {
            return Err("Invalid profile avatar.".into());
        }
        let image = STANDARD.decode(encoded)?;
        if !is_profile_png(&image) {
            return Err("Invalid profile avatar.".into());
        }
        Ok(http::Output("image/png", image))
    }
}
