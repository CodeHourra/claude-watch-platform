//! axum HTTP server (Node `server.js` protocol).

use crate::codex_monitor;
use crate::cw_routes;
use crate::cw_socket;
use crate::pairing::{self, PairingError};
use crate::sessions::{
    self, find_most_recent_active_id, find_most_recent_running_id, get_sessions_snapshot,
    spawn_session,
};
use crate::state::{
    BridgeInner, BridgeState, PERMISSION_TIMEOUT_MS, PORT_RANGE_START, PORT_RANGE_END,
};
use axum::body::Body;
use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Json;
use bytes::Bytes;
use serde_json::{json, Value};
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::oneshot;
use tokio_stream::wrappers::UnboundedReceiverStream;
use uuid::Uuid;

#[derive(Clone)]
pub struct HttpState {
    pub bridge: Arc<BridgeState>,
}

pub async fn bind_first_available(
    bridge: Arc<BridgeState>,
) -> Result<(tokio::net::TcpListener, u16), std::io::Error> {
    for port in PORT_RANGE_START..=PORT_RANGE_END {
        let addr = SocketAddr::from(([0, 0, 0, 0], port));
        match tokio::net::TcpListener::bind(addr).await {
            Ok(listener) => {
                bridge.inner.write().await.bound_port = port;
                return Ok((listener, port));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AddrNotAvailable,
        "no free port in range 7860-7869",
    ))
}

pub async fn serve(bridge: Arc<BridgeState>, listener: tokio::net::TcpListener) -> Result<(), std::io::Error> {
    let app = router(bridge);
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
}

async fn handle_pair(
    State(st): State<HttpState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let code = body.get("code").and_then(|c| c.as_str()).unwrap_or("");
    match pairing::complete_pairing(&st.bridge, code).await {
        Ok(token) => {
            let inner = st.bridge.inner.read().await;
            let body = json!({
                "token": token,
                "bridgeId": inner.bridge_id.to_string(),
                "sessionId": inner.bridge_id.to_string(),
                "availableAgents": available_agents(&inner),
                "sessions": get_sessions_snapshot(&inner),
            });
            (StatusCode::OK, Json(body)).into_response()
        }
        Err(PairingError::RateLimited) => (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({ "error": "Too many pairing attempts. Try again later." })),
        )
            .into_response(),
        Err(PairingError::BadRequest) => {
            (StatusCode::BAD_REQUEST, Json(json!({ "error": "Missing 'code' field" }))).into_response()
        }
        Err(PairingError::Expired) => {
            let _ = pairing::ensure_pairing_code(&st.bridge).await;
            (
                StatusCode::UNAUTHORIZED,
                Json(json!({ "error": "Pairing code expired. A new code has been generated." })),
            )
                .into_response()
        }
        Err(PairingError::InvalidCode) => {
            (StatusCode::UNAUTHORIZED, Json(json!({ "error": "Invalid pairing code" }))).into_response()
        }
    }
}

fn available_agents(inner: &BridgeInner) -> Vec<String> {
    let mut v = vec![];
    if inner.claude_bin.is_some() {
        v.push("claude".into());
    }
    if inner.codex_bin.is_some() {
        v.push("codex".into());
    }
    v
}

async fn handle_status(State(st): State<HttpState>) -> impl IntoResponse {
    let inner = st.bridge.inner.read().await;
    let most_recent = find_most_recent_running_id(&inner);
    let active_agent = most_recent
        .and_then(|id| inner.sessions.get(&id))
        .map(|s| s.agent.clone());
    let body = json!({
        "bridgeId": inner.bridge_id.to_string(),
        "sessionId": inner.bridge_id.to_string(),
        "state": inner.bridge_state,
        "availableAgents": available_agents(&inner),
        "sessions": get_sessions_snapshot(&inner),
        "sseClients": st.bridge.sse.client_count(),
        "pendingPermissions": inner.pending_permission_tx.len() + inner.codex_synthetic_permissions.len(),
        "eventBufferSize": st.bridge.sse.buffer_len(),
        "hasPty": find_most_recent_active_id(&inner).is_some(),
        "activeAgent": active_agent,
    });
    Json(body)
}

