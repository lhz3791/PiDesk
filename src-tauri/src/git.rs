//! The panel reads the repository containing an approved workspace. Always
//! pass file names literally, including names starting with ':' or '-'.
mod ops;

use crate::{files, string};
use anyhow::{bail, ensure, Result};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Command, Stdio},
    thread,
};

pub(super) fn git(dir: &Path, args: &[&str]) -> Result<String> {
    git_bounded(dir, args, 16 * 1024 * 1024, false)
}

fn git_diff_text(dir: &Path, args: &[&str]) -> Result<String> {
    // Stop reading as soon as the 1 MiB display cap is exceeded instead of
    // buffering 16 MiB and failing with "git output too large".
    git_bounded(dir, args, 1024 * 1024 + 1, true)
}

pub(super) fn git_command(dir: &Path) -> Command {
    let mut cmd = crate::child("git");
    cmd.current_dir(dir)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args(["--literal-pathspecs", "--no-optional-locks"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped());
    cmd
}

pub(super) fn git_bounded(
    dir: &Path,
    args: &[&str],
    max_bytes: u64,
    allow_truncate: bool,
) -> Result<String> {
    let mut child = git_command(dir).args(args).stderr(Stdio::piped()).spawn()?;
    let err = child.stderr.take().unwrap();
    let stderr = thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = err.take(65536).read_to_end(&mut buf);
        crate::shell_output::decode(&buf).trim().to_owned()
    });
    let mut out = Vec::new();
    let read = child
        .stdout
        .take()
        .unwrap()
        .take(max_bytes + 1)
        .read_to_end(&mut out);
    let truncated = out.len() as u64 > max_bytes;
    if read.is_err() || truncated {
        let _ = child.kill();
    }
    let status = child.wait()?;
    let error = stderr.join().unwrap_or_default();
    read?;
    if !allow_truncate {
        ensure!(!truncated, "git output too large");
        if !status.success() && !(args.contains(&"--no-index") && status.code() == Some(1)) {
            bail!("git: {error}")
        }
    } else if !truncated
        && !status.success()
        && !(args.contains(&"--no-index") && status.code() == Some(1))
    {
        bail!("git: {error}")
    }
    Ok(crate::shell_output::decode(&out).into_owned())
}

// Read one record at a time so a rare match can reach the first commit without
// bringing the entire repository log into memory. Search text stays out of Git's argv.
fn commit_log(root: &Path, search: &Value) -> Result<Value> {
    let query = search["query"].as_str().unwrap_or("").trim().to_lowercase();
    let mut skip = search["offset"].as_u64().unwrap_or(0);
    let limit = search["limit"].as_u64().unwrap_or(30).clamp(1, 201) as usize;
    let mut cmd = git_command(root);
    cmd.args([
        "log",
        "--no-color",
        "--no-show-signature",
        "-z",
        "--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s",
    ]);
    if query.is_empty() {
        // Push pagination into Git so large histories skip in C without streaming skipped records.
        if skip > 0 {
            cmd.arg(format!("--skip={skip}"));
            skip = 0;
        }
        cmd.arg(format!("--max-count={limit}"));
    }
    let mut child = cmd.stderr(Stdio::null()).spawn()?;
    let mut reader = BufReader::new(child.stdout.take().unwrap());
    let mut matches = Vec::new();
    let read = (|| -> Result<()> {
        let mut record = Vec::new();
        while matches.len() < limit {
            record.clear();
            if reader
                .by_ref()
                .take(1024 * 1024)
                .read_until(0, &mut record)?
                == 0
            {
                break;
            }
            ensure!(record.pop() == Some(0), "git log entry too large");
            let text = crate::shell_output::decode(&record);
            let mut fields = text.splitn(5, '\x1f');
            let (Some(hash), Some(short), Some(author), Some(date), Some(subject)) = (
                fields.next(),
                fields.next(),
                fields.next(),
                fields.next(),
                fields.next(),
            ) else {
                continue;
            };
            if !query.is_empty()
                && !hash.contains(&query)
                && !author.to_lowercase().contains(&query)
                && !subject.to_lowercase().contains(&query)
            {
                continue;
            }
            if skip > 0 {
                skip -= 1;
                continue;
            }
            matches.push(json!({"hash":hash,"shortHash":short,"author":author,"date":date,"subject":subject}));
        }
        Ok(())
    })();
    let stopped = matches.len() == limit || read.is_err();
    if stopped {
        let _ = child.kill();
    }
    let status = child.wait()?;
    read?;
    // An unborn branch has no log, which is the normal empty state on refresh.
    ensure!(
        stopped || status.success() || query.is_empty(),
        "git log failed"
    );
    Ok(Value::Array(matches))
}

