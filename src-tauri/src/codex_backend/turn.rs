//! Track prompt and manual compaction turns through completion or interruption.
use super::{BridgeItem, CodexBackend, IndexUpdate, SESSION_TIMEOUT, SYNC_TIMEOUT};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    sync::{Condvar, Mutex},
    thread,
};

#[derive(Default)]
enum Activity {
    #[default]
    Idle,
    Prompt,
    Compact(Option<Result<Value>>),
}

#[derive(Default)]
struct State {
    generation: u64,
    activity: Activity,
    id: Option<String>,
}

#[derive(Default)]
pub(super) struct ActiveTurn {
    state: Mutex<State>,
    ready: Condvar,
}

impl ActiveTurn {
    fn begin(&self, activity: Activity) -> Result<u64> {
        let mut state = self.state.lock().unwrap();
        ensure!(
            matches!(state.activity, Activity::Idle),
            "Wait for the current response to finish"
        );
        state.generation += 1;
        state.activity = activity;
        Ok(state.generation)
    }

    pub(super) fn busy(&self) -> bool {
        !matches!(self.state.lock().unwrap().activity, Activity::Idle)
    }

    pub(super) fn flags(&self) -> (bool, bool) {
        match self.state.lock().unwrap().activity {
            Activity::Idle => (false, false),
            Activity::Prompt => (true, false),
            Activity::Compact(_) => (false, true),
        }
    }

    // The notification and RPC response can arrive in either order.
    fn started(&self, generation: Option<u64>, turn: &Value) {
        let Some(id) = turn["id"].as_str().filter(|s| !s.is_empty()) else {
            return;
        };
        let mut state = self.state.lock().unwrap();
        if !matches!(state.activity, Activity::Idle)
            && state.id.is_none()
            && generation.is_none_or(|g| g == state.generation)
        {
            state.id = Some(id.to_owned());
            self.ready.notify_all();
        }
    }

    // Manual compaction has no user or assistant message. Keep its lifecycle
    // out of the chat projector, including the agent_settled event.
    pub(super) fn project_turn(&self, method: &str, turn: &Value) -> bool {
        if method == "turn/started" {
            self.started(None, turn);
        }
        let mut state = self.state.lock().unwrap();
        if state.id.is_some() && state.id.as_deref() != turn["id"].as_str() {
            return false;
        }
        let has_id = state.id.is_some();
        match &mut state.activity {
            Activity::Idle => false,
            Activity::Prompt => true,
            Activity::Compact(result) => {
                if method == "turn/completed" && has_id && result.is_none() {
                    *result = Some(match turn["status"].as_str() {
                        Some("completed") => Ok(json!({"ok":true})),
                        Some("interrupted") => Ok(json!({"ok":false, "problem":"cancelled"})),
                        _ => Err(anyhow::anyhow!(
                            "{}",
                            turn["error"]["message"]
                                .as_str()
                                .unwrap_or("Codex compaction failed")
                        )),
                    });
                    self.ready.notify_all();
                }
                false
            }
        }
    }

    fn wait_compaction(&self, generation: u64) -> Result<Value> {
        let pending =
            |s: &State| s.generation == generation && matches!(s.activity, Activity::Compact(None));
        // Bound the wait for turn/started. Once running, stay busy until the
        // actual turn ends, even if it takes minutes or the user interrupts.
        let (state, timeout) = self
            .ready
            .wait_timeout_while(self.state.lock().unwrap(), SESSION_TIMEOUT, |s| {
                pending(s) && s.id.is_none()
            })
            .unwrap();
        ensure!(
            !timeout.timed_out() || state.id.is_some(),
            "Codex did not start compaction"
        );
        let mut state = self.ready.wait_while(state, |s| pending(s)).unwrap();
        ensure!(state.generation == generation, "Codex turn changed");
        match &mut state.activity {
            Activity::Compact(result) => result.take().context("Missing compaction outcome")?,
            _ => anyhow::bail!("Codex app-server exited during compaction"),
        }
    }

    pub(super) fn finish(&self, generation: Option<u64>) -> bool {
        let mut state = self.state.lock().unwrap();
        if matches!(state.activity, Activity::Idle)
            || generation.is_some_and(|g| g != state.generation)
        {
            return false;
        }
        let prompt = matches!(state.activity, Activity::Prompt);
        state.activity = Activity::Idle;
        state.id = None;
        self.ready.notify_all();
        prompt
    }

