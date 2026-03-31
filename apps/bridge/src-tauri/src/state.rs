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

pub const CODEX_SESSION_SCAN_INTERVAL_MS: u64 = 1_500;
pub const CODEX_SESSION_BOOTSTRAP_LOOKBACK_MS: u64 = 30 * 60 * 1000;
pub const CODEX_SESSION_SCAN_LIMIT: usize = 25;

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
}

#[derive(Default, Clone)]
pub struct CodexFileState {
    pub offset: u64,
    pub remainder: String,
    pub session_id: Option<String>,
    pub cwd: Option<String>,
    pub created_at: Option<i64>,
    pub initialized: bool,
}

#[derive(Default, Clone)]
pub struct ClaudeFileState {
    pub offset: u64,
    pub remainder: String,
    pub session_id: Option<String>,
    pub cwd: Option<String>,
    pub created_at: Option<i64>,
    pub initialized: bool,
}

#[derive(Default, Clone)]
pub struct CodexLogState {
    pub offset: u64,
    pub remainder: String,
    pub initialized: bool,
}

#[derive(Clone)]
pub struct SyntheticPerm {
    pub session_id: Uuid,
    pub option_count: usize,
    pub payload: serde_json::Value,
}

pub struct ExecApprovalCandidate {
    pub command: String,
    pub justification: String,
    pub workdir: String,
    pub prefix_rule: Vec<String>,
    #[allow(dead_code)]
    pub created_at: i64,
}

pub struct PendingToolCall {
    #[allow(dead_code)]
    pub session_id: Uuid,
    pub name: String,
    pub args: serde_json::Value,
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

    pub sessions: HashMap<Uuid, SessionSlot>,

    /// permission_id -> oneshot sender for hook response
    pub pending_permission_tx: HashMap<String, tokio::sync::oneshot::Sender<serde_json::Value>>,
    pub pending_permission_bodies: HashMap<String, serde_json::Value>,

    pub codex_session_files: HashMap<PathBuf, CodexFileState>,
    pub claude_session_files: HashMap<PathBuf, ClaudeFileState>,
    pub codex_pending_tool_calls: HashMap<String, PendingToolCall>,
    pub codex_exec_approval_candidates: HashMap<String, ExecApprovalCandidate>,
    pub codex_synthetic_permissions: HashMap<String, SyntheticPerm>,
    pub codex_synthetic_by_session: HashMap<String, String>,
    pub codex_log_state: CodexLogState,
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
            sessions: HashMap::new(),
            pending_permission_tx: HashMap::new(),
            pending_permission_bodies: HashMap::new(),
            codex_session_files: HashMap::new(),
            claude_session_files: HashMap::new(),
            codex_pending_tool_calls: HashMap::new(),
            codex_exec_approval_candidates: HashMap::new(),
            codex_synthetic_permissions: HashMap::new(),
            codex_synthetic_by_session: HashMap::new(),
            codex_log_state: CodexLogState::default(),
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
