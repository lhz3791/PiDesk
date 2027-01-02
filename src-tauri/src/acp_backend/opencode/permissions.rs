//! OpenCode's session rules are exposed through its local API, separately from ACP modes.
use super::*;
use crate::acp_backend::BridgeItem;

pub(crate) const OPTION: &str = "sessionPermissions";

pub(super) fn supported(schema: &Value) -> bool {
    let patch = &schema["paths"]["/api/session/{sessionID}"]["patch"];
    let fields = &patch["requestBody"]["content"]["application/json"]["schema"]["properties"];
    let schemas = &schema["components"]["schemas"];
    patch["operationId"] == "session.update"
        && fields["permissions"].is_object()
        && schemas["Session.Info"]["properties"]["permissions"].is_object()
        && schemas["Permission.Ruleset"]["type"] == "array"
        && schemas["Permission.Rule"]["properties"]["resource"].is_object()
        && schemas["Permission.Effect"]["enum"]
            .as_array()
            .is_some_and(|values| {
                ["ask", "allow", "deny"]
                    .iter()
                    .all(|v| values.iter().any(|value| value == v))
            })
}

fn preset(value: &str) -> Option<Value> {
    match value {
        "default" => Some(json!([])),
        "ask" | "deny" | "allow" => Some(json!([{"action":"*", "resource":"*", "effect":value}])),
        _ => None,
    }
}

fn policy(session: &Value) -> Value {
    let rules = &session["permissions"];
    let current = if rules.is_null() || rules == &json!([]) {
        "default"
    } else {
        // Only replace exact presets. Even a single scoped rule is user-owned.
        ["ask", "allow", "deny"]
            .into_iter()
            .find(|v| preset(v).as_ref() == Some(rules))
            .unwrap_or("custom")
    };
    let mut option = json!({
        "id":OPTION, "name":"Session policy", "category":"other", "currentValue":current,
        "options":[
            {"value":"default","name":"Default"},
            {"value":"ask","name":"Ask"},
            {"value":"deny","name":"Deny"},
            {"value":"allow","name":"Allow"}
        ]
    });
    if current == "custom" {
        option["options"] = json!([]);
    }
    option
}

impl OpenCode {
    pub(in crate::acp_backend) fn permissions(&self) -> Option<Value> {
        if !self.session_permissions {
            return None;
        }
        self.session_info().as_ref().map(policy)
    }
}

impl AcpBackend {
    // OpenCode enforces its own policy. Leave the picker absent until its
    // separate session.get returns, without delaying a usable ACP session.
    pub(in crate::acp_backend) fn load_session_permissions(&self) {
        let Some(api) = self
            .opencode
            .lock()
            .unwrap()
            .clone()
            .filter(|api| api.session_permissions)
        else {
            return;
        };
        let current = Arc::downgrade(&self.opencode);
        let projector = Arc::downgrade(&self.projector);
        let events = self.event_tx.clone();
        let path = self.session_ref();
        thread::spawn(move || {
            let Some(policy) = api.permissions() else {
                return;
            };
            let (Some(current), Some(projector)) = (current.upgrade(), projector.upgrade()) else {
                return;
            };
            let guard = current.lock().unwrap();
            if !guard.as_ref().is_some_and(|now| now.session == api.session) {
                return;
            }
            let mut p = projector.lock().unwrap();
            if p.session_permissions.is_some() {
                return;
            }
            p.session_permissions = Some(policy);
            let _ = events.try_send(BridgeItem::Event(json!({
                "type":"config_options_changed", "configOptions":p.visible_options(), "sessionPath":path,
            })));
        });
    }

