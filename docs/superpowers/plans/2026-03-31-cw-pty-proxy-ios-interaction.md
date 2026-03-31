# CW PTY Proxy + iOS 交互实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现 `cw` PTY 代理命令 + Claude JSONL watcher + iOS 端输入框和结构化消息渲染，使 iOS 能与 Mac 终端中运行的 Claude CLI 持续双向交互。

**Architecture:** `cw` CLI 在终端和 Claude 之间插入透明 PTY 代理层，向 Bridge 注册自身并暴露 Unix socket 供远程输入注入。Bridge 新增 Claude JSONL watcher（参照 `codex_monitor.rs`）增量解析会话文件并推送结构化 SSE 事件。iOS 端新增输入框和 Chat 消息列表组件消费这些事件。

**Tech Stack:** Rust (Tauri/axum), Unix PTY (`nix` crate), Unix domain sockets, JSONL file watching, TypeScript/React Native (Expo), Zustand

**Spec:** `docs/superpowers/specs/2026-03-31-cw-pty-proxy-ios-interaction-design.md`

---

## File Structure

### New Files

| File | Responsibility |
|------|---------------|
| `apps/bridge/src-tauri/src/cw_routes.rs` | `/cw/register`, `/cw/unregister`, `/cw/heartbeat` HTTP handlers |
| `apps/bridge/src-tauri/src/cw_socket.rs` | Unix socket client：Bridge → `cw` 写入 |
| `apps/bridge/src-tauri/src/claude_monitor.rs` | Claude JSONL watcher（增量读取 + SSE 事件转换） |
| `apps/bridge/src-tauri/src/bin/cw.rs` | `cw` CLI 二进制入口 |
| `apps/mobile/src/types/chat.ts` | `ChatMessage` 联合类型定义 |
| `apps/mobile/src/components/ChatInput.tsx` | 消息输入框组件 |
| `apps/mobile/src/components/ChatMessageList.tsx` | 结构化消息列表组件 |
| `apps/mobile/src/components/ChatMessageCard.tsx` | 单条消息渲染卡片 |

### Modified Files

| File | Changes |
|------|---------|
| `apps/bridge/src-tauri/src/state.rs` | 新增 `CwSession` struct，`SessionSlot` 加 `cw` 字段 |
| `apps/bridge/src-tauri/src/server.rs` | `handle_command` 扩展 cw socket 写入路径，`router()` 挂载 cw 路由 |
| `apps/bridge/src-tauri/src/lib.rs` | 新增 `mod cw_routes; mod cw_socket; mod claude_monitor;`，主循环加 claude_monitor tick，invoke_handler 加 cw commands |
| `apps/bridge/src-tauri/src/commands.rs` | 新增 `install_cw_cmd`、`uninstall_cw_cmd`、`get_cw_status_cmd` |
| `apps/bridge/src-tauri/Cargo.toml` | 新增 `nix` + `tokio-uds` 依赖，`[[bin]]` section for cw |
| `apps/mobile/src/stores/sessionStore.ts` | 新增 `chatMessages` Map + `appendChatMessage` / `clearChatMessages` |
| `apps/mobile/src/services/eventRouter.ts` | 新增 `chat-*` 事件路由 |
| `apps/mobile/src/types/events.ts` | 新增 `chat-*` 事件类型 |
| `apps/mobile/app/session/[id].tsx` | 替换只读 toolbar 为 ChatInput，添加 Chat/Terminal 模式切换 |

---

## Phase 1: Bridge 基础设施

### Task 1: State 数据结构扩展

**Files:**
- Modify: `apps/bridge/src-tauri/src/state.rs`

- [ ] **Step 1: 新增 CwSession 和 ClaudeFileState 结构体**

在 `state.rs` 中 `SessionSlot` 定义之前新增：

```rust
pub struct CwSession {
    pub session_id: Uuid,
    pub pid: u32,
    pub agent: String,
    pub cwd: PathBuf,
    pub socket_path: PathBuf,
    pub registered_at: i64,
    pub last_heartbeat: i64,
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
```

- [ ] **Step 2: 扩展 SessionSlot 新增 cw 字段**

在 `SessionSlot` 中的 `pty` 字段后新增：

```rust
pub cw: Option<CwSession>,
```

- [ ] **Step 3: 扩展 BridgeInner 新增 claude 监控状态**

