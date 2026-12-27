//! Native desktop router. Calls use the original renderer request ids; private
//! helper commands and agent stdin are never exposed to the WebView.
mod kernels;
mod preview;
mod quick_commit;
mod remote_api;
use crate::{agent::Agents, files, git, remote::RemoteHost, string, tools::Tools};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{atomic::Ordering::SeqCst, mpsc::SyncSender, Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{ipc::Channel, State};

#[derive(Default, Clone)]
pub struct Events {
    channel: Arc<Mutex<Option<Channel<Value>>>>,
    remote_sinks: Arc<Mutex<HashMap<String, SyncSender<Value>>>>,
    pub history: Arc<crate::history::History>,
}
impl Events {
    fn send(&self, v: Value) {
        let channel = self.channel.lock().unwrap().clone();
        if let Some(c) = channel {
            let _ = c.send(v);
        }
    }
    pub fn add_remote_sink(&self, id: String, tx: SyncSender<Value>) {
        self.remote_sinks.lock().unwrap().insert(id, tx);
    }
    pub fn remove_remote_sink(&self, id: &str) {
        self.remote_sinks.lock().unwrap().remove(id);
    }
    pub fn emit(&self, channel: &str, mut payload: Value) {
        if channel == "pi:event" {
            if let Some(batch) = payload.as_array_mut() {
                for event in batch {
                    self.history.event(event);
                }
            }
        }
        // json! serializes embedded Values by reference, duplicating the tree.
        let mut frame = json!({"kind":"event","channel":channel});
        frame["payload"] = payload;
        let has_remote = !self.remote_sinks.lock().unwrap().is_empty();
        if has_remote {
            let remote_frame = frame.clone();
            let mut sinks = self.remote_sinks.lock().unwrap();
            sinks.retain(|_, tx| match tx.try_send(remote_frame.clone()) {
                Ok(()) | Err(std::sync::mpsc::TrySendError::Full(_)) => true,
                Err(std::sync::mpsc::TrySendError::Disconnected(_)) => false,
            });
        }
        self.send(frame)
    }
}

pub struct Service {
    tools: Arc<Tools>,
    profile: PathBuf,
    app: Option<tauri::AppHandle>,
    pub(crate) agents: Arc<Agents>,
    pub(crate) events: Events,
    roots: Mutex<Vec<String>>,
    active: Mutex<String>,
    workspaces: Mutex<()>,
    kernels: kernels::Updates,
    pub(crate) remote: Arc<RemoteHost>,
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    pending_update: Mutex<Option<PathBuf>>,
}
impl Service {
    pub fn start(
        script: PathBuf,
        profile: PathBuf,
        app: Option<tauri::AppHandle>,
    ) -> Result<Arc<Self>> {
        let tools = Arc::new(Tools::new(profile.clone(), script)?);
        let events = Events::default();
        let agents = Agents::new(events.clone(), tools.clone());
        let remote = RemoteHost::load(profile.clone(), events.clone())?;
        let weak = Arc::downgrade(&agents);
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(1));
            let Some(agents) = weak.upgrade() else { break };
            if agents.draining.load(SeqCst) {
                break;
            }
            agents.retry_due();
            agents.reap();
            agents.collect_idle();
        });
        let service = Arc::new(Self {
            tools,
            profile,
            app,
            agents,
            events,
            roots: Mutex::default(),
            active: Mutex::default(),
            workspaces: Mutex::new(()),
            kernels: kernels::Updates::default(),
            remote,
            #[cfg(any(target_os = "windows", target_os = "macos"))]
            pending_update: Mutex::new(None),
        });
        service.remote.attach_and_start(&service);
        Ok(service)
    }
    pub fn keep_alive_for_remote(&self) -> bool {
        self.remote.keep_alive_in_background()
    }
    pub fn wait_for_turn(&self) -> bool {
        self.agents.all().iter().any(|a| {
            let run = a.run.lock().unwrap();
            // Dialogs require the normal shutdown cancellation path.
            (run.streaming || run.submitting || run.compacting || run.replaying)
                && run.dialogs.is_empty()
                && a.backend().is_ok_and(|b| !b.ended())
        })
    }
    pub fn shutdown(&self) {
        self.remote.shutdown();
        self.events.channel.lock().unwrap().take();
        self.agents.shutdown()
    }
    fn root(&self, cwd: &Value) -> Result<String> {
        let path = match cwd.as_str() {
            Some(s) if !s.is_empty() => s.to_owned(),
            _ => self.active.lock().unwrap().clone(),
        };
        ensure!(
            Path::new(&path).is_absolute() && self.roots.lock().unwrap().contains(&path),
            "That folder is not open"
        );
        Ok(path)
    }
    fn set_roots(&self, rows: &Value) -> Result<()> {
        let roots = rows
            .as_array()
            .context("Invalid workspace list")?
            .iter()
            .filter_map(|row| row["cwd"].as_str().map(str::to_owned))
            .collect::<Vec<_>>();
        ensure!(!roots.is_empty(), "No open workspaces");
        *self.roots.lock().unwrap() = roots;
        Ok(())
    }
    fn list_all_sessions(&self, cwd: &str) -> Value {
        let mut rows = self
            .agents
            .sessions
            .list(cwd, false)
            .as_array()
            .cloned()
            .unwrap_or_default();
        rows.extend(self.agents.acp_sessions.list(cwd));
        rows.sort_by(|a, b| {
            b["modified"]
                .as_str()
                .unwrap_or_default()
                .cmp(a["modified"].as_str().unwrap_or_default())
        });
        self.spawn_acp_sync(cwd);
        Value::Array(rows)
    }
    fn spawn_acp_sync(&self, cwd: &str) {
        for id in crate::harness::HarnessId::VISIBLE {
            if id == crate::harness::HarnessId::Pi {
                continue;
            }
            if !self.agents.acp_sessions.mark_synced(id, cwd) {
                continue;
            }
            let standby = self.agents.reserve_opencode(id, cwd);
            let index = self.agents.acp_sessions.clone();
            let events = self.events.clone();
            let target_cwd = cwd.to_owned();
            thread::spawn(move || {
                let probed = crate::harness::probe_one(id, None);
                let Some(exe) = probed.executable.filter(|_| probed.available) else {
                    return;
                };
                let protocol = probed.protocol;
                let synced = if protocol == crate::harness::HarnessProtocol::CodexAppServer {
                    crate::codex_backend::sync_remote_sessions(&exe, &target_cwd, &index)
                } else {
                    crate::acp_backend::sync_remote_sessions(id, &exe, &target_cwd, &index, standby)
                };
                if let Ok(true) = synced {
                    events.emit("pi:sessions-changed", json!({"cwd": target_cwd}));
                }
            });
        }
    }
    fn bootstrap(&self) -> Result<Value> {
        let _guard = self.workspaces.lock().unwrap();
        let mut v = self.tools.run("pi:get-bootstrap", json!([]))?;
        v["appVersion"] = json!(env!("CARGO_PKG_VERSION"));
        self.set_roots(&v["workspaces"])?;
        let cwd = string(&v["cwd"])?.to_owned();
        v["sessions"] = self.list_all_sessions(&cwd);
        v["archivedSessions"] = self.agents.sessions.list(&cwd, true);
        *self.active.lock().unwrap() = cwd.clone();
        if v["runtime"].is_object() {
            self.agents
                .runtimes
                .lock()
                .unwrap()
                .insert(cwd, v["runtime"].clone());
        }
        v["harnesses"] = json!(crate::harness::probe_all(
            v.get("runtime").filter(|r| r.is_object())
        ));
        let ui = crate::settings::get_ui_settings(&self.profile);
        v["defaultHarness"] = ui["defaultHarness"].clone();
        if let Some(a) = self.agents.active() {
            let mut view = a.describe()?;
            if view["dormant"] == true && a.harness == crate::harness::HarnessId::Pi {
                if let Some(path) = a.file() {
                    crate::transcript::attach_transcript_tail(
                        &mut view,
                        self.agents.stored_messages(&path)?,
                    );
                }
            }
            v["activeView"] = view;
        }
        v["runningSessions"] = json!(self
            .agents
            .all()
            .iter()
            .filter(|a| a.run.lock().unwrap().streaming)
            .filter_map(|a| a.file())
            .collect::<Vec<_>>());
        Ok(v)
    }
    fn open(&self, channel: &str, args: &Value) -> Result<Value> {
        let background = channel == "pi:open-background";
        let (dir, opts) = match channel {
            "pi:start" => (&args[0]["cwd"], args[0].clone()),
            "pi:new-session" => {
                let mut opts = json!({});
                if let Some(harness) = args[1].as_str() {
                    opts["harnessId"] = json!(harness);
                }
                (&args[0], opts)
            }
            _ => (
                &args[1],
                json!({"sessionPath":string(&args[0])?,"hasTranscript":args[2] == true}),
            ),
        };
        let cwd = self.root(dir)?;
        let result = self.agents.open(&cwd, &opts, background)?;
        if !background && result["status"] != "error" {
            *self.active.lock().unwrap() = cwd;
        }
        Ok(result)
    }
    fn workspaces(&self, channel: &str, args: &Value) -> Result<Value> {
        let _guard = self.workspaces.lock().unwrap();
        let _switch = self.agents.switch.lock().unwrap();
        let rows = self.tools.run(channel, args.clone())?;
        self.set_roots(&rows)?;
        if channel == "pi:workspace-close" {
            self.agents.standby.invalidate();
            let roots = self.roots.lock().unwrap().clone();
            for a in self.agents.all() {
                if !roots.contains(&a.cwd) && !self.agents.pinned(&a) && a.confirmed_idle() {
                    self.agents.remove(&a)
                }
            }
            let mut active = self.active.lock().unwrap();
            if !roots.contains(&active) {
                *active = roots[0].clone()
            }
        }
        Ok(rows)
    }
    pub fn call(&self, channel: &str, args: &Value) -> Result<Value> {
        ensure!(args.is_array(), "Invalid arguments");
        let _permit = self.kernels.permit(channel)?;
        let first = &args[0];
        match channel {
            "pi:get-bootstrap" => self.bootstrap(),
            "pi:get-ui-settings" => {
                let v = crate::settings::get_ui_settings(&self.profile);
                self.agents.english.store(v["locale"] == "en", SeqCst);
                Ok(v)
            }
            "pi:set-ui-settings" => {
                let _guard = self.tools.lock_writes();
                let v = crate::settings::patch_ui_settings(&self.profile, first);
                self.agents.english.store(v["locale"] == "en", SeqCst);
                self.events.emit("pi:ui-settings", v.clone());
                Ok(v)
            }
            "pi:open-workspaces"
            | "pi:workspace-add"
            | "pi:workspace-close"
            | "pi:workspace-reorder" => self.workspaces(channel, args),
            "pi:start" | "pi:new-session" | "pi:switch-session" | "pi:open-background" => {
                self.open(channel, args)
            }
            "pi:resume-interrupted" => {
                let roots = self.roots.lock().unwrap().clone();
                self.agents.resume(&roots)?;
                Ok(Value::Null)
            }
            "pi:wake" => Ok(json!(self.agents.wake()?)),
            "pi:restart-agent" => self.agents.restart_agent(string(first)?),
            "pi:git-quick-commit" => self.quick_commit(args),
            "pi:html-preview" => {
                crate::html_preview::open(self.app.as_ref(), Path::new(&self.root(first)?), args)
            }
            name if name.starts_with("pi:files-") => {
                files::call(channel, Path::new(&self.root(first)?), args)
            }
            name if name.starts_with("pi:git-") => {
                git::call(channel, Path::new(&self.root(first)?), args)
            }
            "pi:open-path" | "pi:notify" | "app:copy-text" => {
                let roots = if channel == "pi:open-path" {
                    self.roots.lock().unwrap().clone()
                } else {
                    Vec::new()
                };
                crate::desktop::call(self.app.as_ref(), channel, first, &roots)
            }
            "pi:list-workspaces" => Ok(crate::settings::list_recent_workspaces(&self.profile)),
            "pi:forget-workspace" => {
                let _guard = self.tools.lock_writes();
                Ok(crate::settings::forget_recent_workspace(
                    &self.profile,
                    string(first)?,
                ))
            }
            "pi:get-project-trust" => Ok(crate::settings::get_project_trust(&self.root(first)?)),
            "pi:set-project-trust" => {
                let _guard = self.tools.lock_writes();
                crate::settings::set_project_trust(&self.root(first)?, &args[1])
            }
            "pi:browse-workspace" | "pi:resolve-workspace" => self.tools.run(channel, args.clone()),
            "pi:list-sessions" => Ok(self.list_all_sessions(&self.root(first)?)),
            "pi:list-archived-sessions" => Ok(self.agents.sessions.list(&self.root(first)?, true)),
            "pi:session-messages" => self.preview_messages(string(first)?),
            "pi:list-harnesses" => self.list_harnesses(),
            "pi:skills-list" | "pi:skills-read" | "pi:skills-delete" => self.skills(channel, args),
            "pi:kernel-open-config-folder" => self.open_kernel_config_folder(args),
            "pi:kernel-add" => self.add_kernel(args),
            "pi:kernel-check" => self.check_kernels(),
            "pi:kernel-install" => self.install_kernel(args),
            "pi:session-tree" | "pi:session-usage" => {
                if let Some(path) = first.as_str() {
                    let parsed = crate::harness::SessionRef::parse(path)?;
                    if parsed.harness == crate::harness::HarnessId::Pi {
                        self.agents.sessions.check(&parsed.native_id, None)?;
                    }
                }
                self.agents.action(channel, args)
            }
            "pi:rename-session" => {
                if let Some(path) = first.as_str() {
                    let parsed = crate::harness::SessionRef::parse(path)?;
                    if parsed.harness == crate::harness::HarnessId::Pi {
                        self.agents.sessions.check(&parsed.native_id, None)?;
                    }
                }
                self.agents.action(channel, args)
            }
            name if name.starts_with("pi:mcp-") || name.starts_with("pi:model-") => {
                let explicit = match name {
                    "pi:mcp-list" | "pi:model-providers-list" | "pi:model-builtin-providers" => {
                        args.get(0)
                    }
                    "pi:mcp-set-enabled" => args.get(2),
                    _ => args.get(1),
                }
                .and_then(Value::as_str)
                .and_then(crate::harness::HarnessId::parse);
                let harness = explicit
                    .or_else(|| self.agents.active().map(|a| a.harness))
                    .or_else(|| {
                        crate::settings::get_ui_settings(&self.profile)["defaultHarness"]
                            .as_str()
                            .and_then(crate::harness::HarnessId::parse)
                    })
                    .unwrap_or(crate::harness::HarnessId::Pi);
                let mut call = json!({"channel": channel, "args": args, "harness": harness.as_str()});
                if name == "pi:model-provider-catalog" && harness != crate::harness::HarnessId::Pi {
                    if let Some(agent) = self.agents.active().filter(|a| a.harness == harness) {
                        if let Ok(models) = agent.backend().and_then(|b| b.get_models()) {
                            call["sessionModels"] = models;
                        }
                    }
                }
                self.tools.execute(call)
            }
            "pi:app-update-check" => self
                .tools
                .run("update:check", json!([env!("CARGO_PKG_VERSION")])),
            "pi:app-update-install" => {
                if self.wait_for_turn() {
                    return Ok(json!({"ok": false, "code": "busy"}));
                }
                let prepared = self
                    .tools
                    .run("update:prepare", json!([env!("CARGO_PKG_VERSION")]))?;
                let version = prepared["version"].as_str().unwrap_or_default().to_owned();
                let path = string(&prepared["path"])?.to_owned();
                let artifact = crate::update::validate_artifact(&path, &self.profile)?;
                #[cfg(target_os = "linux")]
                match crate::update::install_linux_package(&artifact) {
                    Ok(()) => Ok(json!({"ok": true, "version": version})),
                    Err(error) => Ok(json!({"ok": false, "error": format!("{error:#}")})),
                }
                #[cfg(any(target_os = "windows", target_os = "macos"))]
                {
                    // Stage the verified installer/archive to apply after exit so the
                    // running binary or .app bundle is not replaced while live.
                    *self.pending_update.lock().unwrap() = Some(artifact);
                    Ok(json!({"ok": true, "version": version}))
                }
                #[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
                {
                    let _ = (version, artifact);
                    Ok(json!({"ok": false, "code": "unsupported"}))
                }
            }
            "pi:app-update-restart" => {
                ensure!(
                    !self.wait_for_turn(),
                    "Wait for the current response to finish"
                );
                let app = self.app.as_ref().context("Restarting is not available")?;
                #[cfg(any(target_os = "windows", target_os = "macos"))]
                {
                    let installer = self.pending_update.lock().unwrap().take();
                    crate::update::schedule_install_and_relaunch(
                        app,
                        &self.profile,
                        installer.as_deref(),
                    )?;
                }
                #[cfg(not(any(target_os = "windows", target_os = "macos")))]
                crate::update::schedule_relaunch(app)?;
                Ok(Value::Null)
            }
            "pi:remote-status" => Ok(self.remote.status()),
            "pi:remote-configure" => self.remote.configure(first),
            "pi:remote-pair-create" => self.remote.create_pairing(),
            "pi:remote-pair-cancel" => Ok(self.remote.cancel_pairing()),
            "pi:remote-device-revoke" => self.remote.revoke_device(string(first)?),
            name if name.starts_with("pi:") => self.agents.action(channel, args),
            _ => bail!("Invalid desktop call"),
        }
    }
    fn send(&self, channel: &str, args: &Value) -> Result<()> {
        match channel {
            "pi:extension-ui-response" => self.agents.reply_dialog(args[0].clone()),
            "app:renderer-error" => {
                eprintln!("Renderer error: {}", args[0]);
                Ok(())
            }
            _ => bail!("Unknown desktop event"),
        }
    }
}

