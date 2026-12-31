use super::*;

#[test]
fn opencode_separates_provider_labels_in_both_model_list_and_selection() {
    let options = json!([{
        "id": "model",
        "currentValue": "opencode-go/deepseek-v4.1-flash",
        "options": [
            {"value": "opencode-go/deepseek-v4.1-flash", "name": "OpenCode Go / DeepSeek V4.1 Flash"},
            {"value": "opencode/hy4-flash-free", "name": "OpenCode API / Hy4.1 Flash Free"},
            {"value": "custom/org/family", "name": "My Provider / Family / Large"},
            {"value": "custom/plain", "name": "Plain"},
            {"value": "custom/org/model"},
            {"value": "unqualified", "name": "Family / Variant"}
        ]
    }]);
    let models = extract_models(&options, HarnessId::OpenCode);
    let current = current_model(&options, HarnessId::OpenCode).unwrap();
    assert_eq!(current, models[0]);
    assert_eq!(current["provider"], "opencode-go");
    assert_eq!(current["providerName"], "OpenCode Go");
    assert_eq!(current["id"], "deepseek-v4.1-flash");
    assert_eq!(current["name"], "DeepSeek V4.1 Flash");
    assert_eq!(models[1]["providerName"], "OpenCode API");
    assert_eq!(models[1]["name"], "Hy4.1 Flash Free");
    assert_eq!(models[2]["id"], "org/family");
    assert_eq!(models[2]["name"], "Family / Large");
    assert_eq!(models[3]["name"], "Plain");
    assert_eq!(models[4]["name"], "org/model");
    assert_eq!(models[5]["name"], "Family / Variant");
    let other = extract_models(&options, HarnessId::Gemini);
    assert_eq!(other[2]["name"], "My Provider / Family / Large");
}

#[test]
fn projects_live_deltas_tools_and_turn_settlement() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    p.config_options = extract_config_options(&json!({
        "configOptions": [{
            "id": "model",
            "category": "model",
            "name": "Model",
            "currentValue": "opencode/test-model",
            "options": [{"value": "opencode/test-model", "name": "Test Model"}]
        }, {
            "id": "mode",
            "category": "mode",
            "name": "Mode",
            "currentValue": "build",
            "options": [{"value": "build", "name": "Build"}, {"value": "plan", "name": "Plan"}]
        }]
    }));
    let start = p.record_user_prompt("hello world", None);
    assert_eq!(start[0]["type"], "agent_start");
    assert_eq!(start[1]["type"], "turn_start");
    assert_eq!(p.first_message, "hello world");

    let thought = p.handle_update(&json!({
        "update": {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "hmm"}}
    }));
    assert_eq!(thought[0]["type"], "message_start");
    assert_eq!(
        thought[1]["assistantMessageEvent"]["type"],
        "thinking_delta"
    );

    let text = p.handle_update(&json!({
        "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "hi"}}
    }));
    assert_eq!(text[0]["assistantMessageEvent"]["type"], "text_delta");

    let tc = p.handle_update(&json!({
        "update": {"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "bash", "rawInput": {"cmd": "ls"}}
    }));
    assert_eq!(tc[0]["assistantMessageEvent"]["type"], "toolcall_start");
    assert_eq!(tc[1]["assistantMessageEvent"]["type"], "toolcall_delta");
    assert_eq!(tc[2]["type"], "tool_execution_start");
    assert_eq!(tc[2]["toolCallId"], "t1");

    let done = p.handle_update(&json!({
        "update": {"sessionUpdate": "tool_call_update", "toolCallId": "t1", "status": "completed", "content": [{"type": "content", "content": {"type": "text", "text": "a.rs"}}]}
    }));
    assert_eq!(done[0]["type"], "tool_execution_end");
    assert_eq!(done[0]["isError"], false);

    let end = p.finish_turn(false, None, None);
    assert_eq!(end[0]["type"], "message_end");
    assert_eq!(end[0]["message"]["role"], "assistant");
    assert_eq!(end[1]["type"], "agent_settled");
    assert_eq!(p.message_count(), 3);
}

