use super::Service;
use crate::{agent::Agent, string};
use anyhow::Result;
use serde_json::{json, Value};
use std::sync::{atomic::Ordering::SeqCst, Arc};

/// A running agent may not have written its first message to the workspace listing yet.
fn startup_session(
    agents: &[Arc<Agent>],
    active: Option<&Arc<Agent>>,
    cwd: &str,
    roots: &[String],
) -> Value {
    agents
        .iter()
        .filter(|a| {
            a.ready.load(SeqCst) && !a.closed.load(SeqCst) && roots.contains(&a.cwd) && a.busy()
        })
        .filter_map(|a| Some((a, a.file()?)))
        .max_by_key(|(a, _)| {
            (
                active.is_some_and(|current| Arc::ptr_eq(a, current)),
                a.cwd == cwd,
                *a.touched.lock().unwrap(),
            )
        })
        .map_or(
            Value::Null,
            |(a, path)| json!({"cwd":a.cwd, "sessionPath":path}),
        )
}

impl Service {
    /// A hidden main window keeps its WebView. Only the desktop should follow a relaunch.
    pub fn relaunch(&self, hidden: bool, _arg: Option<&str>) {
        #[cfg(target_os = "windows")]
        if let Some(uri) = _arg.filter(|arg| arg.starts_with(super::notifications::SCHEME)) {
            // An expired or dismissed toast must never replace the view with a blank.
            if let Some(target) = self.take_notification(uri) {
                self.send_relaunch(target);
            }
            return;
        }
        if !hidden {
            return;
        }
        let active = self.agents.active();
        let cwd = self.active.lock().unwrap().clone();
        let target = startup_session(
            &self.agents.all(),
            active.as_ref(),
            &cwd,
            &self.roots.lock().unwrap(),
        );
        self.send_relaunch(target);
    }

    pub(super) fn send_relaunch(&self, target: Value) {
        self.events
            .send(json!({"kind":"event", "channel":"pi:relaunch", "payload":target}));
    }

    pub(super) fn bootstrap(&self, include_active: bool) -> Result<Value> {
        let _guard = self.workspaces.lock().unwrap();
        let _opening = self.listings.opening();
        let mut v = self.tools.run("pi:get-bootstrap", json!([]))?;
        v["appVersion"] = json!(env!("CARGO_PKG_VERSION"));
        self.set_roots(&v["workspaces"])?;
        let cwd = string(&v["cwd"])?.to_owned();
        *self.active.lock().unwrap() = cwd.clone();
        v["sessions"] = self.list_all_sessions(&cwd);
        v["archivedSessions"] = self.agents.sessions.list(&cwd, true);
        if v["runtime"].is_object() {
            self.agents
                .runtimes
                .lock()
                .unwrap()
                .insert(cwd.clone(), v["runtime"].clone());
        }
        v["harnesses"] = json!(crate::kernel::registry().probe_all(
            v.get("runtime").filter(|r| r.is_object())
        ));
        let ui = crate::settings::get_ui_settings(&self.profile);
        v["defaultHarness"] = ui["defaultHarness"].clone();
        let active = self.agents.active();
        let agents = self.agents.all();
        v["startupSession"] =
            startup_session(&agents, active.as_ref(), &cwd, &self.roots.lock().unwrap());
        // A toast may have started the desktop before the WebView had a listener.
        #[cfg(target_os = "windows")]
        if include_active {
            let arg = std::env::args_os().nth(1);
            if let Some(target) = arg
                .as_ref()
                .and_then(|s| s.to_str())
                .and_then(|uri| self.take_notification(uri))
            {
                v["startupSession"] = target;
            }
        }
        // An idle or unresponsive old view must not block the selected session.
        if let Some(a) = active.filter(|a| {
            include_active
                && a.file()
                    .is_some_and(|path| v["startupSession"]["sessionPath"] == path)
        }) {
            if let Ok(mut view) = a.describe() {
                if self.agents.attach_open_view(&a, &mut view, false).is_ok() {
                    v["activeView"] = view;
                }
            }
        }
        v["runningSessions"] = json!(agents
            .iter()
            .filter(|a| a.run.lock().unwrap().streaming)
            .filter_map(|a| a.file())
            .collect::<Vec<_>>());
        Ok(v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::HarnessId;

    #[test]
    fn launch_follows_live_work_across_projects_and_ignores_finished_history() {
        for harness in HarnessId::VISIBLE {
            let agent = |cwd: &str, file: &str| {
                let a = Agent::for_test(
                    file.into(),
                    harness,
                    cwd.into(),
                    Value::Null,
                    Some(file.into()),
                );
                a.ready.store(true, SeqCst);
                a
            };
            let current = agent("/here", "current");
            let other = agent("/there", "other");
            let agents = [current.clone(), other.clone()];
            let roots = ["/here".into(), "/there".into()];
            let select = |active| startup_session(&agents, active, "/here", &roots);
            assert_eq!(select(Some(&current)), Value::Null);
            other.run.lock().unwrap().streaming = true;
            assert_eq!(
                select(Some(&current)),
                json!({"cwd":"/there", "sessionPath":"other"})
            );
            assert_eq!(
                startup_session(&agents, None, "/here", &roots[..1]),
                Value::Null
            );
            current.run.lock().unwrap().streaming = true;
            assert_eq!(select(None)["sessionPath"], "current");
            assert_eq!(select(Some(&other))["sessionPath"], "other");
            other.run.lock().unwrap().clear_stopped();
            current.run.lock().unwrap().clear_stopped();
            assert_eq!(select(Some(&current)), Value::Null);
            current.run.lock().unwrap().compacting = true;
            assert_eq!(select(None)["sessionPath"], "current");
        }
    }
}