    pub(super) fn id(&self, for_steering: bool) -> Result<String> {
        let state = self.state.lock().unwrap();
        let generation = state.generation;
        ensure!(
            !for_steering || !matches!(state.activity, Activity::Compact(_)),
            "Codex is compacting context"
        );
        // The composer can become available before turn/start returns. Never
        // let a waiting submission jump to the next turn in the same thread.
        let (state, _) = self
            .ready
            .wait_timeout_while(state, SYNC_TIMEOUT, |s| {
                s.generation == generation
                    && !matches!(s.activity, Activity::Idle)
                    && s.id.is_none()
            })
            .unwrap();
        ensure!(
            state.generation == generation && !matches!(state.activity, Activity::Idle),
            "No active Codex turn"
        );
        state
            .id
            .clone()
            .context("Codex has not returned a turn id yet")
    }
}

fn input(cmd: &Value) -> Vec<Value> {
    let text = cmd["message"].as_str().unwrap_or_default();
    let mut input = vec![json!({"type": "text", "text": text, "text_elements": []})];
    for img in cmd["images"].as_array().into_iter().flatten() {
        if let (Some(data), Some(mime)) = (img["data"].as_str(), img["mimeType"].as_str()) {
            input.push(json!({"type": "image", "url": format!("data:{mime};base64,{data}")}));
        }
    }
    input
}

impl CodexBackend {
    pub(super) fn compact_turn(&self) -> Result<Value> {
        ensure!(!self.rpc.ended(), "Codex app-server is not running");
        // The empty start reply only acknowledges submission. Register first
        // because even turn/completed can arrive before that reply.
        let generation = self.turn.begin(Activity::Compact(None))?;
        let outcome = self
            .rpc
            .request(
                "thread/compact/start",
                json!({"threadId": self.thread_id()}),
                Some(SESSION_TIMEOUT),
            )
            .and_then(|_| self.turn.wait_compaction(generation));
        self.turn.finish(Some(generation));
        outcome
    }

    pub(super) fn steer_turn(&self, cmd: Value) -> Result<Value> {
        ensure!(!self.rpc.ended(), "Codex app-server is not running");
        let id = self.turn.id(true)?;
        let tid = self.thread_id();
        let result = self.rpc.request(
            "turn/steer",
            json!({"threadId": tid, "expectedTurnId": id, "input": input(&cmd)}),
            Some(SESSION_TIMEOUT),
        )?;
        ensure!(result["turnId"] == id, "Codex returned a different turn id");
        // The userMessage item marks where Codex consumed the input.
        Ok(json!({"disposition": "steered"}))
    }

    pub(super) fn start_turn(&self, cmd: Value) -> Result<Value> {
        ensure!(!self.rpc.ended(), "Codex app-server is not running");
        let generation = self.turn.begin(Activity::Prompt)?;
        let text = cmd["message"].as_str().unwrap_or_default();
        let input = input(&cmd);
        let tid = self.thread_id();
        let (start_events, params) = {
            let mut p = self.projector.lock().unwrap();
            let evs = p.record_user_prompt(text, cmd.get("images"));
            let mut params = json!({"threadId": tid, "input": input});
            if !p.current_model.is_empty() {
                params["model"] = Value::String(p.current_model.clone());
            }
            if !p.current_effort.is_empty() {
                params["effort"] = Value::String(p.current_effort.clone());
            }
            p.apply_speed_override(&mut params);
            if p.approval_overridden {
                params["approvalPolicy"] = Value::String(p.approval_policy.clone());
            }
            if p.sandbox_overridden {
                params["sandboxPolicy"] = p.sandbox_policy_value();
            }
            (evs, params)
        };
        self.sync_index(IndexUpdate::Activity);
        for ev in start_events {
            let _ = self.event_tx.send(BridgeItem::Event(ev));
        }

        let rpc = self.rpc.clone();
        let projector = self.projector.clone();
        let turn = self.turn.clone();
        let event_tx = self.event_tx.clone();
        thread::spawn(
            move || match rpc.request("turn/start", params, Some(SESSION_TIMEOUT)) {
                Ok(res) => turn.started(Some(generation), &res["turn"]),
                Err(err) => {
                    if !turn.finish(Some(generation)) {
                        return;
                    }
                    let evs = {
                        let mut p = projector.lock().unwrap();
                        p.discard_unbound_branch();
                        p.finish_turn(false, Some(&err.to_string()))
                    };
                    for ev in evs {
                        let _ = event_tx.send(BridgeItem::Event(ev));
                    }
                }
            },
        );
        Ok(json!({"disposition": "started"}))
    }
}

#[test]
fn delayed_start_replies_cannot_target_or_finish_a_later_turn() -> Result<()> {
    let turn = ActiveTurn::default();
    let first = turn.begin(Activity::Prompt)?;
    turn.started(None, &json!({"id": "first"}));
    assert_eq!(turn.id(true)?, "first");
    assert!(turn.finish(None));
    let second = turn.begin(Activity::Prompt)?;
    turn.started(Some(first), &json!({"id": "stale"}));
    assert!(!turn.finish(Some(first)));
    turn.started(Some(second), &json!({"id": "second"}));
    assert_eq!(turn.id(true)?, "second");
    Ok(())
}