fn bearer(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
}

async fn handle_events(State(st): State<HttpState>, headers: HeaderMap) -> Response {
    let last_id = headers
        .get("Last-Event-ID")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok());

    {
        let inner = st.bridge.inner.read().await;
        if !pairing::require_auth(&inner, bearer(&headers)) {
            return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "Unauthorized" }))).into_response();
        }
    }

    let (tx, rx, snapshot_id) = st.bridge.sse.register_begin(last_id);
    {
        let inner = st.bridge.inner.read().await;
        for (sid, slot) in &inner.sessions {
            if slot.state == "running" {
                st.bridge.sse.send_direct_to(
                    &tx,
                    "session",
                    json!({
                        "state": "running",
                        "agent": &slot.agent,
                        "cwd": slot.cwd.display().to_string(),
                        "folderName": &slot.folder_name,
                    }),
                    Some(*sid),
                );
            }
        }
        for (perm_id, synth) in &inner.codex_synthetic_permissions {
            let mut pl = synth.payload.clone();
            pl["permissionId"] = json!(perm_id);
            pl["sessionId"] = json!(synth.session_id.to_string());
            st.bridge
                .sse
                .send_direct_to(&tx, "permission-request", pl, Some(synth.session_id));
        }
    }
    st.bridge.sse.register_complete(tx, snapshot_id);

    let (body_tx, body_rx) = tokio::sync::mpsc::unbounded_channel::<Result<Bytes, Infallible>>();
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(10));
        let mut rx = rx;
        loop {
            tokio::select! {
                msg = rx.recv() => {
                    match msg {
                        Some(m) => {
                            if body_tx.send(Ok(Bytes::from(m))).is_err() {
                                break;
                            }
                        }
                        None => break,
                    }
                }
                _ = interval.tick() => {
                    if body_tx.send(Ok(Bytes::from_static(b"event: heartbeat\ndata: {}\n\n"))).is_err() {
                        break;
                    }
                }
            }
        }
    });

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/event-stream")
        .header(header::CACHE_CONTROL, "no-cache")
        .header(header::CONNECTION, "keep-alive")
        .header("X-Accel-Buffering", "no")
        .body(Body::from_stream(UnboundedReceiverStream::new(body_rx)))
        .unwrap()
}

