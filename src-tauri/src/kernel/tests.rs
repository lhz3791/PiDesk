use super::*;
use crate::harness::HarnessId;
use serde_json::json;
use std::{fs, path::PathBuf, process::Command, sync::atomic::AtomicBool};

#[test]
fn pi_driver_reuses_warm_blank_and_isolates_approve_variant() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let cwd = dir.path().to_str().unwrap();
    let node = PathBuf::from(
        String::from_utf8(
            Command::new("node")
                .args(["-p", "process.execPath"])
                .output()?
                .stdout,
        )?
        .trim(),
    );
    let cli_script = dir.path().join("mock-pi.cjs");
    fs::write(
        &cli_script,
        r#"
const fs = require("node:fs");
const approve = process.argv.includes("--approve");
fs.appendFileSync("spawns", (approve ? "a" : "n") + "\n");
require("node:readline").createInterface({input: process.stdin}).on("line", line => {
  const {id, type} = JSON.parse(line);
  if (type === "get_state") {
    console.log(JSON.stringify({type:"response", id, success:true, data:{pid:process.pid, isStreaming:false, messageCount:0, approve}}));
  }
});
"#,
    )?;
    let tools = Arc::new(Tools::new(dir.path().into(), cli_script.clone())?);
    let index = Arc::new(SessionIndex::load(dir.path().join("index.json")));
    let standby = Arc::<Standby>::default();
    let runtime = json!({"nodePath": node, "cliPath": cli_script});
    let runtimes = Mutex::new(HashMap::from([(cwd.to_owned(), runtime.clone())]));
    let draining = AtomicBool::new(false);
    let pi = registry().get(HarnessId::Pi);

    // Warm Pi with approve=true (no .pi/ dir -> sessionOnly is false).
    let ticket = standby.reserve(HarnessId::Pi);
    pi.sync_and_warm(
        SyncContext {
            cwd,
            acp_sessions: &index,
            tools: &tools,
            runtimes: &runtimes,
            reservation: Some(ticket),
            draining: &draining,
        },
        &|| {},
    )?;
    assert!(standby.has_cwd(HarnessId::Pi, cwd));

    // Matching approve=true blank boot claims the warmed process without respawning.
    let reused = pi.boot(BootContext {
        cwd,
        runtime: &runtime,
        approve: true,
        session_path: None,
        tools: &tools,
        acp_sessions: &index,
        standby: &standby,
    })?;
    assert_eq!(reused.backend.state()?["approve"], true);
    reused.backend.stop();
    assert_eq!(fs::read_to_string(dir.path().join("spawns"))?, "a\n");

    // Re-warm with approve=true, then boot with approve=false: variant mismatch forces fresh spawn.
    let ticket = standby.reserve(HarnessId::Pi);
    pi.sync_and_warm(
        SyncContext {
            cwd,
            acp_sessions: &index,
            tools: &tools,
            runtimes: &runtimes,
            reservation: Some(ticket),
            draining: &draining,
        },
        &|| {},
    )?;
    let mismatched = pi.boot(BootContext {
        cwd,
        runtime: &runtime,
        approve: false,
        session_path: None,
        tools: &tools,
        acp_sessions: &index,
        standby: &standby,
    })?;
    assert_eq!(mismatched.backend.state()?["approve"], false);
    mismatched.backend.stop();
    assert_eq!(fs::read_to_string(dir.path().join("spawns"))?, "a\na\nn\n");
    Ok(())
}

#[test]
fn pi_driver_skips_prewarm_when_project_trust_is_undecided() -> Result<()> {
    let dir = tempfile::tempdir()?;
    fs::create_dir_all(dir.path().join(".pi"))?;
    fs::write(dir.path().join(".pi/settings.json"), "{}")?;
    let cwd = dir.path().to_str().unwrap();
    let cli_script = dir.path().join("never-spawn.cjs");
    fs::write(&cli_script, "throw new Error('must not run');")?;
    let tools = Arc::new(Tools::new(dir.path().into(), cli_script.clone())?);
    let index = Arc::new(SessionIndex::load(dir.path().join("index.json")));
    let standby = Arc::<Standby>::default();
    let runtimes = Mutex::new(HashMap::from([(
        cwd.to_owned(),
        json!({"nodePath": "node", "cliPath": cli_script}),
    )]));
    let draining = AtomicBool::new(false);

    let ticket = standby.reserve(HarnessId::Pi);
    registry().get(HarnessId::Pi).sync_and_warm(
        SyncContext {
            cwd,
            acp_sessions: &index,
            tools: &tools,
            runtimes: &runtimes,
            reservation: Some(ticket),
            draining: &draining,
        },
        &|| {},
    )?;
    assert!(!standby.has_cwd(HarnessId::Pi, cwd));
    Ok(())
}

#[test]
fn kernel_registry_exposes_expected_visible_drivers_and_policies() {
    let reg = registry();
    let visible_ids: Vec<_> = reg.visible().iter().map(|d| d.id()).collect();
    assert_eq!(visible_ids, HarnessId::VISIBLE);

    let pi = reg.get(HarnessId::Pi).policy();
    assert!(pi.dormant_preview && pi.supports_standby);
    assert!(pi.supports_repair && pi.supports_archive);

    let oc = reg.get(HarnessId::OpenCode).policy();
    assert!(!oc.dormant_preview && oc.syncs_remote_sessions && oc.supports_standby);

    let cx = reg.get(HarnessId::Codex).policy();
    assert!(!cx.dormant_preview && cx.syncs_remote_sessions && cx.exclusive_session_lock);
    assert!(!cx.supports_standby);

    let gk = reg.get(HarnessId::Grok).policy();
    assert!(!gk.dormant_preview && gk.syncs_remote_sessions && gk.supports_standby);

    let standby_ids: Vec<_> = reg.standby_ids().collect();
    assert_eq!(
        standby_ids,
        vec![HarnessId::Pi, HarnessId::OpenCode, HarnessId::Grok]
    );
}
