//! Shared bridge state (pairing, sessions pointer, config).

use crate::binaries;
use crate::sse::SseHub;
use rand::Rng;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::process::Child;
use tokio::process::ChildStdin;
use tokio::sync::{Mutex, RwLock};
use uuid::Uuid;

pub const PAIRING_CODE_TTL_MS: u64 = 5 * 60 * 1000;
pub const RATE_LIMIT_WINDOW_MS: u64 = 5 * 60 * 1000;
pub const RATE_LIMIT_MAX_ATTEMPTS: u32 = 5;
pub const PERMISSION_TIMEOUT_MS: u64 = 600_000;
pub const PORT_RANGE_START: u16 = 7860;
pub const PORT_RANGE_END: u16 = 7869;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    pub id: String,
    pub agent: String,
    pub cwd: String,
    pub folder_name: String,
    pub state: String,
    pub created_at: i64,
}

pub struct PtyBundle {
    pub child: Child,
    pub stdin: Option<ChildStdin>,
}

#[allow(dead_code)]
pub struct CwSession {
    pub session_id: Uuid,
    pub pid: u32,
    pub agent: String,
    pub cwd: PathBuf,
    pub socket_path: PathBuf,
    pub registered_at: i64,
    pub last_heartbeat: i64,
}

pub struct SessionSlot {
    pub id: Uuid,
    pub agent: String,
    pub cwd: PathBuf,
    pub folder_name: String,
    pub state: String,
    pub created_at: i64,
    pub pty: Option<Arc<Mutex<PtyBundle>>>,
    pub cw: Option<CwSession>,
    /// Set when `cw` unregisters but the slot stays `running` for hook attachment; cleared on re-register.
    pub cw_detached_at_ms: Option<i64>,
}

pub struct BridgeInner {
    pub bridge_id: Uuid,
    pub session_token: Option<String>,
    pub pairing_code: Option<String>,
    pub pairing_expires_at_ms: u64,
    pub rate_limit_attempts: u32,
    pub rate_limit_window_start_ms: u64,
    /// "idle" | "connected"
    pub bridge_state: String,
    pub bound_port: u16,
    pub claude_bin: Option<PathBuf>,
    pub codex_bin: Option<PathBuf>,
    pub gemini_bin: Option<PathBuf>,

    pub sessions: HashMap<Uuid, SessionSlot>,

    /// permission_id -> oneshot sender for hook response
    pub pending_permission_tx: HashMap<String, tokio::sync::oneshot::Sender<serde_json::Value>>,
    pub pending_permission_bodies: HashMap<String, serde_json::Value>,

    /// Full PTY transcript for cw sessions (SSE `pty-sync` on reconnect).
    pub cw_pty_transcript: HashMap<Uuid, String>,
    /// Pending bytes merged before `pty-output` SSE push.
    pub cw_pty_sse_buf: HashMap<Uuid, String>,
}

pub struct BridgeState {
    pub inner: RwLock<BridgeInner>,
    pub sse: Arc<SseHub>,
    pub mdns: std::sync::Mutex<Option<crate::discovery::MdnsHandle>>,
}

impl BridgeState {
    pub fn new() -> Arc<Self> {
        let now = chrono::Utc::now().timestamp_millis() as u64;
        let mut inner = BridgeInner {
            bridge_id: Uuid::new_v4(),
            session_token: None,
            pairing_code: None,
            pairing_expires_at_ms: 0,
            rate_limit_attempts: 0,
            rate_limit_window_start_ms: now,
            bridge_state: "idle".into(),
            bound_port: PORT_RANGE_START,
            claude_bin: binaries::find_claude(),
            codex_bin: binaries::find_codex(),
            gemini_bin: binaries::find_gemini(),
            sessions: HashMap::new(),
            pending_permission_tx: HashMap::new(),
            pending_permission_bodies: HashMap::new(),
            cw_pty_transcript: HashMap::new(),
            cw_pty_sse_buf: HashMap::new(),
        };
        let code = format!("{:06}", rand::thread_rng().gen_range(0..1_000_000));
        inner.pairing_code = Some(code);
        inner.pairing_expires_at_ms = now + PAIRING_CODE_TTL_MS;
        Arc::new(Self {
            inner: RwLock::new(inner),
            sse: Arc::new(SseHub::default()),
            mdns: std::sync::Mutex::new(None),
        })
    }

}