async fn handle_command(
    State(st): State<HttpState>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let mut inner = st.bridge.inner.write().await;
    if !pairing::require_auth(&inner, bearer(&headers)) {
        return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "Unauthorized" }))).into_response();
    }

    // spawn
    if let Some(Value::String(agent)) = body.get("spawn") {
        let cwd = body
            .get("cwd")
            .and_then(|v| v.as_str())
            .map(std::path::PathBuf::from)
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| std::path::PathBuf::from("."));
        if agent != "claude" && agent != "codex" {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": format!("Invalid agent: {}", agent) })),
            )
                .into_response();
        }
        drop(inner);
        let Some(new_id) = spawn_session(st.bridge.clone(), agent, cwd).await else {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Failed to spawn {}", agent) })),
            )
                .into_response();
        };
        return (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "sessionId": new_id.to_string(),
                "agent": agent,
            })),
        )
            .into_response();
    }

    // kill
    if body.get("kill").is_some() {
        let sid = body
            .get("sessionId")
            .and_then(|v| v.as_str())
            .and_then(|s| Uuid::parse_str(s).ok());
        let Some(session_id) = sid else {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": "sessionId required" }))).into_response();
        };
        drop(inner);
        let killed = sessions::kill_session(st.bridge.clone(), session_id).await;
        if !killed {
            return (StatusCode::NOT_FOUND, Json(json!({ "error": "No session with that ID" }))).into_response();
        }
        return (StatusCode::OK, Json(json!({ "ok": true }))).into_response();
    }

    // permission response
    let permission_id = body
        .get("permissionId")
        .and_then(|v| v.as_str())
        .map(String::from);
    let has_decision = body.get("decision").is_some();
    let selected = body.get("selectedOption").cloned();
    let opt_idx = body
        .get("optionIndex")
        .and_then(|v| v.as_i64())
        .map(|i| i as i32);

    if let Some(ref pid) = permission_id {
        if has_decision || selected.is_some() || opt_idx.is_some() {
            if let Some(decision) = body.get("decision").cloned() {
                let allow_all = body.get("allowAll").and_then(|v| v.as_bool()).unwrap_or(false);
                let mut decision = decision;
                if allow_all {
                    if let Some(perms) = inner.pending_permission_bodies.remove(pid) {
                        decision["updatedPermissions"] = perms;
                    }
                } else {
                    inner.pending_permission_bodies.remove(pid);
                }
                if let Some(s) = selected {
                    decision["selectedOption"] = s;
                }
                if let Some(i) = opt_idx {
                    decision["optionIndex"] = json!(i);
                }
                if let Some(tx) = inner.pending_permission_tx.remove(pid) {
                    drop(inner);
                    let _ = tx.send(decision);
                    return (StatusCode::OK, Json(json!({ "ok": true }))).into_response();
                }
            }
            drop(inner);
            let ok = codex_monitor::resolve_codex_synthetic_permission(
                st.bridge.clone(),
                pid,
                body.get("selectedOption").and_then(|v| v.as_str()),
                opt_idx,
            )
            .await;
            if ok {
                return (StatusCode::OK, Json(json!({ "ok": true }))).into_response();
            }
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": "No pending permission with that ID" })),
            )
                .into_response();
        }
    }

    // PTY command
    if let Some(cmd) = body.get("command") {
        let cmd_str = cmd.as_str().unwrap_or("").to_string();
        let session_id = body
            .get("sessionId")
            .and_then(|v| v.as_str())
            .and_then(|s| Uuid::parse_str(s).ok());

        if let Some(sid) = session_id {
            if let Some(slot) = inner.sessions.get(&sid) {
                let no_pty = slot.pty.is_none();
                let agent = slot.agent.clone();
                let cwd = slot.cwd.clone();
                let _folder = slot.folder_name.clone();
                if no_pty {
                    if let Some(ref cw_info) = slot.cw {
                        let socket_path = cw_info.socket_path.clone();
                        drop(inner);
                        let pty_input = if cmd_str.ends_with('\n') {
                            cmd_str.clone()
                        } else {
                            format!("{}\n", cmd_str)
                        };
                        match cw_socket::write_to_cw(&socket_path, &pty_input).await {
                            Ok(_) => {
                                return (
                                    StatusCode::OK,
                                    Json(json!({
                                        "ok": true,
                                        "sessionId": sid.to_string(),
                                        "agent": agent,
                                        "via": "cw",
                                    })),
                                )
                                    .into_response();
                            }
                            Err(e) => {
                                let mut inner = st.bridge.inner.write().await;
                                if let Some(slot) = inner.sessions.get_mut(&sid) {
                                    slot.state = "ended".into();
                                    if let Some(ref cw) = slot.cw {
                                        let _ = std::fs::remove_file(&cw.socket_path);
                                    }
                                    slot.cw = None;
                                }
                                drop(inner);
                                st.bridge.sse.push(
                                    "session",
                                    json!({
                                        "state": "ended",
                                        "reason": "cw-socket-failed",
                                    }),
                                    Some(sid),
                                );
                                return (
                                    StatusCode::INTERNAL_SERVER_ERROR,
                                    Json(json!({ "error": format!("cw socket: {}", e) })),
                                )
                                    .into_response();
                            }
                        }
                    }
                    let prompt = cmd_str.trim_end_matches('\n').trim();
                    if prompt.is_empty() {
                        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Empty command" }))).into_response();
                    }
                    let bin = if agent == "codex" {
                        inner.codex_bin.clone()
                    } else {
                        inner.claude_bin.clone()
                    };
                    let Some(bin) = bin else {
                        return (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({ "error": format!("No binary found for {}", agent) })),
                        )
                            .into_response();
                    };
                    drop(inner);
                    let args: Vec<String> = if agent == "codex" {
                        vec!["exec".into(), prompt.into()]
                    } else {
                        vec!["-p".into(), prompt.into(), "--continue".into()]
                    };
                    let bridge = st.bridge.clone();
                    tokio::spawn(async move {
                        let Ok(mut child) = Command::new(bin)
                            .args(&args)
                            .current_dir(&cwd)
                            .stdin(std::process::Stdio::null())
                            .stdout(std::process::Stdio::piped())
                            .stderr(std::process::Stdio::piped())
                            .spawn()
                        else {
                            return;
                        };
                        let stdout = child.stdout.take();
                        let stderr = child.stderr.take();
                        let sid2 = sid;
                        let b = bridge.clone();
                        tokio::spawn(async move {
                            use tokio::io::AsyncReadExt;
                            if let Some(mut o) = stdout {
                                let mut buf = vec![0u8; 4096];
                                loop {
                                    match o.read(&mut buf).await {
                                        Ok(0) => break,
                                        Ok(n) => {
                                            let t = String::from_utf8_lossy(&buf[..n]).trim().to_string();
                                            if !t.is_empty() {
                                                b.sse.push("pty-output", json!({ "text": t }), Some(sid2));
                                            }
                                        }
                                        Err(_) => break,
                                    }
                                }
                            }
                        });
                        let b = bridge.clone();
                        tokio::spawn(async move {
                            use tokio::io::AsyncReadExt;
                            if let Some(mut e) = stderr {
                                let mut buf = vec![0u8; 4096];
                                loop {
                                    match e.read(&mut buf).await {
                                        Ok(0) => break,
                                        Ok(n) => {
                                            let t = String::from_utf8_lossy(&buf[..n]).trim().to_string();
                                            if !t.is_empty() && !t.contains("tcgetattr") {
                                                b.sse.push("pty-output", json!({ "text": t }), Some(sid2));
                                            }
                                        }
                                        Err(_) => break,
                                    }
                                }
                            }
                        });
                    });
                    return (
                        StatusCode::OK,
                        Json(json!({
                            "ok": true,
                            "sessionId": sid.to_string(),
                            "agent": agent,
                            "prompt": true,
                        })),
                    )
                        .into_response();
                }
            } else {
                return (StatusCode::NOT_FOUND, Json(json!({ "error": "No session with that ID" }))).into_response();
            }
        }

        let target = if let Some(sid) = session_id {
            inner.sessions.get(&sid).map(|s| (sid, s))
        } else {
            find_most_recent_active_id(&inner)
                .and_then(|id| inner.sessions.get(&id).map(|s| (id, s)))
                .or_else(|| {
                    find_most_recent_running_id(&inner)
                        .and_then(|id| inner.sessions.get(&id).map(|s| (id, s)))
                })
        };

        if target.is_none() {
            let agent = body
                .get("agent")
                .and_then(|v| v.as_str())
                .unwrap_or("claude");
            let cwd = body
                .get("cwd")
                .and_then(|v| v.as_str())
                .map(std::path::PathBuf::from)
                .or_else(dirs::home_dir)
                .unwrap_or_else(|| std::path::PathBuf::from("."));
            drop(inner);
            let Some(new_id) = spawn_session(st.bridge.clone(), agent, cwd).await else {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": format!("Failed to spawn {}", agent) })),
                )
                    .into_response();
            };
            let mut cmd_bytes = cmd_str.clone();
            if !cmd_bytes.ends_with('\n') {
                cmd_bytes.push('\n');
            }
            let bridge = st.bridge.clone();
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(500)).await;
                let inner = bridge.inner.read().await;
                if let Some(slot) = inner.sessions.get(&new_id) {
                    if let Some(pty) = &slot.pty {
                        let mut g = pty.lock().await;
                        if let Some(stdin) = g.stdin.as_mut() {
                            let _ = stdin.write_all(cmd_bytes.as_bytes()).await;
                        }
                    }
                }
            });
            return (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "sessionId": new_id.to_string(),
                    "agent": agent,
                    "spawned": true,
                })),
            )
                .into_response();
        }

        let Some((tid, _)) = target else {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Session resolution failed" })),
            )
                .into_response();
        };
        let pty = inner.sessions.get(&tid).and_then(|s| s.pty.clone());
        drop(inner);
        let Some(pty) = pty else {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "No PTY for session" })),
            )
                .into_response();
        };
        let pty_input = if cmd_str.ends_with('\n') {
            cmd_str.clone()
        } else {
            format!("{}\n", cmd_str)
        };
        let mut g = pty.lock().await;
        if let Some(stdin) = g.stdin.as_mut() {
            if stdin.write_all(pty_input.as_bytes()).await.is_err() {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": "write failed" })),
                )
                    .into_response();
            }
        }
        let agent = {
            let inner = st.bridge.inner.read().await;
            inner.sessions.get(&tid).map(|s| s.agent.clone()).unwrap_or_default()
        };
        return (
            StatusCode::OK,
            Json(json!({
                "ok": true,
                "sessionId": tid.to_string(),
                "agent": agent,
            })),
        )
            .into_response();
    }

    (
        StatusCode::BAD_REQUEST,
        Json(json!({ "error": "Missing 'command', 'spawn', 'kill', or 'permissionId'+'decision'" })),
    )
        .into_response()
}