#[test]
fn projects_usage_update_and_prompt_usage_into_stats() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    p.record_user_prompt("hi", None);
    p.handle_update(&json!({
        "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "hello"}}
    }));
    p.handle_update(&json!({
        "update": {"sessionUpdate": "usage_update", "used": 1200, "size": 10000, "cost": {"amount": 0.05}}
    }));
    p.finish_turn(
        false,
        None,
        Some(&json!({
            "input": 1000,
            "output": 200,
            "cache": {"read": 100, "write": 50},
            "total": 1350
        })),
    );
    let stats = p.build_stats("ses_1", "acp://opencode/ses_1");
    assert_eq!(stats["tokens"]["total"], 1350);
    assert_eq!(stats["tokens"]["cacheRead"], 100);
    assert_eq!(stats["tokens"]["cacheWrite"], 50);
    assert_eq!(stats["cost"], 0.05);
    assert_eq!(stats["contextUsage"]["tokens"], 1200);
    assert_eq!(stats["contextUsage"]["contextWindow"], 10000);
    assert_eq!(p.messages()[1]["usage"]["totalTokens"], 1350);
}

#[test]
fn replays_history_silently_and_projects_permissions() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    p.replaying = true;
    assert!(p
        .handle_update(&json!({
            "update": {"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": "old prompt"}}
        }))
        .is_empty());
    assert!(p
        .handle_update(&json!({
            "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "old reply"}}
        }))
        .is_empty());
    p.finish_replay();
    assert_eq!(p.message_count(), 2);
    assert_eq!(p.messages()[0]["role"], "user");
    assert_eq!(p.messages()[1]["role"], "assistant");

    let perm = project_permission(
        "perm-1",
        &json!({
            "toolCall": {"title": "Run bash", "kind": "execute", "rawInput": {"command": "echo hi"}},
            "options": [{"optionId": "allow", "name": "Allow once", "kind": "allow_once"}]
        }),
    );
    assert_eq!(perm["method"], "permission");
    assert_eq!(perm["toolName"], "execute");
    assert!(perm["toolPreview"].as_str().unwrap().contains("echo hi"));
}
#[test]
fn adjacent_prompts_keep_distinct_ids_and_stale_points_are_rejected() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    p.replaying = true;
    for (id, text) in [("msg_a", "ag"), ("msg_a", "ain"), ("msg_b", "again")] {
        p.handle_update(&json!({"update":{"sessionUpdate":"user_message_chunk",
            "messageId":id,"content":{"type":"text","text":text}}}));
    }
    p.finish_replay();
    assert_eq!(p.message_count(), 2);
    let mut points = vec![
        json!({"entryId":"msg_a","text":"again"}),
        json!({"entryId":"msg_b","text":"again"}),
    ];
    assert!(p.bind_prompt_ids(&points));
    assert!(!p.bind_prompt_ids(&points[..1]));
    points.reverse();
    assert!(!p.bind_prompt_ids(&points));
    let mut fallback = AcpProjector::new(HarnessId::OpenCode);
    fallback.retain_prefix(p, 1);
    assert_eq!(fallback.message_count(), 1);
    assert_eq!(fallback.prompt_position("msg_a"), Some(0));
    assert_eq!(fallback.prompt_position("msg_b"), None);
}

