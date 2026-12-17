//! WebKitGTK sometimes delivers an empty paste event to a plain textarea.
//! Ask GTK for encoded image bytes only: no arbitrary targets, paths, text,
//! clipboard polling or global JavaScript clipboard permission.
#[cfg(target_os = "linux")]
use gtk::{gdk, Clipboard};
use tauri::{async_runtime, ipc::Response, WebviewWindow};

#[cfg(any(target_os = "linux", test))]
const MIME: [&str; 4] = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const LIMIT: i32 = 10 * 1024 * 1024;

#[cfg(any(target_os = "linux", test))]
fn preferred_target(names: &[&str]) -> Option<&'static str> {
    MIME.into_iter().find(|name| names.contains(name))
}

#[cfg(any(target_os = "linux", test))]
fn image_data(length: i32, read: impl FnOnce() -> Vec<u8>) -> Result<Vec<u8>, &'static str> {
    match length {
        ..=0 => Err("image-read"),
        1..=LIMIT => Ok(read()),
        _ => Err("image-limit"),
    }
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn paste_image(window: WebviewWindow) -> Result<Response, &'static str> {
    if window.label() != "main" || !window.is_focused().unwrap_or(false) {
        return Err("image-read");
    }
    // GTK owns both Wayland and X11 selections. Its callbacks must run on the
    // main thread, but the IPC request must not block that thread waiting for them.
    let (tx, mut rx) = async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let timeout_tx = tx.clone();
            gtk::glib::timeout_add_local_once(std::time::Duration::from_secs(5), move || {
                let _ = timeout_tx.try_send(Err("image-read"));
            });
            let clipboard = Clipboard::get(&gdk::SELECTION_CLIPBOARD);
            clipboard.request_contents(&gdk::Atom::intern("TARGETS"), move |clipboard, offer| {
                let targets = offer.targets().unwrap_or_default();
                let names: Vec<_> = targets.iter().map(|atom| atom.name()).collect();
                let Some(target) =
                    preferred_target(&names.iter().map(|s| s.as_str()).collect::<Vec<_>>())
                else {
                    let _ = tx.try_send(Ok(Vec::new()));
                    return;
                };
                clipboard.request_contents(&gdk::Atom::intern(target), move |_, data| {
                    let _ = tx.try_send(image_data(data.length(), || data.data()));
                });
            });
        })
        .map_err(|_| "image-read")?;
    // A binary response avoids embedding a second base64 copy in a JS string.
    rx.recv().await.ok_or("image-read")?.map(Response::new)
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn read_native_clipboard_image() -> Result<Vec<u8>, &'static str> {
    let mut clipboard = arboard::Clipboard::new().map_err(|_| "image-read")?;
    let image = match clipboard.get_image() {
        Ok(img) => img,
        Err(arboard::Error::ContentNotAvailable) => return Ok(Vec::new()),
        Err(_) => return Err("image-read"),
    };
    let width = u32::try_from(image.width).map_err(|_| "image-limit")?;
    let height = u32::try_from(image.height).map_err(|_| "image-limit")?;
    if width == 0 || height == 0 {
        return Err("image-read");
    }
    if width > 16384 || height > 16384 {
        return Err("image-limit");
    }
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().map_err(|_| "image-read")?;
        writer
            .write_image_data(&image.bytes)
            .map_err(|_| "image-read")?;
    }
    if out.len() > LIMIT as usize {
        return Err("image-limit");
    }
    Ok(out)
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
#[tauri::command]
pub async fn paste_image(window: WebviewWindow) -> Result<Response, &'static str> {
    if window.label() != "main" || !window.is_focused().unwrap_or(false) {
        return Err("image-read");
    }
    let bytes = async_runtime::spawn_blocking(read_native_clipboard_image)
        .await
        .map_err(|_| "image-read")??;
    Ok(Response::new(bytes))
}

#[cfg(not(any(target_os = "linux", target_os = "windows", target_os = "macos")))]
#[tauri::command]
pub async fn paste_image(window: WebviewWindow) -> Result<Response, &'static str> {
    if window.label() != "main" || !window.is_focused().unwrap_or(false) {
        return Err("image-read");
    }
    Ok(Response::new(Vec::new()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_requests_one_supported_image_even_for_mixed_offers() {
        assert_eq!(
            preferred_target(&["text/plain", "text/uri-list", "image/svg+xml"]),
            None
        );
        assert_eq!(
            preferred_target(&["image/jpeg", "text/html", "image/png"]),
            Some("image/png")
        );
        assert_eq!(preferred_target(&["image/webp"]), Some("image/webp"));
    }

    #[test]
    fn bounds_before_copying_the_selection() {
        assert_eq!(image_data(LIMIT + 1, || panic!()), Err("image-limit"));
        assert_eq!(image_data(-1, || panic!()), Err("image-read"));
        assert_eq!(image_data(3, || vec![1, 2, 3]), Ok(vec![1, 2, 3]));
    }
}