async fn handle_hook_tool_output(
    State(st): State<HttpState>,
    Json(mut body): Json<Value>,
) -> impl IntoResponse {
    let mut inner = st.bridge.inner.write().await;
    let sid = sessions::resolve_hook_session(&mut inner, &body, &st.bridge.sse);
    drop(inner);
    let source = body
        .get("source")
        .and_then(|v| v.as_str())
        .unwrap_or("claude");
    body["source"] = json!(source);
    st.bridge
        .sse
        .push("tool-output", body.clone(), Some(sid));
    Json(json!({ "ok": true }))
}

async fn handle_hook_permission(
    State(st): State<HttpState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let permission_id = Uuid::new_v4().to_string();
    let mut inner = st.bridge.inner.write().await;
    let sid = sessions::resolve_hook_session(&mut inner, &body, &st.bridge.sse);
    if let Some(sug) = body.get("permission_suggestions").cloned() {
        inner
            .pending_permission_bodies
            .insert(permission_id.clone(), sug);
    }
    let (tx, rx) = oneshot::channel();
    inner
        .pending_permission_tx
        .insert(permission_id.clone(), tx);
    drop(inner);

    let event_body = {
        let mut m = serde_json::Map::new();
        m.insert("permissionId".into(), json!(&permission_id));
        if let Value::Object(map) = body.clone() {
            for (k, v) in map {
                m.insert(k, v);
            }
        }
        Value::Object(m)
    };
    st.bridge
        .sse
        .push("permission-request", event_body, Some(sid));

    let decision = tokio::time::timeout(
        Duration::from_millis(PERMISSION_TIMEOUT_MS),
        rx,
    )
    .await
    .ok()
    .and_then(|r| r.ok())
    .unwrap_or_else(|| {
        json!({ "behavior": "deny", "reason": "Timed out waiting for watch response" })
    });

    let mut inner = st.bridge.inner.write().await;
    inner.pending_permission_tx.remove(&permission_id);
    inner.pending_permission_bodies.remove(&permission_id);
    drop(inner);

    let behavior = decision
        .get("behavior")
        .and_then(|v| v.as_str())
        .unwrap_or("deny");
    let mut hook_out = json!({
        "hookEventName": "PermissionRequest",
        "decision": { "behavior": behavior }
    });
    if let Some(up) = decision.get("updatedPermissions") {
        hook_out["decision"]["updatedPermissions"] = up.clone();
    }
    if behavior == "deny" {
        if let Some(msg) = decision.get("message") {
            hook_out["decision"]["message"] = msg.clone();
        }
    }
    let tool_name = body.get("tool_name").and_then(|v| v.as_str());
    if tool_name == Some("AskUserQuestion") {
        if let Some(sel) = decision.get("selectedOption") {
            let questions = body
                .pointer("/tool_input/questions")
                .and_then(|q| q.as_array())
                .cloned()
                .unwrap_or_default();
            if let Some(q0) = questions.first() {
                if let Some(qtext) = q0.get("question").and_then(|v| v.as_str()) {
                    hook_out["decision"]["updatedInput"] = json!({
                        "questions": questions,
                        "answers": { qtext: sel }
                    });
                }
            }
        }
    }

    Json(json!({ "hookSpecificOutput": hook_out }))
}