#[test]
fn opencode_counts_reasoning_once_without_guessing_a_rate() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    for (output, total) in [(60, Some(1080)), (80, Some(1080)), (60, None)] {
        p.record_user_prompt("check", None);
        p.handle_update(&json!({"update":{"sessionUpdate":"agent_message_chunk",
            "messageId":"msg_reply", "content":{"type":"text","text":"ok"}}}));
        let usage = json!({"inputTokens":200,"cachedReadTokens":800,"outputTokens":output,
            "thoughtTokens":20,"totalTokens":total});
        for _ in 0..2 {
            p.handle_update(&json!({"update":{"sessionUpdate":"usage_update","usage":usage}}));
        }
        let events = p.finish_turn(false, None, Some(&usage));
        assert_eq!(events[0]["type"], "message_end");
        let counted = &events[0]["message"]["usage"];
        assert_eq!(counted["reasoning"], 20);
        assert_eq!(counted["output"], 80);
        assert_eq!(counted["totalTokens"], 1080);
    }
    assert_eq!(
        p.build_stats("s", "p")["tokens"],
        json!({
            "input":600,"cacheRead":2400,"cacheWrite":0,"output":240,"total":3240
        })
    );
}

#[test]
fn opencode_keeps_thought_parts_with_their_response_and_degrades_without_step_counts() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    let chunk = |kind: &str, id: &str| {
        json!({"update":{
            "sessionUpdate":kind,"messageId":id,"content":{"type":"text","text":"delta"}
        }})
    };
    p.record_user_prompt("go", None);
    p.handle_update(&chunk("agent_thought_chunk", "msg_1:reasoning:0"));
    let same = p.handle_update(&chunk("agent_message_chunk", "msg_1"));
    assert_eq!(same[0]["type"], "message_update");
    assert_eq!(p.response_query().0, 5);
    let next = p.handle_update(&chunk("agent_message_chunk", "msg_2"));
    assert_eq!(next[0], json!({"type":"response_usage"}));
    assert_eq!(p.response_query().0, 6);
    let end = p.finish_turn(
        false,
        None,
        Some(&json!({"outputTokens":160,"thoughtTokens":40})),
    );
    assert_eq!(end[0]["type"], "message_end");
    assert_eq!(end[0]["message"]["usage"]["output"], 200);
    assert_eq!(p.response_query().1, 0);

    p.record_user_prompt("again", None);
    p.handle_update(&chunk("agent_thought_chunk", "msg_3:reasoning:0"));
    p.handle_update(&chunk("agent_message_chunk", "msg_3"));
    let end = p.finish_turn(
        false,
        None,
        Some(&json!({"outputTokens":60,"thoughtTokens":20})),
    );
    assert_eq!(end[0]["message"]["usage"]["output"], 80);
}

#[test]
fn opencode_matches_partial_pages_by_id_and_ignores_duplicate_tool_boundaries() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    p.record_user_prompt("go", None);
    let created = now_ms();
    let chunk = |id: &str, text: &str| {
        json!({"update":{
            "sessionUpdate":"agent_thought_chunk","messageId":id,"content":{"type":"text","text":text}
        }})
    };
    let call =
        |id: &str| json!({"update":{"sessionUpdate":"tool_call","toolCallId":id,"title":"read"}});
    p.handle_update(&chunk("msg_plan:reasoning:0", "think"));
    p.handle_update(&call("a"));
    p.handle_update(&call("b"));
    p.handle_update(&call("c"));
    p.handle_update(&chunk("msg_hidden:reasoning:0", " "));
    p.handle_update(&chunk("msg_missing", "answer"));
    p.match_responses(&[
        json!({"type":"assistant","id":"msg_tool","tokens":{"output":50,"reasoning":12},
            "content":[{"type":"tool","id":"c"}],"time":{"created":created,"firstToken":created+1,"streamed":created+1601}}),
        json!({"type":"assistant","id":"msg_hidden","tokens":{"output":100,"reasoning":5000},
            "time":{"firstToken":100,"streamed":50}}),
        json!({"type":"assistant","id":"msg_plan","tokens":{"output":85,"reasoning":15},
            "content":[{"type":"tool","id":"a"},{"type":"tool","id":"b"}],"time":{"created":created}}),
        json!({"type":"assistant","id":"msg_old","tokens":{"output":9000},
            "content":[{"type":"tool","id":"c"}],"time":{"created":1}}),
    ]);
    let events = p.finish_turn(false, None, Some(&json!({"outputTokens":10000})));
    assert_eq!(
        events[0]["steps"],
        json!([
            {"back":1,"streamedOutput":100},
            {"back":2,"streamedOutput":50,"durationMs":1600},
            {"back":4,"streamedOutput":100}
        ])
    );
    assert_eq!(events[1]["message"]["usage"]["output"], 10000);
    assert_eq!(p.response_query().1, 0);
}

