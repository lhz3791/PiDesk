//! Native discovery and admission control for desktop-managed CLI updates.
use super::Service;
use crate::harness::{self, HarnessId, HarnessProtocol};
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    sync::{atomic::Ordering::SeqCst, Mutex, RwLock, RwLockReadGuard},
};

#[derive(Default)]
pub(super) struct Updates {
    // Serialize checks and installs without blocking other desktop operations.
    serial: Mutex<()>,
    checked: Mutex<HashMap<HarnessId, Value>>,
    gate: RwLock<()>,
}

impl Updates {
    // Never hold the session switch lock across downloads. Refuse new work in
    // the short race between the final idle probe and completing an install.
    pub(super) fn permit(&self, channel: &str) -> Result<Option<RwLockReadGuard<'_, ()>>> {
        if matches!(
            channel,
            "pi:prompt"
                | "pi:steer"
                | "pi:follow-up"
                | "pi:compact"
                | "pi:resume-interrupted"
                | "pi:app-update-install"
                | "pi:app-update-restart"
                | "pi:restart-agent"
                | "pi:start"
                | "pi:wake"
                | "pi:new-session"
                | "pi:open-background"
                | "pi:switch-session"
                | "pi:fork"
                | "pi:revert"
        ) {
            return Ok(Some(
                self.gate
                    .try_read()
                    .map_err(|_| anyhow::anyhow!("Kernel update in progress"))?,
            ));
        }
        Ok(None)
    }
}

fn probe(id: HarnessId) -> Value {
    let info = harness::probe_one(id, None);
    if id == HarnessId::Codex && info.protocol != HarnessProtocol::CodexAppServer {
        return json!({});
    }
    json!({"path":info.executable,"version":info.version})
}

fn kernel_id(args: &Value) -> Result<HarnessId> {
    args[0]
        .as_str()
        .and_then(HarnessId::parse)
        .filter(|id| HarnessId::VISIBLE.contains(id))
        .context("Unknown kernel")
}

fn single_kernel(args: &Value) -> Result<HarnessId> {
    let id = kernel_id(args)?;
    ensure!(
        args.as_array().is_some_and(|a| a.len() == 1),
        "Invalid kernel arguments"
    );
    Ok(id)
}

fn config_folder(dir: &str) -> Result<String> {
    ensure!(
        Path::new(dir).is_absolute(),
        "Expected a local configuration folder"
    );
    let path = crate::desktop::validate_open_target(dir, &[dir.to_owned()])?;
    ensure!(Path::new(&path).is_dir(), "Expected a configuration folder");
    Ok(path)
}

fn target(args: &Value) -> Result<(HarnessId, bool)> {
    let id = kernel_id(args)?;
    ensure!(
        args.as_array().is_some_and(|a| a.len() == 2),
        "Invalid kernel arguments"
    );
    Ok((id, args[1].as_bool().context("Missing update mode")?))
}

impl Service {
    pub(super) fn skills(&self, channel: &str, args: &Value) -> Result<Value> {
        let kernel = kernel_id(args)?.as_str();
        let cwd = self.root(&args[1])?;
        if channel == "pi:skills-list" {
            return self.tools.run(channel, json!([kernel, cwd]));
        }
        let id = crate::string(&args[2])?;
        ensure!(
            id.len() == 64 && id.bytes().all(|c| c.is_ascii_hexdigit()),
            "Invalid skill id"
        );
        self.tools.run(channel, json!([kernel, cwd, id]))
    }

    pub(super) fn list_harnesses(&self) -> Result<Value> {
        let cwd = self.root(&Value::Null)?;
        let runtime = self.tools.run("kernels:runtime", json!([cwd]))?;
        let runtime = runtime.is_object().then_some(runtime);
        let mut runtimes = self.agents.runtimes.lock().unwrap();
        if let Some(rt) = &runtime {
            runtimes.insert(cwd, rt.clone());
        } else {
            runtimes.remove(&cwd);
        }
        drop(runtimes);
        Ok(json!(harness::probe_all(runtime.as_ref())))
    }

    fn kernel_inputs(&self) -> Result<Value> {
        let cwd = self.root(&Value::Null)?;
        Ok(json!({
            "cwd": cwd,
            "codex": probe(HarnessId::Codex),
            "opencode": probe(HarnessId::OpenCode),
            "grok": probe(HarnessId::Grok),
        }))
    }

    pub(super) fn check_kernels(&self) -> Result<Value> {
        let _serial = self.kernels.serial.lock().unwrap();
        let inputs = self.kernel_inputs()?;
        let rows = self.tools.run("kernels:check", json!([inputs]))?;
        *self.kernels.checked.lock().unwrap() = rows
            .as_array()
            .context("Invalid kernel list")?
            .iter()
            .filter_map(|row| Some((HarnessId::parse(row["id"].as_str()?)?, row.clone())))
            .collect();
        Ok(rows)
    }

