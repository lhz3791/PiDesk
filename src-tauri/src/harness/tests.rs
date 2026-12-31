use super::*;

#[test]
fn incompatible_pi_keeps_its_version_but_cannot_start() {
    let mut rt = json!({"version":"1.2.3","nodeTooOld":true});
    let info = probe_one(HarnessId::Pi, Some(&rt)).to_json();
    assert_eq!(info["version"], "1.2.3");
    assert_eq!(info["missingReason"], "node-too-old");
    assert_eq!(info["available"], false);
    rt["nodeTooOld"] = json!(false);
    assert!(probe_one(HarnessId::Pi, Some(&rt)).available);
}

#[test]
fn session_ref_round_trips_and_validates() {
    let pi_ref = SessionRef::parse("/home/user/.pi/agent/sessions/a.jsonl").unwrap();
    assert_eq!(pi_ref.harness, HarnessId::Pi);
    assert_eq!(pi_ref.native_id, "/home/user/.pi/agent/sessions/a.jsonl");
    assert_eq!(pi_ref.format(), "/home/user/.pi/agent/sessions/a.jsonl");

    let oc_ref = SessionRef::parse("acp://opencode/ses_123").unwrap();
    assert_eq!(oc_ref.harness, HarnessId::OpenCode);
    assert_eq!(oc_ref.native_id, "ses_123");
    assert_eq!(oc_ref.format(), "acp://opencode/ses_123");

    let gk_ref = SessionRef::parse("acp://grok/g_123").unwrap();
    assert_eq!(gk_ref.harness, HarnessId::Grok);
    assert_eq!(gk_ref.native_id, "g_123");
    assert_eq!(gk_ref.format(), "acp://grok/g_123");

    assert!(SessionRef::parse("acp://unknown/ses_1").is_err());
    assert!(SessionRef::parse("acp://pi/a.jsonl").is_err());
    assert!(SessionRef::parse("acp://opencode/").is_err());
    assert!(SessionRef::parse("acp://opencode").is_err());
}

#[test]
fn opencode_version_classifier_rejects_desktop_gui_binary() {
    assert_eq!(
        classify_opencode_version_output("opencode-rune 2.6.6 (stable)\n"),
        Err("desktop-binary-only")
    );
    assert_eq!(
        classify_opencode_version_output("OpenCode-Rune 3.0.0"),
        Err("desktop-binary-only")
    );
    assert_eq!(
        classify_opencode_version_output("   \n"),
        Err("empty-version")
    );
    assert_eq!(
        classify_opencode_version_output("opencode 1.2.3\n"),
        Ok("opencode 1.2.3".to_owned())
    );
    assert_eq!(
        classify_opencode_version_output("1.2.3"),
        Ok("1.2.3".to_owned())
    );
    assert_eq!(
        classify_opencode_version_output("opencode v2.6.6\n"),
        Ok("opencode v2.6.6".to_owned())
    );
}

#[test]
fn spawn_spec_maps_curated_acp_harnesses() {
    let exe = Path::new("/usr/local/bin/opencode");
    assert_eq!(spawn_spec(HarnessId::OpenCode, exe).unwrap().1, vec!["acp"]);
    assert_eq!(
        spawn_spec(HarnessId::Grok, exe).unwrap().1,
        vec!["agent", "stdio"]
    );
    assert_eq!(
        spawn_spec(HarnessId::Gemini, exe).unwrap().1,
        vec!["--acp"]
    );
    assert!(spawn_spec(HarnessId::Claude, exe).unwrap().1.is_empty());
    assert!(spawn_spec(HarnessId::Codex, exe).unwrap().1.is_empty());
    assert!(spawn_spec(HarnessId::Pi, exe).is_err());
}

#[test]
fn quick_commit_requires_a_native_one_shot_command() {
    for id in HarnessId::VISIBLE {
        assert_eq!(capabilities_for(id)["quickCommit"], true);
    }
    for id in [HarnessId::Codex, HarnessId::Gemini, HarnessId::Claude] {
        assert_eq!(
            capabilities_for_protocol(id, HarnessProtocol::Acp)["quickCommit"],
            false
        );
    }
}

#[test]
fn codex_and_grok_capabilities_enable_rename_compact_and_config() {
    let caps = capabilities_for(HarnessId::Codex);
    assert_eq!(caps["directSteering"], true);
    assert_eq!(caps["steeringQueue"], false);
    assert_eq!(caps["renameSession"], true);
    assert_eq!(caps["deleteSession"], true);
    assert_eq!(caps["loadSession"], true);
    assert_eq!(caps["providerSettings"], true);
    assert_eq!(caps["mcpSettings"], true);
    assert_eq!(HarnessId::Codex.protocol(), HarnessProtocol::CodexAppServer);

    let grok = capabilities_for(HarnessId::Grok);
    assert_eq!(grok["renameSession"], true);
    assert_eq!(grok["deleteSession"], true);
    assert_eq!(grok["loadSession"], true);
    assert_eq!(grok["compact"], true);
    assert_eq!(grok["quickCommit"], true);
    assert_eq!(grok["providerSettings"], true);
    assert_eq!(grok["mcpSettings"], true);
    assert_eq!(HarnessId::Grok.protocol(), HarnessProtocol::Acp);
}

#[test]
fn probe_all_exposes_only_visible_harnesses() {
    let ids: Vec<&str> = probe_all(None)
        .into_iter()
        .filter_map(|v| {
            v["id"].as_str().map(|s| match s {
                "pi" => "pi",
                "opencode" => "opencode",
                "codex" => "codex",
                "grok" => "grok",
                "gemini" => "gemini",
                "claude" => "claude",
                _ => "other",
            })
        })
        .collect();
    assert_eq!(ids, vec!["pi", "opencode", "codex", "grok"]);
}

#[test]
fn codex_acp_fallback_advertises_acp_capabilities() {
    let probed = ProbedHarness {
        id: HarnessId::Codex,
        protocol: HarnessProtocol::Acp,
        available: true,
        executable: Some(PathBuf::from("/usr/bin/codex-acp")),
        version: None,
        missing_reason: None,
    };
    let payload = probed.to_json();
    assert_ne!(payload["capabilities"]["directSteering"], true);
    assert_eq!(payload["capabilities"]["renameSession"], false);
    assert_eq!(payload["capabilities"]["compact"], false);
}