async fn handle_hook_stop(
    State(st): State<HttpState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let mut inner = st.bridge.inner.write().await;
    let sid = sessions::resolve_hook_session(&mut inner, &body, &st.bridge.sse);
    drop(inner);
    st.bridge.sse.push("stop", body, Some(sid));
    Json(json!({ "ok": true }))
}

async fn handle_hook_task_complete(
    State(st): State<HttpState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let mut inner = st.bridge.inner.write().await;
    let sid = sessions::resolve_hook_session(&mut inner, &body, &st.bridge.sse);
    drop(inner);
    st.bridge.sse.push("task-complete", body, Some(sid));
    Json(json!({ "ok": true }))
}

async fn handle_hook_error(
    State(st): State<HttpState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let mut inner = st.bridge.inner.write().await;
    let sid = sessions::resolve_hook_session(&mut inner, &body, &st.bridge.sse);
    drop(inner);
    st.bridge.sse.push("error", body, Some(sid));
    Json(json!({ "ok": true }))
}

async fn handle_events_poll(
    State(st): State<HttpState>,
    headers: HeaderMap,
) -> impl IntoResponse {
    {
        let inner = st.bridge.inner.read().await;
        if !pairing::require_auth(&inner, bearer(&headers)) {
            return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "Unauthorized" }))).into_response();
        }
    }

    let since = headers
        .get("Last-Event-ID")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok());

    let entries = st.bridge.sse.events_since(since);
    let events: Vec<Value> = entries
        .into_iter()
        .map(|e| json!({ "id": e.id, "event": e.event, "data": e.data }))
        .collect();

    Json(json!({ "events": events })).into_response()
}

pub fn router(bridge: Arc<BridgeState>) -> axum::Router {
    let st = HttpState { bridge };
    axum::Router::new()
        .route("/pair", post(handle_pair))
        .route("/command", post(handle_command))
        .route("/events", get(handle_events))
        .route("/events/poll", get(handle_events_poll))
        .route("/status", get(handle_status))
        .route("/hooks/tool-output", post(handle_hook_tool_output))
        .route("/hooks/permission", post(handle_hook_permission))
        .route("/hooks/stop", post(handle_hook_stop))
        .route("/hooks/task-complete", post(handle_hook_task_complete))
        .route("/hooks/error", post(handle_hook_error))
        .route("/cw/register", post(cw_routes::handle_cw_register))
        .route("/cw/unregister", post(cw_routes::handle_cw_unregister))
        .route("/cw/heartbeat", post(cw_routes::handle_cw_heartbeat))
        .layer(
            tower_http::cors::CorsLayer::new()
                .allow_origin(tower_http::cors::Any)
                .allow_methods(tower_http::cors::Any)
                .allow_headers(tower_http::cors::Any),
        )
        .with_state(st)
}

