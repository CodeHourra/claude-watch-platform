//! mDNS `_claude-watch._tcp` (Bonjour-compatible).

use mdns_sd::{ServiceDaemon, ServiceInfo};
use std::collections::HashMap;
use std::net::{Ipv4Addr, UdpSocket};
use uuid::Uuid;

fn detect_lan_ipv4() -> Ipv4Addr {
    let Ok(socket) = UdpSocket::bind("0.0.0.0:0") else {
        return Ipv4Addr::new(127, 0, 0, 1);
    };
    let _ = socket.connect("8.8.8.8:80");
    socket
        .local_addr()
        .ok()
        .and_then(|a| match a.ip() {
            std::net::IpAddr::V4(v4) => Some(v4),
            _ => None,
        })
        .unwrap_or_else(|| Ipv4Addr::new(127, 0, 0, 1))
}

fn hostname_label() -> String {
    hostname::get()
        .ok()
        .and_then(|h| h.into_string().ok())
        .unwrap_or_else(|| "bridge".into())
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' { c } else { '-' })
        .collect()
}

pub struct MdnsHandle {
    pub full_name: String,
    daemon: ServiceDaemon,
}

impl MdnsHandle {
    pub fn advertise(port: u16, bridge_id: &Uuid) -> Option<Self> {
        let daemon = ServiceDaemon::new().ok()?;
        let ip = detect_lan_ipv4();
        let host = format!("{}.local.", hostname_label());
        let instance = format!("Agent Watch Bridge ({})", hostname_label());
        let ty = "_claude-watch._tcp.local.";
        let mut props = HashMap::new();
        props.insert("version".into(), "2".into());
        props.insert("bridgeId".into(), bridge_id.to_string());
        props.insert("sessionId".into(), bridge_id.to_string());
        props.insert("machineName".into(), hostname_label());
        let service =
            ServiceInfo::new(ty, &instance, &host, format!("{}", ip), port, props).ok()?;
        let full_name = service.get_fullname().to_string();
        daemon.register(service).ok()?;
        Some(Self { full_name, daemon })
    }
}

impl Drop for MdnsHandle {
    fn drop(&mut self) {
        let _ = self.daemon.unregister(&self.full_name);
    }
}
