//! Native Git write operations executed directly by PiDesk without any agent kernel.
use super::{git, git_command};
use crate::files;
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::Stdio,
    thread,
};

struct StatusEntry {
    path: String,
    staged: bool,
    status: &'static str,
}

pub(super) fn repo_rel_path(root: &Path, path: &str) -> Result<PathBuf> {
    ensure!(
        !path.is_empty() && !Path::new(path).is_absolute(),
        "invalid path"
    );
    let full = files::inside(root, path)?;
    let canon_root = root.canonicalize()?;
    if let Ok(meta) = fs::symlink_metadata(&full) {
        if let Some(parent) = full.parent() {
            ensure!(
                parent.canonicalize()?.starts_with(&canon_root),
                "path is outside the repository"
            );
        }
        if !meta.file_type().is_symlink() {
            ensure!(
                full.canonicalize()?.starts_with(&canon_root),
                "path is outside the repository"
            );
        }
    }
    Ok(full)
}

fn parse_status_entries(raw: &str) -> Vec<StatusEntry> {
    let mut fields = raw.split('\0');
    let mut entries = Vec::new();
    while let Some(field) = fields.next() {
        if field.is_empty() || field.starts_with("## ") {
            continue;
        }
        let (Some(xy), Some(path)) = (field.get(..2), field.get(3..)) else {
            continue;
        };
        let x = xy.as_bytes()[0];
        let y = xy.as_bytes()[1];
        if b"RC".contains(&x) || b"RC".contains(&y) {
            let _ = fields.next();
        }
        let staged = !b" ?!".contains(&x);
        let status = match xy {
            "??" => "untracked",
            "DD" | "AU" | "UD" | "UA" | "DU" | "AA" | "UU" => "conflicted",
            _ => match if x == b' ' { y } else { x } {
                b'A' => "added",
                b'D' => "deleted",
                b'R' | b'C' => "renamed",
                _ => "modified",
            },
        };
        entries.push(StatusEntry {
            path: path.to_owned(),
            staged,
            status,
        });
    }
    entries
}

fn basename(path: &str) -> &str {
    Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(path)
}

pub(super) fn default_commit_message(entries: &[(&str, &str)]) -> String {
    if entries.is_empty() {
        return "chore: update files".to_owned();
    }
    if entries.len() == 1 {
        let (path, status) = entries[0];
        let name = basename(path);
        return match status {
            "added" | "untracked" => format!("feat: add {name}"),
            "deleted" => format!("chore: remove {name}"),
            "renamed" => format!("refactor: rename {name}"),
            _ => format!("chore: update {name}"),
        };
    }
    if entries.len() <= 3 {
        let names = entries
            .iter()
            .map(|(path, _)| basename(path))
            .collect::<Vec<_>>()
            .join(", ");
        let all_added = entries
            .iter()
            .all(|(_, s)| matches!(*s, "added" | "untracked"));
        let all_deleted = entries.iter().all(|(_, s)| *s == "deleted");
        if all_added {
            return format!("feat: add {names}");
        }
        if all_deleted {
            return format!("chore: remove {names}");
        }
        return format!("chore: update {names}");
    }
    format!(
        "chore: update {} and {} other files",
        basename(entries[0].0),
        entries.len() - 1
    )
}

fn run_push_command(root: &Path, args: &[&str]) -> Result<(), String> {
    let mut cmd = git_command(root);
    crate::proxy::apply(&mut cmd, true);
    let mut child = cmd
        .args(args)
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| err.to_string())?;
    let err = child.stderr.take().unwrap();
    let stderr = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = err.take(65536).read_to_end(&mut buf);
        crate::shell_output::decode(&buf).trim().to_owned()
    });
    let mut out = Vec::new();
    let _ = child.stdout.take().unwrap().take(65536).read_to_end(&mut out);
    let status = child.wait().map_err(|err| err.to_string())?;
    let err_text = stderr.join().unwrap_or_default();
    if status.success() {
        return Ok(());
    }
    let out_text = crate::shell_output::decode(&out).trim().to_owned();
    if !err_text.is_empty() {
        Err(err_text)
    } else if !out_text.is_empty() {
        Err(out_text)
    } else {
        Err(format!("git push exited with {status}"))
    }
}

pub(super) fn push(root: &Path) -> Result<Value> {
    let remotes: Vec<String> = git(root, &["remote"])?
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_owned)
        .collect();
    if remotes.is_empty() {
        return Ok(json!({ "kind": "skipped" }));
    }
    let Ok(branch_raw) = git(root, &["symbolic-ref", "--short", "HEAD"]) else {
        return Ok(json!({
            "kind": "failed",
            "error": "HEAD is detached; push the branch by hand",
        }));
    };
    let branch = branch_raw.trim();
    if branch.is_empty() {
        return Ok(json!({
            "kind": "failed",
            "error": "HEAD is detached; push the branch by hand",
        }));
    }
    let has_upstream = git(
        root,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .is_ok();
    let remote = if remotes.iter().any(|r| r == "origin") {
        "origin"
    } else {
        remotes[0].as_str()
    };
    let outcome = if has_upstream {
        run_push_command(root, &["push"])
    } else {
        run_push_command(root, &["push", "-u", remote, branch])
    };
    Ok(match outcome {
        Ok(()) => json!({ "kind": "pushed" }),
        Err(error) => json!({ "kind": "failed", "error": error }),
    })
}

