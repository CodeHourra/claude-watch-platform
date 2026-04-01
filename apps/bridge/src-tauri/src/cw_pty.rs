//! cw → Bridge PTY stream: raw ring buffer + base64 SSE.

use crate::ingest_gate;
use crate::ingest_router::IngestSource;
use crate::pairing;
use crate::server::HttpState;
use crate::state::BridgeState;
use axum::extract::ConnectInfo;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::{body::Body, extract::Path, extract::State};
use base64::Engine;
use futures_util::StreamExt;
use serde_json::json;
use std::net::SocketAddr;
use std::sync::Arc;
use uuid::Uuid;

const MAX_FRAME: usize = 1 << 20;

pub async fn ingest(bridge: &Arc<BridgeState>, session_id: Uuid, chunk: &[u8]) {
    if chunk.is_empty() {
        return;
    }
    let start_offset = {
        let mut inner = bridge.inner.write().await;
        let ring = inner
            .pty_buffers
            .entry(session_id)
            .or_insert_with(crate::state::PtyRingBuffer::new);
        let before = ring.total_written();
        ring.write(chunk);
        before
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(chunk);
    if ingest_gate::allow_narrative_sse(bridge, session_id, IngestSource::PtyOrCw).await {
        bridge.sse.push(
            "pty-raw",
            json!({ "b": b64, "off": start_offset }),
            Some(session_id),
        );
    }
}

pub async fn get_buffer(
    bridge: &Arc<BridgeState>,
    session_id: Uuid,
) -> Option<(Vec<u8>, u64)> {
    let inner = bridge.inner.read().await;
    inner.pty_buffers.get(&session_id).map(|r| r.snapshot())
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
}

pub async fn handle_get_pty_buffer(
    Path(session_id): Path<String>,
    State(st): State<HttpState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    {
        let inner = st.bridge.inner.read().await;
        if !pairing::require_auth(&inner, bearer(&headers)) {
            return (
                StatusCode::UNAUTHORIZED,
                axum::Json(json!({ "error": "Unauthorized" })),
            )
                .into_response();
        }
    }
    let Ok(sid) = Uuid::parse_str(&session_id) else {
        return (
            StatusCode::BAD_REQUEST,
            axum::Json(json!({ "error": "Invalid session ID" })),
        )
            .into_response();
    };
    match get_buffer(&st.bridge, sid).await {
        Some((data, offset)) => {
            let b64 = base64::engine::general_purpose::STANDARD.encode(&data);
            (StatusCode::OK, axum::Json(json!({ "data": b64, "offset": offset }))).into_response()
        }
        None => (
            StatusCode::NOT_FOUND,
            axum::Json(json!({ "error": "No PTY buffer for session" })),
        )
            .into_response(),
    }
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
