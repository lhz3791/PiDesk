use super::*;

#[test]
fn maps_models_config_options_and_effort_fallback() {
    let mut p = CodexProjector::new();
    p.load_models(&json!({
        "data": [
            {
                "id": "gpt-6.3-astra",
                "model": "gpt-6.3-astra",
                "displayName": "GPT-6.3-Astra",
                "defaultReasoningEffort": "high",
                "supportedReasoningEfforts": [
                    {"reasoningEffort": "low"},
                    {"reasoningEffort": "high"},
                    {"reasoningEffort": "xhigh"},
                ],
                "inputModalities": ["text", "image"]
            },
            {
                "id": "gpt-mini",
                "model": "gpt-mini",
                "displayName": "GPT Mini",
                "defaultReasoningEffort": "low",
                "supportedReasoningEfforts": [{"reasoningEffort": "low"}]
            },
            { "id": "hidden-m", "model": "hidden-m", "hidden": true }
        ]
    }));
    p.apply_thread_settings(&json!({
        "modelProvider": "openai",
        "model": "gpt-6.3-astra",
        "reasoningEffort": "xhigh",
        "approvalPolicy": "on-request",
        "sandbox": {"type": "workspaceWrite"}
    }));
    assert_eq!(p.extract_models().as_array().unwrap().len(), 2);
    assert_eq!(p.current_thinking_level(), "xhigh");
    p.set_model("gpt-mini");
    assert_eq!(p.current_effort, "low");
    p.set_config_option("sandbox", "read-only");
    assert!(p.sandbox_overridden);
    assert_eq!(p.sandbox_policy_value(), json!({"type": "readOnly"}));
}

#[test]
fn projects_live_deltas_tools_replay_and_approvals() {
    let mut p = CodexProjector::new();
    p.current_model = "gpt-6.3-astra".to_owned();
    let start = p.record_user_prompt("check git", None);
    assert_eq!(start[0]["type"], "agent_start");
    assert_eq!(start[1]["type"], "turn_start");
    let (ev1, s1) = p.handle_notification(
        "item/reasoning/summaryTextDelta",
        &json!({"itemId": "r1", "delta": "plan"}),
    );
    assert!(!s1 && ev1[1]["assistantMessageEvent"]["type"] == "thinking_delta");
    let (ev2, _) = p.handle_notification("item/started", &json!({"item": {"type": "commandExecution", "id": "c1", "command": "git status", "cwd": "/w"}}));
    assert_eq!(ev2[0]["assistantMessageEvent"]["type"], "toolcall_start");
    assert_eq!(ev2[1]["assistantMessageEvent"]["type"], "toolcall_delta");
    assert_eq!(ev2[2]["type"], "tool_execution_start");
    let (ev3, _) = p.handle_notification("item/completed", &json!({"item": {"type": "commandExecution", "id": "c1", "command": "git status", "status": "completed", "exitCode": 0, "aggregatedOutput": "clean"}}));
    assert_eq!(ev3[0]["type"], "tool_execution_end");
    assert_eq!(ev3[0]["isError"], false);
    let (ev4, _) = p.handle_notification(
        "item/agentMessage/delta",
        &json!({"itemId": "m1", "delta": "All clean"}),
    );
    assert_eq!(ev4[0]["assistantMessageEvent"]["type"], "text_delta");
    p.handle_notification(
        "thread/tokenUsage/updated",
        &json!({
            "tokenUsage": {
                "modelContextWindow": 200000,
                "last": {"inputTokens": 1500, "cachedInputTokens": 500, "outputTokens": 100, "reasoningOutputTokens": 20, "totalTokens": 1600},
                "total": {"inputTokens": 1500, "cachedInputTokens": 500, "outputTokens": 100, "reasoningOutputTokens": 20, "totalTokens": 1600}
            }
        }),
    );
    let (end, settled) = p.handle_notification(
        "turn/completed",
        &json!({"turn": {"id": "t1", "status": "completed"}}),
    );
    assert!(settled && end[1]["type"] == "agent_settled");
    assert_eq!(p.message_count(), 3);
    let stats = p.build_stats("thr_1", "acp://codex/thr_1");
    assert_eq!(stats["tokens"]["input"], 1000);
    assert_eq!(stats["tokens"]["cacheRead"], 500);
    assert_eq!(stats["tokens"]["output"], 100);
    assert_eq!(stats["contextUsage"]["tokens"], 1600);
    assert_eq!(stats["contextUsage"]["contextWindow"], 200000);
    assert_eq!(p.messages()[2]["usage"]["totalTokens"], 1600);

    let mut replayed = CodexProjector::new();
    replayed.replay_turns(&[json!({
        "status": "completed",
        "items": [
            {"type": "userMessage", "content": [{"type": "text", "text": "hi"}], "startedAtMs": 1},
            {"type": "agentMessage", "text": "hello"}
        ]
    })]);
    assert_eq!(replayed.message_count(), 2);

    let req = project_approval(
        "d1",
        ApprovalKind::Command,
        &json!({"command": "rm -rf /tmp/x", "reason": "Cleanup"}),
    );
    assert_eq!(req["method"], "permission");
    assert_eq!(
        build_approval_response(
            ApprovalKind::Command,
            &json!({}),
            &json!({"value": "accept"})
        ),
        json!({"decision": "accept"})
    );
    assert_eq!(
        build_approval_response(
            ApprovalKind::LegacyExec,
            &json!({}),
            &json!({"cancelled": true})
        ),
        json!({"decision": "abort"})
    );
}

