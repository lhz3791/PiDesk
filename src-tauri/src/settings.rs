//! Native persistence for desktop UI settings, recent workspaces, and pi's
//! per-project trust store. Handling these directly in Rust avoids spawning a
//! one-shot Node helper for high-frequency UI actions (pinning, folding,
//! toggling theme/diff mode, and project trust checks).
use anyhow::{bail, Result};
use serde_json::{json, Map, Value};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    io::Write,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

const SETTINGS_FILE: &str = "desktop-settings.json";
const MAX_BOUNDED_PATHS: usize = 200;

const TRUST_REQUIRING_ENTRIES: &[&str] = &[
    "settings.json",
    "mcp.json",
    "extensions",
    "skills",
    "prompts",
    "themes",
    "SYSTEM.md",
    "APPEND_SYSTEM.md",
];

pub(crate) fn home_dir() -> PathBuf {
    if let Some(home) = env::var_os("HOME").filter(|v| !v.is_empty()) {
        return PathBuf::from(home);
    }
    #[cfg(windows)]
    {
        if let Some(profile) = env::var_os("USERPROFILE").filter(|v| !v.is_empty()) {
            return PathBuf::from(profile);
        }
        if let (Some(drive), Some(path)) = (env::var_os("HOMEDRIVE"), env::var_os("HOMEPATH")) {
            let mut combined = drive;
            combined.push(path);
            if !combined.is_empty() {
                return PathBuf::from(combined);
            }
        }
        return PathBuf::from(".");
    }
    #[cfg(not(windows))]
    PathBuf::from("/")
}

/// Remove the Windows `\\?\` extended-length prefix returned by `fs::canonicalize`
/// so canonical paths stay aligned with Node's `realpathSync` and pi's `trust.json`.
pub(crate) fn strip_verbatim(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path
}

fn pi_agent_dir() -> PathBuf {
    env::var_os("PI_AGENT_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home_dir().join(".pi").join("agent"))
}

fn canonical(path: &Path) -> PathBuf {
    fs::canonicalize(path)
        .map(strip_verbatim)
        .unwrap_or_else(|_| path.to_path_buf())
}

fn settings_path(profile: &Path) -> PathBuf {
    profile.join(SETTINGS_FILE)
}

fn is_string_list(value: &Value) -> bool {
    value
        .as_array()
        .is_some_and(|arr| arr.iter().all(Value::is_string))
}

fn bounded_paths(value: &Value) -> Vec<String> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| entry.as_str())
        .filter(|s| !s.is_empty())
        .take(MAX_BOUNDED_PATHS)
        .map(str::to_owned)
        .collect()
}

fn normalize_settings(value: Value) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(raw) = value.as_object() else {
        return out;
    };
    for key in ["lastCwd", "activeWorkspace", "locale", "theme", "diffMode"] {
        if let Some(s) = raw.get(key).and_then(Value::as_str) {
            out.insert(key.into(), Value::String(s.to_owned()));
        }
    }
    if let Some(arr) = raw.get("openWorkspaces").and_then(Value::as_array) {
        let filtered: Vec<Value> = arr
            .iter()
            .filter_map(|v| v.as_str().filter(|s| !s.is_empty()))
            .map(|s| Value::String(s.to_owned()))
            .collect();
        out.insert("openWorkspaces".into(), Value::Array(filtered));
    }
    if let Some(arr) = raw.get("recentCwds").and_then(Value::as_array) {
        let filtered: Vec<Value> = arr
            .iter()
            .filter_map(|v| v.as_str())
            .map(|s| Value::String(s.to_owned()))
            .collect();
        out.insert("recentCwds".into(), Value::Array(filtered));
    }
    for key in ["pinnedSessions", "foldedProjects"] {
        if let Some(v) = raw.get(key).filter(|v| is_string_list(v)) {
            out.insert(key.into(), json!(bounded_paths(v)));
        }
    }
    out
}

