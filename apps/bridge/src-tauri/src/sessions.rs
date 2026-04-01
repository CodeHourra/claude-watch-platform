//! Multi-session PTY + hook session resolution (Node `sessions` + `resolveHookSession`).

use crate::state::{
    BridgeInner, BridgeState, SessionSlot, SessionSnapshot, PtyBundle,
};
use serde_json::json;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::Mutex;
use uuid::Uuid;

pub(crate) fn folder_name(cwd: &PathBuf) -> String {
    cwd.file_name()
        .and_then(|s| s.to_str())
        .map(String::from)
        .unwrap_or_else(|| cwd.display().to_string())
}

pub fn get_sessions_snapshot(inner: &BridgeInner) -> Vec<SessionSnapshot> {
    inner
        .sessions
        .values()
        .map(|s| SessionSnapshot {
            id: s.id.to_string(),
            agent: s.agent.clone(),
            cwd: s.cwd.display().to_string(),
            folder_name: s.folder_name.clone(),
            state: s.state.clone(),
            created_at: s.created_at,
        })
        .collect()
}

fn find_session_by_cwd(inner: &BridgeInner, cwd: Option<&str>) -> Option<Uuid> {
    let cwd = cwd?;
    for (id, slot) in &inner.sessions {
        if slot.cwd.display().to_string() == cwd && slot.state == "running" {
            return Some(*id);
        }
    }
    None
}

/// Running session with an attached terminal: Bridge-managed PTY or `cw` registration.
fn find_most_recent_active(inner: &BridgeInner) -> Option<Uuid> {
    let mut best: Option<(Uuid, i64)> = None;
    for (id, slot) in &inner.sessions {
        if slot.state == "running" && (slot.pty.is_some() || slot.cw.is_some()) {
            match best {
                None => best = Some((*id, slot.created_at)),
                Some((_, t)) if slot.created_at > t => best = Some((*id, slot.created_at)),
                _ => {}
            }
        }
    }
    best.map(|(id, _)| id)
}

fn find_most_recent_running(inner: &BridgeInner) -> Option<Uuid> {
    let mut best: Option<(Uuid, i64)> = None;
    for (id, slot) in &inner.sessions {
        if slot.state == "running" {
            match best {
                None => best = Some((*id, slot.created_at)),
                Some((_, t)) if slot.created_at > t => best = Some((*id, slot.created_at)),
                _ => {}
            }
        }
    }
    best.map(|(id, _)| id)
}

/// Match Node `resolveHookSession`.
pub fn resolve_hook_session(inner: &mut BridgeInner, body: &serde_json::Value, sse: &crate::sse::SseHub) -> Uuid {
    let cwd = body
        .get("session_cwd")
        .or_else(|| body.get("cwd"))
        .and_then(|v| v.as_str());
    let source = body
        .get("source")
        .and_then(|v| v.as_str())
        .unwrap_or("claude");

    if let Some(id) = find_session_by_cwd(inner, cwd) {
        return id;
    }

    if let Some(id) = find_most_recent_active(inner) {
        return id;
    }

    let agent = match source {
        "codex" => "codex",
        "gemini" => "gemini",
        _ => "claude",
    };
    let resolved_cwd = cwd
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")));
    let folder = folder_name(&resolved_cwd);
    let session_id = Uuid::new_v4();

    inner.sessions.insert(
        session_id,
        SessionSlot {
            id: session_id,
            agent: agent.into(),
            cwd: resolved_cwd.clone(),
            folder_name: folder.clone(),
            state: "running".into(),
            created_at: chrono::Utc::now().timestamp_millis(),
            pty: None,
            cw: None,
            cw_detached_at_ms: None,
        },
    );
    sse.push(
        "session",
        json!({
            "state": "running",
            "agent": agent,
            "cwd": resolved_cwd.display().to_string(),
            "folderName": folder,
        }),
        Some(session_id),
    );

    session_id
}