#[test]
fn opencode_rejects_unrelated_or_ambiguous_counts_and_bounds_long_turns() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    p.record_user_prompt("go", None);
    for n in 0..80 {
        p.handle_update(&json!({"update":{"sessionUpdate":"agent_message_chunk",
            "messageId":format!("msg_{n}"),"content":{"type":"text","text":"ok"}}}));
    }
    assert_eq!(p.response_query().0, 69);
    let row = |id: &str| json!({"type":"assistant","id":id,"tokens":{"output":100}});
    p.match_responses(&[row("msg_79"), row("msg_79"), row("msg_0"), row("msg_other")]);
    let events = p.finish_turn(false, None, Some(&json!({"outputTokens":8000})));
    assert_eq!(events[0]["type"], "message_end");
}

#[test]
fn acp_splits_tool_waits_and_deduplicates_prompt_totals() {
    for harness in [HarnessId::OpenCode, HarnessId::Claude, HarnessId::Gemini] {
        let mut p = AcpProjector::new(harness);
        p.record_user_prompt("question", None);
        let events = p.handle_update(
            &json!({"update":{"sessionUpdate":"tool_call","toolCallId":"tool","title":"read"}}),
        );
        assert_eq!(events.last().unwrap(), &json!({"type":"response_usage"}));
        let usage = json!({"inputTokens":50,"outputTokens":30});
        p.handle_update(&json!({"update":{"sessionUpdate":"usage_update","usage":usage}}));
        p.finish_turn(false, None, Some(&usage));
        assert_eq!(p.build_stats("s", "p")["tokens"]["total"], 80);
    }
}

#[test]
fn opencode_separates_steering_and_excludes_hidden_reasoning_and_tool_waits() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    p.record_user_prompt("go", None);
    let start = p.response.started;
    let chunk = |id: &str| {
        json!({"update":{"sessionUpdate":"agent_message_chunk",
        "messageId":id,"content":{"type":"text","text":"reply"}}})
    };
    p.handle_update(&chunk("msg_plan"));
    p.record_steer("redirect", None);
    let next = p.handle_update(&chunk("msg_answer"));
    assert_eq!(next[0]["type"], "response_usage");
    assert_eq!(next[1]["message"]["role"], "assistant");
    p.match_responses(&[
        json!({"type":"assistant","id":"msg_answer","tokens":{"output":60,"reasoning":4000},
                "time":{"created":start,"firstToken":start+5000,"streamed":start+6500,"completed":start+70000}}),
        json!({"type":"assistant","id":"msg_plan","tokens":{"output":20},"time":{"created":start-1}}),
    ]);
    let events = p.finish_turn(false, None, None);
    assert_eq!(
        events[0]["steps"],
        json!([{"back":0,"streamedOutput":60,"durationMs":1500}])
    );
}

#[test]
fn opencode_steer_announces_a_pending_row_before_the_turn_boundary() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    p.record_user_prompt("go", None);
    p.handle_update(&json!({
        "update":{"sessionUpdate":"agent_message_chunk","messageId":"msg_plan",
            "content":{"type":"text","text":"thinking"}}
    }));
    let start = p.record_steer("redirect", None);
    assert_eq!(start.len(), 1);
    assert_eq!(start[0]["type"], "message_start");
    assert_eq!(start[0]["steer"], true);
    assert_eq!(start[0]["message"]["role"], "user");
    assert_eq!(start[0]["message"]["content"], "redirect");
    // The stored order stays [prompt, assistant, steer] until the next boundary.
    assert_eq!(p.messages().as_array().unwrap().len(), 1);
    let end = p.finish_turn(false, None, None);
    assert_eq!(end[0]["type"], "message_end");
    assert_eq!(end[0]["message"]["role"], "assistant");
    assert_eq!(end[1]["type"], "message_end");
    assert_eq!(end[1]["message"], start[0]["message"]);
    assert_eq!(end[2]["type"], "agent_settled");
    let messages = p.messages();
    assert_eq!(messages[1]["role"], "assistant");
    assert_eq!(messages[2]["role"], "user");
    assert_eq!(messages[2]["content"], "redirect");
}

