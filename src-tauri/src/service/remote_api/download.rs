//! Transfer original bytes over the paired connection, independent of preview limits.
use crate::{desktop, files, string};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom};

// Leave room for both base64 layers in a relay frame.
const CHUNK_SIZE: u64 = 512 * 1024;

pub(super) fn chunk(roots: &[String], args: &Value) -> Result<Value> {
    let (root, path) = desktop::approved_file_path(string(&args[0])?, roots)?;
    let offset = args[1].as_u64().context("Invalid download offset")?;
    let mut file = files::open_readonly(&root, &path)?;
    let meta = file.metadata()?;
    ensure!(meta.is_file(), "Not a file");
    ensure!(offset <= meta.len(), "Invalid download offset");
    let modified = meta.modified()?;
    file.seek(SeekFrom::Start(offset))?;
    let mut bytes = vec![0; (meta.len() - offset).min(CHUNK_SIZE) as usize];
    file.read_exact(&mut bytes)?;
    ensure!(file.metadata()?.modified()? == modified, "File changed");
    Ok(json!({
        "size": meta.len(),
        "modified": modified.duration_since(std::time::UNIX_EPOCH).ok(),
        "data": STANDARD.encode(bytes),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn downloads_original_bytes_in_bounded_chunks() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let roots = vec![dir.path().to_string_lossy().into_owned()];
        let path = dir.path().join("报告.zip");
        let mut bytes = vec![0xff; CHUNK_SIZE as usize];
        bytes.extend([0, 42]);
        fs::write(&path, &bytes)?;
        let read = |offset| chunk(&roots, &json!([path, offset]));
        let first = read(0)?;
        assert_eq!(first["size"], bytes.len());
        assert_eq!(
            STANDARD.decode(string(&first["data"])?)?,
            bytes[..CHUNK_SIZE as usize]
        );
        let last = read(CHUNK_SIZE)?;
        assert_eq!(last["modified"], first["modified"]);
        assert_eq!(last["data"], "ACo=");
        assert!(read(CHUNK_SIZE + 3).is_err());
        fs::write(&path, [])?;
        assert_eq!(read(0)?["data"], "");
        Ok(())
    }

    #[test]
    fn rejects_non_files_and_paths_outside_open_roots() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("workspace");
        let outside = dir.path().join("outside");
        fs::create_dir(&root)?;
        fs::write(&outside, "secret")?;
        let roots = vec![root.to_string_lossy().into_owned()];
        for path in [json!(root), json!(outside), json!("https://example.org")] {
            assert!(chunk(&roots, &json!([path, 0])).is_err());
        }
        #[cfg(unix)]
        {
            let link = root.join("escape");
            std::os::unix::fs::symlink(outside, &link)?;
            assert!(chunk(&roots, &json!([link, 0])).is_err());
        }
        Ok(())
    }
}