    pub(super) fn open_kernel_config_folder(&self, args: &Value) -> Result<Value> {
        let id = single_kernel(args)?;
        let dir = self.tools.run("kernels:config-dir", json!([id.as_str()]))?;
        let folder = config_folder(crate::string(&dir)?)?;
        // Only authorize this directory for the current request, never as a workspace.
        crate::desktop::call(self.app.as_ref(), "pi:open-path", &json!(folder), &[folder])
    }

    /// First installation is explicit and separate from the automatic update queue.
    pub(super) fn add_kernel(&self, args: &Value) -> Result<Value> {
        let id = single_kernel(args)?;
        let failure = |reason: &str| json!({"status":"failed","reason":reason});
        let _serial = self.kernels.serial.lock().unwrap();
        let Ok(_guard) = self.kernels.gate.try_write() else {
            return Ok(failure("busy"));
        };
        if self.agents.draining.load(SeqCst)
            || self
                .agents
                .all()
                .iter()
                .any(|agent| !agent.confirmed_idle())
        {
            return Ok(failure("busy"));
        }
        let inputs = self.kernel_inputs()?;
        let result = self
            .tools
            .run("kernels:add", json!([inputs, id.as_str()]))?;
        if let Some(reason) = result["reason"].as_str() {
            return Ok(failure(reason));
        }
        let verified = self.tools.run(
            "kernels:verify-add",
            json!([self.kernel_inputs()?, id.as_str()]),
        )?;
        if !verified["kernel"].is_object() {
            return Ok(failure(verified["reason"].as_str().unwrap_or("verify")));
        }
        let runtime = verified.get("runtime").filter(|v| v.is_object());
        let harness = harness::probe_one(id, runtime);
        if !harness.available {
            return Ok(failure("verify"));
        }
        if let Some(rt) = runtime {
            self.agents
                .runtimes
                .lock()
                .unwrap()
                .insert(crate::string(&inputs["cwd"])?.to_owned(), rt.clone());
        }
        self.kernels
            .checked
            .lock()
            .unwrap()
            .insert(id, verified["kernel"].clone());
        Ok(json!({"status":"added","harness":harness.to_json(),"kernel":verified["kernel"]}))
    }