在 `BridgeInner` 中新增：

```rust
pub claude_session_files: HashMap<PathBuf, ClaudeFileState>,
```

- [ ] **Step 4: 修复所有 SessionSlot 构造处编译错误**

搜索所有 `SessionSlot { ... }` 构造（`sessions.rs`、`codex_monitor.rs`），补上 `cw: None`。

- [ ] **Step 5: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo check`
Expected: 编译通过

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(bridge): 新增 CwSession / ClaudeFileState 数据结构"
```

---

### Task 2: cw HTTP 路由

**Files:**
- Create: `apps/bridge/src-tauri/src/cw_routes.rs`
- Modify: `apps/bridge/src-tauri/src/server.rs`
- Modify: `apps/bridge/src-tauri/src/lib.rs`

- [ ] **Step 1: 创建 cw_routes.rs 基础结构**

新建 `apps/bridge/src-tauri/src/cw_routes.rs`，实现三个 handler：

```rust
use crate::state::{BridgeState, CwSession, SessionSlot};
use crate::server::HttpState;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::Json;
use serde_json::{json, Value};
use std::net::SocketAddr;
use uuid::Uuid;

/// 校验请求来源为回环地址（IPv4 127.0.0.1 或 IPv6 ::1）
fn require_localhost(addr: &SocketAddr) -> bool {
    addr.ip().is_loopback()
}

pub async fn handle_cw_register(
    axum::extract::ConnectInfo(addr): axum::extract::ConnectInfo<SocketAddr>,
    State(st): State<HttpState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    if !require_localhost(&addr) {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "localhost only" }))).into_response();
    }
    let session_id = body.get("sessionId")
        .and_then(|v| v.as_str())
        .and_then(|s| Uuid::parse_str(s).ok());
    let pid = body.get("pid").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let agent = body.get("agent").and_then(|v| v.as_str()).unwrap_or("claude");
    let cwd = body.get("cwd").and_then(|v| v.as_str()).unwrap_or(".");
    let socket_path = body.get("socketPath").and_then(|v| v.as_str()).unwrap_or("");

    if agent != "claude" && agent != "codex" {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": format!("Invalid agent: {}", agent) }))).into_response();
    }
    let Some(sid) = session_id else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Missing sessionId" }))).into_response();
    };

    let now = chrono::Utc::now().timestamp_millis();
    let cw = CwSession {
        session_id: sid,
        pid,
        agent: agent.into(),
        cwd: std::path::PathBuf::from(cwd),
        socket_path: std::path::PathBuf::from(socket_path),
        registered_at: now,
        last_heartbeat: now,
    };

    let folder = std::path::Path::new(cwd)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(cwd)
        .to_string();

    let mut inner = st.bridge.inner.write().await;
    inner.sessions.insert(sid, SessionSlot {
        id: sid,
        agent: agent.into(),
        cwd: std::path::PathBuf::from(cwd),
        folder_name: folder.clone(),
        state: "running".into(),
        created_at: now,
        pty: None,
        cw: Some(cw),
    });
    let bridge_id = inner.bridge_id;
    drop(inner);

    st.bridge.sse.push("session", json!({
        "state": "running",
        "agent": agent,
        "cwd": cwd,
        "folderName": folder,
    }), Some(sid));

    (StatusCode::OK, Json(json!({
        "ok": true,
        "sessionId": sid.to_string(),
        "bridgeId": bridge_id.to_string(),
    }))).into_response()
}

pub async fn handle_cw_unregister(
    State(st): State<HttpState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let sid = body.get("sessionId")
        .and_then(|v| v.as_str())
        .and_then(|s| Uuid::parse_str(s).ok());
    let Some(sid) = sid else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Missing sessionId" }))).into_response();
    };

    let mut inner = st.bridge.inner.write().await;
    let (folder, agent) = match inner.sessions.get(&sid) {
        Some(s) => (s.folder_name.clone(), s.agent.clone()),
        None => return (StatusCode::NOT_FOUND, Json(json!({ "error": "No session" }))).into_response(),
    };
    if let Some(slot) = inner.sessions.get_mut(&sid) {
        slot.state = "ended".into();
        slot.cw = None;
    }
    drop(inner);

    st.bridge.sse.push("session", json!({
        "state": "ended",
        "agent": agent,
        "folderName": folder,
    }), Some(sid));

    (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
}

pub async fn handle_cw_heartbeat(
    State(st): State<HttpState>,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    let sid = body.get("sessionId")
        .and_then(|v| v.as_str())
        .and_then(|s| Uuid::parse_str(s).ok());
    let Some(sid) = sid else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Missing sessionId" }))).into_response();
    };

    let mut inner = st.bridge.inner.write().await;
    let Some(slot) = inner.sessions.get_mut(&sid) else {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "No session" }))).into_response();
    };
    if let Some(ref mut cw) = slot.cw {
        cw.last_heartbeat = chrono::Utc::now().timestamp_millis();
    }

    (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
}
```