pub(super) fn commit(root: &Path, message: Option<&str>, should_push: bool) -> Result<Value> {
    let raw = git(root, &["status", "--porcelain=v1", "-z", "-b"])?;
    let entries = parse_status_entries(&raw);
    if entries.is_empty() {
        return Ok(json!({ "ok": false, "reason": "noChanges" }));
    }
    if entries.iter().any(|entry| entry.status == "conflicted") {
        return Ok(json!({ "ok": false, "reason": "conflicted" }));
    }
    let any_staged = entries.iter().any(|entry| entry.staged);
    let targets: Vec<(&str, &str)> = entries
        .iter()
        .filter(|entry| !any_staged || entry.staged)
        .map(|entry| (entry.path.as_str(), entry.status))
        .collect();
    let final_message = message
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| default_commit_message(&targets));
    if !any_staged {
        if let Err(err) = git(root, &["add", "-A"]) {
            return Ok(json!({
                "ok": false,
                "reason": "commitFailed",
                "error": err.to_string(),
            }));
        }
    }
    if let Err(err) = git(root, &["commit", "-m", &final_message]) {
        return Ok(json!({
            "ok": false,
            "reason": "commitFailed",
            "error": err.to_string(),
        }));
    }
    let push_res = if should_push {
        push(root)?
    } else {
        json!({ "kind": "notRequested" })
    };
    Ok(json!({
        "ok": true,
        "message": final_message,
        "push": push_res,
    }))
}

pub(super) fn stage(root: &Path, path: Option<&str>) -> Result<Value> {
    let result = match path.filter(|p| !p.is_empty()) {
        Some(rel) => {
            repo_rel_path(root, rel)?;
            git(root, &["add", "--", rel])
        }
        None => git(root, &["add", "-A"]),
    };
    Ok(match result {
        Ok(_) => json!({ "ok": true }),
        Err(err) => json!({ "ok": false, "error": err.to_string() }),
    })
}

pub(super) fn unstage(root: &Path, path: Option<&str>) -> Result<Value> {
    let result = match path.filter(|p| !p.is_empty()) {
        Some(rel) => {
            repo_rel_path(root, rel)?;
            git(root, &["restore", "--staged", "--", rel])
                .or_else(|_| git(root, &["reset", "HEAD", "--", rel]))
                .or_else(|_| git(root, &["rm", "--cached", "--", rel]))
        }
        None => git(root, &["restore", "--staged", "."])
            .or_else(|_| git(root, &["reset", "HEAD"]))
            .or_else(|_| git(root, &["rm", "-r", "--cached", "."])),
    };
    Ok(match result {
        Ok(_) => json!({ "ok": true }),
        Err(err) => json!({ "ok": false, "error": err.to_string() }),
    })
}

pub(super) fn discard(root: &Path, path: &str) -> Result<Value> {
    let full = repo_rel_path(root, path)?;
    let in_head = !git(root, &["ls-tree", "HEAD", "--", path])
        .unwrap_or_default()
        .is_empty();
    let result = if in_head {
        git(root, &["checkout", "HEAD", "--", path]).map(|_| ())
    } else {
        let in_index = !git(root, &["ls-files", "--cached", "--", path])
            .unwrap_or_default()
            .is_empty();
        if in_index {
            git(root, &["rm", "-f", "--", path]).map(|_| ())
        } else {
            match fs::symlink_metadata(&full) {
                Ok(meta) if meta.file_type().is_dir() && !meta.file_type().is_symlink() => {
                    fs::remove_dir_all(&full).map_err(Into::into)
                }
                Ok(_) => fs::remove_file(&full).map_err(Into::into),
                Err(err) => Err(err.into()),
            }
        }
    };
    Ok(match result {
        Ok(()) => json!({ "ok": true }),
        Err(err) => json!({ "ok": false, "error": err.to_string() }),
    })
}

#[cfg(test)]
mod tests {
    use super::super::call;
    use super::*;

    fn init_repo(dir: &Path) -> Result<()> {
        git(dir, &["init"])?;
        git(dir, &["symbolic-ref", "HEAD", "refs/heads/main"])?;
        git(dir, &["config", "user.email", "test@example.com"])?;
        git(dir, &["config", "user.name", "Test"])?;
        git(dir, &["config", "commit.gpgsign", "false"])?;
        Ok(())
    }

    fn init_repo_with_commit(dir: &Path) -> Result<()> {
        init_repo(dir)?;
        fs::write(dir.join("a.txt"), "one\n")?;
        git(dir, &["add", "."])?;
        git(dir, &["commit", "-m", "init"])?;
        Ok(())
    }

