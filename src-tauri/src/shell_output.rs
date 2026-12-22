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
    configure_for_pages(cmd, &tools.shell_output_helper(), code_pages());
}

#[cfg(any(windows, test))]
fn configure_for_pages(
    cmd: &mut std::process::Command,
    helper: &std::path::Path,
    [oem, ansi]: [u32; 2],
) {
    if (oem != 65001 || ansi != 65001) && helper.is_file() {
        // pi decodes shell pipes before sending tool events. Keep the fallback
        // local to this Node process and skip it on UTF-8-only systems.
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

/// Strips ANSI CSI/OSC/escape sequences and carriage returns from diagnostic text.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\r' {
            continue;
        }
        if ch != '\x1b' {
            out.push(ch);
            continue;
        }
        match chars.next() {
            Some('[') => {
                // CSI sequence: terminate at final byte in 0x40..=0x7e.
                while let Some(c) = chars.next() {
                    if matches!(c, '@'..'~' | '~') {
                        break;
                    }
                }
            }
            Some(']') => {
                // OSC sequence: terminate at BEL or ST (ESC \).
                while let Some(c) = chars.next() {
                    if c == '\x07' {
                        break;
                    }
                    if c == '\x1b' && chars.peek() == Some(&'\\') {
                        chars.next();
                        break;
                    }
                }
            }
            Some(_) | None => {}
        }
    }
    out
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
    fn enables_shell_fallback_only_when_a_legacy_page_and_helper_are_available() {
        use std::{ffi::OsStr, process::Command};
        let helper = tempfile::NamedTempFile::new().unwrap();
        let mut cmd = Command::new("node");
        super::configure_for_pages(&mut cmd, helper.path(), [65001, 65001]);
        super::configure_for_pages(&mut cmd, &helper.path().join("missing"), [936, 936]);
        assert_eq!(cmd.get_args().count(), 0);
        assert_eq!(cmd.get_envs().count(), 0);

        for pages in [[936, 936], [65001, 936], [437, 65001]] {
            let mut cmd = Command::new("node");
            super::configure_for_pages(&mut cmd, helper.path(), pages);
            assert!(cmd
                .get_args()
                .eq([OsStr::new("--require"), helper.path().as_os_str()]));
            let value = format!("{},{}", pages[0], pages[1]);
            assert!(cmd.get_envs().eq([(
                OsStr::new("PIDESK_SHELL_CODE_PAGES"),
                Some(OsStr::new(&value))
            )]));
        }
    }

    #[test]
    fn unicode_output_is_unchanged() {
        let output = "中文 + café 🎉\r\n";
        assert_eq!(super::decode(output.as_bytes()), output);
    }

    #[test]
    fn strips_ansi_escape_sequences_from_diagnostics() {
        let colored = "\x1b[2m2026-12-22T14:42:59.875Z\x1b[0m \x1b[31mERROR\x1b[0m \x1b[2mcodex_core:\x1b[0m boom\r\n";
        assert_eq!(
            super::strip_ansi(colored),
            "2026-12-22T14:42:59.875Z ERROR codex_core: boom\n"
        );
        let osc = "\x1b]0;title\x07中文 \x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\";
        assert_eq!(super::strip_ansi(osc), "中文 link");
        assert_eq!(super::strip_ansi("plain text 中文"), "plain text 中文");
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