pub fn spawn_interactive_command(
    agent: &str,
    cwd: &PathBuf,
    args: &[String],
    inner: &BridgeInner,
) -> Option<Command> {
    let bin = if agent == "codex" {
        inner.codex_bin.clone()?
    } else if agent == "gemini" {
        inner.gemini_bin.clone()?
    } else {
        inner.claude_bin.clone()?
    };

    let cols = std::env::var("COLUMNS").ok().and_then(|s| s.parse().ok()).unwrap_or(120);
    let rows = std::env::var("LINES").ok().and_then(|s| s.parse().ok()).unwrap_or(40);

    let script_bin = if cfg!(target_os = "macos") {
        "/usr/bin/script"
    } else {
        "script"
    };
    let mut cmd = Command::new(script_bin);
    cmd.args(["-q", "/dev/null", bin.to_str()?]);
    for a in args {
        cmd.arg(a);
    }
    cmd.current_dir(cwd)
        .env("TERM", "xterm-256color")
        .env("COLUMNS", cols.to_string())
        .env("LINES", rows.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    Some(cmd)
}

fn bind_pty_readers(
    state: Arc<BridgeState>,
    session_id: Uuid,
    mut stdout: tokio::process::ChildStdout,
    mut stderr: tokio::process::ChildStderr,
) {
    let st = state.clone();
    tokio::spawn(async move {
        let mut buf = vec![0u8; 8192];
        loop {
            match stdout.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => {
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    st.sse.push("pty-output", json!({ "text": text }), Some(session_id));
                }
                Err(_) => break,
            }
        }
    });
    let st = state.clone();
    tokio::spawn(async move {
        let mut buf = vec![0u8; 8192];
        loop {
            match stderr.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => {
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    st.sse.push("pty-output", json!({ "text": text }), Some(session_id));
                }
                Err(_) => break,
            }
        }
    });
}

pub async fn spawn_session(state: Arc<BridgeState>, agent: &str, cwd: PathBuf) -> Option<Uuid> {
    let session_id = Uuid::new_v4();
    let folder = folder_name(&cwd);

    let mut cmd = {
        let inner = state.inner.read().await;
        spawn_interactive_command(agent, &cwd, &[], &inner)?
    };

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => {
            state
                .sse
                .push("error", json!({ "error": format!("Cannot spawn {}", agent) }), None);
            return None;
        }
    };

    let stdout = child.stdout.take()?;
    let stderr = child.stderr.take()?;
    let stdin = child.stdin.take()?;

    let bundle = Arc::new(Mutex::new(PtyBundle {
        child,
        stdin: Some(stdin),
    }));

    bind_pty_readers(state.clone(), session_id, stdout, stderr);

    {
        let mut inner = state.inner.write().await;
        inner.sessions.insert(
            session_id,
            SessionSlot {
                id: session_id,
                agent: agent.into(),
                cwd: cwd.clone(),
                folder_name: folder.clone(),
                state: "running".into(),
                created_at: chrono::Utc::now().timestamp_millis(),
                pty: Some(bundle.clone()),
                cw: None,
                cw_detached_at_ms: None,
            },
        );
    }

    let bid = session_id;
    tokio::spawn(session_wait_task(
        state.clone(),
        bundle,
        bid,
        agent.to_string(),
        folder.clone(),
    ));

    state.sse.push(
        "session",
        json!({
            "state": "running",
            "agent": agent,
            "cwd": cwd.display().to_string(),
            "folderName": folder,
        }),
        Some(session_id),
    );

    Some(session_id)
}

async fn session_wait_task(
    state: Arc<BridgeState>,
    bundle: Arc<Mutex<PtyBundle>>,
    session_id: Uuid,
    agent: String,
    folder_name: String,
) {
    let status = {
        let mut g = bundle.lock().await;
        g.child.wait().await
    };
    let (code, signal): (Option<i32>, Option<String>) = match status {
        Ok(s) => (s.code(), None),
        Err(_) => (None, None),
    };

    let mut inner = state.inner.write().await;
    if let Some(slot) = inner.sessions.get_mut(&session_id) {
        slot.state = "ended".into();
        slot.pty = None;
        if let Some(ref cw) = slot.cw {
            let _ = std::fs::remove_file(&cw.socket_path);
        }
        slot.cw = None;
        slot.cw_detached_at_ms = None;
    }
    inner.cw_pty_transcript.remove(&session_id);
    inner.cw_pty_sse_buf.remove(&session_id);
    drop(inner);

    state.sse.push(
        "session",
        json!({
            "state": "ended",
            "exitCode": code,
            "signal": signal,
            "agent": agent,
            "folderName": folder_name,
        }),
        Some(session_id),
    );
}

