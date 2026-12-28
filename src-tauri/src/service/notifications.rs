//! Capture the finished session before its idle child can be reused or reaped.
use super::Service;
use crate::{agent::Agent, string};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub(super) use linux::Notifications;
#[cfg(any(target_os = "windows", test))]
mod launches;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub(super) use launches::SCHEME;

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    cwd: String,
    session_path: String,
}

impl Target {
    fn capture(value: &Value, agent: Option<&Agent>) -> Option<Self> {
        let field = |name: &str| value[name].as_str().filter(|s| !s.is_empty());
        // Only fill gaps from the same session, never from the current workspace.
        let agent = agent.filter(|a| {
            field("sessionKey") == Some(a.key().as_str())
                && field("cwd").is_none_or(|cwd| cwd == a.cwd)
                && field("sessionPath").is_none_or(|path| a.file().as_deref() == Some(path))
        });
        Some(Self {
            cwd: field("cwd")
                .or_else(|| agent.map(|a| a.cwd.as_str()))?
                .to_owned(),
            session_path: field("sessionPath")
                .map(str::to_owned)
                .or_else(|| agent?.file())?,
        })
    }

    fn selection(self, roots: &[String]) -> Option<Value> {
        roots.contains(&self.cwd).then(|| serde_json::json!(self))
    }
}

impl Service {
    pub(super) fn notify(&self, value: &Value) -> Result<Value> {
        let Some(app) = self.app.as_ref() else {
            return Ok(Value::Null);
        };
        let title = string(&value["title"])?;
        let body = value["body"].as_str().unwrap_or_default();
        let target = Target::capture(value, None).or_else(|| {
            let key = value["sessionKey"].as_str().filter(|key| !key.is_empty())?;
            let agent = self.agents.resolve_target(Some(key)).ok()?;
            Target::capture(value, Some(&agent))
        });
        #[cfg(target_os = "linux")]
        self.notifications.show(app, title, body, target)?;
        #[cfg(target_os = "windows")]
        windows::show(&self.profile, &app.config().identifier, title, body, target)?;
        Ok(Value::Null)
    }

    #[cfg(target_os = "windows")]
    pub(super) fn take_notification(&self, uri: &str) -> Option<Value> {
        launches::take(&self.profile, uri)?.selection(&self.roots.lock().unwrap())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::HarnessId;
    use serde_json::json;

    #[test]
    fn completion_survives_child_reuse_and_reopens_the_original_history() -> Result<()> {
        let dir = tempfile::tempdir()?;
        for harness in HarnessId::VISIBLE {
            let path = match harness {
                HarnessId::Pi => "/sessions/会话 1.jsonl".to_owned(),
                other => format!("acp://{}/history", other.as_str()),
            };
            let cwd = "/other project";
            let agent = Agent::for_test(
                "key".into(),
                harness,
                cwd.into(),
                Value::Null,
                Some(path.clone()),
            );
            let expected = json!({"cwd":cwd, "sessionPath":path});
            let captured = Target::capture(&json!({"sessionKey":"key"}), Some(&agent)).unwrap();
            assert_eq!(serde_json::to_value(&captured)?, expected);
            assert!(Target::capture(&json!({"sessionKey":"other"}), Some(&agent)).is_none());

            agent.set_key("reused".into());
            *agent.path.lock().unwrap() = Some("unrelated".into());
            let uri = launches::save(dir.path(), captured)?;
            let other = launches::save(
                dir.path(),
                Target::capture(&json!({"cwd":cwd,"sessionPath":"other"}), None).unwrap(),
            )?;
            assert!(!uri.contains(cwd) && !uri.contains(&path));
            assert!(launches::take(dir.path(), &format!("{uri}/other")).is_none());
            assert_eq!(
                launches::take(dir.path(), &uri)
                    .unwrap()
                    .selection(&[cwd.into()]),
                Some(expected.clone())
            );
            assert!(launches::take(dir.path(), &uri).is_none());
            assert_eq!(
                launches::take(dir.path(), &other).unwrap().session_path,
                "other"
            );

            assert!(Target::capture(&expected, None)
                .unwrap()
                .selection(&["/elsewhere".into()])
                .is_none());
        }
        Ok(())
    }
}
