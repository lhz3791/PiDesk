use super::{Service, Target};
use anyhow::{Context, Result};
use gtk::{
    gio::{self, prelude::*},
    glib,
    prelude::GtkWindowExt,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager};

const INTERFACE: &str = "org.freedesktop.Notifications";

// One session-bus subscription handles all banners. No waiting notify-send
// process per run, including notifications retained in the message tray.
#[derive(Default)]
pub(in crate::service) struct Notifications(Mutex<Option<Connection>>);

struct Connection {
    proxy: gio::DBusProxy,
    pending: Arc<Mutex<Pending>>,
}

#[derive(Default)]
struct Pending(HashMap<u32, (Option<Target>, Option<String>)>);

impl Pending {
    fn signal(
        &mut self,
        name: &str,
        args: &glib::Variant,
    ) -> Option<(Option<Target>, Option<String>)> {
        match name {
            "ActivationToken" => {
                let (id, token) = args.get::<(u32, String)>()?;
                self.0.get_mut(&id)?.1 = Some(token);
            }
            "ActionInvoked" => {
                let (id, action) = args.get::<(u32, String)>()?;
                if action == "default" {
                    return self.0.remove(&id);
                }
            }
            "NotificationClosed" => {
                let (id, _) = args.get::<(u32, u32)>()?;
                self.0.remove(&id);
            }
            _ => {}
        }
        None
    }
}

impl Connection {
    fn new(
        activate: impl Fn(Option<Target>, Option<String>) + Send + Sync + 'static,
    ) -> Result<Self> {
        let proxy = gio::DBusProxy::for_bus_sync(
            gio::BusType::Session,
            gio::DBusProxyFlags::DO_NOT_LOAD_PROPERTIES,
            None,
            INTERFACE,
            "/org/freedesktop/Notifications",
            INTERFACE,
            gio::Cancellable::NONE,
        )?;
        let pending = Arc::new(Mutex::new(Pending::default()));
        let actions = pending.clone();
        proxy.connect_g_signal(move |_, _, name, args| {
            let clicked = actions.lock().unwrap().signal(name, args);
            if let Some((target, token)) = clicked {
                activate(target, token);
            }
        });
        // IDs are scoped to the notification daemon that allocated them.
        let owners = pending.clone();
        proxy.connect_g_name_owner_notify(move |_| owners.lock().unwrap().0.clear());
        Ok(Self { proxy, pending })
    }

    fn show(&self, title: &str, body: &str, target: Option<Target>) -> Result<()> {
        let hints = HashMap::from([("desktop-entry", "pidesk-desktop".to_variant())]);
        let args = (
            "PiDesk",
            0u32,
            "pidesk-desktop",
            title,
            glib::markup_escape_text(body).as_str(),
            vec!["default", "PiDesk"],
            hints,
            -1i32,
        )
            .to_variant();
        let reply = self.proxy.call_sync(
            "Notify",
            Some(&args),
            gio::DBusCallFlags::NONE,
            5000,
            gio::Cancellable::NONE,
        )?;
        let (id,) = reply.get::<(u32,)>().context("Missing notification ID")?;
        self.pending.lock().unwrap().0.insert(id, (target, None));
        Ok(())
    }
}

impl Notifications {
    pub(super) fn show(
        &self,
        app: &AppHandle,
        title: &str,
        body: &str,
        target: Option<Target>,
    ) -> Result<()> {
        let mut connection = self.0.lock().unwrap();
        if connection.is_none() {
            let app = app.clone();
            *connection = Some(Connection::new(move |target, token| {
                let Some(main) = app.get_webview_window("main") else {
                    return;
                };
                if let (Some(token), Ok(window)) = (token, main.gtk_window()) {
                    window.set_startup_id(&token);
                }
                let _ = main.show();
                let _ = main.unminimize();
                let _ = main.set_focus();
                if let Some(service) = app.try_state::<Arc<Service>>() {
                    if let Some(target) =
                        target.and_then(|t| t.selection(&service.roots.lock().unwrap()))
                    {
                        service.send_relaunch(target);
                    }
                }
            })?);
        }
        connection.as_ref().unwrap().show(title, body, target)
    }
}

#[test]
fn clicks_match_independent_banners_and_ignore_dismissals() {
    let mut pending = Pending::default();
    for (id, path) in [(1, "first"), (2, "second"), (3, "third")] {
        pending.0.insert(
            id,
            (
                Some(Target {
                    cwd: "/w".into(),
                    session_path: path.into(),
                }),
                None,
            ),
        );
    }
    let click = |id: u32| (id, "default").to_variant();
    assert!(pending.signal("ActionInvoked", &click(42)).is_none());
    assert!(pending
        .signal("NotificationClosed", &(3u32, 2u32).to_variant())
        .is_none());
    assert!(pending.signal("ActionInvoked", &click(3)).is_none());
    assert!(pending
        .signal("ActivationToken", &(1u32, "token").to_variant())
        .is_none());
    assert!(pending
        .signal("ActionInvoked", &(1u32, "unknown").to_variant())
        .is_none());
    let (target, token) = pending.signal("ActionInvoked", &click(2)).unwrap();
    assert_eq!(target.unwrap().session_path, "second");
    assert!(token.is_none());
    let (target, token) = pending.signal("ActionInvoked", &click(1)).unwrap();
    assert_eq!(target.unwrap().session_path, "first");
    assert_eq!(token.as_deref(), Some("token"));
    assert!(pending.signal("ActionInvoked", &click(1)).is_none());
}
