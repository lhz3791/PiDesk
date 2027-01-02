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
fn default_harness_persists_and_falls_back_to_pi() {
    let dir = tempdir().unwrap();
    assert_eq!(get_ui_settings(dir.path())["defaultHarness"], "pi");
    let saved = patch_ui_settings(dir.path(), &json!({"defaultHarness": "opencode"}));
    assert_eq!(saved["defaultHarness"], "opencode");
    assert_eq!(get_ui_settings(dir.path())["defaultHarness"], "opencode");
    let invalid = patch_ui_settings(dir.path(), &json!({"defaultHarness": "custom-exec"}));
    assert_eq!(invalid["defaultHarness"], "opencode");
    fs::write(settings_path(dir.path()), r#"{"defaultHarness":"evil"}"#).unwrap();
    assert_eq!(get_ui_settings(dir.path())["defaultHarness"], "pi");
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

#[test]
fn remember_workspace_deduplicates_caps_and_preserves_open_order() {
    let dir = tempdir().unwrap();
    let initial = json!({
        "openWorkspaces": ["/w1", "/w2"],
        "recentCwds": ["/w1", "/w2", "/w3", "/w4", "/w5", "/w6", "/w7", "/w8"]
    });
    fs::write(
        settings_path(dir.path()),
        serde_json::to_vec_pretty(&initial).unwrap(),
    )
    .unwrap();

    remember_workspace(dir.path(), "/w3");
    let stored = read_settings(dir.path());
    assert_eq!(stored.get("lastCwd"), Some(&json!("/w3")));
    assert_eq!(stored.get("activeWorkspace"), Some(&json!("/w3")));
    assert_eq!(stored.get("openWorkspaces"), Some(&json!(["/w1", "/w2", "/w3"])));
    assert_eq!(
        stored.get("recentCwds"),
        Some(&json!(["/w3", "/w1", "/w2", "/w4", "/w5", "/w6", "/w7", "/w8"]))
    );

    remember_workspace(dir.path(), "/w9");
    let stored = read_settings(dir.path());
    assert_eq!(
        stored.get("recentCwds"),
        Some(&json!(["/w9", "/w3", "/w1", "/w2", "/w4", "/w5", "/w6", "/w7"]))
    );
    assert_eq!(
        stored.get("openWorkspaces"),
        Some(&json!(["/w1", "/w2", "/w3", "/w9"]))
    );
}

#[test]
fn startup_prewarm_target_selects_only_opencode_or_grok_with_existing_dir() {
    let dir = tempdir().unwrap();
    let ws = dir.path().join("workspace");
    fs::create_dir(&ws).unwrap();
    let ws_str = ws.to_string_lossy().into_owned();

    // Missing or Pi/Codex default harness returns None.
    assert!(startup_prewarm_target(dir.path()).is_none());
    for h in ["pi", "codex"] {
        fs::write(
            settings_path(dir.path()),
            serde_json::to_vec(&json!({"defaultHarness": h, "activeWorkspace": &ws_str})).unwrap(),
        )
        .unwrap();
        assert!(startup_prewarm_target(dir.path()).is_none());
    }

    // Non-existent directory returns None.
    fs::write(
        settings_path(dir.path()),
        serde_json::to_vec(&json!({
            "defaultHarness": "opencode",
            "activeWorkspace": "/nonexistent/pidesk/workspace"
        }))
        .unwrap(),
    )
    .unwrap();
    assert!(startup_prewarm_target(dir.path()).is_none());

    // OpenCode via activeWorkspace and Grok via openWorkspaces / lastCwd.
    fs::write(
        settings_path(dir.path()),
        serde_json::to_vec(&json!({"defaultHarness": "opencode", "activeWorkspace": &ws_str}))
            .unwrap(),
    )
    .unwrap();
    assert_eq!(
        startup_prewarm_target(dir.path()),
        Some((crate::harness::HarnessId::OpenCode, ws_str.clone()))
    );

    fs::write(
        settings_path(dir.path()),
        serde_json::to_vec(&json!({"defaultHarness": "grok", "openWorkspaces": [&ws_str]})).unwrap(),
    )
    .unwrap();
    assert_eq!(
        startup_prewarm_target(dir.path()),
        Some((crate::harness::HarnessId::Grok, ws_str.clone()))
    );

    fs::write(
        settings_path(dir.path()),
        serde_json::to_vec(&json!({"defaultHarness": "grok", "lastCwd": &ws_str})).unwrap(),
    )
    .unwrap();
    assert_eq!(
        startup_prewarm_target(dir.path()),
        Some((crate::harness::HarnessId::Grok, ws_str))
    );
}
