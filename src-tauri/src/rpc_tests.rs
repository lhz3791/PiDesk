use super::*;

#[test]
fn preserve_explicit_node_heap_policy() {
    assert!(use_small_nursery("--enable-source-maps"));
    assert!(!use_small_nursery("--max-semi-space-size=16"));
    assert!(!use_small_nursery("--max_semi_space_size 8"));
    assert!(!use_small_nursery("--max-old-space-size=2048"));
}

#[test]
fn overflow_response_id_matches_top_level_responses_only() {
    assert_eq!(
        overflow_response_id(
            br#"{"id":"42","type":"response","command":"get_messages","success":true,"data":{"#
        ),
        Some(42)
    );
    assert_eq!(
        overflow_response_id(br#"{"type": "response", "success": true, "id": "7", "data": {"#),
        Some(7)
    );
    assert_eq!(
        overflow_response_id(br#"{"type":"message_update","id":"9","delta":"x"}"#),
        None
    );
    assert_eq!(
        overflow_response_id(br#"{"type":"response","data":{"id":"9"}}"#),
        None
    );
    assert_eq!(overflow_response_id(br#"{"type":"respo"#), None);
    assert_eq!(overflow_response_id(b"not-json"), None);
}

#[test]
fn bounded_line_handles_non_utf8_overflow_and_eintr() {
    struct InterruptedOnce<'a>(&'a [u8], bool);
    impl io::Read for InterruptedOnce<'_> {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            if !self.1 {
                self.1 = true;
                return Err(io::Error::new(io::ErrorKind::Interrupted, "eintr"));
            }
            let n = self.0.len().min(out.len());
            out[..n].copy_from_slice(&self.0[..n]);
            self.0 = &self.0[n..];
            Ok(n)
        }
    }
    let input = b"ok\n\xff\xfeinvalid\n1234567890\nafter\n";
    let mut reader = BufReader::new(InterruptedOnce(&input[..], false));
    let mut buf = Vec::new();
    assert_eq!(
        read_bounded_line(&mut reader, &mut buf, 8).unwrap(),
        Some(false)
    );
    assert_eq!(buf, b"ok");
    assert_eq!(
        read_bounded_line(&mut reader, &mut buf, 8).unwrap(),
        Some(true)
    );
    assert!(!String::from_utf8_lossy(&buf).is_empty());
    assert_eq!(
        read_bounded_line(&mut reader, &mut buf, 8).unwrap(),
        Some(true)
    );
    assert_eq!(buf, b"12345678");
    assert_eq!(
        read_bounded_line(&mut reader, &mut buf, 8).unwrap(),
        Some(false)
    );
    assert_eq!(buf, b"after");
    assert_eq!(read_bounded_line(&mut reader, &mut buf, 8).unwrap(), None);
}
