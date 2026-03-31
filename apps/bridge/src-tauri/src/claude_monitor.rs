//! Claude JSONL session watcher — incremental file reading + structured SSE events.
//! Mirrors the `codex_monitor.rs` pattern for Claude CLI sessions.

use crate::state::{BridgeInner, BridgeState, ClaudeFileState, SessionSlot, CODEX_SESSION_SCAN_LIMIT};
use crate::sse::SseHub;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{metadata, read_dir, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;
use uuid::Uuid;

const BOOTSTRAP_LOOKBACK_MS: u128 = 30 * 60 * 1000;

pub fn claude_session_root() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".claude/projects")
}

#[derive(Debug, Clone)]
struct JsonlEntry {
    file_path: PathBuf,
    mtime_ms: u128,
    size: u64,
}

fn safe_stat(p: &Path) -> Option<std::fs::Metadata> {
    metadata(p).ok()
}

fn read_file_slice(path: &Path, start: u64, len: u64) -> std::io::Result<String> {
    let mut f = File::open(path)?;
    f.seek(SeekFrom::Start(start))?;
    let mut buf = vec![0u8; len as usize];
    let n = f.read(&mut buf)?;
    buf.truncate(n);
    Ok(String::from_utf8_lossy(&buf).to_string())
}

fn list_recent_claude_session_files(root: &Path) -> Vec<JsonlEntry> {
    let mut results = vec![];
    let mut stack = vec![root.to_path_buf()];
    while let Some(current) = stack.pop() {
        let entries = match read_dir(&current) {
            Ok(e) => e,
            Err(_) => continue,
        };
        for ent in entries.flatten() {
            let path = ent.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            if !path.is_file() {
                continue;
            }
            if path.extension().and_then(|s| s.to_str()) != Some("jsonl") {
                continue;
            }
            let Ok(meta) = ent.metadata() else {
                continue;
            };
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis())
                .unwrap_or(0);
            results.push(JsonlEntry {
                file_path: path,
                mtime_ms,
                size: meta.len(),
            });
        }
    }
    results.sort_by(|a, b| b.mtime_ms.cmp(&a.mtime_ms));
    results.truncate(CODEX_SESSION_SCAN_LIMIT);
    results
}

fn extract_session_id_from_filename(path: &Path) -> Option<String> {
    path.file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| Uuid::parse_str(s).is_ok())
        .map(String::from)
}

fn touch_claude_session(
    inner: &mut BridgeInner,
    sse: &SseHub,
    session_id: &str,
    cwd: Option<&str>,
    created_at: Option<i64>,
) {
    let Ok(uid) = Uuid::parse_str(session_id) else {
        return;
    };
    let resolved_cwd = cwd
        .map(PathBuf::from)
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."));
    let folder = resolved_cwd
        .file_name()
        .and_then(|s| s.to_str())
        .map(String::from)
        .unwrap_or_else(|| resolved_cwd.display().to_string());

    if let Some(existing) = inner.sessions.get_mut(&uid) {
        let was_ended = existing.state != "running";
        existing.agent = "claude".into();
        existing.cwd = resolved_cwd.clone();
        existing.folder_name = folder.clone();
        existing.state = "running".into();
        existing.created_at = created_at.unwrap_or(existing.created_at);
        if was_ended {
            sse.push(
                "session",
                json!({
                    "state": "running",
                    "agent": "claude",
                    "cwd": resolved_cwd.display().to_string(),
                    "folderName": folder,
                }),
                Some(uid),
            );
        }
        return;
    }

    inner.sessions.insert(
        uid,
        SessionSlot {
            id: uid,
            agent: "claude".into(),
            cwd: resolved_cwd.clone(),
            folder_name: folder.clone(),
            state: "running".into(),
            created_at: created_at.unwrap_or_else(|| chrono::Utc::now().timestamp_millis()),
            pty: None,
            cw: None,
        },
    );
    sse.push(
        "session",
        json!({
            "state": "running",
            "agent": "claude",
            "cwd": resolved_cwd.display().to_string(),
            "folderName": folder,
        }),
        Some(uid),
    );
}