    pub(super) fn install_kernel(&self, args: &Value) -> Result<Value> {
        let (id, automatic) = target(args)?;
        // Only reuse metadata returned by our helper. No path, version, URL
        // or command line is ever supplied by the renderer.
        let _serial = self.kernels.serial.lock().unwrap();
        let row = self
            .kernels
            .checked
            .lock()
            .unwrap()
            .get(&id)
            .cloned()
            .context("Check for kernel updates first")?;
        ensure!(
            row["status"] == "available" && row["method"] != "external",
            "No supported update"
        );
        if automatic
            && (row["automatic"] != true
                || crate::settings::get_ui_settings(&self.profile)["autoUpdateKernels"] != true)
        {
            return Ok(json!({"status":"cancelled"}));
        }
        let busy = json!({"status":"busy"});
        if self.agents.all().iter().any(|agent| agent.busy()) {
            return Ok(busy);
        }
        let inputs = self.kernel_inputs()?;
        let Ok(_guard) = self.kernels.gate.try_write() else {
            return Ok(busy);
        };
        if self.agents.draining.load(SeqCst)
            || self
                .agents
                .all()
                .iter()
                .any(|agent| !agent.confirmed_idle())
        {
            return Ok(busy);
        }
        let result = self
            .tools
            .run("kernels:install", json!([inputs, row, automatic]));
        if id == HarnessId::Pi {
            self.agents.runtimes.lock().unwrap().clear();
        } else if let Some(path) = row["path"].as_str() {
            harness::invalidate_version(Path::new(path));
            if id == HarnessId::OpenCode {
                self.agents.standby.invalidate();
            }
        }
        result?;
        let refreshed = self
            .tools
            .run("kernels:verify", json!([self.kernel_inputs()?, row]))?;
        if refreshed["runtime"].is_object() {
            self.agents.runtimes.lock().unwrap().insert(
                crate::string(&inputs["cwd"])?.to_owned(),
                refreshed["runtime"].clone(),
            );
        }
        let row = refreshed["kernel"].clone();
        self.kernels.checked.lock().unwrap().insert(id, row.clone());
        Ok(json!({"status":"installed","kernel":row}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn config_folder_only_opens_existing_directories() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let dir = temp.path().join("Pi profile");
        assert!(config_folder(dir.to_str().unwrap()).is_err());
        assert!(!dir.exists());
        std::fs::create_dir(&dir)?;
        let file = dir.join("settings.json");
        std::fs::write(&file, "{}")?;
        assert!(config_folder(file.to_str().unwrap()).is_err());
        assert!(config_folder("https://example.com").is_err());
        assert!(config_folder("relative").is_err());
        let actual = config_folder(dir.to_str().unwrap())?;
        assert_eq!(Path::new(&actual).canonicalize()?, dir.canonicalize()?);
        Ok(())
    }

    #[test]
    fn skills_require_an_open_workspace_and_never_forward_file_paths() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let script = temp.path().join("echo.cjs");
        std::fs::write(
            &script,
            "const data=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(JSON.stringify({data}))",
        )?;
        let host = Service::start(script, temp.path().to_owned(), None)?;
        let cwd = temp.path().to_string_lossy();
        let id = "a".repeat(64);
        let args = json!(["pi", cwd, id]);
        assert!(host.call("pi:skills-delete", &args).is_err());
        host.set_roots(&json!([{"cwd": cwd}]))?;
        assert!(host
            .call("pi:skills-list", &json!(["unknown", cwd]))
            .is_err());
        assert!(host
            .call("pi:skills-delete", &json!(["pi", cwd, "../file"]))
            .is_err());
        assert!(host.call("pi:skills-save", &args).is_err());
        assert_eq!(
            host.call("pi:skills-list", &args)?["args"],
            json!(["pi", cwd])
        );
        for channel in ["pi:skills-read", "pi:skills-delete"] {
            assert_eq!(
                host.call(channel, &args)?,
                json!({"channel": channel, "args": args})
            );
        }
        host.shutdown();
        Ok(())
    }

    #[test]
    fn config_folder_requests_accept_only_one_visible_kernel_id() {
        for id in HarnessId::VISIBLE {
            assert_eq!(single_kernel(&json!([id.as_str()])).unwrap(), id);
        }
        for args in [
            json!([]),
            json!(["pi", "/tmp/settings.json"]),
            json!(["gemini"]),
            json!(["/tmp/settings.json"]),
            json!([{"id": "pi"}]),
        ] {
            assert!(single_kernel(&args).is_err());
        }
    }

    #[test]
    fn installs_accept_only_known_ids_and_boolean_mode() {
        for args in [
            json!(["codex", false, "/bin/sh"]),
            json!(["gemini", true]),
            json!(["pi", "update"]),
            json!([{"id":"pi"},false]),
        ] {
            assert!(target(&args).is_err());
        }
        assert_eq!(
            target(&json!(["opencode", true])).unwrap(),
            (HarnessId::OpenCode, true)
        );
        assert_eq!(
            target(&json!(["grok", true])).unwrap(),
            (HarnessId::Grok, true)
        );
        assert_eq!(
            target(&json!(["grok", false])).unwrap(),
            (HarnessId::Grok, false)
        );
    }

    #[test]
    fn auto_is_opt_in_and_background_work_defers_manual_install() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let script = temp.path().join("unused.cjs");
        std::fs::write(&script, "process.exit(1)")?;
        let host = Service::start(script, temp.path().to_owned(), None)?;
        host.kernels.checked.lock().unwrap().insert(
            HarnessId::Pi,
            json!({"id":"pi","status":"available","automatic":true,"method":"pi"}),
        );
        assert!(host
            .call("pi:kernel-add", &json!(["pi", "custom-package"]))
            .is_err());
        assert!(host.call("pi:kernel-add", &json!(["unsafe"])).is_err());
        let call = |automatic| host.call("pi:kernel-install", &json!(["pi", automatic]));
        assert_eq!(call(true)?["status"], "cancelled");
        let agent = crate::agent::Agent::for_test(
            "other".into(),
            HarnessId::Codex,
            "/another".into(),
            Value::Null,
            None,
        );
        agent.run.lock().unwrap().dialogs.insert("waiting".into());
        host.agents
            .book
            .lock()
            .unwrap()
            .list
            .insert(agent.key(), agent);
        assert_eq!(call(false)?["status"], "busy");
        assert_eq!(
            host.call("pi:kernel-add", &json!(["opencode"]))?["reason"],
            "busy"
        );
        assert_eq!(
            host.call("pi:kernel-add", &json!(["grok"]))?["reason"],
            "busy"
        );
        host.kernels.checked.lock().unwrap().insert(
            HarnessId::Grok,
            json!({"id":"grok","status":"available","automatic":true,"method":"grok"}),
        );
        assert_eq!(
            host.call("pi:kernel-install", &json!(["grok", true]))?["status"],
            "cancelled"
        );
        host.call("pi:set-ui-settings", &json!([{"autoUpdateKernels":true}]))?;
        host.call(
            "pi:set-ui-settings",
            &json!([{"theme":"dark","autoUpdateKernels":"false"}]),
        )?;
        assert_eq!(call(true)?["status"], "busy");
        assert_eq!(
            host.call("pi:kernel-install", &json!(["grok", true]))?["status"],
            "busy"
        );
        host.shutdown();
        Ok(())
    }

    #[test]
    fn updates_and_submissions_exclude_each_other_but_abort_stays_available() {
        let updates = Updates::default();
        let prompt = updates.permit("pi:prompt").unwrap();
        assert!(updates.gate.try_write().is_err());
        drop(prompt);
        let _install = updates.gate.try_write().unwrap();
        assert!(updates.permit("pi:compact").is_err());
        assert!(updates.permit("pi:prompt").is_err());
        assert!(updates.permit("pi:abort").is_ok());
    }
}
