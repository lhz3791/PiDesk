//! Pick reachable IPv4 LAN candidates even when a TUN adapter owns the default route.
use std::net::Ipv4Addr;
use windows_sys::Win32::{
    Foundation::ERROR_BUFFER_OVERFLOW,
    NetworkManagement::IpHelper::{
        GetAdaptersInfo, IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211, IP_ADAPTER_INFO,
        IP_ADDRESS_STRING,
    },
};

fn address(raw: IP_ADDRESS_STRING) -> Option<Ipv4Addr> {
    let bytes = raw.String.map(|c| c as u8);
    let end = bytes.iter().position(|&c| c == 0)?;
    let ip: Ipv4Addr = std::str::from_utf8(&bytes[..end]).ok()?.parse().ok()?;
    (!ip.is_unspecified() && !ip.is_loopback() && !ip.is_link_local()).then_some(ip)
}

fn candidate(adapter: &IP_ADAPTER_INFO) -> Option<(Ipv4Addr, bool)> {
    if !matches!(adapter.Type, IF_TYPE_ETHERNET_CSMACD | IF_TYPE_IEEE80211) {
        return None;
    }
    let ip = address(adapter.IpAddressList.IpAddress)?;
    Some((ip, address(adapter.GatewayList.IpAddress).is_some()))
}

pub(super) fn addresses() -> Vec<Ipv4Addr> {
    let mut size = 0;
    let mut result = Vec::new();
    let mut local_only = Vec::new();
    // SAFETY: GetAdaptersInfo reports the required byte count for a null buffer.
    if unsafe { GetAdaptersInfo(std::ptr::null_mut(), &mut size) } != ERROR_BUFFER_OVERFLOW
        || size == 0
    {
        return result;
    }
    let count = (size as usize).div_ceil(size_of::<IP_ADAPTER_INFO>());
    let mut buffer = vec![IP_ADAPTER_INFO::default(); count];
    let mut ptr = buffer.as_mut_ptr();
    // SAFETY: The aligned buffer holds at least size bytes. On success the linked
    // records are owned by that buffer and traversed only before it is dropped.
    if unsafe { GetAdaptersInfo(ptr, &mut size) } != 0 {
        return result;
    }
    while let Some(adapter) = unsafe { ptr.as_ref() } {
        ptr = adapter.Next;
        if let Some((ip, gateway)) = candidate(adapter) {
            let list = if gateway {
                &mut result
            } else {
                &mut local_only
            };
            if !list.contains(&ip) {
                list.push(ip);
            }
        }
    }
    // A LAN without Internet can have no gateway. Prefer routed interfaces
    // when available so Hyper-V switches do not displace the real LAN.
    if result.is_empty() {
        local_only
    } else {
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(ip: &str) -> IP_ADDRESS_STRING {
        let mut value = IP_ADDRESS_STRING::default();
        for (slot, byte) in value.String.iter_mut().zip(ip.bytes()) {
            *slot = byte as i8;
        }
        value
    }

    #[test]
    fn prefers_lan_over_tunnel_and_virtual_switch() {
        let mut adapter = IP_ADAPTER_INFO::default();
        adapter.Type = IF_TYPE_ETHERNET_CSMACD;
        adapter.IpAddressList.IpAddress = raw("172.27.64.1");
        adapter.GatewayList.IpAddress = raw("0.0.0.0");
        assert_eq!(
            candidate(&adapter),
            Some((Ipv4Addr::new(172, 27, 64, 1), false))
        );
        adapter.Type = windows_sys::Win32::NetworkManagement::IpHelper::IF_TYPE_PROP_VIRTUAL;
        adapter.IpAddressList.IpAddress = raw("172.19.0.1");
        adapter.GatewayList.IpAddress = raw("172.19.0.2");
        assert_eq!(candidate(&adapter), None);
        for kind in [IF_TYPE_ETHERNET_CSMACD, IF_TYPE_IEEE80211] {
            adapter.Type = kind;
            adapter.IpAddressList.IpAddress = raw("192.168.1.25");
            adapter.GatewayList.IpAddress = raw("192.168.1.1");
            assert_eq!(
                candidate(&adapter),
                Some((Ipv4Addr::new(192, 168, 1, 25), true))
            );
        }
    }
}
