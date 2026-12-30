//! Bounded per-connection staging for chunked mobile attachment uploads.
//! Keeps large prompt images below relay single-frame limits and drops
//! incomplete buffers when the mobile connection closes.
use crate::string;
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex};

// Match the renderer's attachment limits (10 MiB x 8 images) and chunk size.
const MAX_UPLOAD_BYTES: usize = 10 * 1024 * 1024;
const MAX_CHUNK_BYTES: usize = 512 * 1024;
const MAX_CONN_UPLOADS: usize = 8;
const MAX_CONN_BYTES: usize = MAX_UPLOAD_BYTES * MAX_CONN_UPLOADS;

struct PendingUpload {
    total_size: usize,
    bytes: Vec<u8>,
}

#[derive(Default)]
struct ConnUploads {
    items: HashMap<String, PendingUpload>,
    reserved_bytes: usize,
}

#[derive(Default)]
pub(crate) struct UploadStore {
    by_conn: Mutex<HashMap<String, ConnUploads>>,
}

fn valid_upload_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

impl UploadStore {
    pub(super) fn push_chunk(&self, conn_id: &str, args: &Value) -> Result<Value> {
        let upload_id = string(&args[0])?;
        ensure!(valid_upload_id(upload_id), "Invalid upload id");
        let offset = args[1]
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .context("Invalid upload offset")?;
        let total_size = args[2]
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .context("Invalid upload size")?;
        ensure!(
            total_size > 0 && total_size <= MAX_UPLOAD_BYTES,
            "Upload exceeds 10 MiB limit"
        );
        let data = string(&args[3])?;
        let chunk = STANDARD.decode(data).context("Invalid base64 chunk")?;
        ensure!(
            !chunk.is_empty() && chunk.len() <= MAX_CHUNK_BYTES,
            "Invalid upload chunk size"
        );
        ensure!(
            offset.checked_add(chunk.len()).is_some_and(|end| end <= total_size),
            "Upload chunk exceeds declared size"
        );

        let mut guard = self.by_conn.lock().unwrap();
        let conn = guard.entry(conn_id.to_owned()).or_default();
        if offset == 0 {
            ensure!(
                !conn.items.contains_key(upload_id),
                "Duplicate upload id"
            );
            ensure!(
                conn.items.len() < MAX_CONN_UPLOADS,
                "Too many pending uploads"
            );
            ensure!(
                conn.reserved_bytes.saturating_add(total_size) <= MAX_CONN_BYTES,
                "Pending upload limit exceeded"
            );
            let mut bytes = Vec::with_capacity(total_size.min(MAX_CHUNK_BYTES));
            bytes.extend_from_slice(&chunk);
            let received = bytes.len();
            conn.reserved_bytes += total_size;
            conn.items.insert(
                upload_id.to_owned(),
                PendingUpload { total_size, bytes },
            );
            return Ok(json!({
                "received": received,
                "complete": received == total_size,
            }));
        }

        let Some(entry) = conn.items.get_mut(upload_id) else {
            bail!("Unknown upload id");
        };
        ensure!(entry.total_size == total_size, "Upload size mismatch");
        ensure!(entry.bytes.len() == offset, "Out-of-order upload chunk");
        entry.bytes.extend_from_slice(&chunk);
        let received = entry.bytes.len();
        Ok(json!({
            "received": received,
            "complete": received == entry.total_size,
        }))
    }

