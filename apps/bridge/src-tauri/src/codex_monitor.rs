//! Codex session JSONL + log tail (port of Node `scanCodexSessionFiles` / `scanCodexLog`).

use crate::state::{
    BridgeInner, BridgeState, CodexFileState, ExecApprovalCandidate, PendingToolCall, SessionSlot,
    SyntheticPerm, CODEX_SESSION_BOOTSTRAP_LOOKBACK_MS,
};
use crate::sse::SseHub;
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{metadata, read_dir, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

// ~/.codex/sessions — resolved at runtime
pub fn codex_session_root() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".codex/sessions")
}

pub fn codex_log_file() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".codex/log/codex-tui.log")
}

use crate::state::CODEX_SESSION_SCAN_LIMIT;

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

#[derive(Debug, Clone)]
struct JsonlEntry {
    file_path: PathBuf,
    mtime_ms: u128,
    size: u64,
}

fn list_recent_codex_session_files(root: &Path) -> Vec<JsonlEntry> {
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

fn parse_json_line(line: &str) -> Option<Value> {
    serde_json::from_str(line.trim()).ok()
}

fn parse_function_call_args(raw: &str) -> Value {
    serde_json::from_str(raw).unwrap_or_else(|_| json!({}))
}

fn extract_patch_paths(raw_patch: &str) -> Vec<String> {
    let re = Regex::new(r"^\*\*\* (?:Update|Add|Delete) File: (.+)$").unwrap();
    let mut paths = vec![];
    for line in raw_patch.lines() {
        if let Some(c) = re.captures(line) {
            paths.push(c[1].to_string());
        }
    }
    paths.sort();
    paths.dedup();
    paths
}

fn truncate_text(value: &str, max: usize) -> String {
    if value.len() <= max {
        value.to_string()
    } else {
        format!("{}…", &value[..max.saturating_sub(1)])
    }
}

fn build_codex_approval_options(prefix_rule: &[String]) -> Vec<Value> {
    let mut opts = vec![json!({
        "label": "Yes, proceed",
        "description": "Run this command once",
    })];
    if !prefix_rule.is_empty() {
        opts.push(json!({
            "label": "Yes, don't ask again",
            "description": format!("Trust {} in future", prefix_rule.join(" ")),
        }));
    }
    opts.push(json!({
        "label": "No",
        "description": "Deny this command and return to Codex",
    }));
    opts
}

pub fn clear_synthetic_for_session(
    inner: &mut BridgeInner,
    sse: &SseHub,
    session_id: &Uuid,
    reason: &str,
) -> bool {
    let sid = session_id.to_string();
    let Some(perm_id) = inner.codex_synthetic_by_session.remove(&sid) else {
        return false;
    };
    inner.codex_synthetic_permissions.remove(&perm_id);
    inner.codex_exec_approval_candidates.remove(&sid);
    sse.push(
        "permission-cleared",
        json!({ "permissionId": perm_id, "reason": reason }),
        Some(*session_id),
    );
    true
}

fn emit_codex_tool_event(sse: &SseHub, session_id: Uuid, tool_name: &str, tool_input: Value, tool_output: Option<Value>) {
    sse.push(
        "tool-output",
        json!({
            "source": "codex",
            "tool_name": tool_name,
            "tool_input": tool_input,
            "tool_output": tool_output,
        }),
        Some(session_id),
    );
}

fn emit_codex_tool_result(
    sse: &SseHub,
    session_id: Uuid,
    pending: Option<&PendingToolCall>,
    output: Option<&Value>,
) {
    let Some(pc) = pending else {
        return;
    };
    let output = output.cloned();
    match pc.name.as_str() {
        "exec_command" => {
            let cmd = pc.args.get("cmd").and_then(|v| v.as_str()).unwrap_or("");
            emit_codex_tool_event(sse, session_id, "Bash", json!({ "command": cmd }), output);
        }
        "apply_patch" => {
            let patch = pc.args.get("patch").and_then(|v| v.as_str()).unwrap_or("");
            let paths = extract_patch_paths(patch);
            if paths.is_empty() {
                emit_codex_tool_event(sse, session_id, "Edit", json!({}), output);
            } else {
                for p in paths {
                    emit_codex_tool_event(sse, session_id, "Edit", json!({ "file_path": p }), output.clone());
                }
            }
        }
        _ => {
            emit_codex_tool_event(sse, session_id, &pc.name, pc.args.clone(), output);
        }
    }
}

fn touch_external_session(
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
        existing.agent = "codex".into();
        existing.cwd = resolved_cwd.clone();
        existing.folder_name = folder.clone();
        existing.state = "running".into();
        existing.created_at = created_at.unwrap_or(existing.created_at);
        if was_ended {
            sse.push(
                "session",
                json!({
                    "state": "running",
                    "agent": "codex",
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
            agent: "codex".into(),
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
            "agent": "codex",
            "cwd": resolved_cwd.display().to_string(),
            "folderName": folder,
        }),
        Some(uid),
    );
}

fn end_external_session(inner: &mut BridgeInner, sse: &SseHub, session_id: &str, reason: &str) {
    let Ok(uid) = Uuid::parse_str(session_id) else {
        return;
    };
    let Some(slot) = inner.sessions.get(&uid) else {
        return;
    };
    if slot.state == "ended" {
        return;
    }
    let folder = slot.folder_name.clone();
    let agent = slot.agent.clone();
    if let Some(s) = inner.sessions.get_mut(&uid) {
        s.state = "ended".into();
        s.pty = None;
    }
    clear_synthetic_for_session(inner, sse, &uid, reason);
    sse.push(
        "session",
        json!({
            "state": "ended",
            "agent": agent,
            "folderName": folder,
            "reason": reason,
        }),
        Some(uid),
    );
}

fn record_exec_approval_candidate(inner: &mut BridgeInner, line: &str) {
    let re = Regex::new(r#"ToolCall: exec_command (\{.*\}) thread_id=([0-9a-f-]+)"#).unwrap();
    let Some(c) = re.captures(line) else {
        return;
    };
    let Ok(args) = serde_json::from_str::<Value>(&c[1]) else {
        return;
    };
    if args.get("sandbox_permissions").and_then(|v| v.as_str()) != Some("require_escalated") {
        return;
    }
    let session_key = c[2].to_string();
    inner.codex_exec_approval_candidates.insert(
        session_key,
        ExecApprovalCandidate {
            command: args.get("cmd").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            justification: args
                .get("justification")
                .and_then(|v| v.as_str())
                .unwrap_or("Would you like to run this command?")
                .to_string(),
            workdir: args.get("workdir").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            prefix_rule: args
                .get("prefix_rule")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default(),
            created_at: chrono::Utc::now().timestamp_millis(),
        },
    );
}

fn surface_codex_exec_approval(inner: &mut BridgeInner, sse: &SseHub, session_id: &str) {
    let Ok(uid) = Uuid::parse_str(session_id) else {
        return;
    };
    if !inner.sessions.contains_key(&uid) {
        return;
    }
    let Some(candidate) = inner.codex_exec_approval_candidates.get(session_id) else {
        return;
    };
    if inner.codex_synthetic_by_session.contains_key(session_id) {
        return;
    }
    let permission_id = Uuid::new_v4().to_string();
    let options = build_codex_approval_options(&candidate.prefix_rule);
    let option_count = options.len();
    let payload = json!({
        "permissionId": permission_id,
        "source": "codex",
        "tool_name": "ExecApproval",
        "tool_input": {
            "command": candidate.command,
            "workdir": candidate.workdir,
            "questions": [{
                "header": truncate_text(&format!("Run: {}", candidate.command), 72),
                "question": candidate.justification,
                "options": options,
            }],
        },
    });
    inner.codex_synthetic_permissions.insert(
        permission_id.clone(),
        SyntheticPerm {
            session_id: uid,
            option_count,
            payload: payload.clone(),
        },
    );
    inner
        .codex_synthetic_by_session
        .insert(session_id.to_string(), permission_id.clone());
    sse.push("permission-request", payload, Some(uid));
}

fn consume_codex_log_chunk(inner: &mut BridgeInner, sse: &SseHub, text: &str) {
    let combined = format!("{}{}", inner.codex_log_state.remainder, text);
    let mut lines: Vec<&str> = combined.lines().collect();
    inner.codex_log_state.remainder = if combined.ends_with('\n') {
        String::new()
    } else {
        lines.pop().unwrap_or("").to_string()
    };

    let approval_re = Regex::new(
        r#"thread_id=([0-9a-f-]+).*codex\.op="exec_approval".*codex_core::codex: (new|close)"#,
    )
    .unwrap();
    let shutdown_re = Regex::new(r#"Shutting down Codex instance"#).unwrap();
    let thread_re = Regex::new(r#"thread_id=([0-9a-f-]+)"#).unwrap();

    for line in lines {
        record_exec_approval_candidate(inner, line);
        if let Some(c) = approval_re.captures(line) {
            let sid = c[1].to_string();
            if &c[2] == "new" {
                surface_codex_exec_approval(inner, sse, &sid);
            } else {
                let Ok(u) = Uuid::parse_str(&sid) else {
                    continue;
                };
                clear_synthetic_for_session(inner, sse, &u, "closed");
            }
        }
        if shutdown_re.is_match(line) {
            if let Some(c) = thread_re.captures(line) {
                let sid = c[1].to_string();
                if let Ok(u) = Uuid::parse_str(&sid) {
                    clear_synthetic_for_session(inner, sse, &u, "codex-shutdown");
                }
                end_external_session(inner, sse, &sid, "codex-shutdown");
            }
        }
    }
}

fn handle_codex_jsonl_line(
    inner: &mut BridgeInner,
    sse: &SseHub,
    file_state: &mut CodexFileState,
    line: &str,
    bootstrap: bool,
    allow_bootstrap: bool,
) {
    let Some(parsed) = parse_json_line(line) else {
        return;
    };
    let ty = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");

    if ty == "session_meta" {
        let payload = parsed.get("payload").cloned().unwrap_or(json!({}));
        let session_id = payload.get("id").and_then(|v| v.as_str());
        let Some(sid) = session_id else {
            return;
        };
        file_state.session_id = Some(sid.to_string());
        file_state.cwd = payload
            .get("cwd")
            .and_then(|v| v.as_str())
            .map(String::from)
            .or_else(|| file_state.cwd.clone());
        let ts = payload
            .get("timestamp")
            .and_then(|v| v.as_str())
            .or_else(|| parsed.get("timestamp").and_then(|v| v.as_str()));
        file_state.created_at = ts
            .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
            .map(|d| d.timestamp_millis())
            .or(file_state.created_at);

        if bootstrap && !allow_bootstrap {
            return;
        }
        touch_external_session(inner, sse, sid, file_state.cwd.as_deref(), file_state.created_at);
        return;
    }

    let Some(session_id) = file_state.session_id.clone() else {
        return;
    };
    if bootstrap {
        return;
    }

    let Ok(uid) = Uuid::parse_str(&session_id) else {
        return;
    };
    if !inner.sessions.contains_key(&uid) || inner.sessions.get(&uid).map(|s| s.state.as_str()) != Some("running") {
        touch_external_session(
            inner,
            sse,
            &session_id,
            file_state.cwd.as_deref(),
            file_state.created_at,
        );
    }

    if ty == "response_item" {
        let payload = parsed.get("payload").cloned().unwrap_or(json!({}));
        let pt = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if pt == "function_call" {
            let call_id = payload.get("call_id").and_then(|v| v.as_str());
            let Some(cid) = call_id else {
                return;
            };
            inner.codex_pending_tool_calls.insert(
                cid.to_string(),
                PendingToolCall {
                    session_id: uid,
                    name: payload.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    args: parse_function_call_args(
                        payload.get("arguments").and_then(|v| v.as_str()).unwrap_or("{}"),
                    ),
                },
            );
            return;
        }
        if pt == "function_call_output" {
            let call_id = payload.get("call_id").and_then(|v| v.as_str()).unwrap_or("");
            let pending = inner.codex_pending_tool_calls.remove(call_id);
            let out = payload.get("output");
            emit_codex_tool_result(sse, uid, pending.as_ref(), out);
            return;
        }
    }

    if ty != "event_msg" {
        return;
    }
    let payload = parsed.get("payload").cloned().unwrap_or(json!({}));
    let pt = payload.get("type").and_then(|v| v.as_str()).unwrap_or("");
    match pt {
        "task_started" => {
            touch_external_session(
                inner,
                sse,
                &session_id,
                file_state.cwd.as_deref(),
                file_state.created_at,
            );
        }
        "agent_message" => {
            if let Some(msg) = payload.get("message").and_then(|v| v.as_str()) {
                emit_codex_tool_event(sse, uid, "CodexMessage", json!({}), Some(json!(msg)));
            }
        }
        "exec_command_end" => {
            let call_id = payload.get("call_id").and_then(|v| v.as_str()).unwrap_or("");
            let pending = inner.codex_pending_tool_calls.remove(call_id);
            let cmd = pending
                .as_ref()
                .and_then(|p| p.args.get("cmd"))
                .and_then(|v| v.as_str())
                .map(String::from)
                .or_else(|| {
                    payload.get("command").and_then(|v| {
                        v.as_array().map(|a| {
                            a.iter()
                                .filter_map(|x| x.as_str())
                                .collect::<Vec<_>>()
                                .join(" ")
                        })
                    })
                })
                .unwrap_or_default();
            let out = payload.get("aggregated_output");
            if let Some(ref pc) = pending {
                emit_codex_tool_result(sse, uid, Some(pc), out);
            } else if !cmd.is_empty() {
                emit_codex_tool_event(sse, uid, "Bash", json!({ "command": cmd }), out.cloned());
            }
        }
        "task_complete" => {
            sse.push("task-complete", json!({ "source": "codex" }), Some(uid));
        }
        _ => {}
    }
}

fn initialize_codex_session_file(
    inner: &mut BridgeInner,
    sse: &SseHub,
    path: &Path,
    stat: &JsonlEntry,
    file_state: &mut CodexFileState,
) {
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
    let allow_bootstrap = now.saturating_sub(stat.mtime_ms) <= CODEX_SESSION_BOOTSTRAP_LOOKBACK_MS as u128;

    for line in header.lines() {
        if line.trim().is_empty() {
            continue;
        }
        handle_codex_jsonl_line(inner, sse, file_state, line, true, allow_bootstrap);
        if file_state.session_id.is_some() {
            break;
        }
    }
    file_state.offset = stat.size;
    file_state.remainder.clear();
    file_state.initialized = true;
}

fn read_codex_session_file_delta(
    inner: &mut BridgeInner,
    sse: &SseHub,
    path: &Path,
    stat: &JsonlEntry,
    file_state: &mut CodexFileState,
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
        handle_codex_jsonl_line(inner, sse, file_state, line, false, false);
    }
}

pub fn scan_codex_session_files(inner: &mut BridgeInner, sse: &SseHub) {
    let root = codex_session_root();
    let Some(st) = safe_stat(&root) else {
        return;
    };
    if !st.is_dir() {
        return;
    }
    let mut seen: HashSet<PathBuf> = HashSet::new();
    for entry in list_recent_codex_session_files(&root) {
        seen.insert(entry.file_path.clone());
        let path = &entry.file_path;
        let mut file_state = inner.codex_session_files.remove(path).unwrap_or_default();

        if !file_state.initialized {
            initialize_codex_session_file(inner, sse, path, &entry, &mut file_state);
        } else {
            read_codex_session_file_delta(inner, sse, path, &entry, &mut file_state);
        }
        inner.codex_session_files.insert(path.clone(), file_state);
    }
    inner.codex_session_files.retain(|p, _| seen.contains(p));
}

pub fn scan_codex_log(inner: &mut BridgeInner, sse: &SseHub) {
    let path = codex_log_file();
    let Some(st) = safe_stat(&path) else {
        return;
    };
    if !st.is_file() {
        return;
    }
    let size = st.len();
    if !inner.codex_log_state.initialized {
        let lookback = size.min(128 * 1024);
        let start = size.saturating_sub(lookback);
        let bootstrap = if lookback > 0 {
            read_file_slice(&path, start, lookback).unwrap_or_default()
        } else {
            String::new()
        };
        inner.codex_log_state.offset = size;
        inner.codex_log_state.remainder.clear();
        inner.codex_log_state.initialized = true;
        if !bootstrap.is_empty() {
            consume_codex_log_chunk(inner, sse, &bootstrap);
        }
        return;
    }
    if size < inner.codex_log_state.offset {
        inner.codex_log_state.offset = 0;
        inner.codex_log_state.remainder.clear();
    }
    if size == inner.codex_log_state.offset {
        return;
    }
    let text = read_file_slice(&path, inner.codex_log_state.offset, size - inner.codex_log_state.offset)
        .unwrap_or_default();
    inner.codex_log_state.offset = size;
    consume_codex_log_chunk(inner, sse, &text);
}

pub async fn codex_monitor_tick(state: Arc<BridgeState>) {
    let mut inner = state.inner.write().await;
    scan_codex_session_files(&mut inner, &state.sse);
    scan_codex_log(&mut inner, &state.sse);
}

pub async fn resolve_codex_synthetic_permission(
    state: Arc<BridgeState>,
    permission_id: &str,
    selected_option: Option<&str>,
    option_index: Option<i32>,
) -> bool {
    let (session_id, option_count) = {
        let inner = state.inner.read().await;
        let Some(s) = inner.codex_synthetic_permissions.get(permission_id) else {
            return false;
        };
        (s.session_id, s.option_count)
    };

    let _ = crate::sessions::ensure_session_pty(state.clone(), session_id).await;

    let pty = {
        let inner = state.inner.read().await;
        inner.sessions.get(&session_id).and_then(|s| s.pty.clone())
    };
    let Some(pty) = pty else {
        return false;
    };

    let normalized_index = option_index.unwrap_or(-1);
    let sel = selected_option.unwrap_or("");
    let mut input: Vec<u8> = vec![0x1b];
    let yes_proceed = Regex::new(r"(?i)^yes,?\s*proceed").unwrap();
    let yes_dont = Regex::new(r"(?i)^yes,?\s*don't ask again").unwrap();
    if normalized_index == 0 || yes_proceed.is_match(sel) {
        input = b"y".to_vec();
    } else if option_count == 3 && (normalized_index == 1 || yes_dont.is_match(sel)) {
        input = b"2\n".to_vec();
    }

    {
        let mut g = pty.lock().await;
        if let Some(stdin) = g.stdin.as_mut() {
            let _ = stdin.write_all(&input).await;
        }
    }

    let mut inner = state.inner.write().await;
    clear_synthetic_for_session(&mut inner, &state.sse, &session_id, "resolved");
    true
}
