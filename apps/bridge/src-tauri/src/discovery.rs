//! mDNS `_claude-watch._tcp` (Bonjour-compatible).

use mdns_sd::{ServiceDaemon, ServiceInfo};
use std::collections::HashMap;
use std::net::{Ipv4Addr, UdpSocket};
use uuid::Uuid;

pub fn detect_lan_ipv4() -> Ipv4Addr {
    detect_all_lan_ipv4().into_iter().next().unwrap_or(Ipv4Addr::new(127, 0, 0, 1))
}

pub fn detect_all_lan_ipv4() -> Vec<Ipv4Addr> {
    let mut addrs = Vec::new();
    if let Ok(ifaces) = if_addrs() {
        for addr in ifaces {
            if !addr.is_loopback() && !addr.ip().is_unspecified() {
                if let std::net::IpAddr::V4(v4) = addr.ip() {
                    if !v4.is_link_local() {
                        addrs.push(v4);
                    }
                }
            }
        }
    }
    if addrs.is_empty() {
        if let Some(ip) = detect_via_udp() {
            addrs.push(ip);
        }
    }
    addrs
}

fn detect_via_udp() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    let _ = socket.connect("8.8.8.8:80");
    socket
        .local_addr()
        .ok()
        .and_then(|a| match a.ip() {
            std::net::IpAddr::V4(v4) => Some(v4),
            _ => None,
        })
}

fn if_addrs() -> std::io::Result<Vec<if_addrs::Interface>> {
    if_addrs::get_if_addrs()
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