#[tauri::command]
pub fn connect(service: State<'_, Arc<Service>>, events: Channel<Value>) {
    *service.events.channel.lock().unwrap() = Some(events)
}

#[tauri::command]
pub async fn history_content(
    service: State<'_, Arc<Service>>,
    key: String,
    window: tauri::WebviewWindow,
) -> Result<tauri::ipc::Response, &'static str> {
    if window.label() != "main" || key.len() != 43 {
        return Err("history");
    }
    let history = service.events.history.clone();
    tauri::async_runtime::spawn_blocking(move || history.get(&key))
        .await
        .ok()
        .flatten()
        .map(tauri::ipc::Response::new)
        .ok_or("history")
}

#[tauri::command]
pub async fn dispatch(service: State<'_, Arc<Service>>, frame: Value) -> Result<(), String> {
    let channel = frame["channel"]
        .as_str()
        .ok_or("Invalid channel")?
        .to_owned();
    if !frame["args"].is_array() {
        return Err("Invalid arguments".into());
    }
    let host = service.inner().clone();
    let Some(id) = frame.get("id") else {
        // Run fire-and-forget writes such as extension UI replies off
        // the GTK main thread so pipe/mutex contention never stalls UI frames.
        return tauri::async_runtime::spawn_blocking(move || host.send(&channel, &frame["args"]))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string());
    };
    let id = id.as_str().ok_or("Invalid request id")?.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let reply = match host.call(&channel, &frame["args"]) {
            Ok(data) => {
                let mut frame = json!({"kind":"reply","id":id});
                frame["data"] = data;
                frame
            }
            Err(e) => json!({"kind":"reply","id":id,"error":format!("{e:#}")}),
        };
        host.events.send(reply);
    });
    Ok(())
}
