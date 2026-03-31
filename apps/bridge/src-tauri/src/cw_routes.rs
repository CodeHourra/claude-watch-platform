//! HTTP routes for Claude Watch iOS / external session registration (PTY proxy).

use crate::server::HttpState;
use crate::sessions;
use crate::state::{BridgeState, CwSession, SessionSlot};
use axum::extract::{ConnectInfo, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use uuid::Uuid;

pub async fn handle_cw_register(
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    State(st): State<HttpState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    if !addr.ip().is_loopback() {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "Only loopback connections are allowed" })),
        )
            .into_response();
    }

    let session_id = body
        .get("sessionId")
        .and_then(|v| v.as_str())
        .and_then(|s| Uuid::parse_str(s).ok());
    let Some(session_id) = session_id else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "sessionId required" })),
        )
            .into_response();
    };

    let pid = body
        .get("pid")
        .and_then(|v| v.as_u64())
        .map(|u| u as u32)
        .or_else(|| body.get("pid").and_then(|v| v.as_i64()).and_then(|i| u32::try_from(i).ok()));
    let Some(pid) = pid else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "pid required" })),
        )
            .into_response();
    };

    let Some(agent) = body.get("agent").and_then(|v| v.as_str()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "agent required" })),
        )
            .into_response();
    };
    if agent != "claude" && agent != "codex" {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Invalid agent: {}", agent) })),
        )
            .into_response();
    }

    let Some(cwd) = body
        .get("cwd")
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
    else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "cwd required" })),
        )
            .into_response();
    };

    let Some(socket_path) = body
        .get("socketPath")
        .and_then(|v| v.as_str())
        .map(PathBuf::from)
    else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "socketPath required" })),
        )
            .into_response();
    };

    let now = chrono::Utc::now().timestamp_millis();
    let folder = sessions::folder_name(&cwd);

    let cw = CwSession {
        session_id,
        pid,
        agent: agent.to_string(),
        cwd: cwd.clone(),
        socket_path,
        registered_at: now,
        last_heartbeat: now,
    };

    {
        let mut inner = st.bridge.inner.write().await;
        let created_at = inner
            .sessions
            .get(&session_id)
            .map(|s| s.created_at)
            .unwrap_or(now);
        let pty = inner
            .sessions
            .get(&session_id)
            .and_then(|s| s.pty.clone());
        inner.sessions.insert(
            session_id,
            SessionSlot {
                id: session_id,
                agent: agent.to_string(),
                cwd: cwd.clone(),
                folder_name: folder.clone(),
                state: "running".into(),
                created_at,
                pty,
                cw: Some(cw),
            },
        );
    }

    st.bridge.sse.push(
        "session",
        json!({
            "state": "running",
            "agent": agent,
            "cwd": cwd.display().to_string(),
            "folderName": folder,
        }),
        Some(session_id),
    );

    (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
}

pub async fn handle_cw_unregister(
    State(st): State<HttpState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let session_id = body
        .get("sessionId")
        .and_then(|v| v.as_str())
        .and_then(|s| Uuid::parse_str(s).ok());
    let Some(session_id) = session_id else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "sessionId required" })),
        )
            .into_response();
    };

    let (folder, agent) = {
        let mut inner = st.bridge.inner.write().await;
        let Some(slot) = inner.sessions.get_mut(&session_id) else {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": "No session with that ID" })),
            )
                .into_response();
        };
        slot.state = "ended".into();
        slot.cw = None;
        (slot.folder_name.clone(), slot.agent.clone())
    };

    st.bridge.sse.push(
        "session",
        json!({
            "state": "ended",
            "agent": agent,
            "folderName": folder,
        }),
        Some(session_id),
    );

    (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
}

pub async fn handle_cw_heartbeat(
    State(st): State<HttpState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let session_id = body
        .get("sessionId")
        .and_then(|v| v.as_str())
        .and_then(|s| Uuid::parse_str(s).ok());
    let Some(session_id) = session_id else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "sessionId required" })),
        )
            .into_response();
    };

    let mut inner = st.bridge.inner.write().await;
    let Some(slot) = inner.sessions.get_mut(&session_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "No session with that ID" })),
        )
            .into_response();
    };
    let Some(ref mut cw) = slot.cw else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Session has no Claude Watch registration" })),
        )
            .into_response();
    };
    cw.last_heartbeat = chrono::Utc::now().timestamp_millis();
    drop(inner);

    (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
}

/// Check for cw sessions whose heartbeat has timed out (>30s).
/// Mark them as ended and push SSE notification.
pub async fn check_cw_heartbeat_timeouts(bridge: Arc<BridgeState>) {
    let now = chrono::Utc::now().timestamp_millis();
    let timeout_ms: i64 = 30_000;

    let mut timed_out: Vec<(Uuid, String, String)> = vec![];

    {
        let inner = bridge.inner.read().await;
        for (id, slot) in &inner.sessions {
            if slot.state == "running" {
                if let Some(ref cw) = slot.cw {
                    if now - cw.last_heartbeat > timeout_ms {
                        timed_out.push((*id, slot.folder_name.clone(), slot.agent.clone()));
                    }
                }
            }
        }
    }

    if timed_out.is_empty() {
        return;
    }

    let mut inner = bridge.inner.write().await;
    for (id, _, _) in &timed_out {
        if let Some(slot) = inner.sessions.get_mut(id) {
            if let Some(ref cw) = slot.cw {
                let _ = std::fs::remove_file(&cw.socket_path);
            }
            slot.state = "ended".into();
            slot.cw = None;
        }
    }
    drop(inner);

    for (id, folder, agent) in timed_out {
        bridge.sse.push(
            "session",
            json!({
                "state": "ended",
                "agent": agent,
                "folderName": folder,
                "reason": "heartbeat-timeout",
            }),
            Some(id),
        );
    }
}
