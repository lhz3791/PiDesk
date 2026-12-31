//! Unified PiDesk-owned preferred models stored in `<profile>/model-favorites.json`,
//! keyed by harness id with literal `{ provider, id }` pairs.
use super::*;
use crate::{harness::HarnessId, settings};
use std::{collections::HashSet, io::ErrorKind, path::PathBuf};

const FAVORITES_FILE: &str = "model-favorites.json";

fn favorites_path(profile: &Path) -> PathBuf {
    profile.join(FAVORITES_FILE)
}

fn read(path: &Path) -> Result<Value> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(json!({})),
        Err(e) => return Err(e.into()),
    };
    let doc: Value =
        serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))?;
    let Some(map) = doc.as_object() else {
        bail!("Invalid model favorites");
    };
    ensure!(
        map.values().all(Value::is_array),
        "Invalid model favorites"
    );
    Ok(doc)
}

fn identity(model: &Value) -> Option<(&str, &str)> {
    Some((model["provider"].as_str()?, model["id"].as_str()?))
}

fn available<'a>(doc: &Value, harness: HarnessId, models: &'a [Value]) -> Vec<&'a Value> {
    let mut seen = HashSet::new();
    doc.get(harness.as_str())
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(identity)
        .filter(|pair| seen.insert(*pair))
        .filter_map(|pair| models.iter().find(|model| identity(model) == Some(pair)))
        .collect()
}

fn set(
    path: &Path,
    doc: &mut Value,
    harness: HarnessId,
    model: &Value,
    enabled: bool,
    models: &[Value],
) -> Result<()> {
    let pair = identity(model).context("Invalid model")?;
    ensure!(
        models.iter().any(|entry| identity(entry) == Some(pair)),
        "Model is unavailable"
    );
    let root = doc.as_object_mut().context("Invalid model favorites")?;
    let harness_key = harness.as_str();
    let matches = |entry: &Value| identity(entry) == Some(pair);
    let present = root
        .get(harness_key)
        .and_then(Value::as_array)
        .is_some_and(|entries| entries.iter().any(matches));
    if enabled == present {
        return Ok(());
    }
    if enabled {
        let entries = root
            .entry(harness_key.to_owned())
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .context("Invalid model favorites")?;
        entries.push(json!({"provider": pair.0, "id": pair.1}));
    } else if let Some(entries) = root.get_mut(harness_key).and_then(Value::as_array_mut) {
        entries.retain(|entry| !matches(entry));
        if entries.is_empty() {
            root.remove(harness_key);
        }
    }
    // Preserve a linked favorites file. A dangling link must not be replaced.
    let target = match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_symlink() => fs::canonicalize(path)?,
        Ok(_) => path.to_owned(),
        Err(e) if e.kind() == ErrorKind::NotFound => path.to_owned(),
        Err(e) => return Err(e.into()),
    };
    settings::write_atomic(&target, &serde_json::to_vec_pretty(doc)?, Some(0o600))
}

pub(super) fn favorites(host: &Agents, agent: &Agent, args: &Value, edit: bool) -> Result<Value> {
    let key = string(&args[0])?;
    ensure!(agent.key() == key, "Session changed");
    // Never hold the switch lock while waiting on a backend RPC.
    let models = agent.backend()?.get_models()?;
    let models = models.as_array().context("Missing models")?;
    let _guard = host.switch.lock().unwrap();
    ensure!(
        host.is_active(agent) && agent.key() == key && !agent.switching.load(SeqCst),
        "Session changed"
    );
    let _write_guard = edit.then(|| host.tools.lock_writes());
    let path = favorites_path(&host.tools.profile);
    let mut doc = read(&path)?;
    if edit {
        let enabled = args[2].as_bool().context("Missing favorite state")?;
        set(&path, &mut doc, agent.harness, &args[1], enabled, models)?;
    }
    let keys = available(&doc, agent.harness, models)
        .into_iter()
        .filter_map(identity)
        .map(|(provider, id)| format!("{provider}/{id}"))
        .collect::<Vec<_>>();
    Ok(json!(keys))
}

fn next_model<'a>(
    doc: &Value,
    harness: HarnessId,
    models: &'a [Value],
    current: &Value,
) -> Option<&'a Value> {
    let mut choices = available(doc, harness, models);
    if choices.is_empty() {
        choices.extend(models);
    }
    let pos = choices
        .iter()
        .position(|m| identity(m) == identity(current));
    let next = pos.map_or(0, |index| (index + 1) % choices.len());
    choices.get(next).copied()
}

