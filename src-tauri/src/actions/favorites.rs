//! Pi's enabledModels patterns are resolved by the shared settings helper.
//! OpenCode's model.json stores literal pairs alongside recents and variants.
use super::*;
use crate::{backend::SessionBackend, harness::HarnessId, settings};
use std::{collections::HashSet, env, io::ErrorKind, path::PathBuf};

fn state_path() -> PathBuf {
    env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .unwrap_or_else(|| settings::home_dir().join(".local").join("state"))
        .join("opencode")
        .join("model.json")
}

fn read(path: &Path) -> Result<Value> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Ok(json!({"recent":[],"favorite":[],"variant":{}}));
        }
        Err(e) => return Err(e.into()),
    };
    let doc: Value =
        serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))?;
    ensure!(
        doc.is_object() && doc.get("favorite").is_none_or(Value::is_array),
        "Invalid OpenCode model state"
    );
    Ok(doc)
}

fn identity(model: &Value) -> Option<(&str, &str)> {
    Some((model["provider"].as_str()?, model["id"].as_str()?))
}

fn stored_identity(entry: &Value) -> Option<(&str, &str)> {
    Some((entry["providerID"].as_str()?, entry["modelID"].as_str()?))
}

// Unlike Pi's enabledModels these are literal pairs, including slashes and
// colons inside model IDs. Do not resolve globs or reinterpret effort suffixes.
fn available<'a>(doc: &Value, models: &'a [Value]) -> Vec<&'a Value> {
    let mut seen = HashSet::new();
    doc["favorite"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(stored_identity)
        .filter(|pair| seen.insert(*pair))
        .filter_map(|pair| models.iter().find(|model| identity(model) == Some(pair)))
        .collect()
}

fn set(path: &Path, doc: &mut Value, model: &Value, enabled: bool, models: &[Value]) -> Result<()> {
    let pair = identity(model).context("Invalid model")?;
    ensure!(
        models.iter().any(|entry| identity(entry) == Some(pair)),
        "Model is unavailable"
    );
    if doc.get("favorite").is_none() {
        doc["favorite"] = json!([]);
    }
    let entries = doc["favorite"]
        .as_array_mut()
        .context("Invalid OpenCode favorites")?;
    let matches = |entry: &Value| stored_identity(entry) == Some(pair);
    if enabled == entries.iter().any(matches) {
        return Ok(());
    }
    if enabled {
        entries.insert(0, json!({"providerID":pair.0, "modelID":pair.1}));
    } else {
        entries.retain(|entry| !matches(entry));
    }
    // Preserve a linked state file. A dangling link must not be replaced.
    let target = match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_symlink() => fs::canonicalize(path)?,
        Ok(_) => path.to_owned(),
        Err(e) if e.kind() == ErrorKind::NotFound => path.to_owned(),
        Err(e) => return Err(e.into()),
    };
    settings::write_atomic(&target, &serde_json::to_vec(doc)?, Some(0o600))
}

pub(super) fn favorites(host: &Agents, agent: &Agent, args: &Value, edit: bool) -> Result<Value> {
    ensure!(
        matches!(agent.harness, HarnessId::Pi | HarnessId::OpenCode),
        "Favorites unavailable"
    );
    let key = string(&args[0])?;
    ensure!(agent.key() == key, "Session changed");
    // Never hold the switch lock while waiting for Pi's get_available_models RPC.
    let models = agent.backend()?.get_models()?;
    let models = models.as_array().context("Missing models")?;
    let _guard = host.switch.lock().unwrap();
    ensure!(
        host.is_active(agent) && agent.key() == key && !agent.switching.load(SeqCst),
        "Session changed"
    );
    if agent.harness == HarnessId::Pi {
        let catalog: Vec<_> = models.iter().filter_map(|model| {
            let (provider, id) = identity(model)?;
            Some(json!({"provider": provider, "id": id, "name": model["name"].as_str().unwrap_or(id)}))
        }).collect();
        let mut params = vec![Value::Array(catalog)];
        if edit {
            let (provider, id) = identity(&args[1]).context("Invalid model")?;
            let enabled = args[2].as_bool().context("Missing favorite state")?;
            params.push(json!({"provider":provider, "id":id, "enabled":enabled}));
        }
        return host.tools.run("pi-favorites", Value::Array(params));
    }
    let path = state_path();
    let mut doc = read(&path)?;
    if edit {
        let enabled = args[2].as_bool().context("Missing favorite state")?;
        set(&path, &mut doc, &args[1], enabled, models)?;
    }
    let keys = available(&doc, models)
        .into_iter()
        .filter_map(identity)
        .map(|(provider, id)| format!("{provider}/{id}"))
        .collect::<Vec<_>>();
    Ok(json!(keys))
}

