#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod acp_backend;
mod acp_project;
mod acp_rpc;
mod actions;
mod agent;
mod agent_boot;
mod agent_lifecycle;
mod agent_open;
mod attachments;
mod backend;
mod clipboard;
mod codex_backend;
mod codex_project;
mod desktop;
mod files;
mod git;
mod harness;
mod history;
mod html_preview;
mod idle;
#[cfg(test)]
mod native_tests;
mod pi_backend;
mod process_tree;
mod proxy;
mod remote;
mod report_entries;
mod reports;
mod rpc;
mod runs;
mod service;
mod session_index;
mod sessions;
mod settings;
mod shell_output;
mod stream_batch;
mod tools;
mod transcript;
mod update;

fn string(v: &serde_json::Value) -> anyhow::Result<&str> {
    v.as_str()
        .ok_or_else(|| anyhow::anyhow!("Expected a string"))
}

use service::{connect, dispatch, Service};
use tauri::Manager;

// GTK reads the portal preference during initialization. Set it before GTK
// or worker threads start, never globally for the desktop or for pi's tools.
#[cfg(target_os = "linux")]
static PORTAL_DEFAULT: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

fn child(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    #[cfg(target_os = "linux")]
    if PORTAL_DEFAULT.get() == Some(&true) {
        cmd.env_remove("GTK_USE_PORTAL");
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW prevents flashing a console window for helper/git/pi spawns.
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

#[cfg(target_os = "macos")]
fn extend_macos_path() {
    use std::path::PathBuf;
    let home = settings::home_dir();
    let mut extras = vec![
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/opt/homebrew/sbin"),
        PathBuf::from("/usr/local/bin"),
        home.join(".pi").join("agent").join("bin"),
        home.join(".volta").join("bin"),
        home.join(".fnm").join("current").join("bin"),
    ];
    // Mirror the Linux launcher: pick the highest installed nvm Node version when launched from Finder.
    let nvm_root = std::env::var_os("NVM_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".nvm"))
        .join("versions")
        .join("node");
    if let Ok(entries) = std::fs::read_dir(&nvm_root) {
        let mut bins: Vec<(Vec<u64>, PathBuf)> = entries
            .flatten()
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let ver: Vec<u64> = name
                    .strip_prefix('v')?
                    .split('.')
                    .map(|part| part.parse::<u64>().ok())
                    .collect::<Option<Vec<_>>>()?;
                let bin = entry.path().join("bin");
                bin.join("node").is_file().then_some((ver, bin))
            })
            .collect();
        bins.sort_by(|a, b| b.0.cmp(&a.0));
        if let Some((_, newest)) = bins.into_iter().next() {
            extras.insert(0, newest);
        }
    }
    let current = std::env::var_os("PATH").unwrap_or_default();
    let mut paths: Vec<PathBuf> = std::env::split_paths(&current).collect();
    for dir in extras {
        if dir.is_dir() && !paths.contains(&dir) {
            paths.push(dir);
        }
    }
    if let Ok(joined) = std::env::join_paths(paths) {
        std::env::set_var("PATH", joined);
    }
}

fn allow_navigation(label: &str, url: &tauri::Url) -> bool {
    if label != "main" {
        return html_preview::allows(label, url);
    }
    #[cfg(target_os = "windows")]
    if matches!(url.scheme(), "http" | "https") && url.host_str() == Some("tauri.localhost") {
        return true;
    }
    url.scheme() == "tauri" && url.host_str() == Some("localhost")
}

fn main() {
    #[cfg(target_os = "macos")]
    extend_macos_path();
    #[cfg(target_os = "linux")]
    if *PORTAL_DEFAULT.get_or_init(|| std::env::var_os("GTK_USE_PORTAL").is_none()) {
        std::env::set_var("GTK_USE_PORTAL", "1");
    }
    let commands: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
        connect,
        dispatch,
        service::history_content,
        clipboard::paste_image,
        attachments::pick_attachments,
        attachments::take_attachment
    ];
    tauri::Builder::default()
        .manage(html_preview::Pages::default())
        .register_asynchronous_uri_scheme_protocol("pidesk-preview", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let label = ctx.webview_label().to_owned();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(app.state::<html_preview::Pages>().serve(&label, request))
            });
        })
        .manage(attachments::Picker::default())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(main) = app.get_webview_window("main") {
                let hidden = !main.is_visible().unwrap_or(true);
                let _ = main.show();
                if hidden {
                    if let Some(service) = app.try_state::<std::sync::Arc<Service>>() {
                        service.relaunch();
                    }
                }
                let _ = main.unminimize();
                let _ = main.set_focus();
            }
        }))
        .on_window_event(|window, event| {
            if window.label() != "main" {
                if matches!(event, tauri::WindowEvent::Destroyed) {
                    window.state::<html_preview::Pages>().remove(window.label());
                }
                return;
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                for (label, preview) in window.webview_windows() {
                    if label.starts_with("preview-") {
                        let _ = preview.destroy();
                    }
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let Some(service) = window.try_state::<std::sync::Arc<Service>>() else {
                    return;
                };
                // Exit tears down WebKit and stops pumping GTK. Keep both alive
                // while pi finishes so a second launch can recover the same view
                // and the user can still stop a long summary.
                if (service.wait_for_turn() || service.keep_alive_for_remote())
                    && window.hide().is_ok()
                {
                    api.prevent_close();
                    if service.wait_for_turn() {
                        let window = window.clone();
                        #[cfg(target_os = "linux")]
                        gtk::glib::timeout_add(std::time::Duration::from_millis(250), move || {
                            use gtk::glib::ControlFlow;
                            if window.is_visible().unwrap_or(true) {
                                return ControlFlow::Break;
                            }
                            if window.state::<std::sync::Arc<Service>>().wait_for_turn() {
                                return ControlFlow::Continue;
                            }
                            if window
                                .state::<std::sync::Arc<Service>>()
                                .keep_alive_for_remote()
                            {
                                return ControlFlow::Break;
                            }
                            let _ = window.close();
                            ControlFlow::Break
                        });
                        #[cfg(not(target_os = "linux"))]
                        std::thread::spawn(move || loop {
                            std::thread::sleep(std::time::Duration::from_millis(250));
                            if window.is_visible().unwrap_or(true) {
                                break;
                            }
                            let svc = window.state::<std::sync::Arc<Service>>();
                            if !svc.wait_for_turn() {
                                if !svc.keep_alive_for_remote() {
                                    let _ = window.close();
                                }
                                break;
                            }
                        });
                    }
                }
            }
        })
        .plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("local-navigation")
                .on_navigation(|view, url| allow_navigation(view.label(), url))
                .build(),
        )
        .setup(|app| {
            #[cfg(target_os = "linux")]
            {
                // WebKit follows the process-local GTK blink setting, not the GTK
                // blink timeout. Keep a visible caret without a perpetual paint loop.
                if std::env::var_os("PIDESK_CURSOR_BLINK").is_none() {
                    use gtk::prelude::GtkSettingsExt;
                    if let Some(settings) = gtk::Settings::default() {
                        settings.set_gtk_cursor_blink(false);
                    }
                }
                // Configure WebKitGTK memory pressure thresholds so long sessions
                // proactively reclaim decoded caches and JS heap without ever
                // killing the active document (kill_threshold = 0.0).
                {
                    let mut pressure = webkit2gtk::MemoryPressureSettings::new();
                    pressure.set_memory_limit(512);
                    pressure.set_conservative_threshold(0.5);
                    pressure.set_strict_threshold(0.75);
                    pressure.set_kill_threshold(0.0);
                    pressure.set_poll_interval(30.0);
                    webkit2gtk::WebsiteDataManager::set_memory_pressure_settings(&mut pressure);
                }
                // Wry defaults to a browser with back/forward page caching. Our
                // one local document never navigates. Leave GPU compositing alone.
                if let Some(window) = app.get_webview_window("main") {
                    window.with_webview(|webview| {
                        use webkit2gtk::{CacheModel, SettingsExt, WebContextExt, WebViewExt};
                        let view = webview.inner();
                        if std::env::var_os("PIDESK_GTK_BACKGROUND").is_none() {
                            use gtk::prelude::WidgetExt;
                            // Only the opaque full-window document can replace GTK's
                            // theme fill. Keep the startup and navigation background.
                            let paint = |view: &webkit2gtk::WebView, loaded| {
                                if let Some(top) = view.toplevel() {
                                    top.set_app_paintable(
                                        loaded && view.background_color().alpha() == 1.0,
                                    );
                                }
                            };
                            paint(&view, !view.is_loading() && view.uri().is_some());
                            view.connect_load_changed(move |view, stage| {
                                paint(view, stage == webkit2gtk::LoadEvent::Finished);
                            });
                        }
                        if let Some(context) = view.context() {
                            context.set_cache_model(CacheModel::DocumentViewer);
                        }
                        if let Some(settings) = view.settings() {
                            settings.set_enable_page_cache(false);
                            // Disable unused browser subsystems to lower WebProcess
                            // memory footprint and background thread count.
                            settings.set_enable_webgl(false);
                            settings.set_enable_webaudio(false);
                            settings.set_enable_media_stream(false);
                            settings.set_enable_mediasource(false);
                            settings.set_enable_dns_prefetching(false);
                            settings.set_enable_html5_database(false);
                            settings.set_enable_html5_local_storage(false);
                        }
                    })?;
                }
            }
            let paths = app.path();
            app.manage(Service::start(
                settings::strip_verbatim(paths.resource_dir()?)
                    .join("tools")
                    .join("config.cjs"),
                settings::strip_verbatim(paths.app_config_dir()?),
                Some(app.handle().clone()),
            )?);
            Ok(())
        })
        .invoke_handler(move |invoke| {
            // Only the native main WebView may issue desktop commands.
            if invoke.message.webview_ref().label() != "main" {
                invoke
                    .resolver
                    .reject("Desktop command outside the main window");
                return true;
            }
            commands(invoke)
        })
        .build(tauri::generate_context!())
        .expect("PiDesk startup failed")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<std::sync::Arc<Service>>().shutdown();
            }
        });
}
