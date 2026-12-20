//! Legacy Windows programs can write local bytes to a pipe. Never apply the
//! fallback to RPC, prompts, session files or other structured UTF-8 data.
use std::borrow::Cow;

#[cfg(windows)]
fn code_pages() -> [u32; 2] {
    use windows_sys::Win32::Globalization::{GetACP, GetOEMCP};
    // SAFETY: these queries have no arguments and do not change the console.
    unsafe { [GetOEMCP(), GetACP()] }
}

#[cfg(windows)]
pub fn configure(cmd: &mut std::process::Command, tools: &crate::tools::Tools) {
    if crate::settings::get_ui_settings(&tools.profile)["autoShellEncoding"] != true {
        return;
    }
    let helper = tools.shell_output_helper();
    let [oem, ansi] = code_pages();
    if helper.is_file() && (oem != 65001 || ansi != 65001) {
        // pi decodes child pipes before sending tool events. Limit the opt-in
        // converter to this Node process, without changing the user's pi setup.
        cmd.arg("--require").arg(helper);
        cmd.env("PIDESK_SHELL_CODE_PAGES", format!("{oem},{ansi}"));
    }
}

pub fn decode(bytes: &[u8]) -> Cow<'_, str> {
    #[cfg(windows)]
    if std::str::from_utf8(bytes).is_err() {
        let pages = code_pages();
        let mut text = String::new();
        for line in bytes.split_inclusive(|&byte| byte == b'\n') {
            if let Ok(s) = std::str::from_utf8(line) {
                text.push_str(s);
            } else if let Some(s) = pages.iter().find_map(|&page| decode_page(line, page)) {
                text.push_str(&s);
            } else {
                text.push_str(&String::from_utf8_lossy(line));
            }
        }
        return Cow::Owned(text);
    }
    String::from_utf8_lossy(bytes)
}

#[cfg(windows)]
fn decode_page(bytes: &[u8], page: u32) -> Option<String> {
    use windows_sys::Win32::Globalization::{MultiByteToWideChar, MB_ERR_INVALID_CHARS};
    if page == 65001 {
        return None;
    }
    let size = i32::try_from(bytes.len()).ok()?;
    let mut wide = vec![0u16; bytes.len()];
    // SAFETY: input and output are separate buffers with the supplied lengths.
    let count = unsafe {
        MultiByteToWideChar(
            page,
            MB_ERR_INVALID_CHARS,
            bytes.as_ptr(),
            size,
            wide.as_mut_ptr(),
            size,
        )
    };
    (count > 0).then(|| String::from_utf16_lossy(&wide[..count as usize]))
}

#[cfg(test)]
mod tests {
    #[test]
    fn unicode_output_is_unchanged() {
        let output = "中文 + café 🎉\r\n";
        assert_eq!(super::decode(output.as_bytes()), output);
    }

    #[test]
    #[cfg(windows)]
    fn reads_simplified_chinese_without_substitutions() {
        assert_eq!(
            super::decode_page(b"\xd6\xd0\xce\xc4", 936).as_deref(),
            Some("中文")
        );
        assert_eq!(super::decode_page(b"\xd6", 936), None);
    }
}