- [ ] **Step 2: 在 server.rs 的 router() 中挂载路由**

在 `router()` 函数中 `.route("/hooks/error", ...)` 之后新增：

```rust
.route("/cw/register", post(cw_routes::handle_cw_register))
.route("/cw/unregister", post(cw_routes::handle_cw_unregister))
.route("/cw/heartbeat", post(cw_routes::handle_cw_heartbeat))
```

同时确保 `axum::serve` 时启用 `ConnectInfo`（`into_make_service_with_connect_info::<SocketAddr>()`），以便 cw 路由中获取客户端 IP。在 `serve()` 函数中修改：

```rust
axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).await
```

- [ ] **Step 3: 在 lib.rs 中声明 mod cw_routes**

- [ ] **Step 4: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo check`

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(bridge): 新增 /cw/register、unregister、heartbeat 路由"
```

---

### Task 3: cw Unix socket 客户端 + handle_command 扩展

**Files:**
- Create: `apps/bridge/src-tauri/src/cw_socket.rs`
- Modify: `apps/bridge/src-tauri/src/server.rs`
- Modify: `apps/bridge/src-tauri/src/lib.rs`

- [ ] **Step 1: 创建 cw_socket.rs**

```rust
use serde_json::{json, Value};
use std::path::Path;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::time::{timeout, Duration};

const CW_SOCKET_TIMEOUT: Duration = Duration::from_secs(3);

pub async fn write_to_cw(socket_path: &Path, text: &str) -> Result<(), String> {
    let stream = timeout(CW_SOCKET_TIMEOUT, UnixStream::connect(socket_path))
        .await
        .map_err(|_| "connect timeout".to_string())?
        .map_err(|e| format!("connect failed: {}", e))?;

    let (reader, mut writer) = stream.into_split();
    let msg = format!("{}\n", json!({"type": "input", "text": text}));
    writer.write_all(msg.as_bytes()).await
        .map_err(|e| format!("write failed: {}", e))?;

    let mut buf_reader = BufReader::new(reader);
    let mut line = String::new();
    timeout(CW_SOCKET_TIMEOUT, buf_reader.read_line(&mut line))
        .await
        .map_err(|_| "read timeout".to_string())?
        .map_err(|e| format!("read failed: {}", e))?;

    let resp: Value = serde_json::from_str(line.trim())
        .map_err(|e| format!("invalid response: {}", e))?;
    if resp.get("ok").and_then(|v| v.as_bool()) == Some(true) {
        Ok(())
    } else {
        Err(resp.get("error").and_then(|v| v.as_str()).unwrap_or("unknown").into())
    }
}
```

- [ ] **Step 2: 在 handle_command 的 PTY 写入逻辑后添加 cw socket 路径**

在 `server.rs` 的 `handle_command` 中，找到现有 PTY 写入分支后，在 `if no_pty` 分支前插入 cw 检查：

```rust
// 在 if let Some(slot) = inner.sessions.get(&sid) 分支中
// 现有 no_pty 检查之前，加入：
if slot.pty.is_none() {
    if let Some(ref cw) = slot.cw {
        let socket_path = cw.socket_path.clone();
        let cmd_text = cmd_str.clone();
        drop(inner);
        match cw_socket::write_to_cw(&socket_path, &cmd_text).await {
            Ok(_) => {
                return (StatusCode::OK, Json(json!({
                    "ok": true,
                    "sessionId": sid.to_string(),
                    "agent": agent,
                    "via": "cw",
                }))).into_response();
            }
            Err(e) => {
                return (StatusCode::INTERNAL_SERVER_ERROR, Json(json!({ "error": e }))).into_response();
            }
        }
    }
    // ... 然后继续现有 no_pty 逻辑
}
```

