//! cw → Bridge PTY stream: vt100 screen buffer → clean text SSE.

use crate::state::BridgeState;
use axum::extract::ConnectInfo;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::{body::Body, extract::Path, extract::State};
use futures_util::StreamExt;
use serde_json::json;
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::server::HttpState;

const MAX_FRAME: usize = 1 << 20;
const TERM_COLS: u16 = 120;
const TERM_ROWS: u16 = 40;

struct ScreenState {
    parser: vt100::Parser,
    last_snapshot: Vec<String>,
}

impl ScreenState {
    fn new() -> Self {
        Self {
            parser: vt100::Parser::new(TERM_ROWS, TERM_COLS, 0),
            last_snapshot: Vec::new(),
        }
    }

    fn feed(&mut self, data: &[u8]) {
        self.parser.process(data);
    }

    fn snapshot_lines(&self) -> Vec<String> {
        let screen = self.parser.screen();
        let mut lines: Vec<String> = Vec::new();
        for row in 0..screen.size().0 {
            let line = screen.contents_between(row, 0, row, screen.size().1);
            let trimmed = line.trim_end().to_string();
            if !trimmed.is_empty() {
                lines.push(trimmed);
            }
        }
        while lines.last().map_or(false, |l| l.is_empty()) {
            lines.pop();
        }
        lines
    }

    fn take_diff(&mut self) -> Option<Vec<String>> {
        let current = self.snapshot_lines();
        if current == self.last_snapshot {
            return None;
        }
        self.last_snapshot = current.clone();
        Some(current)
    }

    fn full_snapshot(&mut self) -> Vec<String> {
        let current = self.snapshot_lines();
        self.last_snapshot = current.clone();
        current
    }
}

lazy_static::lazy_static! {
    static ref SCREENS: Mutex<HashMap<Uuid, ScreenState>> = Mutex::new(HashMap::new());
}

pub async fn ingest(bridge: &Arc<BridgeState>, session_id: Uuid, chunk: &[u8]) {
    if chunk.is_empty() {
        return;
    }

    {
        let mut screens = SCREENS.lock().await;
        screens
            .entry(session_id)
            .or_insert_with(ScreenState::new)
            .feed(chunk);
    }

    {
        let frag = String::from_utf8_lossy(chunk);
        let mut inner = bridge.inner.write().await;
        inner
            .cw_pty_transcript
            .entry(session_id)
            .or_default()
            .push_str(&frag);
    }
}

/// Periodically render vt100 screen buffer → clean `pty-output` SSE with full screen text.
pub async fn flush_loop(bridge: Arc<BridgeState>) {
    let mut tick = tokio::time::interval(Duration::from_millis(200));
    loop {
        tick.tick().await;

        let diffs: Vec<(Uuid, Vec<String>)> = {
            let mut screens = SCREENS.lock().await;
            let mut out = Vec::new();
            for (sid, state) in screens.iter_mut() {
                if let Some(lines) = state.take_diff() {
                    out.push((*sid, lines));
                }
            }
            out
        };

        for (sid, lines) in diffs {
            if lines.is_empty() {
                continue;
            }
            let text = lines.join("\n");
            bridge
                .sse
                .push("pty-output", json!({ "text": text, "screen": true }), Some(sid));
        }
    }
}

/// Get full screen snapshot for SSE reconnect.
pub async fn get_screen_snapshot(session_id: Uuid) -> Option<String> {
    let mut screens = SCREENS.lock().await;
    screens
        .get_mut(&session_id)
        .map(|s| s.full_snapshot().join("\n"))
}

pub async fn handle_cw_pty_stream(
    Path(session_id): Path<String>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    State(st): State<HttpState>,
    body: Body,
) -> impl IntoResponse {
    if !addr.ip().is_loopback() {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(sid) = Uuid::parse_str(&session_id) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    {
        let inner = st.bridge.inner.read().await;
        match inner.sessions.get(&sid) {
            Some(s) if s.state == "running" && s.cw.is_some() => {}
            _ => return StatusCode::NOT_FOUND.into_response(),
        }
    }

    let mut stream = body.into_data_stream();
    let mut buf: Vec<u8> = Vec::new();
    while let Some(item) = stream.next().await {
        let Ok(chunk) = item else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        buf.extend_from_slice(&chunk);
        loop {
            if buf.len() < 4 {
                break;
            }
            let Ok(len_arr) = buf[..4].try_into() else {
                return StatusCode::BAD_REQUEST.into_response();
            };
            let len = u32::from_be_bytes(len_arr) as usize;
            if len > MAX_FRAME {
                return StatusCode::BAD_REQUEST.into_response();
            }
            if buf.len() < 4 + len {
                break;
            }
            let frame = buf[4..4 + len].to_vec();
            buf.drain(0..4 + len);
            ingest(&st.bridge, sid, &frame).await;
        }
    }
    StatusCode::OK.into_response()
}