    #[test]
    fn stage_unstage_and_unborn_repo() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        init_repo(root)?;
        fs::write(root.join("first.txt"), "hello\n")?;
        assert_eq!(call("pi:git-stage", root, &json!([root, "first.txt"]))?["ok"], true);
        let status = call("pi:git-status", root, &json!([root]))?;
        assert_eq!(status["changes"][0]["staged"], true);

        assert_eq!(call("pi:git-unstage", root, &json!([root, "first.txt"]))?["ok"], true);
        let status = call("pi:git-status", root, &json!([root]))?;
        assert_eq!(status["changes"][0]["status"], "untracked");

        fs::write(root.join("second.txt"), "world\n")?;
        assert_eq!(call("pi:git-stage", root, &json!([root]))?["ok"], true);
        let status = call("pi:git-status", root, &json!([root]))?;
        assert_eq!(status["changes"].as_array().unwrap().len(), 2);
        assert!(status["changes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["staged"] == true));
        assert_eq!(call("pi:git-unstage", root, &json!([root]))?["ok"], true);
        let status = call("pi:git-status", root, &json!([root]))?;
        assert!(status["changes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["staged"] == false));
        Ok(())
    }

    #[test]
    fn discard_restores_tracked_removes_untracked_and_blocks_escape() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        init_repo_with_commit(root)?;

        fs::write(root.join("a.txt"), "changed\n")?;
        assert_eq!(call("pi:git-discard", root, &json!([root, "a.txt"]))?["ok"], true);
        assert_eq!(fs::read_to_string(root.join("a.txt"))?, "one\n");

        fs::write(root.join("temp.txt"), "junk\n")?;
        assert_eq!(call("pi:git-discard", root, &json!([root, "temp.txt"]))?["ok"], true);
        assert!(!root.join("temp.txt").exists());

        assert!(call("pi:git-discard", root, &json!([root, "../escape"])).is_err());
        Ok(())
    }

    #[test]
    fn commit_auto_message_staged_only_clean_and_conflicted() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path();
        init_repo_with_commit(root)?;

        // Clean repository reports noChanges.
        let clean = call("pi:git-commit", root, &json!([root, "", false]))?;
        assert_eq!(clean, json!({ "ok": false, "reason": "noChanges" }));

        // Staged-only commit leaves unstaged changes intact and auto-generates message.
        fs::write(root.join("new.txt"), "hi\n")?;
        fs::write(root.join("a.txt"), "two\n")?;
        assert_eq!(call("pi:git-stage", root, &json!([root, "new.txt"]))?["ok"], true);
        let committed = call("pi:git-commit", root, &json!([root, "   ", false]))?;
        assert_eq!(committed["ok"], true);
        assert_eq!(committed["message"], "feat: add new.txt");
        assert_eq!(committed["push"], json!({ "kind": "notRequested" }));
        let status = call("pi:git-status", root, &json!([root]))?;
        assert_eq!(status["changes"].as_array().unwrap().len(), 1);
        assert_eq!(status["changes"][0]["path"], "a.txt");

        // Explicit message commits remaining change; no remote -> skipped.
        let pushed = call("pi:git-commit", root, &json!([root, "chore: explicit", true]))?;
        assert_eq!(pushed["ok"], true);
        assert_eq!(pushed["message"], "chore: explicit");
        assert_eq!(pushed["push"], json!({ "kind": "skipped" }));

        // Conflicted tree is refused.
        git(root, &["checkout", "-b", "other"])?;
        fs::write(root.join("a.txt"), "other\n")?;
        git(root, &["commit", "-am", "other side"])?;
        git(root, &["checkout", "main"])?;
        fs::write(root.join("a.txt"), "main\n")?;
        git(root, &["commit", "-am", "main side"])?;
        let _ = git(root, &["merge", "other"]);
        let conflict = call("pi:git-commit", root, &json!([root, "merge", false]))?;
        assert_eq!(conflict, json!({ "ok": false, "reason": "conflicted" }));
        Ok(())
    }

    #[test]
    fn status_ahead_and_standalone_push_with_bare_remote() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let bare = tempfile::tempdir()?;
        let root = dir.path();
        init_repo_with_commit(root)?;
        git(bare.path(), &["init", "--bare"])?;
        git(root, &["remote", "add", "origin", bare.path().to_str().unwrap()])?;
        git(root, &["push", "-u", "origin", "main"])?;

        fs::write(root.join("a.txt"), "two\n")?;
        let committed = call("pi:git-commit", root, &json!([root, "chore: bump", false]))?;
        assert_eq!(committed["ok"], true);
        assert_eq!(committed["push"], json!({ "kind": "notRequested" }));

        let status = call("pi:git-status", root, &json!([root]))?;
        assert_eq!(status["ahead"], 1);

        let push_res = call("pi:git-push", root, &json!([root]))?;
        assert_eq!(push_res, json!({ "kind": "pushed" }));

        let status = call("pi:git-status", root, &json!([root]))?;
        assert!(status.get("ahead").is_none());
        Ok(())
    }
}
