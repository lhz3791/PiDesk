use super::{launches, Target};
use anyhow::Result;
use std::path::Path;
use windows::{
    core::h,
    Data::Xml::Dom::XmlDocument,
    UI::Notifications::{ToastNotification, ToastNotificationManager},
};
use winreg::{enums::HKEY_CURRENT_USER, RegKey};

// Protocol activation also works from Notification Center after the original
// toast object is gone. The single-instance plugin forwards the URI on warm starts.
fn register(app_id: &str) -> Result<()> {
    let classes = RegKey::predef(HKEY_CURRENT_USER)
        .create_subkey(r"Software\Classes")?
        .0;
    let app = classes
        .create_subkey(format!(r"AppUserModelId\{app_id}"))?
        .0;
    app.set_value("DisplayName", &"PiDesk")?;
    let protocol = classes.create_subkey(launches::SCHEME)?.0;
    protocol.set_value("", &"URL:PiDesk Notification")?;
    protocol.set_value("URL Protocol", &"")?;
    let command = protocol.create_subkey(r"shell\open\command")?.0;
    let exe = crate::settings::strip_verbatim(std::env::current_exe()?);
    command.set_value("", &format!(r#""{}" "%1""#, exe.display()))?;
    Ok(())
}

pub(super) fn show(
    profile: &Path,
    app_id: &str,
    title: &str,
    body: &str,
    target: Option<Target>,
) -> Result<()> {
    // A restricted registry or read-only profile should still allow a plain toast.
    let uri = target.and_then(|target| {
        register(app_id)
            .and_then(|_| launches::save(profile, target))
            .ok()
    });
    let xml = content(title, body, uri.as_deref())?;
    let toast = ToastNotification::CreateToastNotification(&xml)?;
    ToastNotificationManager::CreateToastNotifierWithId(&app_id.into())?.Show(&toast)?;
    Ok(())
}

fn content(title: &str, body: &str, uri: Option<&str>) -> Result<XmlDocument> {
    let xml = XmlDocument::new()?;
    xml.LoadXml(h!(r#"<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>"#))?;
    let text = xml.GetElementsByTagName(h!("text"))?;
    text.Item(0)?.SetInnerText(&title.into())?;
    text.Item(1)?.SetInnerText(&body.into())?;
    if let Some(uri) = uri {
        let toast = xml.DocumentElement()?;
        toast.SetAttribute(h!("activationType"), h!("protocol"))?;
        toast.SetAttribute(h!("launch"), &uri.into())?;
    }
    Ok(xml)
}

#[test]
fn toast_body_activates_the_opaque_uri_and_quotes_prompt_as_text() -> Result<()> {
    let body = r#"<&> "示例""#;
    let uri = "pidesk-notification://open/test";
    let xml = content("PiDesk", body, Some(uri))?;
    let toast = xml.DocumentElement()?;
    assert_eq!(toast.GetAttribute(h!("activationType"))?, "protocol");
    assert_eq!(toast.GetAttribute(h!("launch"))?, uri);
    assert_eq!(
        xml.GetElementsByTagName(h!("text"))?.Item(1)?.InnerText()?,
        body
    );
    Ok(())
}