fn write_atomic(path: &Path, content: &[u8], mode: Option<u32>) -> Result<()> {
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(dir)?;
    let mut tmp = NamedTempFile::new_in(dir)?;
    tmp.write_all(content)?;
    tmp.flush()?;
    #[cfg(unix)]
    if let Some(bits) = mode {
        let _ = fs::set_permissions(tmp.path(), fs::Permissions::from_mode(bits));
    }
    #[cfg(not(unix))]
    let _ = mode;
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

/// Import local preferences once from the legacy `pidesk` profile if present.
fn maybe_import_legacy(profile: &Path) {
    let target = settings_path(profile);
    if target.exists() {
        return;
    }
    let Some(parent) = profile.parent() else {
        return;
    };
    let legacy = parent.join("pidesk").join(SETTINGS_FILE);
    let Ok(raw) = fs::read_to_string(&legacy) else {
        return;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return;
    };
    let normalized = normalize_settings(parsed);
    if let Ok(bytes) = serde_json::to_vec_pretty(&Value::Object(normalized)) {
        let _ = write_atomic(&target, &bytes, Some(0o600));
    }
}

fn read_settings(profile: &Path) -> Map<String, Value> {
    maybe_import_legacy(profile);
    fs::read_to_string(settings_path(profile))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .map(normalize_settings)
        .unwrap_or_default()
}

fn write_settings(profile: &Path, map: &Map<String, Value>) {
    if let Ok(bytes) = serde_json::to_vec_pretty(&Value::Object(map.clone())) {
        let _ = write_atomic(&settings_path(profile), &bytes, Some(0o600));
    }
}

fn pick_str<'a>(value: Option<&'a str>, allowed: &[&str], fallback: &'a str) -> &'a str {
    match value {
        Some(v) if allowed.contains(&v) => v,
        _ => fallback,
    }
}

fn ui_from_map(map: &Map<String, Value>) -> Value {
    let locale = pick_str(map.get("locale").and_then(Value::as_str), &["zh", "en"], "zh");
    let theme = pick_str(
        map.get("theme").and_then(Value::as_str),
        &["light", "dark"],
        "light",
    );
    let diff_mode = pick_str(
        map.get("diffMode").and_then(Value::as_str),
        &["unified", "split"],
        "unified",
    );
    let pinned = map
        .get("pinnedSessions")
        .filter(|v| is_string_list(v))
        .map(bounded_paths)
        .unwrap_or_default();
    let folded = map
        .get("foldedProjects")
        .filter(|v| is_string_list(v))
        .map(bounded_paths)
        .unwrap_or_default();
    json!({
        "locale": locale,
        "theme": theme,
        "diffMode": diff_mode,
        "pinnedSessions": pinned,
        "foldedProjects": folded,
    })
}

pub fn get_ui_settings(profile: &Path) -> Value {
    ui_from_map(&read_settings(profile))
}

pub fn patch_ui_settings(profile: &Path, patch: &Value) -> Value {
    let mut stored = read_settings(profile);
    let current = ui_from_map(&stored);
    let obj = patch.as_object();

    let locale = pick_str(
        obj.and_then(|m| m.get("locale")).and_then(Value::as_str),
        &["zh", "en"],
        current["locale"].as_str().unwrap_or("zh"),
    )
    .to_owned();
    let theme = pick_str(
        obj.and_then(|m| m.get("theme")).and_then(Value::as_str),
        &["light", "dark"],
        current["theme"].as_str().unwrap_or("light"),
    )
    .to_owned();
    let diff_mode = pick_str(
        obj.and_then(|m| m.get("diffMode")).and_then(Value::as_str),
        &["unified", "split"],
        current["diffMode"].as_str().unwrap_or("unified"),
    )
    .to_owned();
    let pinned = obj
        .and_then(|m| m.get("pinnedSessions"))
        .filter(|v| is_string_list(v))
        .map(bounded_paths)
        .unwrap_or_else(|| bounded_paths(&current["pinnedSessions"]));
    let folded = obj
        .and_then(|m| m.get("foldedProjects"))
        .filter(|v| is_string_list(v))
        .map(bounded_paths)
        .unwrap_or_else(|| bounded_paths(&current["foldedProjects"]));

    stored.insert("locale".into(), Value::String(locale));
    stored.insert("theme".into(), Value::String(theme));
    stored.insert("diffMode".into(), Value::String(diff_mode));
    stored.insert("pinnedSessions".into(), json!(pinned));
    stored.insert("foldedProjects".into(), json!(folded));
    write_settings(profile, &stored);

    ui_from_map(&stored)
}

pub fn list_recent_workspaces(profile: &Path) -> Value {
    let stored = read_settings(profile);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    if let Some(arr) = stored.get("recentCwds").and_then(Value::as_array) {
        for entry in arr.iter().filter_map(Value::as_str) {
            if !entry.is_empty() && Path::new(entry).exists() && seen.insert(entry.to_owned()) {
                out.push(Value::String(entry.to_owned()));
            }
        }
    }
    Value::Array(out)
}

pub fn forget_recent_workspace(profile: &Path, target: &str) -> Value {
    let mut stored = read_settings(profile);
    let next: Vec<Value> = stored
        .get("recentCwds")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|entry| *entry != target)
        .map(|entry| Value::String(entry.to_owned()))
        .collect();
    stored.insert("recentCwds".into(), Value::Array(next));
    write_settings(profile, &stored);
    list_recent_workspaces(profile)
}