#[test]
fn delayed_opencode_stats_cannot_cross_sessions_with_equal_message_counts() {
    let mut original = AcpProjector::new(HarnessId::OpenCode);
    original.finish_replay();
    let ticket = original.take_totals_refresh().unwrap();
    let mut next = AcpProjector::new(HarnessId::OpenCode);
    let stats = json!({"tokens":{"input":100,"output":40}});
    assert!(!next.restore_usage(
        Some(&stats),
        &[json!({"type":"assistant","tokens":{"input":1,"output":1}})],
        ticket
    ));
    assert_eq!(next.build_stats("s", "p")["tokens"]["total"], 0);
    assert!(next.needs_context());
}

#[test]
fn opencode_fills_parallel_tool_inputs_before_output_and_keeps_them_on_settlement() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    let history = crate::history::History::default();
    for (id, args) in [("shell", json!({"cwd":"/w"})), ("read", json!({}))] {
        p.handle_update(&json!({"update":{
            "sessionUpdate":"tool_call","toolCallId":id,"title":id,"status":"pending","rawInput":args
        }}));
    }
    let input = json!({"update":{
        "sessionUpdate":"tool_call_update","toolCallId":"shell","title":"echo hello",
        "status":"in_progress","rawInput":{"command":"echo hello"}
    }});
    let mut events = p.handle_update(&input);
    assert_eq!(events.len(), 1);
    history.event(&mut events[0]);
    let args = json!({"cwd":"/w","command":"echo hello"});
    assert_eq!(
        events[0],
        json!({
            "type":"tool_execution_update","toolCallId":"shell","toolName":"shell","args":args
        })
    );
    assert!(p.handle_update(&input).is_empty());
    let read = p.handle_update(&json!({"update":{
        "sessionUpdate":"tool_call_update","toolCallId":"read","status":"failed",
        "rawInput":{"path":"missing.rs"},"rawOutput":"missing"
    }}));
    assert_eq!(read[0]["args"]["path"], "missing.rs");
    assert_eq!(read[1]["isError"], true);
    p.handle_update(&json!({"update":{
        "sessionUpdate":"tool_call_update","toolCallId":"shell","status":"completed","rawOutput":"hello"
    }}));
    let end = p.finish_turn(false, None, None);
    let calls = &end[0]["message"]["content"];
    assert_eq!(calls[0]["arguments"], args);
    assert_eq!(calls[1]["arguments"]["path"], "missing.rs");
}

#[test]
fn replay_uses_the_tool_name_and_applies_late_input_silently() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    p.replaying = true;
    let start = json!({"update":{
        "sessionUpdate":"tool_call","toolCallId":"a","name":"shell","title":"echo ok",
        "rawInput":{"command":"echo ok"}
    }});
    let end = json!({"update":{
        "sessionUpdate":"tool_call_update","toolCallId":"a","status":"completed",
        "rawInput":{"cwd":"/w"}
    }});
    assert!(p.handle_update(&start).is_empty());
    assert!(p.handle_update(&end).is_empty());
    p.finish_replay();
    let call = &p.messages[1]["content"][0];
    assert_eq!(call["name"], "shell");
    assert_eq!(call["arguments"], json!({"command":"echo ok","cwd":"/w"}));
}

