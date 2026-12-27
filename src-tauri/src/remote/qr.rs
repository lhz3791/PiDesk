//! Pairing URI encoder and inline SVG QR generator (`qrcode` without image crate).
use super::crypto::b64u_encode;
use anyhow::Result;
use qrcode::{render::svg, EcLevel, QrCode};
use serde_json::Value;

pub fn build_pair_uri(payload: &Value) -> Result<String> {
    let json = serde_json::to_vec(payload)?;
    Ok(format!("pidesk://pair?d={}", b64u_encode(&json)))
}

pub fn render_svg(content: &str) -> Result<String> {
    // Digital screens have zero print damage; EcLevel::L keeps module count low
    // so phone cameras focus and decode reliably at small display sizes.
    let code = QrCode::with_error_correction_level(content.as_bytes(), EcLevel::L)?;
    let raw = code
        .render::<svg::Color>()
        .min_dimensions(220, 220)
        .dark_color(svg::Color("#000000"))
        .light_color(svg::Color("#ffffff"))
        .quiet_zone(true)
        .build();
    let svg = raw.replacen("<svg ", "<svg shape-rendering=\"crispEdges\" ", 1);
    Ok(svg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn encodes_uri_and_renders_svg() {
        let uri = build_pair_uri(&json!({"v": 1, "i": "abc"})).unwrap();
        assert!(uri.starts_with("pidesk://pair?d="));
        let svg = render_svg(&uri).unwrap();
        assert!(svg.contains("<svg") && svg.contains("</svg>"));
        assert!(svg.contains("shape-rendering=\"crispEdges\""));
        assert!(svg.contains("#000000") && svg.contains("#ffffff"));
    }

    #[test]
    fn compact_payload_keeps_qr_density_scannable() {
        let host_pub = super::super::crypto::b64u_encode(&[7u8; 65]);
        let pair_code = super::super::crypto::b64u_encode(&[9u8; 32]);
        let payload = json!({
            "v": 1,
            "i": "550e8400-e29b-41d4-a716-446655440000",
            "n": "lhz-laptop",
            "p": host_pub,
            "l": ["192.168.110.67:39450"],
            "c": pair_code,
            "r": "wss://relay.example.com/ws",
            "s": "shared-secret-token",
        });
        let uri = build_pair_uri(&payload).unwrap();
        let code = QrCode::with_error_correction_level(uri.as_bytes(), EcLevel::L).unwrap();
        assert!(
            code.width() <= 69,
            "QR too dense: width={} modules for uri len={}",
            code.width(),
            uri.len()
        );
        let svg = render_svg(&uri).unwrap();
        assert!(svg.contains("#000000") && svg.contains("#ffffff"));
        assert!(svg.contains("shape-rendering=\"crispEdges\""));
    }
}