fn read_trust_store_in(agent_dir: &Path) -> BTreeMap<String, Value> {
    let path = agent_dir.join("trust.json");
    let Ok(raw) = fs::read_to_string(&path) else {
        return BTreeMap::new();
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) else {
        return BTreeMap::new();
    };
    map.into_iter()
        .filter(|(_, v)| v.is_boolean() || v.is_null())
        .collect()
}

fn has_trust_requiring_resources(cwd: &Path) -> bool {
    let home_skills = canonical(&home_dir()).join(".agents").join("skills");
    let mut current = canonical(cwd);
    let pi_dir = current.join(".pi");
    if TRUST_REQUIRING_ENTRIES
        .iter()
        .any(|entry| pi_dir.join(entry).exists())
    {
        return true;
    }
    loop {
        let skills = current.join(".agents").join("skills");
        if skills != home_skills && skills.exists() {
            return true;
        }
        let Some(parent) = current.parent() else {
            return false;
        };
        if parent == current {
            return false;
        }
        current = parent.to_path_buf();
    }
}

fn saved_project_trust_in(agent_dir: &Path, cwd: &Path) -> Option<bool> {
    let store = read_trust_store_in(agent_dir);
    let mut current = canonical(cwd);
    loop {
        if let Some(key) = current.to_str() {
            if let Some(b) = store.get(key).and_then(Value::as_bool) {
                return Some(b);
            }
        }
        let Some(parent) = current.parent() else {
            return None;
        };
        if parent == current {
            return None;
        }
        current = parent.to_path_buf();
    }
}

fn get_project_trust_in(agent_dir: &Path, cwd: &str) -> Value {
    let path = Path::new(cwd);
    let saved = saved_project_trust_in(agent_dir, path);
    let needs_decision = has_trust_requiring_resources(path);
    // Only an undecided project is session-only; saved true/false must not re-prompt.
    json!({
        "cwd": cwd, "saved": saved, "needsDecision": needs_decision,
        "sessionOnly": needs_decision && saved.is_none(),
    })
}

pub fn get_project_trust(cwd: &str) -> Value {
    get_project_trust_in(&pi_agent_dir(), cwd)
}

fn set_project_trust_in(agent_dir: &Path, cwd: &str, decision: &Value) -> Result<Value> {
    let decision_opt = match decision {
        Value::Bool(b) => Some(*b),
        Value::Null => None,
        _ => bail!("Expected boolean or null trust decision"),
    };
    let path = agent_dir.join("trust.json");
    let mut store = read_trust_store_in(agent_dir);
    let key = canonical(Path::new(cwd)).to_string_lossy().into_owned();
    match decision_opt {
        Some(b) => { store.insert(key, Value::Bool(b)); }
        None => { store.remove(&key); }
    }
    let mut serialized = serde_json::to_string_pretty(&store)?;
    serialized.push('\n');
    write_atomic(&path, serialized.as_bytes(), None)?;
    Ok(json!(saved_project_trust_in(agent_dir, Path::new(cwd))))
}

