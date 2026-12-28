//! A toast can outlive the process. Pass only a random one-use ID through
//! Windows protocol activation, never a caller-supplied path or command.
use super::Target;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::{fs, path::Path, sync::Mutex, time::SystemTime};

pub(in crate::service) const SCHEME: &str = "pidesk-notification";
const LIMIT: usize = 64;
const LIFETIME: u64 = 7 * 24 * 60 * 60;
static WRITES: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
struct Launch {
    id: String,
    target: Target,
    expires: u64,
}

fn update<T>(profile: &Path, change: impl FnOnce(&mut Vec<Launch>, u64) -> T) -> Result<T> {
    let _guard = WRITES.lock().unwrap();
    let file = profile.join("notification-targets.json");
    let now = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)?
        .as_secs();
    let mut entries: Vec<Launch> = fs::read(&file)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    entries.retain(|entry| entry.expires > now);
    let result = change(&mut entries, now);
    crate::settings::write_atomic(&file, &serde_json::to_vec(&entries)?, Some(0o600))?;
    Ok(result)
}

pub(super) fn save(profile: &Path, target: Target) -> Result<String> {
    update(profile, |entries, now| {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let uri = format!("{SCHEME}://open/{id}");
        entries.push(Launch {
            id,
            target,
            expires: now + LIFETIME,
        });
        entries.drain(..entries.len().saturating_sub(LIMIT));
        uri
    })
}

pub(super) fn take(profile: &Path, arg: &str) -> Option<Target> {
    let id = arg.strip_prefix(SCHEME)?.strip_prefix("://open/")?;
    if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    update(profile, |entries, _| {
        let index = entries.iter().position(|entry| entry.id == id)?;
        Some(entries.remove(index).target)
    })
    .ok()?
}