#[test]
fn steering_splits_assistant_output_at_the_same_point_in_live_and_saved_turns() {
    let items = [
        json!({"type":"userMessage","content":[{"type":"text","text":"request"}]}),
        json!({"type":"agentMessage","id":"a1","text":"before"}),
        json!({"type":"userMessage","content":[{"type":"text","text":"change"},
            {"type":"image","url":"data:image/png;base64,YQ=="}]}),
        json!({"type":"agentMessage","id":"a2","text":"after"}),
    ];
    let mut live = CodexProjector::new();
    let mut events = live.record_user_prompt("request", None);
    for item in &items {
        let (output, settled) = live.handle_notification("item/completed", &json!({"item":item}));
        assert!(!settled);
        events.extend(output);
    }
    events.extend(live.finish_turn(false, None));
    let kinds: Vec<_> = events
        .iter()
        .filter_map(|event| event["type"].as_str())
        .collect();
    assert_eq!(
        kinds,
        [
            "agent_start",
            "turn_start",
            "message_start",
            "message_end",
            "message_start",
            "message_update",
            "message_end",
            "message_start",
            "message_end",
            "message_start",
            "message_update",
            "message_end",
            "agent_settled",
        ]
    );
    let mut replay = CodexProjector::new();
    replay.replay_turns(&[json!({"items":items, "status":"completed"})]);
    assert_eq!(replay.message_count(), 4);
    assert_eq!(replay.messages[2]["content"][1]["data"], "YQ==");
    for (live, saved) in live.messages.iter().zip(&replay.messages) {
        assert_eq!(live["role"], saved["role"]);
        assert_eq!(live["content"], saved["content"]);
    }
}

#[test]
fn response_counts_accumulate_once_without_changing_thread_or_context_semantics() {
    let mut p = CodexProjector::new();
    let usage = "thread/tokenUsage/updated";
    let report = |n: u64| {
        json!({
            "turnId": "current",
            "tokenUsage": {
                "modelContextWindow": 200000,
                "last": {"inputTokens": 1000, "cachedInputTokens": 800,
                         "outputTokens": 120, "reasoningOutputTokens": 20, "totalTokens": 1120},
                "total": {"inputTokens": n * 1000, "cachedInputTokens": n * 800,
                          "outputTokens": n * 120, "reasoningOutputTokens": n * 20, "totalTokens": n * 1120}
            }
        })
    };
    // Resuming can populate session stats before the next prompt.
    assert!(p.handle_notification(usage, &report(10)).0.is_empty());
    p.record_user_prompt("check", None);
    p.handle_notification("turn/started", &json!({"turn":{"id":"current"}}));
    p.handle_notification(
        "item/reasoning/summaryTextDelta",
        &json!({"itemId":"r", "delta":"plan"}),
    );
    let tool = json!({"item":{"type":"commandExecution", "id":"t", "command":"ls"}});
    p.handle_notification("item/started", &tool);
    p.handle_notification("item/completed", &tool);
    assert_eq!(
        p.handle_notification(usage, &report(11)).0,
        [json!({"type":"response_usage", "streamedOutput":100})]
    );
    assert!(p.handle_notification(usage, &report(11)).0.is_empty());
    assert!(p.handle_notification(usage, &report(10)).0.is_empty());
    assert!(p.handle_notification(usage, &report(11)).0.is_empty());
    let mut stale = report(12);
    stale["turnId"] = json!("old");
    assert!(p.handle_notification(usage, &stale).0.is_empty());
    p.handle_notification(
        "item/agentMessage/delta",
        &json!({"itemId":"a","delta":"done"}),
    );
    assert_eq!(
        p.handle_notification(usage, &report(12)).0,
        [json!({"type":"response_usage", "streamedOutput":100})]
    );
    let events = p.finish_turn(false, None);
    let counted = &events[0]["message"]["usage"];
    assert_eq!(counted["output"], 240);
    assert_eq!(counted["reasoning"], 40);
    assert_eq!(counted["input"], 400);
    assert_eq!(counted["cacheRead"], 1600);
    assert_eq!(counted["totalTokens"], 2240);
    let stats = p.build_stats("t", "acp://codex/t");
    assert_eq!(stats["tokens"]["output"], 1440);
    assert_eq!(stats["tokens"]["total"], 13440);
    assert_eq!(stats["contextUsage"]["tokens"], 1120);
    assert_eq!(p.message_count(), 3);
}

