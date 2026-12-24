//! Serve the original files directly to a dedicated system WebView. A random
//! host per window keeps root-relative URLs and browser storage site-local.
use crate::files;
use anyhow::{ensure, Context, Result};
use percent_encoding::percent_decode_str;
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{
    http::{Request, Response},
    AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder,
};
use uuid::Uuid;

const LIMIT: u64 = 64 * 1024 * 1024;

#[derive(Default)]
pub struct Pages(Mutex<HashMap<String, PathBuf>>);

fn origin(label: &str) -> String {
    // Wry maps the registered protocol to an HTTP host on WebView2.
    if cfg!(windows) {
        format!("http://pidesk-preview.{label}.localhost/")
    } else {
        format!("pidesk-preview://{label}.localhost/")
    }
}

pub fn allows(label: &str, url: &Url) -> bool {
    label.starts_with("preview-") && url.as_str().starts_with(&origin(label))
}

pub fn open(app: Option<&AppHandle>, root: &Path, args: &Value) -> Result<Value> {
    let app = app.context("No desktop window")?;
    let label = format!("preview-{}", Uuid::new_v4());
    let name = crate::string(&args[1])?;
    let suffix = crate::string(&args[2])?;
    let pages = app.state::<Pages>();
    let url = pages.register(&label, root, name, suffix)?;
    let title = Path::new(name).file_name().unwrap().to_string_lossy();
    let window = WebviewWindowBuilder::new(app, &label, WebviewUrl::External(url))
        .title(format!("{title} — PiDesk"))
        .inner_size(1100.0, 760.0)
        .center()
        .disable_drag_drop_handler()
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .build();
    if let Err(error) = window {
        pages.remove(&label);
        return Err(error.into());
    }
    Ok(Value::Null)
}

impl Pages {
    fn register(&self, label: &str, root: &Path, name: &str, suffix: &str) -> Result<Url> {
        let path = files::inside(root, name)?;
        ensure!(
            matches!(extension(&path).as_str(), "html" | "htm"),
            "Expected HTML"
        );
        let dir = path
            .parent()
            .context("Missing page directory")?
            .canonicalize()?;
        ensure!(
            dir.starts_with(root.canonicalize()?),
            "Invalid page directory"
        );
        let filename = path
            .file_name()
            .and_then(|s| s.to_str())
            .context("Invalid page name")?;
        let mut url = Url::parse(&origin(label))?;
        url.path_segments_mut().unwrap().push(filename);
        if !suffix.is_empty() {
            ensure!(suffix.starts_with(['?', '#']), "Invalid URL suffix");
            url = url.join(suffix)?;
        }
        resource(&dir, url.path()).context("Cannot open HTML preview")?;
        self.0.lock().unwrap().insert(label.to_owned(), dir);
        Ok(url)
    }

    pub fn remove(&self, label: &str) {
        self.0.lock().unwrap().remove(label);
    }

    pub fn serve(&self, label: &str, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
        let response = Response::builder()
            .header("Referrer-Policy", "no-referrer")
            .header("Cache-Control", "no-store")
            .header("X-Content-Type-Options", "nosniff")
            .header(
                "Content-Security-Policy",
                "frame-ancestors 'none'; object-src 'none'",
            );
        if let Some((mime, len, body)) = self.read(label, &request) {
            return response
                .header("Content-Type", mime)
                .header("Content-Length", len)
                .body(body)
                .unwrap();
        }
        response.status(404).body(Vec::new()).unwrap()
    }

    fn read(
        &self,
        label: &str,
        request: &Request<Vec<u8>>,
    ) -> Option<(&'static str, u64, Vec<u8>)> {
        // Wry converts WebView2 requests back to the custom scheme here.
        if !matches!(request.method().as_str(), "GET" | "HEAD")
            || request.uri().authority()?.as_str() != format!("{label}.localhost")
        {
            return None;
        }
        let dir = self.0.lock().unwrap().get(label)?.clone();
        let (file, mime, len) = resource(&dir, request.uri().path())?;
        let mut body = Vec::new();
        if request.method() == "GET" {
            file.take(LIMIT + 1).read_to_end(&mut body).ok()?;
            if body.len() as u64 != len {
                return None;
            }
        }
        Some((mime, len, body))
    }
}

