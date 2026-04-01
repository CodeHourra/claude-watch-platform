//! Shared bridge state (pairing, sessions pointer, config).

use crate::binaries;
use crate::bridge_config;
use crate::ingest_router::IngestPreference;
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

const PTY_RING_SIZE: usize = 256 * 1024;

pub struct PtyRingBuffer {
    buf: Vec<u8>,
    write_pos: usize,
    total_written: u64,
    wrapped: bool,
}

impl PtyRingBuffer {
    pub fn new() -> Self {
        Self {
            buf: vec![0u8; PTY_RING_SIZE],
            write_pos: 0,
            total_written: 0,
            wrapped: false,
        }
    }

    pub fn write(&mut self, data: &[u8]) {
        for &byte in data {
            self.buf[self.write_pos] = byte;
            self.write_pos = (self.write_pos + 1) % PTY_RING_SIZE;
        }
        if self.total_written + data.len() as u64 >= PTY_RING_SIZE as u64 && !self.wrapped {
            self.wrapped = true;
        }
        self.total_written += data.len() as u64;
    }

    pub fn total_written(&self) -> u64 {
        self.total_written
    }

    /// Returns (chronologically ordered buffer contents, current total_written).
    pub fn snapshot(&self) -> (Vec<u8>, u64) {
        if !self.wrapped {
            (self.buf[..self.write_pos].to_vec(), self.total_written)
        } else {
            let mut out = Vec::with_capacity(PTY_RING_SIZE);
            out.extend_from_slice(&self.buf[self.write_pos..]);
            out.extend_from_slice(&self.buf[..self.write_pos]);
            (out, self.total_written)
        }
    }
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
    /// Global narrative source preference when PTY/cw and HTTP hooks are both capable.
    pub ingest_preference: IngestPreference,
    pub claude_bin: Option<PathBuf>,
    pub codex_bin: Option<PathBuf>,
    pub gemini_bin: Option<PathBuf>,

    pub sessions: HashMap<Uuid, SessionSlot>,

    /// permission_id -> oneshot sender for hook response
    pub pending_permission_tx: HashMap<String, tokio::sync::oneshot::Sender<serde_json::Value>>,
    pub pending_permission_bodies: HashMap<String, serde_json::Value>,

    /// Raw PTY ring buffers per session (256KB each).
    pub pty_buffers: HashMap<Uuid, PtyRingBuffer>,
}

pub struct BridgeState {
    pub inner: RwLock<BridgeInner>,
    pub sse: Arc<SseHub>,
    pub mdns: std::sync::Mutex<Option<crate::discovery::MdnsHandle>>,
}

impl BridgeState {
    pub fn new() -> Arc<Self> {
        let now = chrono::Utc::now().timestamp_millis() as u64;
        let ingest_preference = bridge_config::load_ingest_preference();
        let mut inner = BridgeInner {
            bridge_id: Uuid::new_v4(),
            session_token: None,
            pairing_code: None,
            pairing_expires_at_ms: 0,
            rate_limit_attempts: 0,
            rate_limit_window_start_ms: now,
            bridge_state: "idle".into(),
            bound_port: PORT_RANGE_START,
            ingest_preference,
            claude_bin: binaries::find_claude(),
            codex_bin: binaries::find_codex(),
            gemini_bin: binaries::find_gemini(),
            sessions: HashMap::new(),
            pending_permission_tx: HashMap::new(),
            pending_permission_bodies: HashMap::new(),
            pty_buffers: HashMap::new(),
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