pub(super) fn cycle(host: &Agents, agent: &Agent) -> Result<Value> {
    let backend = agent.backend()?;
    let models = backend.get_models()?;
    let state = backend.state()?;
    let doc = read(&favorites_path(&host.tools.profile))?;
    let Some(next) = next_model(
        &doc,
        agent.harness,
        models.as_array().context("Missing models")?,
        &state["model"],
    ) else {
        return Ok(Value::Null);
    };
    if identity(next) != identity(&state["model"]) {
        backend.set_model(&next["provider"], &next["id"])?;
    }
    Ok(json!({"provider": next["provider"], "id": next["id"]}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn models() -> Vec<Value> {
        vec![
            json!({"provider":"a","id":"family/model:high"}),
            json!({"provider":"b","id":"family/model:high"}),
            json!({"provider":"a","id":"other"}),
        ]
    }

    #[test]
    fn favorites_round_trip_and_isolate_harnesses() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join(FAVORITES_FILE);
        let mut doc = read(&path)?;
        assert!(!path.exists());
        let catalog = models();

        set(
            &path,
            &mut doc,
            HarnessId::Grok,
            &catalog[0],
            true,
            &catalog,
        )?;
        set(
            &path,
            &mut doc,
            HarnessId::Grok,
            &catalog[0],
            true,
            &catalog,
        )?;
        set(
            &path,
            &mut doc,
            HarnessId::Codex,
            &catalog[1],
            true,
            &catalog,
        )?;
        set(
            &path,
            &mut doc,
            HarnessId::Pi,
            &catalog[2],
            true,
            &catalog,
        )?;
        set(
            &path,
            &mut doc,
            HarnessId::OpenCode,
            &catalog[0],
            true,
            &catalog,
        )?;

        let mut loaded = read(&path)?;
        assert_eq!(available(&loaded, HarnessId::Grok, &catalog), vec![&catalog[0]]);
        assert_eq!(available(&loaded, HarnessId::Codex, &catalog), vec![&catalog[1]]);
        assert_eq!(available(&loaded, HarnessId::Pi, &catalog), vec![&catalog[2]]);
        assert_eq!(
            available(&loaded, HarnessId::OpenCode, &catalog),
            vec![&catalog[0]]
        );

        // Preserve offline/unavailable entries when toggling another model.
        let offline = json!({"provider":"offline","id":"gone"});
        loaded["grok"].as_array_mut().unwrap().push(offline.clone());
        fs::write(&path, serde_json::to_vec(&loaded)?)?;
        let mut doc = read(&path)?;
        set(&path, &mut doc, HarnessId::Grok, &catalog[0], false, &catalog)?;
        let after = read(&path)?;
        assert_eq!(after["grok"], json!([offline]));
        assert_eq!(after["codex"], json!([{"provider":"b","id":"family/model:high"}]));

        // Removing the last favorite for a harness removes its empty key cleanly.
        let mut doc = read(&path)?;
        set(&path, &mut doc, HarnessId::Pi, &catalog[2], false, &catalog)?;
        assert!(read(&path)?.get("pi").is_none());
        Ok(())
    }

    #[test]
    fn favorite_cycle_is_literal_deduplicated_and_falls_back_to_all_models() {
        let catalog = models();
        let doc = json!({
            "grok": [
                {"provider":"a","id":"*"},
                {"provider":"b","id":"family/model:high"},
                {"provider":"b","id":"family/model:high"},
                {"provider":"a","id":"other"}
            ]
        });
        assert_eq!(
            available(&doc, HarnessId::Grok, &catalog),
            vec![&catalog[1], &catalog[2]]
        );
        for (from, to) in [(0, 1), (1, 2), (2, 1)] {
            assert_eq!(
                next_model(&doc, HarnessId::Grok, &catalog, &catalog[from]),
                Some(&catalog[to])
            );
        }
        assert_eq!(
            next_model(&doc, HarnessId::Codex, &catalog, &catalog[2]),
            Some(&catalog[0])
        );
        assert_eq!(next_model(&doc, HarnessId::Grok, &[], &Value::Null), None);
    }

    #[test]
    fn malformed_state_and_unavailable_models_are_not_overwritten() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join(FAVORITES_FILE);
        for raw in ["", "{", "[]", r#"{"grok":{}}"#] {
            fs::write(&path, raw)?;
            assert!(read(&path).is_err());
            assert_eq!(fs::read_to_string(&path)?, raw);
        }
        fs::write(&path, "{}")?;
        assert!(set(
            &path,
            &mut read(&path)?,
            HarnessId::Grok,
            &json!({"provider":"x","id":"y"}),
            true,
            &models()
        )
        .is_err());
        assert_eq!(fs::read_to_string(&path)?, "{}");
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn edits_follow_linked_favorites_file() -> Result<()> {
        let root = tempfile::tempdir()?;
        let target = root.path().join("saved.json");
        let path = root.path().join(FAVORITES_FILE);
        fs::write(&target, "{}")?;
        std::os::unix::fs::symlink(&target, &path)?;
        let catalog = models();
        set(
            &path,
            &mut read(&path)?,
            HarnessId::Grok,
            &catalog[0],
            true,
            &catalog,
        )?;
        assert!(path.is_symlink());
        assert_eq!(
            available(&read(&target)?, HarnessId::Grok, &catalog),
            vec![&catalog[0]]
        );
        Ok(())
    }
}