注意：在 `handle_command` 中检查 session 时，优先级为 `pty > cw > one-shot fallback`。

如果 cw socket 写入失败（ECONNREFUSED/ENOENT），除了返回 500，还应标记 session 为 `ended`，清理残留 socket 文件，并推送 SSE 通知 iOS。

- [ ] **Step 3: 在 lib.rs 中声明 mod cw_socket**

- [ ] **Step 4: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo check`

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(bridge): cw socket 客户端 + handle_command 扩展支持 cw 写入"
```

---

### Task 4: cw 心跳超时检查

**Files:**
- Modify: `apps/bridge/src-tauri/src/lib.rs`

- [ ] **Step 1: 在主循环中添加 cw 心跳超时检查**

在 `lib.rs` 的 codex_monitor tick 循环旁边新增一个定时器（或合并到同一个）：

```rust
let b = bridge.clone();
tauri::async_runtime::spawn(async move {
    let mut tick = tokio::time::interval(Duration::from_secs(10));
    loop {
        tick.tick().await;
        let now = chrono::Utc::now().timestamp_millis();
        let timeout_ms = 30_000i64;
        let mut inner = b.inner.write().await;
        let mut timed_out: Vec<(uuid::Uuid, String, String)> = vec![];
        for (id, slot) in &inner.sessions {
            if let Some(ref cw) = slot.cw {
                if slot.state == "running" && now - cw.last_heartbeat > timeout_ms {
                    timed_out.push((*id, slot.folder_name.clone(), slot.agent.clone()));
                }
            }
        }
        for (id, folder, agent) in &timed_out {
            if let Some(slot) = inner.sessions.get_mut(id) {
                slot.state = "ended".into();
                if let Some(ref cw) = slot.cw {
                    let _ = std::fs::remove_file(&cw.socket_path);
                }
                slot.cw = None;
            }
        }
        drop(inner);
        for (id, folder, agent) in timed_out {
            b.sse.push("session", serde_json::json!({
                "state": "ended",
                "agent": agent,
                "folderName": folder,
                "reason": "heartbeat-timeout",
            }), Some(id));
        }
    }
});
```

- [ ] **Step 2: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo check`

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "feat(bridge): cw 心跳超时检查（30s 无响应标记 ended）"
```

---

## Phase 2: `cw` CLI 二进制

### Task 5: cw 二进制骨架

**Files:**
- Create: `apps/bridge/src-tauri/src/bin/cw.rs`
- Modify: `apps/bridge/src-tauri/Cargo.toml`

- [ ] **Step 1: 在 Cargo.toml 中添加 bin target 和依赖**

```toml
[[bin]]
name = "cw"
path = "src/bin/cw.rs"

[dependencies]
# 新增
nix = { version = "0.29", features = ["term", "pty", "signal", "process"] }
```

同时确认 `tokio` features 中包含 `"net"`（供 UnixStream/UnixListener 使用）。当前缺少该 feature，需在 `[dependencies.tokio]` 的 features 列表中追加 `"net"`：

```toml
tokio = { version = "1", features = ["macros", "rt-multi-thread", "sync", "time", "fs", "io-util", "process", "net"] }
```

不需要单独的 `tokio-uds` 依赖（已合并到 tokio 的 `net` feature 中）。

- [ ] **Step 2: 创建 cw.rs 骨架**

```rust
//! cw — transparent PTY proxy for Claude/Codex with Bridge remote input.

use nix::pty::{openpty, OpenptyResult};
use nix::sys::signal::{self, Signal};
use nix::sys::wait::{waitpid, WaitPidFlag, WaitStatus};
use nix::unistd::{close, dup2, execvp, fork, ForkResult, read, write, setsid};
use std::env;
use std::ffi::CString;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::path::PathBuf;
use std::process;

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();

    // Parse --bridge flag
    let mut bridge_addr: Option<String> = env::var("CW_BRIDGE").ok();
    let mut agent_args: Vec<String> = vec![];
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--bridge" && i + 1 < args.len() {
            bridge_addr = Some(args[i + 1].clone());
            i += 2;
        } else {
            agent_args.push(args[i].clone());
            i += 1;
        }
    }

    if agent_args.is_empty() {
        eprintln!("Usage: cw [--bridge HOST:PORT] <claude|codex> [args...]");
        process::exit(1);
    }

    let agent = &agent_args[0];
    if agent != "claude" && agent != "codex" {
        eprintln!("cw: unsupported agent '{}'. Use 'claude' or 'codex'.", agent);
        process::exit(1);
    }

    let cli_args: Vec<String> = agent_args[1..].to_vec();
    let session_id = uuid::Uuid::new_v4();
    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));

    eprintln!("[cw] session={} agent={} cwd={}", session_id, agent, cwd.display());

    // TODO: Phase 2 tasks will fill in PTY, I/O relay, socket, registration
    eprintln!("[cw] skeleton ready, exiting");
}
```

