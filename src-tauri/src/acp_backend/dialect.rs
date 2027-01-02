//! Vendor-specific ACP extension hooks. Standard ACP transport, replay, and
//! session state stay in `acp_backend`; OpenCode and Grok quirks live here.
use super::*;

pub(super) trait AcpDialect: Send + Sync {
    fn on_pre_init(&self, _executable: &Path, _cwd: &str, _existing_id: Option<&str>) {}

    fn list_init_timeout(&self, _warming: bool) -> Duration {
        LIST_TIMEOUT
    }

    fn list_timeout(&self) -> Duration {
        LIST_TIMEOUT
    }

    /// Optional post-list warmup hook. Returns `Ok(Some(id))` if a throwaway
    /// session was created and deleted so standby can ignore its trailing updates,
    /// or `Err(())` if warmup failed and the process should not be parked.
    fn warm_after_list(
        &self,
        _rpc: &AcpRpc,
        _cwd: &str,
        _init: &Value,
    ) -> std::result::Result<Option<String>, ()> {
        Ok(None)
    }

    fn is_benign_standby_notification(
        &self,
        method: &str,
        params: &Value,
        ignored_session_id: Option<&str>,
    ) -> bool {
        method == "session/update"
            && ignored_session_id.is_some_and(|sid| params["sessionId"].as_str() == Some(sid))
    }

    fn probes_unadvertised_steering(&self) -> bool {
        false
    }

    fn initial_permissions(&self) -> Option<Value> {
        None
    }

    fn uses_opencode_api(&self) -> bool {
        false
    }

    fn extra_notification_method(&self) -> Option<&'static str> {
        None
    }

    fn emits_stats_on_turn_end(&self) -> bool {
        false
    }

    fn set_config_option(
        &self,
        _backend: &AcpBackend,
        _option_id: &str,
        _value: &str,
    ) -> Option<Result<Value>> {
        None
    }

    fn compact(&self, _rpc: &AcpRpc, _session_id: &str) -> Result<Value> {
        anyhow::bail!("Compaction is not supported for this harness")
    }

    fn delete_remote(&self, _backend: &AcpBackend) -> Result<bool> {
        Ok(false)
    }

    fn rename_remote(&self, _backend: &AcpBackend, _name: &str) -> Result<()> {
        Ok(())
    }
}

struct StandardDialect;
impl AcpDialect for StandardDialect {}

struct OpenCodeDialect;
impl AcpDialect for OpenCodeDialect {
    fn on_pre_init(&self, executable: &Path, cwd: &str, existing_id: Option<&str>) {
        // Overlap OpenCode's schema discovery with ACP boot and warmup.
        opencode::SchemaProbe::start(executable, cwd, existing_id);
    }

    fn list_init_timeout(&self, warming: bool) -> Duration {
        if cfg!(windows) || warming {
            INIT_TIMEOUT
        } else {
            LIST_TIMEOUT
        }
    }

    fn warm_after_list(
        &self,
        rpc: &AcpRpc,
        cwd: &str,
        init: &Value,
    ) -> std::result::Result<Option<String>, ()> {
        if !init["agentCapabilities"]["sessionCapabilities"]["delete"].is_object() {
            return Ok(None);
        }
        // OpenCode lazily boots workspace services on the first session/new or
        // session/load. Create and delete one blank session so foreground opens
        // avoid that multi-second stall without leaving anything in history.
        let created = rpc
            .request(
                "session/new",
                json!({"cwd": cwd, "mcpServers": []}),
                Some(SESSION_TIMEOUT),
            )
            .map_err(|_| ())?;
        let sid = created["sessionId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(())?;
        rpc.request(
            "session/delete",
            json!({"sessionId": sid}),
            Some(LIST_TIMEOUT),
        )
        .map_err(|_| ())?;
        Ok(Some(sid.to_owned()))
    }

    fn probes_unadvertised_steering(&self) -> bool {
        true
    }

    fn uses_opencode_api(&self) -> bool {
        true
    }

    fn set_config_option(
        &self,
        backend: &AcpBackend,
        option_id: &str,
        value: &str,
    ) -> Option<Result<Value>> {
        (option_id == opencode::permissions::OPTION)
            .then(|| backend.set_session_permissions(value))
    }
}

struct GrokDialect;
impl AcpDialect for GrokDialect {
    fn list_init_timeout(&self, _warming: bool) -> Duration {
        INIT_TIMEOUT
    }

    fn list_timeout(&self) -> Duration {
        INIT_TIMEOUT
    }

    fn is_benign_standby_notification(
        &self,
        method: &str,
        params: &Value,
        ignored_session_id: Option<&str>,
    ) -> bool {
        method.starts_with("_x.ai/")
            || (method == "session/update"
                && ignored_session_id.is_some_and(|sid| params["sessionId"].as_str() == Some(sid)))
    }

    fn initial_permissions(&self) -> Option<Value> {
        Some(grok::permission_option("ask"))
    }

    fn extra_notification_method(&self) -> Option<&'static str> {
        Some("_x.ai/session_notification")
    }

    fn emits_stats_on_turn_end(&self) -> bool {
        true
    }

    fn set_config_option(
        &self,
        backend: &AcpBackend,
        option_id: &str,
        value: &str,
    ) -> Option<Result<Value>> {
        if option_id == grok::PERMISSION_OPTION {
            return Some(grok::set_permission_mode(backend, value));
        }
        if option_id == "mode" {
            return Some(
                grok::set_mode(backend, value).map(|next| backend.commit_config_options(next)),
            );
        }
        None
    }

    fn compact(&self, rpc: &AcpRpc, session_id: &str) -> Result<Value> {
        grok::compact(rpc, session_id)
    }

    fn delete_remote(&self, backend: &AcpBackend) -> Result<bool> {
        let _ = grok::delete_remote_session(&backend.executable, &backend.cwd, &backend.session_id());
        Ok(true)
    }

    fn rename_remote(&self, backend: &AcpBackend, name: &str) -> Result<()> {
        if !backend.rpc.ended() {
            grok::rename(&backend.rpc, &backend.session_id(), name)?;
            backend.projector.lock().unwrap().session_name = Some(name.to_owned());
        }
        Ok(())
    }
}

static STANDARD: StandardDialect = StandardDialect;
static OPENCODE: OpenCodeDialect = OpenCodeDialect;
static GROK: GrokDialect = GrokDialect;

pub(super) fn dialect_for(harness: HarnessId) -> &'static dyn AcpDialect {
    match harness {
        HarnessId::OpenCode => &OPENCODE,
        HarnessId::Grok => &GROK,
        _ => &STANDARD,
    }
}