fn emit_chat_events(
    sse: &SseHub,
    session_id: &str,
    role: &str,
    content: Option<&Value>,
) {
    let Ok(uid) = Uuid::parse_str(session_id) else {
        return;
    };

    let Some(content) = content else { return };

    if let Some(text) = content.as_str() {
        sse.push(
            "chat-message",
            json!({ "role": role, "text": text }),
            Some(uid),
        );
        return;
    }

    let Some(blocks) = content.as_array() else {
        return;
    };

    for block in blocks {
        let block_type = block.get("type").and_then(|v| v.as_str()).unwrap_or("");
        match block_type {
            "text" => {
                let text = block.get("text").and_then(|v| v.as_str()).unwrap_or("");
                if !text.is_empty() {
                    sse.push(
                        "chat-message",
                        json!({ "role": role, "text": text }),
                        Some(uid),
                    );
                }
            }
            "thinking" => {
                let text = block.get("thinking").and_then(|v| v.as_str()).unwrap_or("");
                if !text.is_empty() {
                    sse.push(
                        "chat-thinking",
                        json!({ "text": text }),
                        Some(uid),
                    );
                }
            }
            "tool_use" => {
                let name = block.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let input = block.get("input").cloned().unwrap_or(json!({}));
                sse.push(
                    "chat-tool-call",
                    json!({ "name": name, "input": input }),
                    Some(uid),
                );
            }
            "tool_result" => {
                let tool_use_id = block
                    .get("tool_use_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let is_error = block.get("is_error").and_then(|v| v.as_bool()).unwrap_or(false);
                let content_val = block.get("content");
                let content_str = match content_val {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Array(arr)) => {
                        arr.iter()
                            .filter_map(|b| b.get("text").and_then(|v| v.as_str()))
                            .collect::<Vec<_>>()
                            .join("\n")
                    }
                    _ => String::new(),
                };
                let truncated = if content_str.len() > 2000 {
                    format!("{}…", &content_str[..2000])
                } else {
                    content_str
                };
                sse.push(
                    "chat-tool-result",
                    json!({
                        "toolUseId": tool_use_id,
                        "content": truncated,
                        "isError": is_error,
                    }),
                    Some(uid),
                );
            }
            _ => {}
        }
    }
}

fn handle_claude_jsonl_line(
    inner: &mut BridgeInner,
    sse: &SseHub,
    file_state: &mut ClaudeFileState,
    line: &str,
    bootstrap: bool,
) {
    let Some(parsed) = serde_json::from_str::<Value>(line.trim()).ok() else {
        return;
    };
    let ty = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");

    match ty {
        "system" => {
            let sid = parsed
                .get("sessionId")
                .and_then(|v| v.as_str())
                .map(String::from);
            let cwd = parsed
                .get("cwd")
                .and_then(|v| v.as_str())
                .map(String::from);
            let ts = parsed
                .get("timestamp")
                .and_then(|v| v.as_str())
                .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
                .map(|d| d.timestamp_millis());

            if let Some(ref s) = sid {
                file_state.session_id = Some(s.clone());
            }
            if let Some(ref c) = cwd {
                file_state.cwd = Some(c.clone());
            }
            if ts.is_some() {
                file_state.created_at = ts;
            }

            if !bootstrap {
                if let Some(ref s) = file_state.session_id {
                    touch_claude_session(
                        inner,
                        sse,
                        s,
                        file_state.cwd.as_deref(),
                        file_state.created_at,
                    );
                }
            }
        }

        "user" | "assistant" => {
            if file_state.session_id.is_none() {
                if let Some(sid) = parsed.get("sessionId").and_then(|v| v.as_str()) {
                    file_state.session_id = Some(sid.to_string());
                }
                if let Some(cwd) = parsed.get("cwd").and_then(|v| v.as_str()) {
                    file_state.cwd = Some(cwd.to_string());
                }
            }

            let Some(ref session_id) = file_state.session_id else {
                return;
            };

            if bootstrap {
                return;
            }

            let msg = parsed.get("message").cloned().unwrap_or(json!({}));
            let role = msg
                .get("role")
                .and_then(|v| v.as_str())
                .unwrap_or(ty);
            let content = msg.get("content");

            touch_claude_session(
                inner,
                sse,
                session_id,
                file_state.cwd.as_deref(),
                file_state.created_at,
            );

            emit_chat_events(sse, session_id, role, content);
        }

        "progress" => {
            if bootstrap {
                return;
            }
            let Some(ref session_id) = file_state.session_id else {
                return;
            };
            let Ok(uid) = Uuid::parse_str(session_id) else {
                return;
            };
            let hook_event = parsed
                .get("hookEvent")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let hook_name = parsed
                .get("hookName")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            sse.push(
                "chat-progress",
                json!({ "hookEvent": hook_event, "hookName": hook_name }),
                Some(uid),
            );
        }

        _ => {}
    }
}

