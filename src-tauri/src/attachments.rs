//! Let the desktop own navigation, thumbnails, recent files and bookmarks.
//! A WebView can consume a picked image once, never supply a path to read.
#[cfg(target_os = "linux")]
use gtk::{glib, prelude::*, FileChooserAction, FileChooserNative, FileFilter, ResponseType};
use serde_json::{json, Value};
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{async_runtime, ipc::Response, State, WebviewWindow};

const IMAGE_LIMIT: u64 = 10 * 1024 * 1024;
const MAX_IMAGES: usize = 8;
const MAX_FILES: usize = 20;
#[cfg(target_os = "linux")]
const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];
#[cfg(any(target_os = "windows", target_os = "macos"))]
const IMAGE_EXTENSIONS: [&str; 7] = ["png", "jpg", "jpeg", "jpe", "jfif", "gif", "webp"];

#[derive(Default)]
pub struct Picker {
    visible: AtomicBool,
    selection: Arc<Mutex<Selection>>,
}

#[derive(Default)]
struct Selection {
    serial: u64,
    images: HashMap<u64, File>,
}

fn is_image(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "png" | "jpg" | "jpeg" | "jpe" | "jfif" | "gif" | "webp"
    )
}

fn open_image(path: &Path) -> Result<File, &'static str> {
    let mut opts = File::options();
    opts.read(true);
    #[cfg(unix)]
    opts.custom_flags(libc::O_NONBLOCK | libc::O_NOCTTY);
    let file = opts.open(path).map_err(|_| "image-read")?;
    let meta = file.metadata().map_err(|_| "image-read")?;
    if !meta.is_file() {
        return Err("image-read");
    }
    if meta.len() > IMAGE_LIMIT {
        return Err("image-limit");
    }
    Ok(file)
}

impl Selection {
    fn replace(&mut self, paths: Vec<PathBuf>, room: usize) -> Value {
        self.images.clear();
        let mut files = Vec::new();
        let mut images = Vec::new();
        let mut overflow = false;
        let mut invalid = false;
        for path in paths {
            let Some(name) = path
                .to_str()
                .filter(|s| path.is_absolute() && !s.contains(['\r', '\n']))
            else {
                invalid = true;
                continue;
            };
            if !is_image(&path) {
                // One extra entry is enough for the renderer to reject the entire set.
                if files.len() <= MAX_FILES {
                    files.push(name.to_owned());
                }
                continue;
            }
            if images.len() >= room.min(MAX_IMAGES) {
                overflow = true;
                continue;
            }
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default();
            match open_image(&path) {
                Ok(file) => {
                    self.serial += 1;
                    self.images.insert(self.serial, file);
                    images.push(json!({"name":name, "id": self.serial}));
                }
                Err(error) => images.push(json!({"name":name, "error":error})),
            }
        }
        json!({"files":files,"images":images,"overflow":overflow,"invalid":invalid})
    }
}

#[tauri::command]
pub async fn pick_attachments(
    window: WebviewWindow,
    picker: State<'_, Picker>,
    labels: [String; 5],
    room: usize,
) -> Result<Value, &'static str> {
    if window.label() != "main"
        || !window.is_focused().unwrap_or(false)
        || labels.iter().any(|s| s.contains('\0') || s.len() > 256)
    {
        return Err("picker");
    }
    if picker.visible.swap(true, Ordering::AcqRel) {
        return Ok(Value::Null);
    }
    // Opening files on a network mount can block; keep it off GTK and the async runtime.
    let result = match choose(window, labels).await {
        Ok(paths) => {
            let selection = picker.selection.clone();
            async_runtime::spawn_blocking(move || selection.lock().unwrap().replace(paths, room))
                .await
                .map_err(|_| "picker")
        }
        Err(error) => Err(error),
    };
    picker.visible.store(false, Ordering::Release);
    result
}