#[test]
fn opencode_shell_exit_controls_live_and_replayed_error_status() {
    for (name, exit, failed) in [
        ("shell", json!(2), true),
        ("bash", json!(1), true),
        ("shell", json!(0), false),
        ("shell", Value::Null, false),
        ("read", json!(2), false),
    ] {
        for replaying in [false, true] {
            let mut p = AcpProjector::new(HarnessId::OpenCode);
            p.replaying = replaying;
            p.handle_update(&json!({"update":{
                "sessionUpdate":"tool_call","toolCallId":"a","name":name,"title":"test"
            }}));
            let events = p.handle_update(&json!({"update":{
                "sessionUpdate":"tool_call_update","toolCallId":"a","status":"completed",
                "rawOutput":{"metadata":{"exit":exit}}
            }}));
            if replaying {
                assert!(events.is_empty());
                p.finish_replay();
            } else {
                assert_eq!(events[0]["isError"], failed);
            }
            assert_eq!(p.messages[0]["isError"], failed);
        }
    }
}

#[test]
fn grok_merges_modes_model_context_usage_tools_and_compaction() {
    let init_result = json!({
        "modes": {
            "currentModeId": "default",
            "availableModes": [
                {"id": "default", "name": "Agent"},
                {"id": "plan", "name": "Plan"},
                {"id": "ask", "name": "Ask"}
            ]
        },
        "models": {
            "currentModelId": "grok-4.7",
            "availableModels": [{
                "modelId": "grok-4.7",
                "name": "Grok 4.7",
                "_meta": {"totalContextTokens": 256000, "supportsReasoningEffort": true}
            }]
        },
        "configOptions": [
            {
                "id": "model",
                "category": "model",
                "name": "Model",
                "currentValue": "grok-4.7",
                "options": [{"value": "grok-4.7", "name": "Grok 4.7"}]
            },
            {
                "id": "reasoning_effort",
                "category": "thought_level",
                "name": "Reasoning Effort",
                "currentValue": "high",
                "options": [{"value": "low", "name": "Low"}, {"value": "high", "name": "High"}]
            }
        ]
    });
    let mut p = AcpProjector::new(HarnessId::Grok);
    p.model_meta = extract_model_metadata(&init_result);
    p.config_options = extract_config_options(&init_result);
    p.sync_model_context_window();
    // Mode option is synthesized alongside configOptions and survives updates without mode.
    assert!(p
        .config_options
        .as_array()
        .unwrap()
        .iter()
        .any(|o| o["id"] == "mode" && o["currentValue"] == "default"));
    let updated = merge_config_options(
        &p.config_options,
        extract_config_options(&json!({
            "configOptions": [{"id": "reasoning_effort", "category": "thought_level", "currentValue": "low", "options": []}]
        })),
    );
    assert!(updated.as_array().unwrap().iter().any(|o| o["id"] == "mode"));

    let models = extract_models_with_meta(&p.config_options, HarnessId::Grok, &p.model_meta);
    assert_eq!(models[0]["contextWindow"], 256000);
    assert_eq!(models[0]["provider"], "grok");

    // Tool name from `_meta["x.ai/tool"]["name"]`, clean `output_for_prompt`, and `exit_code` errors.
    p.handle_update(&json!({"update":{
        "sessionUpdate":"tool_call",
        "toolCallId":"call_1",
        "title":"Execute `false`",
        "rawInput":{"command":"false"},
        "_meta":{"x.ai/tool":{"name":"run_terminal_command"}}
    }}));
    let partial = p.handle_update(&json!({"update":{
        "sessionUpdate":"tool_call_update",
        "toolCallId":"call_1",
        "status":"in_progress",
        "rawOutput":{"type":"Bash","output":[104,105],"output_for_prompt":"hi\n","exit_code":0}
    }}));
    assert_eq!(partial[0]["partialResult"]["content"][0]["text"], "hi\n");
    let done = p.handle_update(&json!({"update":{
        "sessionUpdate":"tool_call_update",
        "toolCallId":"call_1",
        "status":"completed",
        "rawOutput":{"type":"Bash","output_for_prompt":"failed\n","exit_code":1}
    }}));
    assert_eq!(done[0]["toolName"], "run_terminal_command");
    assert_eq!(done[0]["isError"], true);

    // Grok ACP usage normalizes cached input out of inputTokens and reports context window.
    p.note_context_used(16897);
    let _ = p.finish_turn(
        false,
        None,
        Some(&json!({
            "inputTokens": 16858,
            "outputTokens": 39,
            "totalTokens": 16897,
            "cachedReadTokens": 2688,
            "cacheCreationTokens": 100,
            "reasoningTokens": 38
        })),
    );
    let stats = p.build_stats("sid_1", "acp://grok/sid_1");
    assert_eq!(stats["tokens"]["input"], 14070);
    assert_eq!(stats["tokens"]["cacheRead"], 2688);
    assert_eq!(stats["tokens"]["cacheWrite"], 100);
    assert_eq!(stats["tokens"]["output"], 39);
    assert_eq!(stats["tokens"]["total"], 16897);
    assert_eq!(stats["contextUsage"]["tokens"], 16897);
    assert_eq!(stats["contextUsage"]["contextWindow"], 256000);

    // Auto-compaction notifications project into compaction_start / compaction_end.
    let start_ev = p.handle_grok_notification(&json!({"update":{
        "sessionUpdate":"auto_compact_started",
        "tokens_used": 200000,
        "context_window": 256000
    }}));
    assert_eq!(start_ev[0]["type"], "compaction_start");
    let end_ev = p.handle_grok_notification(&json!({"update":{
        "sessionUpdate":"auto_compact_completed",
        "tokens_before": 200000,
        "tokens_after": 32000,
        "summary_preview": "Compacted"
    }}));
    assert_eq!(end_ev[0]["type"], "compaction_end");
    assert_eq!(end_ev[0]["result"]["estimatedTokensAfter"], 32000);
    assert_eq!(p.build_stats("sid_1", "acp://grok/sid_1")["contextUsage"]["tokens"], 32000);
}