/// Attach a bridge-owned PTY to an existing session slot when `pty` is missing (e.g. hook-only
/// placeholders). Not used while cw-backed sessions intentionally keep `pty: None` and use the
/// `cw` Unix socket instead.
#[allow(dead_code)]
pub(crate) async fn ensure_session_pty(state: Arc<BridgeState>, id: Uuid) -> bool {
    let need = {
        let inner = state.inner.read().await;
        match inner.sessions.get(&id) {
            None => return false,
            Some(s) => s.pty.is_none(),
        }
    };
    if !need {
        return true;
    }
    let (agent, cwd, args) = {
        let inner = state.inner.read().await;
        let Some(slot) = inner.sessions.get(&id) else {
            return false;
        };
        let args: Vec<String> = if slot.agent == "codex" {
            vec![
                "resume".into(),
                slot.id.to_string(),
                "--no-alt-screen".into(),
            ]
        } else if slot.agent == "gemini" {
            vec![]
        } else {
            vec![]
        };
        (slot.agent.clone(), slot.cwd.clone(), args)
    };

    let mut cmd = {
        let inner = state.inner.read().await;
        let Some(c) = spawn_interactive_command(&agent, &cwd, &args, &inner) else {
            return false;
        };
        c
    };

    let Ok(mut child) = cmd.spawn() else {
        return false;
    };
    let Some(stdout) = child.stdout.take() else {
        return false;
    };
    let Some(stderr) = child.stderr.take() else {
        return false;
    };
    let Some(stdin) = child.stdin.take() else {
        return false;
    };

    let bundle = Arc::new(Mutex::new(PtyBundle {
        child,
        stdin: Some(stdin),
    }));
    bind_pty_readers(state.clone(), id, stdout, stderr);

    {
        let mut inner = state.inner.write().await;
        let Some(slot) = inner.sessions.get_mut(&id) else {
            return false;
        };
        slot.pty = Some(bundle.clone());
    }

    let agent_clone = agent.clone();
    let folder = {
        let inner = state.inner.read().await;
        inner
            .sessions
            .get(&id)
            .map(|s| s.folder_name.clone())
            .unwrap_or_default()
    };
    tokio::spawn(session_wait_task(
        state.clone(),
        bundle,
        id,
        agent_clone,
        folder,
    ));
    true
}

pub async fn kill_session(state: Arc<BridgeState>, session_id: Uuid) -> bool {
    let (folder, agent) = {
        let mut inner = state.inner.write().await;
        let folder_agent = {
            let Some(slot) = inner.sessions.get_mut(&session_id) else {
                return false;
            };
            if let Some(pty) = slot.pty.take() {
                let mut g = pty.lock().await;
                let _ = g.child.kill().await;
            }
            if let Some(ref cw) = slot.cw {
                let _ = std::fs::remove_file(&cw.socket_path);
            }
            slot.cw = None;
            slot.cw_detached_at_ms = None;
            slot.state = "ended".into();
            (slot.folder_name.clone(), slot.agent.clone())
        };
        inner.cw_pty_transcript.remove(&session_id);
        inner.cw_pty_sse_buf.remove(&session_id);
        folder_agent
    };
    state.sse.push(
        "session",
        json!({
            "state": "ended",
            "agent": agent,
            "folderName": folder,
            "killed": true,
        }),
        Some(session_id),
    );
    true
}

pub fn find_most_recent_active_id(inner: &BridgeInner) -> Option<Uuid> {
    find_most_recent_active(inner)
}

pub fn find_most_recent_running_id(inner: &BridgeInner) -> Option<Uuid> {
    find_most_recent_running(inner)
}