    pub(in crate::acp_backend) fn set_session_permissions(&self, value: &str) -> Result<Value> {
        let rules = preset(value).context("Unsupported OpenCode session policy")?;
        let guard = self.opencode.lock().unwrap();
        let api = guard.as_ref().context("OpenCode session unavailable")?;
        let current = api
            .permissions()
            .context("Could not read OpenCode session permissions")?;
        let changed = {
            let p = self.projector.lock().unwrap();
            ensure!(api.session == self.session_id(), "OpenCode session changed");
            p.session_permissions.as_ref() != Some(&current)
        };
        let saved = if changed {
            // Refresh a stale picker without overwriting changes made outside PiDesk.
            Some(current)
        } else {
            ensure!(
                current["currentValue"] != "custom",
                "OpenCode has custom permission rules"
            );
            api.call(
                "session.update",
                &["--data", &json!({"permissions":rules}).to_string()],
            )?;
            // The update endpoint may return an empty body. Read back the saved policy.
            api.permissions()
        };
        let confirmed = saved
            .as_ref()
            .is_some_and(|item| item["currentValue"] == value);
        let options = {
            let mut p = self.projector.lock().unwrap();
            ensure!(api.session == self.session_id(), "OpenCode session changed");
            p.session_permissions = saved;
            p.visible_options()
        };
        drop(guard);
        let _ = self.event_tx.send(BridgeItem::Event(json!({
            "type":"config_options_changed", "configOptions":options
        })));
        ensure!(
            !changed,
            "OpenCode permissions changed. Review the current rules."
        );
        ensure!(confirmed, "Could not verify OpenCode session permissions");
        Ok(options)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_presets_do_not_replace_custom_or_unrecognized_rules() {
        assert!(!supported(&json!({})));
        assert_eq!(policy(&json!({}))["currentValue"], "default");
        for value in ["default", "allow", "deny", "ask"] {
            let option = policy(&json!({"permissions":preset(value).unwrap()}));
            assert_eq!(option["currentValue"], value);
            assert_eq!(option["options"].as_array().unwrap().len(), 4);
        }
        assert!(preset("custom").is_none());
        for rules in [
            json!([{"action":"shell","resource":"*","effect":"ask"}]),
            json!([{"action":"*","resource":"*","effect":"allow","except":"shell"}]),
            json!([{"action":"*","resource":"*","effect":"unknown"}]),
            json!([{}, {}]),
        ] {
            let option = policy(&json!({"permissions":rules}));
            assert_eq!(option["currentValue"], "custom");
            assert_eq!(option["options"], json!([]));
        }
    }

    #[test]
    fn acp_config_updates_keep_the_separate_session_policy() {
        let mut p = AcpProjector::new(HarnessId::OpenCode);
        p.session_permissions = Some(policy(&json!({"permissions":preset("ask")})));
        let events = p.handle_update(&json!({"update":{"sessionUpdate":"config_option_update",
            "configOptions":[{"id":"mode","currentValue":"plan","options":[]}]}}));
        assert_eq!(events[0]["configOptions"][0]["currentValue"], "plan");
        assert_eq!(events[0]["configOptions"][1]["currentValue"], "ask");
        assert_eq!(p.visible_options(), events[0]["configOptions"]);
    }

    #[cfg(unix)]
    #[test]
    fn opencode_session_is_ready_before_policy_and_reports_the_matching_session() -> Result<()> {
        use crate::{backend::SessionBackend, rpc::Incoming, session_index::SessionIndex};
        use std::{fs, os::unix::fs::symlink};

        for existing in [None, Some("ses_saved")] {
            let dir = tempfile::tempdir()?;
            let cwd = dir.path();
            let cli = cwd.join("opencode");
            symlink("/bin/sh", &cli)?;
            let expected_id = existing.unwrap_or("ses_blank");
            fs::write(
                cwd.join("acp"),
                format!(
                    r#"exec node -e '
require("node:readline").createInterface({{input:process.stdin}}).on("line", line => {{
  const {{id,method}} = JSON.parse(line);
  const result = method === "initialize"
    ? {{agentCapabilities:{{loadSession:true}},_meta:{{steering:{{supported:true}}}}}}
    : {{sessionId:"{expected_id}"}};
  console.log(JSON.stringify({{id,result}}));
}});'
"#
                ),
            )?;
            fs::write(
                cwd.join("api"),
                format!(
                    r#"
if [ "$2" = "session.get" ]; then
  while [ ! -f ready ]; do sleep 0.01; done
  echo '{{"data":{{"id":"{expected_id}","permissions":[{{"action":"*","resource":"*","effect":"ask"}}]}}}}'
else
  cat <<'SCHEMA'
{{"paths":{{
  "/api/session/{{sessionID}}/message":{{"get":{{"operationId":"session.message.list"}}}},
  "/api/session/{{sessionID}}":{{"get":{{"operationId":"session.get"}},"patch":{{"operationId":"session.update",
    "requestBody":{{"content":{{"application/json":{{"schema":{{"properties":{{"permissions":{{}}}}}}}}}}}}}}}}
}},"components":{{"schemas":{{
  "Session.Info":{{"properties":{{"permissions":{{}}}}}},"Permission.Ruleset":{{"type":"array"}},
  "Permission.Rule":{{"properties":{{"resource":{{}}}}}},"Permission.Effect":{{"enum":["ask","allow","deny"]}}
}}}}}}
SCHEMA
fi
"#
                ),
            )?;
            let index = Arc::new(SessionIndex::load(cwd.join("index.json")));
            let (backend, rx) = AcpBackend::spawn(
                HarnessId::OpenCode,
                &cli,
                cwd.to_str().unwrap(),
                existing,
                index,
                None,
            )?;
            assert!(backend
                .projector
                .lock()
                .unwrap()
                .session_permissions
                .is_none());
            fs::write(cwd.join("ready"), "")?;
            let policy_event = loop {
                let Incoming::Batch(events) = rx.recv_timeout(Duration::from_secs(4))? else {
                    continue;
                };
                if let Some(ev) = events
                    .into_iter()
                    .find(|e| e["type"] == "config_options_changed")
                {
                    break ev;
                }
            };
            assert_eq!(policy_event["sessionPath"], backend.session_ref());
            assert_eq!(policy_event["configOptions"][0]["currentValue"], "ask");
            backend.stop();
        }
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    #[ignore = "requires local OpenCode with session permissions"]
    fn live_opencode_session_permissions() -> Result<()> {
        use crate::{backend::SessionBackend, session_index::SessionIndex};
        use std::{fs, os::unix::fs::PermissionsExt};
        let dir = tempfile::tempdir()?;
        let cli = dir.path().join("opencode");
        fs::write(
            &cli,
            r#"#!/bin/sh
export XDG_DATA_HOME="$PWD/data" XDG_STATE_HOME="$PWD/state" XDG_CACHE_HOME="$PWD/cache" XDG_CONFIG_HOME="$PWD/config"
exec opencode "$@"
"#,
        )?;
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700))?;
        let index = Arc::new(SessionIndex::load(dir.path().join("index.json")));
        let open = |sid: Option<&str>| {
            AcpBackend::spawn(
                HarnessId::OpenCode,
                &cli,
                dir.path().to_str().unwrap(),
                sid,
                index.clone(),
                None,
            )
        };
        let current = |backend: &AcpBackend| -> Result<String> {
            let deadline = Instant::now() + Duration::from_secs(4);
            loop {
                let state = backend.state()?;
                if let Some(opt) = state["configOptions"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|it| it["id"] == OPTION)
                {
                    return Ok(opt["currentValue"].as_str().unwrap().to_owned());
                }
                ensure!(Instant::now() < deadline, "missing policy");
                thread::sleep(Duration::from_millis(20));
            }
        };
        let (backend, _rx) = open(None)?;
        assert_eq!(current(&backend)?, "default");
        let api = backend.opencode.lock().unwrap().clone().unwrap();
        for effect in ["deny", "allow", "ask"] {
            backend.set_config_option(OPTION, effect)?;
            assert_eq!(current(&backend)?, effect);
            let reply = api.call(
                "session.permission.create",
                &["--data", r#"{"action":"shell","resources":["echo test"]}"#],
            )?;
            assert_eq!(reply["data"]["effect"], effect);
        }
        // Recent ACP versions delete unprompted sessions on close. Use the
        // native API to persist the same policy without sending a prompt.
        let saved = api.run(&[
            "session.create",
            "--data",
            &json!({"permissions": api.session_info().unwrap()["permissions"]}).to_string(),
        ])?;
        let sid = saved["data"]["id"].as_str().context("missing saved id")?;
        backend.stop();
        let (resumed, _rx) = open(Some(sid))?;
        assert_eq!(current(&resumed)?, "ask");
        let api = resumed.opencode.lock().unwrap().clone().unwrap();
        resumed.set_config_option(OPTION, "default")?;
        assert_eq!(current(&resumed)?, "default");
        let scoped = json!([{"action":"shell","resource":"*","effect":"deny"}]);
        api.call(
            "session.update",
            &["--data", &json!({"permissions":scoped}).to_string()],
        )?;
        assert!(resumed.set_config_option(OPTION, "allow").is_err());
        assert_eq!(current(&resumed)?, "custom");
        assert!(resumed.set_config_option(OPTION, "allow").is_err());
        assert_eq!(api.session_info().unwrap()["permissions"], scoped);
        resumed.switch_session(None)?;
        assert_eq!(current(&resumed)?, "default");
        resumed.stop();
        Ok(())
    }
}