#[test]
fn record_user_prompt_flushes_open_assistant_before_user_echo() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    p.handle_update(&json!({"update":{
        "sessionUpdate":"agent_message_chunk","messageId":"bg_1",
        "content":{"type":"text","text":"background reply"}
    }}));
    let events = p.record_user_prompt("follow up", None);
    let types: Vec<_> = events.iter().filter_map(|e| e["type"].as_str()).collect();
    assert_eq!(
        types,
        vec![
            "message_end",
            "agent_start",
            "turn_start",
            "message_start",
            "message_end"
        ]
    );
    assert_eq!(events[0]["message"]["role"], "assistant");
    assert_eq!(events[0]["message"]["content"][0]["text"], "background reply");
    assert_eq!(events[4]["message"]["role"], "user");
    assert_eq!(events[4]["message"]["content"], "follow up");
    let messages = p.messages();
    assert_eq!(messages[0]["role"], "assistant");
    assert_eq!(messages[1]["role"], "user");
    assert_eq!(messages[1]["content"], "follow up");
}

#[test]
fn steer_before_first_response_chunk_flushes_before_assistant_opens() {
    let mut p = AcpProjector::new(HarnessId::OpenCode);
    p.begin_background_turn();
    let steer = p.record_steer("steer early", None);
    assert_eq!(steer[0]["type"], "message_start");
    assert_eq!(steer[0]["steer"], true);
    let events = p.handle_update(&json!({"update":{
        "sessionUpdate":"agent_message_chunk","messageId":"m_1",
        "content":{"type":"text","text":"reply after steer"}
    }}));
    assert_eq!(events[0]["type"], "message_end");
    assert_eq!(events[0]["message"]["role"], "user");
    assert_eq!(events[0]["message"]["content"], "steer early");
    assert_eq!(events[1]["type"], "message_start");
    assert_eq!(events[1]["message"]["role"], "assistant");
    let messages = p.messages();
    assert_eq!(messages[0]["role"], "user");
    assert_eq!(messages[0]["content"], "steer early");
}
