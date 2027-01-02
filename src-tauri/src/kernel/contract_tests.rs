//! Parameterized cross-kernel contract tests covering `KernelRegistry`,
//! standby reuse/invalidation, `AcpDialect` isolation, and `PiBackend`.
use super::*;
use crate::{
    harness::HarnessId,
    pi_backend::PiBackend,
    rpc::Rpc,
    session_index::SessionIndex,
    tools::Tools,
};
use serde_json::json;
use std::{
    any::Any,
    fs,
    path::PathBuf,
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
};

struct StubWarm(Arc<AtomicBool>);

impl WarmProcess for StubWarm {
    fn is_usable(&self) -> bool {
        !self.0.load(Ordering::Acquire)
    }

    fn into_any(self: Box<Self>) -> Box<dyn Any + Send> {
        self
    }
}

#[test]
fn registry_visible_contract_is_consistent() {
    let reg = registry();
    for driver in reg.visible() {
        let id = driver.id();
        assert!(reg.is_visible(id));
        assert_eq!(reg.get(id).id(), id);
        let policy = driver.policy();
        assert_eq!(policy.dormant_preview, id == HarnessId::Pi);
        assert_eq!(policy.syncs_remote_sessions, id != HarnessId::Pi);
    }
    assert!(!reg.is_visible(HarnessId::Gemini));
    assert!(!reg.is_visible(HarnessId::Claude));
}

#[test]
fn standby_contract_holds_across_every_standby_driver() {
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("bin");
    fs::write(&exe, "ok").unwrap();
    let standby = Arc::<Standby>::default();
    let ids: Vec<_> = registry().standby_ids().collect();
    assert!(!ids.is_empty());

    // Reserve, park, claim once, and confirm a second claim misses.
    for id in &ids {
        let ticket = standby.reserve(*id);
        let guard = ticket.begin(&exe, "/ws-a", "").unwrap();
        assert!(standby.has_cwd(*id, "/ws-a"));
        guard.finish(Box::new(StubWarm(Arc::new(AtomicBool::new(false)))));
        assert!(standby.claim(*id, "/ws-a", &exe, "").is_some());
        assert!(standby.claim(*id, "/ws-a", &exe, "").is_none());
    }

    // Invalidate one harness without disturbing sibling slots.
    for id in &ids {
        let guard = standby.reserve(*id).begin(&exe, "/ws-a", "").unwrap();
        guard.finish(Box::new(StubWarm(Arc::new(AtomicBool::new(false)))));
    }
    standby.invalidate_harness(ids[0]);
    assert!(!standby.has_cwd(ids[0], "/ws-a"));
    for id in &ids[1..] {
        assert!(standby.has_cwd(*id, "/ws-a"));
    }

    // retain_cwd clears all slots for other workspaces.
    standby.retain_cwd("/ws-b");
    for id in &ids {
        assert!(!standby.has_cwd(*id, "/ws-a"));
    }
}

#[test]
fn acp_dialect_isolates_vendor_extensions_from_standard_acp() {
    let mut mock_methods = Vec::new();
    for id in [
        HarnessId::OpenCode,
        HarnessId::Grok,
        HarnessId::Claude,
        HarnessId::Gemini,
    ] {
        let driver = registry().get(id);
        assert!(!driver.policy().dormant_preview);
        assert!(driver.policy().syncs_remote_sessions);
        mock_methods.push((id, driver.policy().supports_standby));
    }
    assert_eq!(
        mock_methods,
        vec![
            (HarnessId::OpenCode, true),
            (HarnessId::Grok, true),
            (HarnessId::Claude, false),
            (HarnessId::Gemini, false),
        ]
    );
    // Verify dialect behavior through the driver API for unsupported standard ACP.
    let dir = tempfile::tempdir().unwrap();
    let mock = dir.path().join("mock.cjs");
    fs::write(&mock, "").unwrap();
    let agents = Agents::new(
        Default::default(),
        Arc::new(Tools::new(dir.path().to_path_buf(), mock).unwrap()),
    );
    let claude = registry().get(HarnessId::Claude);
    assert!(claude.rename_inactive("/tmp", "s1", "title").is_ok());
    assert!(claude.delete_inactive("/tmp", "s1").is_ok());
    assert!(claude
        .preview_messages(
            "/tmp/s1",
            None,
            &SessionRef {
                harness: HarnessId::Claude,
                native_id: "s1".into(),
            },
            &agents,
        )
        .is_err());
}

#[test]
fn pi_backend_implements_uniform_session_backend_actions() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let node = PathBuf::from(
        String::from_utf8(
            Command::new("node")
                .args(["-p", "process.execPath"])
                .output()?
                .stdout,
        )?
        .trim(),
    );
    let script = dir.path().join("mock-pi-actions.cjs");
    fs::write(
        &script,
        r#"
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, type, entryId, name, customInstructions} = JSON.parse(line);
  let data = {};
  if (type === "get_session_stats") data = {tokens: {total: 42}};
  else if (type === "get_fork_messages") data = {messages: [{entryId: "e1", text: "hi"}]};
  else if (type === "fork") data = {forked: entryId};
  else if (type === "compact") data = {compacted: customInstructions || "default"};
  else if (type === "set_session_name") data = {name};
  else if (type === "get_state") data = {isStreaming: false, messageCount: 0};
  console.log(JSON.stringify({type: "response", id, success: true, data}));
});
"#,
    )?;
    let tools = Arc::new(Tools::new(dir.path().into(), script.clone())?);
    let runtime = json!({"nodePath": node, "cliPath": script});
    let (rpc, _rx) = Rpc::spawn(dir.path(), &runtime, false, None, &tools)?;
    let backend = PiBackend::new(rpc);
    assert!(backend.emits_compaction_events());
    assert_eq!(backend.get_stats()?["tokens"]["total"], 42);
    assert_eq!(backend.fork_messages()?[0]["entryId"], "e1");
    assert_eq!(backend.fork("e1")?["forked"], "e1");
    assert_eq!(backend.compact(Some("keep tests"))?["ok"], true);
    backend.rename_remote("Renamed Pi")?;
    let _index = SessionIndex::load(dir.path().join("idx.json"));
    backend.stop();
    Ok(())
}
