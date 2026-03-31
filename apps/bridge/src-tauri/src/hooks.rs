//! Claude `~/.claude/settings.json` HTTP hooks merge（与 `setup-hooks.sh` 行为一致，不含 Codex 包装）。

use serde_json::{json, Map, Value};
use std::fs;
use std::io::{Error, ErrorKind, Result};
use std::path::PathBuf;

fn settings_path() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".claude/settings.json")
}

fn is_claude_watch_hook_entry(entry: &Value) -> bool {
    let Some(hooks) = entry.get("hooks").and_then(|h| h.as_array()) else {
        return false;
    };
    hooks.iter().any(|h| {
        h.get("type").and_then(|t| t.as_str()) == Some("http")
            && h.get("url")
                .and_then(|u| u.as_str())
                .map(|u| u.starts_with("http://127.0.0.1:") && u.contains("/hooks/"))
                .unwrap_or(false)
    })
}

fn filter_event_hooks(event_hooks: &[Value]) -> Vec<Value> {
    event_hooks
        .iter()
        .filter(|e| !is_claude_watch_hook_entry(e))
        .cloned()
        .collect()
}

fn new_hooks_for_bridge(bridge_base: &str) -> serde_json::Map<String, Value> {
    let mut m = serde_json::Map::new();
    let mk = |path: &str, timeout: u64| {
        json!([{
            "hooks": [{
                "type": "http",
                "url": format!("{}{}", bridge_base, path),
                "timeout": timeout
            }]
        }])
    };
    m.insert("PostToolUse".into(), mk("/hooks/tool-output", 5));
    m.insert("PreToolUse".into(), mk("/hooks/tool-output", 5));
    m.insert("PermissionRequest".into(), mk("/hooks/permission", 600));
    m.insert("Stop".into(), mk("/hooks/stop", 5));
    m.insert("PostToolUseFailure".into(), mk("/hooks/error", 5));
    m.insert("StopFailure".into(), mk("/hooks/error", 5));
    m.insert(
        "Notification".into(),
        json!([{
            "matcher": "idle_prompt|permission_prompt",
            "hooks": [{
                "type": "http",
                "url": format!("{}/hooks/stop", bridge_base),
                "timeout": 5
            }]
        }]),
    );
    m
}

fn parse_settings_json(raw: &str) -> Result<Value> {
    let t = raw.trim();
    let t = t.strip_prefix('\u{FEFF}').unwrap_or(t);
    if t.is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str(t).map_err(|e| {
        Error::new(
            ErrorKind::InvalidData,
            format!(
                "无法解析 ~/.claude/settings.json（{}）。请修正 JSON 语法后再试；勿使用 JSON 注释。",
                e
            ),
        )
    })
}

pub fn install_hooks(port: u16) -> Result<()> {
    let bridge_base = format!("http://127.0.0.1:{}", port);
    let settings = settings_path();
    if let Some(parent) = settings.parent() {
        fs::create_dir_all(parent)?;
    }
    if !settings.exists() {
        fs::write(&settings, "{}\n")?;
    }
    let raw = fs::read_to_string(&settings)?;
    let mut root = parse_settings_json(&raw)?;
    let obj = root.as_object_mut().ok_or_else(|| {
        Error::new(
            ErrorKind::InvalidData,
            "settings.json 根节点必须是 JSON 对象",
        )
    })?;

    if let Some(h) = obj.get("hooks") {
        if !(h.is_object() || h.is_null()) {
            return Err(Error::new(
                ErrorKind::InvalidData,
                "settings.json 中 \"hooks\" 必须是对象；当前格式无法自动合并，请手动调整。",
            ));
        }
    }

    let mut hooks_map: Map<String, Value> = obj
        .get("hooks")
        .and_then(|h| h.as_object())
        .cloned()
        .unwrap_or_default();

    let new_hooks = new_hooks_for_bridge(&bridge_base);

    for (event, entries) in new_hooks {
        let existing_arr = hooks_map
            .get(&event)
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let filtered = filter_event_hooks(&existing_arr);
        let mut merged = filtered;
        if let Value::Array(new_entries) = entries {
            merged.extend(new_entries);
        }
        hooks_map.insert(event, Value::Array(merged));
    }

    obj.insert("hooks".into(), Value::Object(hooks_map));

    let out = serde_json::to_string_pretty(&root).map_err(|e| Error::new(ErrorKind::Other, e))?;
    fs::write(&settings, format!("{}\n", out))?;

    Ok(())
}

pub fn uninstall_hooks() -> Result<()> {
    let settings = settings_path();
    if !settings.exists() {
        return Ok(());
    }
    let raw = fs::read_to_string(&settings)?;
    let mut root = parse_settings_json(&raw)?;
    let Some(obj) = root.as_object_mut() else {
        return Ok(());
    };
    let Some(Value::Object(hooks_map)) = obj.get_mut("hooks") else {
        return Ok(());
    };

    let mut changed = false;
    let keys: Vec<String> = hooks_map.keys().cloned().collect();
    for event in keys {
        let Some(Value::Array(entries)) = hooks_map.get(&event) else {
            continue;
        };
        let filtered: Vec<Value> = entries
            .iter()
            .filter(|e| !is_claude_watch_hook_entry(e))
            .cloned()
            .collect();
        if filtered.len() != entries.len() {
            changed = true;
        }
        if filtered.is_empty() {
            hooks_map.remove(&event);
        } else {
            hooks_map.insert(event, Value::Array(filtered));
        }
    }

    if changed {
        if hooks_map.is_empty() {
            obj.remove("hooks");
        }
        let out =
            serde_json::to_string_pretty(&root).map_err(|e| Error::new(ErrorKind::Other, e))?;
        fs::write(&settings, format!("{}\n", out))?;
    }

    Ok(())
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HookStatus {
    pub claude_hooks_installed: bool,
    pub bridge_port_matches: bool,
    pub expected_port: u16,
}

pub fn get_hooks_status(expected_port: u16) -> HookStatus {
    let settings = settings_path();
    let new_hooks = new_hooks_for_bridge(&format!("http://127.0.0.1:{}", expected_port));

    let mut claude_ok = false;
    if settings.exists() {
        if let Ok(raw) = fs::read_to_string(&settings) {
            if let Ok(root) = parse_settings_json(&raw) {
                if let Some(hooks) = root.get("hooks").and_then(|h| h.as_object()) {
                    claude_ok = new_hooks.iter().all(|(event, want)| {
                        let Some(Value::Array(have)) = hooks.get(event) else {
                            return false;
                        };
                        let want_url = want[0]["hooks"][0]["url"].as_str().unwrap_or("");
                        have.iter().any(|entry| {
                            entry["hooks"]
                                .as_array()
                                .map(|arr| {
                                    arr.iter().any(|h| {
                                        h.get("url").and_then(|u| u.as_str()) == Some(want_url)
                                    })
                                })
                                .unwrap_or(false)
                        })
                    });
                }
            }
        }
    }

    HookStatus {
        claude_hooks_installed: claude_ok,
        bridge_port_matches: claude_ok,
        expected_port,
    }
}