fn resource(dir: &Path, url_path: &str) -> Option<(File, &'static str, u64)> {
    let mut path = dir.to_owned();
    let name = url_path.strip_prefix('/')?;
    let mut parts = name.split('/').peekable();
    while let Some(segment) = parts.next() {
        if segment.is_empty() && parts.peek().is_none() {
            path.push("index.html");
            break;
        }
        let part = percent_decode_str(segment).decode_utf8().ok()?;
        if part.is_empty() || part.starts_with('.') || part.contains(['/', '\\', ':', '\0']) {
            return None;
        }
        path.push(part.as_ref());
    }
    let mime = media_type(&extension(&path))?;
    // Never expose a symlink, a device or a file outside the page directory.
    if path.canonicalize().ok()? != path {
        return None;
    }
    let file = files::open_readonly(dir, &path).ok()?;
    let meta = file.metadata().ok()?;
    (meta.is_file() && meta.len() <= LIMIT).then_some((file, mime, meta.len()))
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn media_type(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "geojson" => "application/json",
        "wasm" => "application/wasm",
        "csv" => "text/csv",
        "xml" => "application/xml",
        "svg" => "image/svg+xml",
        "jpeg" | "jpg" => "image/jpeg",
        "ico" => "image/x-icon",
        "png" => "image/png",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "vtt" => "text/vtt",
        "glb" => "model/gltf-binary",
        "gltf" => "model/gltf+json",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    const FIRST: &str = "preview-first";
    const SECOND: &str = "preview-second";

    fn request(pages: &Pages, label: &str, path: &str) -> Response<Vec<u8>> {
        let uri = format!("pidesk-preview://{label}.localhost/{path}");
        pages.serve(label, Request::get(uri).body(vec![]).unwrap())
    }

    #[test]
    fn preview_serves_original_documents_and_dynamic_assets_by_origin() -> Result<()> {
        let project = tempfile::tempdir()?;
        let root = project.path();
        let pages = Pages::default();
        let source = "<script type=module src='./assets/app.mjs'></script>".repeat(12000);
        for label in [FIRST, SECOND] {
            let dir = root.join(label);
            fs::create_dir_all(dir.join("assets"))?;
            fs::write(dir.join("index.html"), &source)?;
            fs::write(dir.join("assets/app.mjs"), "fetch('/data.json')")?;
            fs::write(dir.join("data.json"), "{}")?;
            fs::write(dir.join("after Shop.jpg"), label)?;
            let url = pages.register(label, root, &format!("{label}/index.html"), "?v=1#intro")?;
            assert_eq!(
                url.as_str(),
                format!("{}index.html?v=1#intro", origin(label))
            );
            assert_eq!(request(&pages, label, "").body(), source.as_bytes());
            let module = request(&pages, label, "assets/app.mjs");
            assert_eq!(
                module.headers()["Content-Type"],
                "text/javascript; charset=utf-8"
            );
            assert_eq!(request(&pages, label, "data.json").body(), b"{}");
        }
        let image = |label| request(&pages, label, "after%20Shop.jpg?scene=2");
        assert_eq!(image(FIRST).body(), FIRST.as_bytes());
        pages.remove(FIRST);
        assert_eq!(image(FIRST).status(), 404);
        assert_eq!(image(SECOND).body(), SECOND.as_bytes());
        Ok(())
    }

    #[test]
    fn preview_is_scoped_to_the_owning_webview_and_page_directory() -> Result<()> {
        let project = tempfile::tempdir()?;
        let root = project.path();
        let dir = root.join("site");
        fs::create_dir(&dir)?;
        fs::write(dir.join("page #1.HTM"), "test")?;
        fs::write(dir.join("private.rs"), "source")?;
        fs::write(dir.join(".secret.json"), "hidden")?;
        fs::File::create(dir.join("huge.jpg"))?.set_len(LIMIT + 1)?;
        fs::write(root.join("outside.jpg"), "outside")?;
        let pages = Pages::default();
        for name in ["site/private.rs", "../outside.html", "site/missing.html"] {
            assert!(pages.register(FIRST, root, name, "").is_err());
        }
        let url = pages.register(FIRST, root, "site/page #1.HTM", "")?;
        assert_eq!(url.path(), "/page%20%231.HTM");
        assert!(crate::allow_navigation(FIRST, &url));
        for label in ["main", SECOND] {
            assert!(!crate::allow_navigation(label, &url));
        }
        for target in [
            "tauri://localhost",
            "http://tauri.localhost",
            "file:///tmp/page.htm",
            "https://example.org",
        ] {
            assert!(!crate::allow_navigation(FIRST, &Url::parse(target)?));
        }
        let uri = format!("pidesk-preview://{FIRST}.localhost{}", url.path());
        assert_eq!(
            pages
                .serve(SECOND, Request::get(&uri).body(vec![])?)
                .status(),
            404
        );
        assert_eq!(
            pages
                .serve(FIRST, Request::post(&uri).body(vec![])?)
                .status(),
            404
        );
        let head = pages.serve(FIRST, Request::head(&uri).body(vec![])?);
        assert!(head.body().is_empty());
        assert_eq!(head.headers()["Content-Length"], "4");
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("outside.jpg"), dir.join("link.jpg"))?;
        for bad in [
            "private.rs",
            ".secret.json",
            "huge.jpg",
            "link.jpg",
            "../outside.jpg",
            "%2e%2e/outside.jpg",
            "..%5coutside.jpg",
            "x%2foutside.jpg",
            "c%3A/test.jpg",
            "/outside.jpg",
        ] {
            assert_eq!(request(&pages, FIRST, bad).status(), 404, "{bad}");
        }
        Ok(())
    }
}
