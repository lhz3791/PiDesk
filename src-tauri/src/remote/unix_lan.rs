//! Enumerate active broadcast interfaces independently of the Internet route.
use std::{ffi::CStr, net::Ipv4Addr};

fn usable(flags: u32, ip: Ipv4Addr) -> bool {
    let required = (libc::IFF_UP | libc::IFF_RUNNING | libc::IFF_BROADCAST) as u32;
    flags & required == required
        && flags & (libc::IFF_LOOPBACK | libc::IFF_POINTOPOINT) as u32 == 0
        && !ip.is_unspecified()
        && !ip.is_loopback()
        && !ip.is_link_local()
}

fn physical(name: &CStr) -> bool {
    #[cfg(target_os = "linux")]
    {
        use std::{ffi::OsStr, os::unix::ffi::OsStrExt, path::Path};
        Path::new("/sys/class/net")
            .join(OsStr::from_bytes(name.to_bytes()))
            .join("device")
            .exists()
    }
    #[cfg(not(target_os = "linux"))]
    name.to_bytes().starts_with(b"en")
}

pub(super) fn addresses() -> Vec<Ipv4Addr> {
    let mut head = std::ptr::null_mut();
    let mut preferred = Vec::new();
    let mut other = Vec::new();
    // SAFETY: getifaddrs initializes the list on success. All names and socket
    // addresses belong to that list and are read before freeifaddrs.
    unsafe {
        if libc::getifaddrs(&mut head) != 0 {
            return preferred;
        }
        let mut current = head;
        while let Some(interface) = current.as_ref() {
            current = interface.ifa_next;
            let Some(addr) = interface.ifa_addr.as_ref() else {
                continue;
            };
            if i32::from(addr.sa_family) != libc::AF_INET || interface.ifa_name.is_null() {
                continue;
            }
            let v4 = &*interface.ifa_addr.cast::<libc::sockaddr_in>();
            let ip = Ipv4Addr::from(v4.sin_addr.s_addr.to_ne_bytes());
            if !usable(interface.ifa_flags, ip) {
                continue;
            }
            let target = if physical(CStr::from_ptr(interface.ifa_name)) {
                &mut preferred
            } else {
                &mut other
            };
            if !target.contains(&ip) {
                target.push(ip);
            }
        }
        libc::freeifaddrs(head);
    }
    // Keep bridge-only hosts working without advertising Docker on a laptop.
    if preferred.is_empty() {
        other
    } else {
        preferred
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_tunnels_loopback_and_inactive_links() {
        let flags = (libc::IFF_UP | libc::IFF_RUNNING | libc::IFF_BROADCAST) as u32;
        let ip = Ipv4Addr::new(192, 168, 110, 67);
        assert!(usable(flags, ip));
        assert!(!usable(flags | libc::IFF_POINTOPOINT as u32, ip));
        assert!(!usable(flags & !(libc::IFF_RUNNING as u32), ip));
        assert!(!usable(flags, Ipv4Addr::LOCALHOST));
        assert!(!usable(flags, Ipv4Addr::new(169, 254, 1, 1)));
    }
}