#[test]
fn usage_from_a_turn_without_visible_output_does_not_leak_to_the_next_turn() {
    let mut p = CodexProjector::new();
    p.handle_notification("turn/started", &json!({"turn":{"id":"old"}}));
    p.handle_notification(
        "thread/tokenUsage/updated",
        &json!({
            "turnId":"old","tokenUsage":{"last":{"outputTokens":99},"total":{"totalTokens":200}}
        }),
    );
    p.finish_turn(true, None);
    p.handle_notification("turn/started", &json!({"turn":{"id":"new"}}));
    p.handle_notification(
        "item/agentMessage/delta",
        &json!({"itemId":"a","delta":"ok"}),
    );
    let events = p.finish_turn(false, None);
    assert_eq!(events[0]["message"]["usage"]["output"], 0);
}

#[test]
fn approval_previews_handle_argv_arrays_and_omit_null_fields() {
    let legacy = project_approval(
        "a1",
        ApprovalKind::LegacyExec,
        &json!({"command": ["git", "status", "-s"]}),
    );
    assert_eq!(legacy["toolPreview"], "git status -s");

    let file_change = project_approval(
        "a2",
        ApprovalKind::FileChange,
        &json!({"changes": [{"path": "src/main.rs", "diff": "+fn main() {}"}]}),
    );
    assert_eq!(file_change["toolPreview"], "src/main.rs\n+fn main() {}");

    let empty_perms = project_approval("a3", ApprovalKind::Permissions, &json!({}));
    assert!(empty_perms.get("toolPreview").is_none());
}

#[test]
fn large_file_changes_keep_the_patch_only_in_the_deferred_result() {
    let diff = "+added line\n".repeat(100_000);
    let item = json!({"type":"fileChange","id":"edit-1","status":"completed",
        "changes":[{"path":"test.txt","kind":{"type":"add"},"diff":diff}]});
    for live in [false, true] {
        let mut p = CodexProjector::new();
        if live {
            let (start, _) = p.handle_notification("item/started", &json!({"item":item}));
            assert!(serde_json::to_vec(&start).unwrap().len() < 2048);
            p.handle_notification("item/completed", &json!({"item":item}));
            p.finish_turn(false, None);
        } else {
            p.replay_turns(&[json!({"items":[item]})]);
        }
        let cache = crate::history::History::default();
        let rows = cache.rows(p.messages());
        assert!(serde_json::to_vec(&rows).unwrap().len() < 2048);
        let change = &rows[1]["content"][0]["arguments"]["changes"][0];
        assert_eq!(change["path"], "test.txt");
        assert_eq!(change["kind"]["type"], "add");
        let key = rows[0]["displayKey"].as_str().unwrap();
        let content: Value = serde_json::from_slice(&cache.get(key).unwrap()).unwrap();
        assert_eq!(content[0]["text"], format!("test.txt\n{diff}"));
    }
}

#[test]
fn tool_output_delta_buffer_is_bounded() {
    let mut p = CodexProjector::new();
    let chunk = "x".repeat(40 * 1024);
    let _ = p.handle_notification(
        "item/commandExecution/outputDelta",
        &json!({"itemId": "cmd-1", "delta": chunk}),
    );
    let (events, _) = p.handle_notification(
        "item/commandExecution/outputDelta",
        &json!({"itemId": "cmd-1", "delta": chunk}),
    );
    let text = events[0]["partialResult"]["content"][0]["text"]
        .as_str()
        .unwrap();
    assert!(text.len() <= 64 * 1024);
}

#[test]
fn only_raw_reasoning_deltas_time_the_full_reasoning_count() {
    for (kind, expected) in [("summaryTextDelta", 60), ("textDelta", 4060)] {
        let mut p = CodexProjector::new();
        p.handle_notification(
            &format!("item/reasoning/{kind}"),
            &json!({"itemId":"r","delta":"plan"}),
        );
        let (events, _) = p.handle_notification(
            "thread/tokenUsage/updated",
            &json!({"tokenUsage":{"last":{"outputTokens":4060, "reasoningOutputTokens":4000}}}),
        );
        assert_eq!(events[0]["streamedOutput"], expected);
        let end = p.finish_turn(false, None);
        assert_eq!(end[0]["message"]["usage"]["output"], 4060);
    }
}