- [ ] **Step 3: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo build --bin cw`

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(cw): 二进制骨架 + 参数解析"
```

---

### Task 6: PTY 创建 + 子进程 spawn

**Files:**
- Modify: `apps/bridge/src-tauri/src/bin/cw.rs`

- [ ] **Step 1: 实现 PTY pair 创建和 fork/exec**

在 `main()` 中替换 TODO，使用 `nix::pty::openpty` 创建 PTY pair，fork 子进程并 exec agent binary：

```rust
// Create PTY pair
let OpenptyResult { master, slave } = openpty(None, None)
    .expect("cw: failed to create pty");

match unsafe { fork() }.expect("cw: fork failed") {
    ForkResult::Child => {
        // Child: connect to slave side
        close(master.as_raw_fd()).ok();
        setsid().ok();
        dup2(slave.as_raw_fd(), 0).ok(); // stdin
        dup2(slave.as_raw_fd(), 1).ok(); // stdout
        dup2(slave.as_raw_fd(), 2).ok(); // stderr
        if slave.as_raw_fd() > 2 {
            close(slave.as_raw_fd()).ok();
        }

        // Set TERM and terminal size
        std::env::set_var("TERM", "xterm-256color");
        // use nix::pty::Winsize + ioctl TIOCSWINSZ to set initial window size

        let bin = CString::new(agent.as_str()).unwrap();
        let mut c_args: Vec<CString> = vec![bin.clone()];
        for a in &cli_args {
            c_args.push(CString::new(a.as_str()).unwrap());
        }
        execvp(&bin, &c_args).expect("cw: exec failed");
    }
    ForkResult::Parent { child } => {
        close(slave.as_raw_fd()).ok();
        // master fd is our PTY handle
        // TODO: I/O relay loop (Task 7)
    }
}
```

- [ ] **Step 2: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo build --bin cw`

- [ ] **Step 3: 手动测试**

临时注释掉 agent 校验（或添加 `--raw` flag），测试 PTY 基础能力：
Run: `./target/debug/cw claude --help`（如果 claude 已安装）
Expected: 显示 claude 的帮助信息并退出

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(cw): PTY pair 创建 + fork/exec 子进程"
```

---

### Task 7: I/O 中继循环

**Files:**
- Modify: `apps/bridge/src-tauri/src/bin/cw.rs`

- [ ] **Step 1: 实现三路 select 主循环**

使用 `tokio` 异步运行时（或 `poll`/`select` 系统调用）实现：
- 用户终端 stdin → PTY master（透传输入）
- PTY master → 用户终端 stdout（透传输出）
- SIGWINCH → 更新 PTY window size
- SIGCHLD → 子进程退出检测

建议切换到 tokio 异步模式以复用 socket server 和 HTTP 客户端。用 `tokio::io::AsyncFd` 包装 raw fd。

- [ ] **Step 2: 设置终端 raw mode**

使用 `nix::sys::termios` 将用户终端设为 raw mode，退出时恢复。

- [ ] **Step 3: SIGWINCH 处理**

捕获 SIGWINCH 信号，读取当前终端大小，通过 `ioctl TIOCSWINSZ` 设置到 PTY master。

- [ ] **Step 4: 手动测试**

Run: `./target/debug/cw claude`（如果 claude 已安装）
Expected: 得到一个正常的 Claude CLI 交互界面，颜色正常，Ctrl+C 工作，退出后终端恢复。
备选：临时添加 debug 模式允许 `cw --raw /bin/bash` 测试基础 PTY 功能。

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(cw): I/O 中继循环 + raw mode + SIGWINCH"
```

---

### Task 8: Unix socket 服务端

**Files:**
- Modify: `apps/bridge/src-tauri/src/bin/cw.rs`

- [ ] **Step 1: 创建 Unix domain socket 监听**

在 PTY 创建后、主循环前，创建 Unix socket：

```rust
let socket_path = format!("/tmp/cw-{}.sock", session_id);
let listener = tokio::net::UnixListener::bind(&socket_path)
    .expect("cw: failed to bind unix socket");