    pub(super) fn resolve_prompt_args(
        &self,
        conn_id: &str,
        channel: &str,
        args: &Value,
    ) -> Result<Value> {
        let images = match channel {
            "pi:prompt" => args.get(0).and_then(|v| v.get("images")),
            "pi:steer" | "pi:follow-up" => args.get(1),
            _ => None,
        };
        let Some(list) = images.and_then(Value::as_array) else {
            return Ok(args.clone());
        };
        if !list.iter().any(|item| item.get("uploadId").is_some()) {
            return Ok(args.clone());
        }

        let mut ids = Vec::new();
        for item in list {
            if let Some(raw_id) = item.get("uploadId") {
                let id = raw_id
                    .as_str()
                    .filter(|s| valid_upload_id(s))
                    .context("Invalid upload id")?;
                ids.push(id.to_owned());
            }
        }

        let resolved: HashMap<String, Vec<u8>> = {
            let mut guard = self.by_conn.lock().unwrap();
            let conn = guard
                .get_mut(conn_id)
                .context("Staged upload unavailable")?;
            for id in &ids {
                let entry = conn.items.get(id).context("Staged upload not found")?;
                ensure!(
                    entry.bytes.len() == entry.total_size,
                    "Staged upload incomplete"
                );
            }
            let mut taken = HashMap::with_capacity(ids.len());
            for id in &ids {
                if let Some(entry) = conn.items.remove(id) {
                    conn.reserved_bytes = conn.reserved_bytes.saturating_sub(entry.total_size);
                    taken.insert(id.clone(), entry.bytes);
                }
            }
            if conn.items.is_empty() {
                guard.remove(conn_id);
            }
            taken
        };

        let mut next = args.clone();
        let target_list = match channel {
            "pi:prompt" => next[0]["images"].as_array_mut(),
            "pi:steer" | "pi:follow-up" => next[1].as_array_mut(),
            _ => None,
        }
        .context("Missing image list")?;
        for item in target_list {
            if let Some(obj) = item.as_object_mut() {
                if let Some(id) = obj.remove("uploadId").and_then(|v| v.as_str().map(str::to_owned)) {
                    let bytes = resolved.get(&id).context("Staged upload missing")?;
                    obj.insert("data".to_owned(), Value::String(STANDARD.encode(bytes)));
                }
            }
        }
        Ok(next)
    }

    pub(super) fn clear_connection(&self, conn_id: &str) {
        self.by_conn.lock().unwrap().remove(conn_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stages_chunked_images_resolves_prompt_and_clears_on_disconnect() -> Result<()> {
        let store = UploadStore::default();
        let part1 = vec![0x89u8; MAX_CHUNK_BYTES];
        let part2 = vec![0x42u8; 17];
        let total = part1.len() + part2.len();

        let r1 = store.push_chunk(
            "c1",
            &json!(["img-1", 0, total, STANDARD.encode(&part1)]),
        )?;
        assert_eq!(r1["received"], MAX_CHUNK_BYTES);
        assert_eq!(r1["complete"], false);

        // Out-of-order offset is rejected without corrupting staged bytes.
        assert!(store
            .push_chunk("c1", &json!(["img-1", 0, total, STANDARD.encode(&part2)]))
            .is_err());

        let r2 = store.push_chunk(
            "c1",
            &json!(["img-1", MAX_CHUNK_BYTES, total, STANDARD.encode(&part2)]),
        )?;
        assert_eq!(r2["received"], total);
        assert_eq!(r2["complete"], true);

        let resolved = store.resolve_prompt_args(
            "c1",
            "pi:prompt",
            &json!([{
                "message": "look",
                "images": [{"type": "image", "uploadId": "img-1", "mimeType": "image/png"}]
            }]),
        )?;
        let mut expected = part1;
        expected.extend_from_slice(&part2);
        let decoded = STANDARD.decode(resolved[0]["images"][0]["data"].as_str().unwrap())?;
        assert_eq!(decoded, expected);
        assert!(resolved[0]["images"][0].get("uploadId").is_none());

        // Consumed uploads cannot be reused.
        assert!(store
            .resolve_prompt_args(
                "c1",
                "pi:steer",
                &json!(["again", [{"type": "image", "uploadId": "img-1", "mimeType": "image/png"}]])
            )
            .is_err());

        // Disconnecting frees staged uploads.
        store.push_chunk("c2", &json!(["img-2", 0, 4, STANDARD.encode(b"test")]))?;
        store.clear_connection("c2");
        assert!(store
            .resolve_prompt_args(
                "c2",
                "pi:follow-up",
                &json!(["hi", [{"type": "image", "uploadId": "img-2", "mimeType": "image/png"}]])
            )
            .is_err());
        Ok(())
    }

    #[test]
    fn enforces_size_and_count_limits() -> Result<()> {
        let store = UploadStore::default();
        assert!(store
            .push_chunk("c1", &json!(["bad/id", 0, 4, STANDARD.encode(b"test")]))
            .is_err());
        assert!(store
            .push_chunk(
                "c1",
                &json!(["too-big", 0, MAX_UPLOAD_BYTES + 1, STANDARD.encode(b"a")])
            )
            .is_err());
        for i in 0..MAX_CONN_UPLOADS {
            store.push_chunk("c1", &json!([format!("u-{i}"), 0, 1, STANDARD.encode(b"x")]))?;
        }
        assert!(store
            .push_chunk("c1", &json!(["u-overflow", 0, 1, STANDARD.encode(b"x")]))
            .is_err());
        Ok(())
    }
}