pub fn set_project_trust(cwd: &str, decision: &Value) -> Result<Value> {
    set_project_trust_in(&pi_agent_dir(), cwd, decision)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn ui_settings_round_trip_and_preserve_workspace_fields() {
        let dir = tempdir().unwrap();
        let initial = json!({
            "lastCwd": "/tmp/work",
            "openWorkspaces": ["/tmp/work"],
            "recentCwds": ["/tmp/work"],
            "locale": "invalid",
            "pinnedSessions": ["", "/a.jsonl"]
        });
        fs::write(
            settings_path(dir.path()),
            serde_json::to_vec_pretty(&initial).unwrap(),
        )
        .unwrap();

        let defaults = get_ui_settings(dir.path());
        assert_eq!(defaults["locale"], "zh");
        assert_eq!(defaults["theme"], "light");
        assert_eq!(defaults["diffMode"], "unified");
        assert_eq!(defaults["pinnedSessions"], json!(["/a.jsonl"]));

        let updated = patch_ui_settings(
            dir.path(),
            &json!({"locale": "en", "theme": "dark", "foldedProjects": ["/tmp/work"]}),
        );
        assert_eq!(updated["locale"], "en");
        assert_eq!(updated["theme"], "dark");
        assert_eq!(updated["pinnedSessions"], json!(["/a.jsonl"]));
        assert_eq!(updated["foldedProjects"], json!(["/tmp/work"]));

        // Workspace fields must survive a UI settings patch.
        let stored = read_settings(dir.path());
        assert_eq!(stored.get("lastCwd"), Some(&json!("/tmp/work")));
        assert_eq!(stored.get("openWorkspaces"), Some(&json!(["/tmp/work"])));
    }

    #[test]
    fn ignores_retired_shell_encoding_preference() {
        let dir = tempdir().unwrap();
        let path = settings_path(dir.path());
        fs::write(&path, r#"{"autoShellEncoding":false,"theme":"dark"}"#).unwrap();
        assert!(get_ui_settings(dir.path()).get("autoShellEncoding").is_none());
        let result = patch_ui_settings(dir.path(), &json!({"autoShellEncoding":true}));
        assert_eq!(result["theme"], "dark");
        assert!(result.get("autoShellEncoding").is_none());
        let saved: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert!(saved.get("autoShellEncoding").is_none());
    }

    #[test]
    fn recent_workspaces_filters_missing_and_forgets_exact_entry() {
        let dir = tempdir().unwrap();
        let existing = dir.path().join("proj");
        fs::create_dir(&existing).unwrap();
        let existing_str = existing.to_string_lossy().into_owned();
        let initial = json!({
            "recentCwds": [&existing_str, "/nonexistent/pidesk/path", &existing_str]
        });
        fs::write(
            settings_path(dir.path()),
            serde_json::to_vec_pretty(&initial).unwrap(),
        )
        .unwrap();

        assert_eq!(list_recent_workspaces(dir.path()), json!([&existing_str]));
        assert_eq!(
            forget_recent_workspace(dir.path(), &existing_str),
            json!([])
        );
    }

    #[test]
    fn project_trust_session_only_clears_after_persisted_decision() {
        let dir = tempdir().unwrap();
        let (agent, proj, bare) = (dir.path().join("agent"), dir.path().join("proj"), dir.path().join("bare"));
        fs::create_dir_all(proj.join(".pi")).unwrap();
        fs::write(proj.join(".pi/settings.json"), "{}").unwrap();
        fs::create_dir_all(&bare).unwrap();
        let (p, b) = (proj.to_string_lossy(), bare.to_string_lossy());
        assert_eq!(get_project_trust_in(&agent, &b)["sessionOnly"], false);
        assert_eq!(get_project_trust_in(&agent, &b)["needsDecision"], false);
        let undecided = get_project_trust_in(&agent, &p);
        assert_eq!((&undecided["saved"], &undecided["needsDecision"], &undecided["sessionOnly"]), (&Value::Null, &json!(true), &json!(true)));
        assert_eq!(set_project_trust_in(&agent, &p, &json!(true)).unwrap(), json!(true));
        let allowed = get_project_trust_in(&agent, &p);
        assert_eq!((&allowed["saved"], &allowed["needsDecision"], &allowed["sessionOnly"]), (&json!(true), &json!(true), &json!(false)));
        assert_eq!(set_project_trust_in(&agent, &p, &json!(false)).unwrap(), json!(false));
        let denied = get_project_trust_in(&agent, &p);
        assert_eq!((&denied["saved"], &denied["needsDecision"], &denied["sessionOnly"]), (&json!(false), &json!(true), &json!(false)));
        assert_eq!(set_project_trust_in(&agent, &p, &Value::Null).unwrap(), Value::Null);
        assert_eq!(get_project_trust_in(&agent, &p)["sessionOnly"], true);
    }
}