fn initialize_claude_session_file(
    inner: &mut BridgeInner,
    sse: &SseHub,
    path: &Path,
    stat: &JsonlEntry,
    file_state: &mut ClaudeFileState,
) {
    if file_state.session_id.is_none() {
        if let Some(sid) = extract_session_id_from_filename(path) {
            file_state.session_id = Some(sid);
        }
    }

    let header_size = stat.size.min(64 * 1024);
    let header = if header_size > 0 {
        read_file_slice(path, 0, header_size).unwrap_or_default()
    } else {
        String::new()
    };

    let now = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let is_recent = now.saturating_sub(stat.mtime_ms) <= BOOTSTRAP_LOOKBACK_MS;

    for line in header.lines() {
        if line.trim().is_empty() {
            continue;
        }
        handle_claude_jsonl_line(inner, sse, file_state, line, true);
        if file_state.session_id.is_some() && file_state.cwd.is_some() {
            break;
        }
    }

    if is_recent {
        if let Some(ref sid) = file_state.session_id {
            touch_claude_session(
                inner,
                sse,
                sid,
                file_state.cwd.as_deref(),
                file_state.created_at,
            );
        }
    }

    file_state.offset = stat.size;
    file_state.remainder.clear();
    file_state.initialized = true;
}

fn read_claude_session_file_delta(
    inner: &mut BridgeInner,
    sse: &SseHub,
    path: &Path,
    stat: &JsonlEntry,
    file_state: &mut ClaudeFileState,
) {
    if stat.size < file_state.offset {
        file_state.offset = 0;
        file_state.remainder.clear();
    }
    if stat.size == file_state.offset {
        return;
    }
    let delta_len = stat.size - file_state.offset;
    let Ok(delta) = read_file_slice(path, file_state.offset, delta_len) else {
        return;
    };
    file_state.offset = stat.size;
    let chunk = format!("{}{}", file_state.remainder, delta);
    let mut lines: Vec<&str> = chunk.lines().collect();
    file_state.remainder = if chunk.ends_with('\n') {
        String::new()
    } else {
        lines.pop().unwrap_or("").to_string()
    };
    for line in lines {
        if line.trim().is_empty() {
            continue;
        }
        handle_claude_jsonl_line(inner, sse, file_state, line, false);
    }
}

pub fn scan_claude_session_files(inner: &mut BridgeInner, sse: &SseHub) {
    let root = claude_session_root();
    let Some(st) = safe_stat(&root) else {
        return;
    };
    if !st.is_dir() {
        return;
    }
    let mut seen: HashSet<PathBuf> = HashSet::new();
    for entry in list_recent_claude_session_files(&root) {
        seen.insert(entry.file_path.clone());
        let path = &entry.file_path;
        let mut file_state = inner.claude_session_files.remove(path).unwrap_or_default();

        if !file_state.initialized {
            initialize_claude_session_file(inner, sse, path, &entry, &mut file_state);
        } else {
            read_claude_session_file_delta(inner, sse, path, &entry, &mut file_state);
        }
        inner
            .claude_session_files
            .insert(path.clone(), file_state);
    }
    inner.claude_session_files.retain(|p, _| seen.contains(p));
}

pub async fn claude_monitor_tick(state: Arc<BridgeState>) {
    let mut inner = state.inner.write().await;
    scan_claude_session_files(&mut inner, &state.sse);
}