#[cfg(target_os = "linux")]
async fn choose(window: WebviewWindow, labels: [String; 5]) -> Result<Vec<PathBuf>, &'static str> {
    let (tx, mut rx) = async_runtime::channel(1);
    let parent = window.clone();
    window
        .run_on_main_thread(move || {
            let Ok(parent) = parent.gtk_window() else {
                return;
            };
            glib::MainContext::default().spawn_local(async move {
                let [title, accept, cancel, all_label, image_label] = labels;
                let dialog = FileChooserNative::new(
                    Some(&title),
                    Some(&parent),
                    FileChooserAction::Open,
                    Some(&accept),
                    Some(&cancel),
                );
                dialog.set_modal(true);
                dialog.set_select_multiple(true);
                let all = FileFilter::new();
                all.set_name(Some(&all_label));
                all.add_pattern("*");
                dialog.add_filter(all.clone());
                let images = FileFilter::new();
                images.set_name(Some(&image_label));
                for mime in IMAGE_TYPES {
                    images.add_mime_type(mime);
                }
                dialog.add_filter(images);
                dialog.set_filter(&all);
                let result = match dialog.run_future().await {
                    ResponseType::Accept => dialog
                        .files()
                        .into_iter()
                        .map(|file| file.path().ok_or("picker"))
                        .collect(),
                    ResponseType::None => Err("picker"),
                    _ => Ok(Vec::new()),
                };
                dialog.destroy();
                let _ = tx.try_send(result);
            });
        })
        .map_err(|_| "picker")?;
    rx.recv().await.ok_or("picker")?
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
async fn choose(window: WebviewWindow, labels: [String; 5]) -> Result<Vec<PathBuf>, &'static str> {
    let [title, _accept, _cancel, all_label, image_label] = labels;
    let picked = rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .set_title(&title)
        .add_filter(&all_label, &["*"])
        .add_filter(&image_label, &IMAGE_EXTENSIONS)
        .pick_files()
        .await;
    Ok(picked
        .unwrap_or_default()
        .into_iter()
        .map(|handle| handle.path().to_path_buf())
        .collect())
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
async fn choose(_window: WebviewWindow, _labels: [String; 5]) -> Result<Vec<PathBuf>, &'static str> {
    Err("picker")
}

#[tauri::command]
pub async fn take_attachment(
    window: WebviewWindow,
    picker: State<'_, Picker>,
    id: u64,
    discard: bool,
) -> Result<Response, &'static str> {
    if window.label() != "main" {
        return Err("image-read");
    }
    let file = picker
        .selection
        .lock()
        .unwrap()
        .images
        .remove(&id)
        .ok_or("image-read")?;
    if discard {
        return Ok(Response::new(Vec::new()));
    }
    async_runtime::spawn_blocking(move || read_image(file))
        .await
        .map_err(|_| "image-read")?
        .map(Response::new)
}

fn read_image(file: File) -> Result<Vec<u8>, &'static str> {
    let mut bytes = Vec::new();
    file.take(IMAGE_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "image-read")?;
    if bytes.len() as u64 > IMAGE_LIMIT {
        return Err("image-limit");
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_images_have_read_handles_and_a_rename_cannot_redirect_them() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let image = dir.path().join("屏幕 1.PNG");
        let doc = dir.path().join("note (1).txt");
        fs::write(&image, b"original")?;
        let mut selection = Selection::default();
        let result = selection.replace(vec![doc.clone(), image.clone()], 8);
        assert_eq!(result["files"], json!([doc]));
        assert_eq!(result["images"][0]["name"], "屏幕 1.PNG");
        assert_eq!(selection.images.len(), 1);
        let id = result["images"][0]["id"].as_u64().unwrap();
        fs::rename(&image, dir.path().join("old"))?;
        fs::write(&image, b"replacement")?;
        assert_eq!(
            read_image(selection.images.remove(&id).unwrap()).unwrap(),
            b"original"
        );
        assert!(!selection.images.contains_key(&id));
        let next = selection.replace(vec![image], 8);
        assert_ne!(next["images"][0]["id"], id);
        selection.replace(Vec::new(), 8);
        assert!(selection.images.is_empty());
        Ok(())
    }

    #[test]
    fn respects_draft_room_and_rechecks_size_after_selection() -> std::io::Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("sample.jpg");
        let file = File::create(&path)?;
        let mut selection = Selection::default();
        let result = selection.replace(vec![path.clone(), path.clone(), "bad\nname".into()], 1);
        assert_eq!(result["invalid"], true);
        assert_eq!(result["overflow"], true);
        assert_eq!(selection.images.len(), 1);
        file.set_len(IMAGE_LIMIT + 1)?;
        assert_eq!(
            read_image(selection.images.remove(&1).unwrap()),
            Err("image-limit")
        );
        let oversized = selection.replace(vec![path], 8);
        assert_eq!(oversized["images"][0]["error"], "image-limit");
        assert!(selection.images.is_empty());
        Ok(())
    }
}