#[test]
fn context_count_survives_a_missing_or_changed_model_limit() {
    let mut p = CodexProjector::new();
    let report = |p: &mut CodexProjector, n: u64, window: Value| {
        p.handle_notification(
            "thread/tokenUsage/updated",
            &json!({"turnId":"a", "tokenUsage": {
                "modelContextWindow":window,
                "total":{"totalTokens":n*5000},
                "last":{"totalTokens":n*1000}
            }}),
        );
        p.build_stats("thread", "acp://codex/thread")["contextUsage"].clone()
    };
    let resumed = report(&mut p, 1, Value::Null);
    assert_eq!(resumed["tokens"], 1000);
    assert!(resumed["percent"].is_null());
    p.handle_notification("turn/started", &json!({"turn":{"id":"a"}}));
    let measured = report(&mut p, 2, json!(10000));
    assert_eq!(measured["percent"].as_f64(), Some(20.0));
    assert_eq!(report(&mut p, 1, Value::Null), measured);
    let unlimited = report(&mut p, 3, Value::Null);
    assert_eq!(unlimited["tokens"], 3000);
    assert!(unlimited["contextWindow"].is_null());
    assert!(unlimited["percent"].is_null());
}

#[test]
fn fast_mode_follows_the_thread_and_only_overrides_speed_after_selection() {
    let mut p = CodexProjector::new();
    p.load_models(&json!({"data":[
        {"model":"new","serviceTiers":[{"id":"flex"},{"id":"priority"}],"additionalSpeedTiers":["fast"]},
        {"model":"legacy","additionalSpeedTiers":["fast"]},
        {"model":"standard","serviceTiers":[{"id":"flex"}]},
    ]}));
    let mode = |p: &CodexProjector| {
        p.build_config_options()
            .as_array()
            .unwrap()
            .iter()
            .find(|o| o["id"] == "fastMode")
            .map(|o| o["currentValue"].clone())
    };
    let params = |p: &CodexProjector| {
        let mut value = json!({});
        p.apply_speed_override(&mut value);
        value
    };

    p.apply_thread_settings(&json!({"model":"new","serviceTier":"priority"}));
    p.apply_thread_settings(&json!({"thread":{"name":"History"}}));
    assert_eq!(mode(&p), Some(json!("on")));
    assert_eq!(params(&p), json!({}));
    p.set_config_option("fastMode", "off");
    assert_eq!(mode(&p), Some(json!("off")));
    assert_eq!(params(&p), json!({"serviceTier": null}));
    p.set_config_option("fastMode", "on");
    assert_eq!(params(&p), json!({"serviceTier":"priority"}));
    p.set_model("legacy");
    assert_eq!(params(&p), json!({"serviceTier":"fast"}));
    p.set_model("standard");
    assert_eq!(mode(&p), None);
    assert_eq!(params(&p), json!({"serviceTier":null}));

    p.reset_for_thread();
    p.apply_thread_settings(&json!({"model":"unknown"}));
    p.set_config_option("fastMode", "on");
    assert_eq!(mode(&p), None);
    assert_eq!(params(&p), json!({}));
    p.set_model("new");
    assert_eq!(mode(&p), Some(json!("off")));
    p.set_config_option("fastMode", "invalid");
    assert_eq!(params(&p), json!({}));
}

#[test]
fn permissions_do_not_claim_presets_for_unknown_or_missing_settings() {
    let mut p = CodexProjector::new();
    for settings in [
        json!({}),
        json!({"approvalPolicy":{"granular":{}}, "sandbox":{"type":"externalSandbox"}}),
    ] {
        p.apply_thread_settings(&settings);
        for id in ["approval", "sandbox"] {
            let options = p.build_config_options();
            let option = options
                .as_array()
                .unwrap()
                .iter()
                .find(|item| item["id"] == id)
                .unwrap();
            assert_eq!(option["currentValue"], "");
            assert!(!option["options"].as_array().unwrap().is_empty());
            p.set_config_option(id, "unknown");
        }
        assert!(!p.approval_overridden && !p.sandbox_overridden);
    }
    p.apply_thread_settings(
        &json!({"approvalPolicy":"never", "sandbox":{"type":"dangerFullAccess"}}),
    );
    p.apply_thread_settings(&json!({"thread":{"name":"History"}}));
    assert_eq!(p.approval_policy, "never");
    assert_eq!(p.sandbox_mode, "danger-full-access");
    p.set_config_option("approval", "untrusted");
    p.set_config_option("sandbox", "read-only");
    assert!(p.approval_overridden && p.sandbox_overridden);
    assert_eq!(p.approval_policy, "untrusted");
    assert_eq!(p.sandbox_mode, "read-only");
    p.reset_for_thread();
    assert!(p.approval_policy.is_empty() && p.sandbox_mode.is_empty());
}