```

- [ ] **Step 2: 在主循环中接受连接并处理消息**

每个连接读取一行 JSON，解析后根据 `type` 执行：
- `"input"` → 将 `text` 写入 PTY master fd
- `"status"` → 返回 `{alive, pid, agent}`

- [ ] **Step 3: 退出时清理 socket 文件**

在子进程退出后 `std::fs::remove_file(&socket_path)`。

- [ ] **Step 4: 手动测试**

终端 1: `./target/debug/cw /bin/bash`
终端 2: `echo '{"type":"input","text":"echo hello from remote\n"}' | nc -U /tmp/cw-<id>.sock`
Expected: 终端 1 中出现 "hello from remote"

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(cw): Unix domain socket 服务端（远程输入注入）"
```

---

### Task 9: Bridge 发现 + 注册 + 心跳

**Files:**
- Modify: `apps/bridge/src-tauri/src/bin/cw.rs`

- [ ] **Step 1: 实现 Bridge 端口扫描发现**

扫描 7860-7869，对每个端口 `GET /status`，检查响应 JSON 中包含 `bridgeId` 字段。

- [ ] **Step 2: 实现注册请求**

`POST /cw/register` 发送 `{sessionId, pid, agent, cwd, socketPath}`。

- [ ] **Step 3: 实现后台心跳循环**

每 10 秒 `POST /cw/heartbeat`。如果失败，回退到发现 + 重注册。

- [ ] **Step 4: 实现退出时注销**

`POST /cw/unregister`。

- [ ] **Step 5: 注册循环容错**

Bridge 不可用时不影响 Claude 使用，后台每 **3 秒**静默重试（与 spec 一致）。
心跳失败时回退到发现 + 重注册循环，同样 3 秒间隔。

- [ ] **Step 6: 手动集成测试**

1. 启动 Bridge
2. `./target/debug/cw claude`
3. 检查 Bridge `/status` 中出现新 session
4. 从 iOS 发送 `POST /command` 到该 session
5. 验证输入出现在终端中

- [ ] **Step 7: Commit**

```bash
git add -A && git commit -m "feat(cw): Bridge 发现 + 注册 + 心跳 + 注销"
```

---

## Phase 3: Claude JSONL Watcher

### Task 10: claude_monitor.rs 实现

**Files:**
- Create: `apps/bridge/src-tauri/src/claude_monitor.rs`
- Modify: `apps/bridge/src-tauri/src/lib.rs`

- [ ] **Step 1: 创建 claude_monitor.rs 骨架**

参照 `codex_monitor.rs` 的模式，实现：
- `claude_session_root()` → `~/.claude/projects/`
- `list_recent_claude_session_files()` → 遍历子目录，按 mtime 排序，取前 25 个
- `ClaudeFileState` 管理（offset, remainder, session_id）

- [ ] **Step 2: 实现 JSONL 行解析**

```rust
fn handle_claude_jsonl_line(
    inner: &mut BridgeInner,
    sse: &SseHub,
    file_state: &mut ClaudeFileState,
    line: &str,
    bootstrap: bool,
) {
    let Some(parsed) = serde_json::from_str::<Value>(line.trim()).ok() else { return };
    let ty = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");

    match ty {
        "user" | "assistant" => {
            let msg = parsed.get("message").cloned().unwrap_or(json!({}));
            let role = msg.get("role").and_then(|v| v.as_str()).unwrap_or("");
            let content = msg.get("content");
            // 解析 content（string 或 array of blocks）
            // 对每个 block 生成对应的 SSE 事件
            emit_chat_events(sse, file_state, role, content);
        }
        "progress" => {
            // 推送 chat-progress 事件
        }
        _ => {}
    }
}
```

- [ ] **Step 3: 实现 SSE 事件发射**

根据 content block type 推送不同 SSE 事件：
- `text` → `chat-message`
- `thinking` → `chat-thinking`
- `tool_use` → `chat-tool-call`
- `tool_result` → `chat-tool-result`