fn counts(raw: &str) -> HashMap<&str, (usize, usize)> {
    let mut fields = raw.split('\0');
    let mut map = HashMap::new();
    while let Some(row) = fields.next() {
        let mut it = row.splitn(3, '\t');
        let (Some(a), Some(d), Some(path)) = (it.next(), it.next(), it.next()) else {
            continue;
        };
        let path = if path.is_empty() {
            fields.nth(1).unwrap_or_default()
        } else {
            path
        };
        if let (Ok(add), Ok(del)) = (a.parse(), d.parse()) {
            map.insert(path, (add, del));
        }
    }
    map
}
fn lines(root: &Path, path: &str) -> Option<(usize, usize)> {
    let file = files::open_readonly(root, &files::inside(root, path).ok()?).ok()?;
    let meta = file.metadata().ok()?;
    const LIMIT: u64 = 512 * 1024;
    if !meta.is_file() || meta.len() > LIMIT {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.contains(&0) || bytes.len() as u64 > LIMIT {
        return None;
    }
    let n = bytes.iter().filter(|&&b| b == b'\n').count()
        + usize::from(!bytes.is_empty() && !bytes.ends_with(b"\n"));
    Some((n, 0))
}

fn changes(root: &Path, raw: &str, stats: &str, commit: bool) -> Value {
    let counts = counts(stats);
    let mut fields = raw.split('\0');
    let mut list = Vec::new();
    let mut result = json!({"root":root});
    // Cap untracked-file line scanning so an unignored build directory cannot
    // trigger hundreds of synchronous reads per status refresh.
    let mut untracked_counted = 0usize;
    const MAX_UNTRACKED_COUNT: usize = 64;
    while let Some(field) = fields.next() {
        if field.is_empty() {
            continue;
        }
        if let Some(body) = field.strip_prefix("## ") {
            let name = body
                .strip_prefix("No commits yet on ")
                .unwrap_or(body)
                .split(' ')
                .next()
                .unwrap_or("")
                .split("...")
                .next()
                .unwrap_or("");
            if !matches!(name, "" | "HEAD") {
                result["branch"] = json!(name)
            }
            if let (Some(start), Some(end)) = (body.find('['), body.rfind(']')) {
                for part in body[start + 1..end].split(',') {
                    let part = part.trim();
                    if let Some(n) = part
                        .strip_prefix("ahead ")
                        .and_then(|v| v.parse::<u64>().ok())
                        .filter(|&v| v > 0)
                    {
                        result["ahead"] = json!(n);
                    }
                    if let Some(n) = part
                        .strip_prefix("behind ")
                        .and_then(|v| v.parse::<u64>().ok())
                        .filter(|&v| v > 0)
                    {
                        result["behind"] = json!(n);
                    }
                }
            }
            continue;
        }
        let (xy, mut path) = if commit {
            (field, fields.next().unwrap_or_default())
        } else {
            let (Some(xy), Some(path)) = (field.get(..2), field.get(3..)) else {
                continue;
            };
            (xy, path)
        };
        let x = xy.as_bytes()[0];
        let y = if commit { b' ' } else { xy.as_bytes()[1] };
        let mut item = json!({"staged":!commit&&!b" ?!".contains(&x),"unstaged":!commit&&(xy=="??"||!b" ?!".contains(&y))});
        if b"RC".contains(&x) || b"RC".contains(&y) {
            let mut old = fields.next().unwrap_or_default();
            if commit {
                std::mem::swap(&mut old, &mut path)
            }
            item["oldPath"] = json!(old);
        }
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
        item["path"] = json!(path);
        item["status"] = json!(status);
        if let Some((a, d)) = counts.get(path).copied().or_else(|| {
            if xy == "??" && untracked_counted < MAX_UNTRACKED_COUNT {
                untracked_counted += 1;
                lines(root, path)
            } else {
                None
            }
        }) {
            item["additions"] = json!(a);
            item["deletions"] = json!(d);
        }
        list.push(item);
    }
    list.sort_by(|a, b| a["path"].as_str().cmp(&b["path"].as_str()));
    if commit {
        return Value::Array(list);
    }
    result["changes"] = Value::Array(list);
    result
}

fn diff(mut text: String) -> Value {
    let mut limit = 1024 * 1024;
    let truncated = text.len() > limit;
    if truncated {
        while !text.is_char_boundary(limit) {
            limit -= 1
        }
        text.truncate(limit)
    }
    json!({"diff":text,"truncated":truncated})
}

pub fn call(channel: &str, cwd: &Path, args: &Value) -> Result<Value> {
    let Ok(dir) = git(cwd, &["rev-parse", "--show-toplevel"]) else {
        return match channel {
            "pi:git-commit" => Ok(json!({"ok":false,"reason":"notARepository"})),
            "pi:git-push" => Ok(json!({"kind":"failed","error":"not a git repository"})),
            "pi:git-stage" | "pi:git-unstage" | "pi:git-discard" | "pi:git-checkout" => {
                Ok(json!({"ok":false,"error":"not a git repository"}))
            }
            "pi:git-show" | "pi:git-diff" => bail!("not a git repository"),
            _ => Ok(Value::Null),
        };
    };
    let root = Path::new(dir.trim_end_matches('\n'));
    let run = |a: &[&str]| git(root, a);
    let value = args[1].as_str().unwrap_or("");
    if matches!(channel, "pi:git-commit-files" | "pi:git-show") {
        ensure!(
            (4..=64).contains(&value.len()) && value.bytes().all(|c| c.is_ascii_hexdigit()),
            "invalid commit hash"
        )
    }
    let show = [
        "show",
        "--no-color",
        "--no-ext-diff",
        "--format=",
        "--first-parent",
        "-M",
    ];
    match channel {
        "pi:git-status" => {
            let raw = run(&["status", "--porcelain=v1", "-z", "-b"])?;
            let stats = run(&["diff", "--numstat", "-z", "HEAD"])
                .or_else(|_| run(&["diff", "--numstat", "-z", "--cached"]))
                .unwrap_or_default();
            Ok(changes(root, &raw, &stats, false))
        }
        "pi:git-branches" => {
            let mut list = Vec::new();
            let mut result = json!({});
            for row in run(&["branch", "--format=%(HEAD)\t%(refname)"])?.lines() {
                if let Some((head, name)) = row.split_once("\trefs/heads/") {
                    if head == "*" {
                        result["current"] = json!(name);
                        list.insert(0, name.to_owned())
                    } else {
                        list.push(name.to_owned())
                    }
                }
            }
            result["branches"] = json!(list);
            Ok(result)
        }
        "pi:git-checkout" => {
            if value.is_empty()
                || value.starts_with(['-', '/'])
                || value.contains("..")
                || value.contains(char::is_whitespace)
            {
                return Ok(json!({"ok":false,"error":"invalid branch name"}));
            }
            Ok(match run(&["switch", "--no-guess", "--", value]) {
                Ok(_) => json!({"ok":true}),
                Err(e) => json!({"ok":false,"error":e.to_string()}),
            })
        }
        "pi:git-log" => commit_log(root, &args[1]),
        "pi:git-commit" => ops::commit(
            root,
            args.get(1).and_then(|v| v.as_str()),
            args.get(2).and_then(|v| v.as_bool()).unwrap_or(false),
        ),
        "pi:git-push" => ops::push(root),
        "pi:git-stage" => ops::stage(root, args.get(1).and_then(|v| v.as_str())),
        "pi:git-unstage" => ops::unstage(root, args.get(1).and_then(|v| v.as_str())),
        "pi:git-discard" => ops::discard(root, args.get(1).and_then(|v| v.as_str()).unwrap_or("")),
        "pi:git-commit-files" => {
            let get = |option| run(&[&show[..], &[option, "-z", value]].concat());
            Ok(changes(
                root,
                &get("--name-status")?,
                &get("--numstat")?,
                true,
            ))
        }
        "pi:git-show" | "pi:git-diff" => {
            let history = channel == "pi:git-show";
            let path = string(&args[if history { 2 } else { 1 }])?;
            ensure!(
                !path.is_empty() && !Path::new(path).is_absolute(),
                "invalid path"
            );
            let file = files::inside(root, path)?;
            if file.exists() {
                let canon_root = root.canonicalize()?;
                ensure!(
                    file.canonicalize()?.starts_with(&canon_root),
                    "path is outside the repository"
                )
            }
            let run_diff = |a: &[&str]| git_diff_text(root, a);
            let mut result = if history {
                diff(run_diff(&[&show[..], &[value, "--", path]].concat())?)
            } else {
                let tracked = !run(&["ls-files", "--cached", "--", path])?.is_empty()
                    || !run(&["ls-tree", "HEAD", "--", path])
                        .unwrap_or_default()
                        .is_empty();
                if tracked {
                    diff(
                        run_diff(&["diff", "--no-color", "--no-ext-diff", "HEAD", "--", path])
                            .or_else(|_| {
                                run_diff(&[
                                    "diff",
                                    "--cached",
                                    "--no-color",
                                    "--no-ext-diff",
                                    "--",
                                    path,
                                ])
                            })?,
                    )
                } else {
                    ensure!(file.is_file(), "not a file");
                    diff(run_diff(&[
                        "diff",
                        "--no-color",
                        "--no-ext-diff",
                        "--no-index",
                        "--",
                        "/dev/null",
                        path,
                    ])?)
                }
            };
            if history {
                result["hash"] = json!(value)
            } else {
                result["path"] = json!(path)
            }
            Ok(result)
        }
        _ => bail!("Unknown git command"),
    }
}