fn next_model<'a>(doc: &Value, models: &'a [Value], current: &Value) -> Option<&'a Value> {
    let mut choices = available(doc, models);
    if choices.is_empty() {
        choices.extend(models);
    }
    let pos = choices
        .iter()
        .position(|m| identity(m) == identity(current));
    let next = pos.map_or(0, |index| (index + 1) % choices.len());
    choices.get(next).copied()
}

pub(super) fn cycle(harness: HarnessId, backend: &dyn SessionBackend) -> Result<Value> {
    let models = backend.get_models()?;
    let state = backend.state()?;
    let doc = if harness == HarnessId::OpenCode {
        read(&state_path())?
    } else {
        Value::Null
    };
    let Some(next) = next_model(
        &doc,
        models.as_array().context("Missing models")?,
        &state["model"],
    ) else {
        return Ok(Value::Null);
    };
    if identity(next) != identity(&state["model"]) {
        backend.set_model(&next["provider"], &next["id"])?;
    }
    Ok(json!({"provider":next["provider"],"id":next["id"]}))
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
    fn favorites_round_trip_open_code_state_without_rewriting_other_fields() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("opencode/model.json");
        let mut doc = read(&path)?;
        assert!(!path.exists());
        let catalog = models();
        set(&path, &mut doc, &catalog[0], true, &catalog)?;
        let mut doc = read(&path)?;
        assert_eq!(
            doc,
            json!({"favorite":[{"providerID":"a","modelID":"family/model:high"}],"recent":[],"variant":{}})
        );
        doc["recent"] = json!([{"providerID":"x","modelID":"last"}]);
        doc["variant"] = json!({"a/other":"low"});
        doc["extra"] = json!([123]);
        let unknown = json!({"providerID":"offline","modelID":"gone","other":true});
        doc["favorite"]
            .as_array_mut()
            .unwrap()
            .push(unknown.clone());
        fs::write(&path, serde_json::to_vec(&doc)?)?;
        let original = doc.clone();
        set(&path, &mut doc, &catalog[1], true, &catalog)?;
        set(&path, &mut doc, &catalog[1], true, &catalog)?;
        assert_eq!(
            available(&read(&path)?, &catalog),
            vec![&catalog[1], &catalog[0]]
        );
        assert_eq!(read(&path)?["favorite"][2], unknown);
        set(&path, &mut doc, &catalog[1], false, &catalog)?;
        assert_eq!(read(&path)?, original);
        Ok(())
    }

    #[test]
    fn favorite_cycle_is_literal_deduplicated_and_skips_unavailable_models() {
        let catalog = models();
        let doc = json!({"favorite":[
            {"providerID":"a","modelID":"*"},
            {"providerID":"b","modelID":"family/model:high"},
            {"providerID":"b","modelID":"family/model:high"},
            {"providerID":"a","modelID":"other"}
        ]});
        assert_eq!(available(&doc, &catalog), vec![&catalog[1], &catalog[2]]);
        for (from, to) in [(0, 1), (1, 2), (2, 1)] {
            assert_eq!(
                next_model(&doc, &catalog, &catalog[from]),
                Some(&catalog[to])
            );
        }
        assert_eq!(
            next_model(&json!({}), &catalog, &catalog[2]),
            Some(&catalog[0])
        );
        assert_eq!(next_model(&doc, &[], &Value::Null), None);
    }

    #[test]
    fn malformed_state_and_unavailable_models_are_not_overwritten() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("model.json");
        for raw in ["", "{", "[]", r#"{"favorite":{}}"#] {
            fs::write(&path, raw)?;
            assert!(read(&path).is_err());
            assert_eq!(fs::read_to_string(&path)?, raw);
        }
        fs::write(&path, "{}")?;
        assert!(set(
            &path,
            &mut read(&path)?,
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
    fn edits_follow_linked_model_state() -> Result<()> {
        let root = tempfile::tempdir()?;
        let target = root.path().join("saved.json");
        let path = root.path().join("model.json");
        fs::write(&target, "{}")?;
        std::os::unix::fs::symlink(&target, &path)?;
        let catalog = models();
        set(&path, &mut read(&path)?, &catalog[0], true, &catalog)?;
        assert!(path.is_symlink());
        assert_eq!(available(&read(&target)?, &catalog), vec![&catalog[0]]);
        Ok(())
    }
}
