//! Tauri IPC (dashboard).

use crate::bridge_config;
use crate::discovery;
use crate::hooks::{self, HookStatus};
use crate::ingest_router::IngestPreference;
use crate::pairing;
use crate::sessions::get_sessions_snapshot;
use crate::state::{BridgeState, SessionSnapshot};
use serde::Serialize;
use std::ops::Deref;
use std::sync::Arc;
use tauri::Manager;
use tauri::State;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppStatus {
    pub bridge_id: String,
    pub port: u16,
    pub lan_ip: String,
    pub lan_ips: Vec<String>,
    pub pairing_code: String,
    pub bridge_state: String,
    pub sse_clients: usize,
    pub event_buffer_size: usize,
    pub pending_permissions: usize,
    /// `"pty"` | `"hooks"`
    pub ingest_preference: String,
    pub hooks_installed: bool,
    pub degraded_reason: Option<String>,
}

#[tauri::command]
pub async fn get_status(bridge: State<'_, Arc<BridgeState>>) -> Result<AppStatus, String> {
    let pairing = pairing::get_pairing_code_or_empty(bridge.deref()).await;
    let inner = bridge.inner.read().await;
    let hs = hooks::get_hooks_status(inner.bound_port);
    let degraded_reason = (inner.ingest_preference == IngestPreference::Hooks && !hs.claude_hooks_installed)
        .then_some("hooks_preferred_but_not_installed".to_string());
    Ok(AppStatus {
        bridge_id: inner.bridge_id.to_string(),
        port: inner.bound_port,
        lan_ip: discovery::detect_lan_ipv4().to_string(),
        lan_ips: discovery::detect_all_lan_ipv4().iter().map(|ip| ip.to_string()).collect(),
        pairing_code: pairing,
        bridge_state: inner.bridge_state.clone(),
        sse_clients: bridge.sse.client_count(),
        event_buffer_size: bridge.sse.buffer_len(),
        pending_permissions: inner.pending_permission_tx.len(),
        ingest_preference: inner.ingest_preference.as_str().to_string(),
        hooks_installed: hs.claude_hooks_installed,
        degraded_reason,
    })
}

#[tauri::command]
pub async fn get_sessions(bridge: State<'_, Arc<BridgeState>>) -> Result<Vec<SessionSnapshot>, String> {
    let inner = bridge.inner.read().await;
    Ok(get_sessions_snapshot(&inner))
}

#[tauri::command]
pub async fn get_pairing_code(bridge: State<'_, Arc<BridgeState>>) -> Result<String, String> {
    Ok(pairing::ensure_pairing_code(bridge.deref()).await)
}

#[tauri::command]
pub async fn install_hooks_cmd(bridge: State<'_, Arc<BridgeState>>) -> Result<HookStatus, String> {
    let port = {
        let inner = bridge.inner.read().await;
        inner.bound_port
    };
    hooks::install_hooks(port).map_err(|e| e.to_string())?;
    Ok(hooks::get_hooks_status(port))
}

#[tauri::command]
pub async fn uninstall_hooks_cmd() -> Result<(), String> {
    hooks::uninstall_hooks().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_hooks_status_cmd(bridge: State<'_, Arc<BridgeState>>) -> Result<HookStatus, String> {
    let port = {
        let inner = bridge.inner.read().await;
        inner.bound_port
    };
    Ok(hooks::get_hooks_status(port))
}

#[tauri::command]
pub async fn get_ingest_preference_cmd(
    bridge: State<'_, Arc<BridgeState>>,
) -> Result<String, String> {
    let inner = bridge.inner.read().await;
    Ok(inner.ingest_preference.as_str().to_string())
}

#[tauri::command]
pub async fn set_ingest_preference_cmd(
    bridge: State<'_, Arc<BridgeState>>,
    value: String,
) -> Result<(), String> {
    set_ingest_preference_inner(bridge.deref(), &value).await
}

/// Used by tray menu (`lib.rs`); `State` is not available there.
pub async fn set_ingest_preference_inner(bridge: &Arc<BridgeState>, value: &str) -> Result<(), String> {
    let pref = IngestPreference::from_str(value)
        .ok_or_else(|| format!("invalid ingest preference: {}", value))?;
    {
        let mut inner = bridge.inner.write().await;
        inner.ingest_preference = pref;
    }
    bridge_config::save_ingest_preference(pref).map_err(|e| e.to_string())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CwInstallStatus {
    pub installed: bool,
    pub path: Option<String>,
    pub version_match: bool,
}

#[tauri::command]
pub async fn install_cw_cmd(app: tauri::AppHandle) -> Result<CwInstallStatus, String> {
    let resource = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("binaries/cw");

    let resource_valid = resource.exists()
        && std::fs::metadata(&resource).map(|m| m.len() > 0).unwrap_or(false);

    let source = if resource_valid {
        resource
    } else {
        let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let output = std::process::Command::new("cargo")
            .args(["build", "--bin", "cw"])
            .current_dir(&manifest_dir)
            .output()
            .map_err(|e| format!("cargo build failed to start: {}", e))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("cargo build --bin cw failed:\n{}", stderr));
        }
        manifest_dir.join("target/debug/cw")
    };

    let target = dirs::home_dir()
        .ok_or("No home dir")?
        .join(".local/bin/cw");
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::copy(&source, &target).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| e.to_string())?;
    }
    get_cw_status_cmd().await
}

#[tauri::command]
pub async fn uninstall_cw_cmd() -> Result<(), String> {
    let target = dirs::home_dir()
        .ok_or("No home dir")?
        .join(".local/bin/cw");
    if target.exists() {
        std::fs::remove_file(&target).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn get_cw_status_cmd() -> Result<CwInstallStatus, String> {
    let target = dirs::home_dir()
        .ok_or("No home dir")?
        .join(".local/bin/cw");
    Ok(CwInstallStatus {
        installed: target.exists(),
        path: if target.exists() {
            Some(target.display().to_string())
        } else {
            None
        },
        version_match: true,
    })
}