- [ ] **Step 4: 实现增量读取**

复用 `codex_monitor.rs` 的 `read_file_slice` + offset 追踪模式。

- [ ] **Step 5: 实现 `claude_monitor_tick()`**

```rust
pub async fn claude_monitor_tick(state: Arc<BridgeState>) {
    let mut inner = state.inner.write().await;
    scan_claude_session_files(&mut inner, &state.sse);
}
```

- [ ] **Step 6: 在 lib.rs 中注册 mod 和 tick 循环**

在 `lib.rs` 中：
- 添加 `mod claude_monitor;`
- 在 codex_monitor tick 循环中追加 `claude_monitor::claude_monitor_tick(b.clone()).await;`

- [ ] **Step 7: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo check`

- [ ] **Step 8: Commit**

```bash
git add -A && git commit -m "feat(bridge): Claude JSONL watcher（增量读取 + 结构化 SSE 事件）"
```

---

## Phase 4: Bridge Dashboard（cw 安装/卸载）

### Task 11: cw 安装管理 Tauri commands

**Files:**
- Modify: `apps/bridge/src-tauri/src/commands.rs`
- Modify: `apps/bridge/src-tauri/src/lib.rs`

- [ ] **Step 1: 实现 install/uninstall/status commands**

**前置步骤：配置 cw 二进制打包**

在 `tauri.conf.json` 的 `bundle` 中添加资源配置，将编译好的 `cw` 二进制纳入 app bundle：

```json
"bundle": {
  "resources": ["binaries/cw"]
}
```

构建流程中需在 `cargo build --bin cw` 后将产物复制到 `src-tauri/binaries/cw`。

**Tauri commands 实现：**

```rust
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CwInstallStatus {
    pub installed: bool,
    pub path: Option<String>,
    pub version_match: bool,
}

#[tauri::command]
pub async fn install_cw_cmd(app: tauri::AppHandle) -> Result<CwInstallStatus, String> {
    let resource = app.path().resource_dir()
        .map_err(|e| e.to_string())?
        .join("binaries/cw");
    let target = dirs::home_dir().unwrap().join(".local/bin/cw");
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::copy(&resource, &target).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755))
            .map_err(|e| e.to_string())?;
    }
    get_cw_status_cmd().await
}

#[tauri::command]
pub async fn uninstall_cw_cmd() -> Result<(), String> {
    let target = dirs::home_dir().unwrap().join(".local/bin/cw");
    std::fs::remove_file(&target).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_cw_status_cmd() -> Result<CwInstallStatus, String> {
    let target = dirs::home_dir().unwrap().join(".local/bin/cw");
    Ok(CwInstallStatus {
        installed: target.exists(),
        path: if target.exists() { Some(target.display().to_string()) } else { None },
        version_match: true, // TODO: 版本比较
    })
}
```

- [ ] **Step 2: 在 lib.rs invoke_handler 中注册新 commands**

- [ ] **Step 3: 编译验证**

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(bridge): cw 安装/卸载 Tauri IPC commands"
```

---

## Phase 5: iOS 端

### Task 12: ChatMessage 类型定义

**Files:**
- Create: `apps/mobile/src/types/chat.ts`
- Modify: `apps/mobile/src/types/events.ts`

- [ ] **Step 1: 创建 chat.ts 类型文件**

```typescript
export interface ChatMessageBase {
  id: string
  timestamp: number
  sessionId: string
}

export type ChatMessage =
  | ChatMessageBase & { type: 'user'; text: string }
  | ChatMessageBase & { type: 'assistant'; text: string }
  | ChatMessageBase & { type: 'thinking'; text: string; durationMs?: number }
  | ChatMessageBase & { type: 'tool-call'; toolName: string; toolInput: Record<string, unknown> }
  | ChatMessageBase & { type: 'tool-result'; toolUseId: string; content: string; isError?: boolean }
  | ChatMessageBase & { type: 'progress'; hookEvent: string; hookName: string }
```

- [ ] **Step 2: 在 events.ts 中新增 chat-* 事件类型**

在现有 `BridgeEvent` 联合类型中追加 chat 事件变体。

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "feat(mobile): ChatMessage 类型 + chat-* SSE 事件类型"
```

---

### Task 13: sessionStore 扩展

**Files:**
- Modify: `apps/mobile/src/stores/sessionStore.ts`

- [ ] **Step 1: 新增 chatMessages Map 和 actions**

在 `SessionState` interface 中新增：

```typescript
chatMessages: Map<string, ChatMessage[]>
appendChatMessage: (sessionId: string, msg: ChatMessage) => void
clearChatMessages: (sessionId: string) => void
```

- [ ] **Step 2: 实现 appendChatMessage（含 500 条上限）**

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "feat(mobile): sessionStore 新增 chatMessages 存储"
```

---

### Task 14: eventRouter chat 事件路由

**Files:**
- Modify: `apps/mobile/src/services/eventRouter.ts`

- [ ] **Step 1: 在 routeEvent switch 中新增 chat-* case**

```typescript
case 'chat-message': {
  const sid = targetSession(event.sessionId)
  session.appendChatMessage(sid, {
    id: `chat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: event.role === 'user' ? 'user' : 'assistant',
    text: event.text,
    sessionId: sid,
    timestamp: Date.now(),
  })
  break
}
case 'chat-thinking': { /* similar */ break }
case 'chat-tool-call': { /* similar */ break }
case 'chat-tool-result': { /* similar */ break }
```

- [ ] **Step 2: Commit**

```bash
git add -A && git commit -m "feat(mobile): eventRouter 新增 chat-* 事件路由"
```

---

### Task 15: ChatInput 组件

**Files:**
- Create: `apps/mobile/src/components/ChatInput.tsx`

- [ ] **Step 1: 实现 ChatInput 组件**

多行 `TextInput`（最大 4 行），发送按钮，调用 `bridgeService.sendCommand(text, sessionId)`。Session ended 时禁用。KeyboardAvoidingView 适配。

- [ ] **Step 2: Commit**

```bash
git add -A && git commit -m "feat(mobile): ChatInput 输入框组件"
```

---

### Task 16: ChatMessageCard + ChatMessageList 组件

**Files:**
- Create: `apps/mobile/src/components/ChatMessageCard.tsx`
- Create: `apps/mobile/src/components/ChatMessageList.tsx`

- [ ] **Step 1: 实现 ChatMessageCard**

根据消息 type 渲染不同样式：user 气泡、assistant Markdown、thinking 折叠、tool-call 卡片、tool-result 代码块。

- [ ] **Step 2: 实现 ChatMessageList**

`FlatList` 渲染 `ChatMessage[]`，自动滚动到底部。

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "feat(mobile): ChatMessageCard + ChatMessageList 组件"
```

---

### Task 17: Session 详情页改造

**Files:**
- Modify: `apps/mobile/app/session/[id].tsx`

- [ ] **Step 1: 添加 Chat/Terminal 模式切换 Tab**

在 header 下方添加两个 Tab（Chat / Terminal），用 state 控制显示哪个视图。

- [ ] **Step 2: Chat 模式集成 ChatMessageList + ChatInput**

替换只读 toolbar 为 ChatInput 组件。

- [ ] **Step 3: Terminal 模式保留现有 TerminalView**

注意：`cw` 注册的 session（Bridge 无 PTY 读句柄）应禁用 Terminal Tab。通过检查 session 来源（是否有 `pty-output` 数据或 session metadata）决定 Tab 可用性。

- [ ] **Step 4: 默认模式选择逻辑**

有 chatMessages 数据时默认 Chat，否则 Terminal。`cw` 会话强制 Chat only。

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(mobile): Session 详情页 Chat/Terminal 双模式 + 输入框"
```

---

## Phase 6: 集成测试

### Task 18: 端到端验证

- [ ] **Step 1: 完整流程测试**

1. 启动 Bridge
2. `cw claude` 在终端中启动
3. 确认 Bridge `/status` 显示 session
4. iOS 连接 Bridge，看到 session
5. iOS 发送消息 → 终端中 Claude 收到
6. Claude 回复 → iOS Chat 视图显示结构化消息
7. 权限审批 → iOS 审批 → 终端响应
8. `cw` 退出 → iOS 显示 session ended

- [ ] **Step 2: 容错测试**

1. Bridge 重启后 cw 自动重注册
2. iOS 切后台再回来 SSE 重连
3. cw 崩溃后 Bridge 超时清理

- [ ] **Step 3: Commit 最终调整**

```bash
git add -A && git commit -m "fix: 集成测试修复"
```
