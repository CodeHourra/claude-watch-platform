# xterm.js + portable-pty 终端优化实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 xterm.js WebView 替代纯文本终端渲染，用 portable-pty 替代手动 nix PTY，用环形缓冲实现推拉同步，全面优化 iOS 端终端体验。

**Architecture:** Bridge 端用 PtyRingBuffer 替代 vt100 解析，原始 PTY 字节通过 SSE `pty-raw`（base64）推送给 iOS。iOS 端 RN 中转，通过 postMessage 将数据传给 WebView 中的 xterm.js 渲染。cw.rs 用 portable-pty 简化 PTY 管理。

**Tech Stack:** Rust (Tauri/axum, portable-pty, base64), TypeScript/React Native (Expo), xterm.js, react-native-webview

**Spec:** `docs/superpowers/specs/2026-04-01-xterm-pty-terminal-optimization-design.md`

---

## File Structure

### New Files

| File | Responsibility |
|------|---------------|
| `apps/mobile/assets/terminal.html` | xterm.js WebView 页面（内嵌 xterm.js + fit addon + RN 通信） |
| `apps/mobile/src/components/XTermWebView.tsx` | WebView 封装组件，管理 postMessage 通信和生命周期 |

### Modified Files

| File | Changes |
|------|---------|
| `apps/bridge/src-tauri/src/sessions.rs` | `bind_pty_readers` 改为调用 `cw_pty::ingest()`；`session_wait_task`/`kill_session` 中 `cw_pty_transcript`/`cw_pty_sse_buf` 改为 `pty_buffers` |
| `apps/bridge/src-tauri/Cargo.toml` | 添加 `portable-pty`、`base64`；移除 `vt100`、`lazy_static` |
| `apps/bridge/src-tauri/src/state.rs` | 新增 `PtyRingBuffer`；删除 `cw_pty_transcript`、`cw_pty_sse_buf` |
| `apps/bridge/src-tauri/src/cw_pty.rs` | 重写为环形缓冲 + pty-raw SSE；删除 vt100 解析 |
| `apps/bridge/src-tauri/src/server.rs` | 新增 `GET /session/{id}/pty-buffer`；删除 `handle_events` 中的 pty-sync |
| `apps/bridge/src-tauri/src/lib.rs` | 删除 `flush_loop` spawn |
| `apps/bridge/src-tauri/src/bin/cw.rs` | 用 portable-pty 替代 nix PTY 管理 |
| `apps/mobile/package.json` | 添加 `react-native-webview` 依赖 |
| `apps/mobile/src/components/ChatInput.tsx` | 添加等待动画状态机；删除 `appendChatMessage` 调用 |
| `apps/mobile/src/components/SessionCard.tsx` | 删除终端行预览（`session.lines` 和 `stripTerminalEscapes`） |
| `apps/mobile/app/session/[id].tsx` | 删除 TabBar；用 XTermWebView 替代 TerminalView/ChatMessageList |
| `apps/mobile/src/services/eventRouter.ts` | 添加 `pty-raw`；删除 `pty-output`/`pty-sync`/`chat-*`/`tool-output` |
| `apps/mobile/src/services/bridgeService.ts` | 新增 `fetchPtyBuffer()` 方法 |
| `apps/mobile/src/stores/sessionStore.ts` | 删除 `lines`、`chatMessages` 及相关方法 |
| `apps/mobile/src/types/session.ts` | 删除 `TerminalLine` 接口；从 `Session` 中删除 `lines` |
| `apps/mobile/src/types/events.ts` | 添加 `PtyRawEvent`；删除旧事件类型 |

### Deleted Files

| File | Reason |
|------|--------|
| `apps/mobile/src/components/TerminalView.tsx` | 被 XTermWebView 替代 |
| `apps/mobile/src/components/TerminalLine.tsx` | 不再需要 |
| `apps/mobile/src/components/ChatMessageList.tsx` | 被 xterm.js 全屏终端替代 |
| `apps/mobile/src/components/ChatMessageCard.tsx` | 不再需要 |
| `apps/mobile/src/utils/terminalText.ts` | xterm.js 原生处理 ANSI |
| `apps/mobile/src/types/chat.ts` | 不再需要 ChatMessage 类型 |

---

## Phase 1: Bridge — 环形缓冲 + 清理

### Task 1: PtyRingBuffer 数据结构

**Files:**
- Modify: `apps/bridge/src-tauri/src/state.rs`

- [ ] **Step 1: 新增 PtyRingBuffer 结构体**

在 `state.rs` 中 `CwSession` 定义之后新增：

```rust
const PTY_RING_CAPACITY: usize = 256 * 1024; // 256KB

pub struct PtyRingBuffer {
    buf: Vec<u8>,
    write_pos: usize,
    pub total_written: u64,
    wrapped: bool,
}

impl PtyRingBuffer {
    pub fn new() -> Self {
        Self {
            buf: vec![0u8; PTY_RING_CAPACITY],
            write_pos: 0,
            total_written: 0,
            wrapped: false,
        }
    }

    pub fn write(&mut self, data: &[u8]) {
        for &byte in data {
            self.buf[self.write_pos] = byte;
            self.write_pos = (self.write_pos + 1) % self.buf.len();
            if self.write_pos == 0 {
                self.wrapped = true;
            }
        }
        self.total_written += data.len() as u64;
    }

    pub fn snapshot(&self) -> (Vec<u8>, u64) {
        let mut out = Vec::new();
        if self.wrapped {
            out.extend_from_slice(&self.buf[self.write_pos..]);
            out.extend_from_slice(&self.buf[..self.write_pos]);
        } else {
            out.extend_from_slice(&self.buf[..self.write_pos]);
        }
        (out, self.total_written)
    }
}
```

- [ ] **Step 2: 替换 BridgeInner 中的旧字段**

删除 `cw_pty_transcript` 和 `cw_pty_sse_buf`，新增 `pty_buffers`：

```rust
// 删除这两行：
// pub cw_pty_transcript: HashMap<Uuid, String>,
// pub cw_pty_sse_buf: HashMap<Uuid, String>,

// 新增：
pub pty_buffers: HashMap<Uuid, PtyRingBuffer>,
```

- [ ] **Step 3: 更新 BridgeState::new() 构造函数**

删除 `cw_pty_transcript: HashMap::new()` 和 `cw_pty_sse_buf: HashMap::new()`，改为 `pty_buffers: HashMap::new()`。

- [ ] **Step 4: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo check`
Expected: 编译错误（其他文件引用了旧字段），这在后续 Task 修复

- [ ] **Step 5: Commit**

```bash
git add -A && git commit -m "feat(bridge): 新增 PtyRingBuffer 数据结构，替换旧 transcript/sse_buf"
```

---

### Task 2: 重写 cw_pty.rs

**Files:**
- Modify: `apps/bridge/src-tauri/src/cw_pty.rs`
- Modify: `apps/bridge/src-tauri/Cargo.toml`

- [ ] **Step 1: 在 Cargo.toml 中添加 base64 依赖、移除 vt100 和 lazy_static**

```toml
# 添加
base64 = "0.22"

# 删除这两行：
# vt100 = "0.15"
# lazy_static = "1"
```

- [ ] **Step 2: 完全重写 cw_pty.rs**

替换整个文件内容为：

```rust
//! cw → Bridge PTY stream: raw bytes ring buffer → base64 SSE.

use crate::server::HttpState;
use crate::state::BridgeState;
use axum::extract::ConnectInfo;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::{body::Body, extract::Path, extract::State, Json};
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
        let before = ring.total_written;
        ring.write(chunk);
        before
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(chunk);
    bridge.sse.push(
        "pty-raw",
        json!({ "b": b64, "off": start_offset }),
        Some(session_id),
    );
}

pub async fn get_buffer(
    bridge: &Arc<BridgeState>,
    session_id: Uuid,
) -> Option<(String, u64)> {
    let inner = bridge.inner.read().await;
    inner.pty_buffers.get(&session_id).map(|r| {
        let (bytes, offset) = r.snapshot();
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        (b64, offset)
    })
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

pub async fn handle_get_pty_buffer(
    Path(session_id): Path<String>,
    headers: axum::http::HeaderMap,
    State(st): State<HttpState>,
) -> impl IntoResponse {
    {
        let inner = st.bridge.inner.read().await;
        let token = headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "));
        if !crate::pairing::require_auth(&inner, token) {
            return (StatusCode::UNAUTHORIZED, Json(json!({ "error": "Unauthorized" }))).into_response();
        }
    }
    let Ok(sid) = Uuid::parse_str(&session_id) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "Invalid session ID" }))).into_response();
    };
    match get_buffer(&st.bridge, sid).await {
        Some((data, offset)) => {
            (StatusCode::OK, Json(json!({ "data": data, "offset": offset }))).into_response()
        }
        None => {
            (StatusCode::NOT_FOUND, Json(json!({ "error": "No PTY buffer for session" }))).into_response()
        }
    }
}
```

- [ ] **Step 3: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo check`
Expected: 可能仍有引用旧函数的编译错误

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(bridge): 重写 cw_pty.rs — 环形缓冲 + pty-raw SSE + pull 端点"
```

---

### Task 3: 更新 server.rs 和 lib.rs

**Files:**
- Modify: `apps/bridge/src-tauri/src/server.rs`
- Modify: `apps/bridge/src-tauri/src/lib.rs`

- [ ] **Step 1: 在 server.rs router 中添加 pty-buffer 路由**

在 `.route("/cw/pty/{session_id}", ...)` 之后添加：

```rust
.route("/session/{session_id}/pty-buffer", get(cw_pty::handle_get_pty_buffer))
```

- [ ] **Step 2: 删除 handle_events 中的 pty-sync 快照逻辑**

在 `handle_events` 函数中，删除从 `let running_sids: Vec<Uuid>` 到对应的 `}` 这段代码（约第 179-199 行的 pty-sync 快照推送）。只保留 session state 的直接推送。

- [ ] **Step 3: 删除 handle_events 中的 pty-sync 快照推送**

在 `handle_events` 函数中，删除 `let running_sids: Vec<Uuid> = inner...` 到对应 `}` 的整段代码（收集 running session IDs → 遍历推送 pty-sync 快照）。保留 session state 的直接推送逻辑。

- [ ] **Step 4: 删除 lib.rs 中的 flush_loop spawn**

在 `lib.rs` 中删除：
```rust
let b = bridge.clone();
tauri::async_runtime::spawn(async move {
    cw_pty::flush_loop(b).await;
});
```

- [ ] **Step 5: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo check`
Expected: 编译通过

- [ ] **Step 6: Commit**

```bash
git add -A && git commit -m "feat(bridge): 挂载 pty-buffer 路由，清理 pty-sync/flush_loop/tool-output"
```

---

### Task 3.5: 更新 sessions.rs（Bridge-spawn session 路径）

**Files:**
- Modify: `apps/bridge/src-tauri/src/sessions.rs`

- [ ] **Step 1: 修改 bind_pty_readers 调用 cw_pty::ingest**

将 `bind_pty_readers` 中的两个 `sse.push("pty-output", ...)` 替换为 `cw_pty::ingest()`：

```rust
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
                    crate::cw_pty::ingest(&st, session_id, &buf[..n]).await;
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
                    crate::cw_pty::ingest(&st, session_id, &buf[..n]).await;
                }
                Err(_) => break,
            }
        }
    });
}
```

- [ ] **Step 2: 更新 session_wait_task 和 kill_session 中的清理逻辑**

搜索 `cw_pty_transcript.remove` 和 `cw_pty_sse_buf.remove`（约第 304-305 行和 428-429 行），替换为：

```rust
inner.pty_buffers.remove(&session_id);
```

（每处删两行、加一行）

- [ ] **Step 3: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo check`
Expected: 编译通过

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "feat(bridge): Bridge-spawn session 共享 pty-raw 路径，清理旧字段引用"
```

---

## Phase 2: cw.rs — portable-pty 迁移

### Task 4: 添加 portable-pty 依赖

**Files:**
- Modify: `apps/bridge/src-tauri/Cargo.toml`

- [ ] **Step 1: 添加 portable-pty 和 terminal_size 依赖**

```toml
portable-pty = "0.8"
terminal_size = "0.4"
```

检查 `nix` 的使用：`cw.rs` 需要 `nix` 的 `term` feature（termios raw mode）。保留 `nix`，但将 features 缩减为仅 `"term"`：

```toml
nix = { version = "0.29", features = ["term"] }
```

- [ ] **Step 2: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo check`

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "chore(bridge): 添加 portable-pty + terminal_size 依赖"
```

---

### Task 5: 用 portable-pty 重写 cw.rs PTY 管理

**Files:**
- Modify: `apps/bridge/src-tauri/src/bin/cw.rs`

- [ ] **Step 1: 替换 imports**

删除所有 nix pty/signal/process/unistd 相关 imports（保留 `nix::sys::termios`）。添加：

```rust
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use terminal_size::{terminal_size, Width, Height};
```

- [ ] **Step 2: 删除全局 static 和信号处理函数**

删除：
- `static SIGWINCH_RECEIVED`
- `static CHILD_PID`
- `static CHILD_EXITED`
- `static CHILD_EXIT_CODE`
- `extern "C" fn handle_sigwinch`
- `extern "C" fn handle_sigchld`
- `fn get_terminal_size()` → 改用 `terminal_size` crate
- `fn set_pty_size()` → 改用 `pair.master.resize()`
- `unsafe fn borrow_fd()`
- `fn set_fd_nonblocking()`
- `fn flush_stdout_nonblock()`
- `async fn drain_stdout_pending()`
- `async fn drain_master()`

- [ ] **Step 3: 重写 main() 中的 PTY 创建和 fork**

替换 `openpty` + `fork` + `execvp` 为：

```rust
fn main() {
    // ... 参数解析保留不变 ...

    init_log_file(&session_id);
    cw_log!("[cw] session={} agent={} cwd={}", session_id, agent, cwd.display());

    let stdin_fd = std::io::stdin().as_raw_fd();
    let saved_termios = nix::sys::termios::tcgetattr(
        unsafe { std::os::fd::BorrowedFd::borrow_raw(stdin_fd) }
    ).ok();

    let (cols, rows) = terminal_size()
        .map(|(Width(w), Height(h))| (w, h))
        .unwrap_or((80, 24));

    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .expect("cw: failed to create pty");

    let mut cmd = CommandBuilder::new(&agent);
    for arg in &cli_args {
        cmd.arg(arg);
    }
    cmd.cwd(&cwd);
    cmd.env(
        "TERM",
        env::var("TERM").unwrap_or_else(|_| "xterm-256color".into()),
    );

    let mut child = pair.slave.spawn_command(cmd).expect("cw: spawn failed");
    drop(pair.slave);

    let reader = pair.master.try_clone_reader().expect("cw: clone reader");
    let writer = pair.master.try_clone_writer().expect("cw: clone writer");

    // Set raw mode
    if let Some(ref tc) = saved_termios {
        let mut raw = tc.clone();
        nix::sys::termios::cfmakeraw(&mut raw);
        let fd = unsafe { std::os::fd::BorrowedFd::borrow_raw(stdin_fd) };
        nix::sys::termios::tcsetattr(fd, nix::sys::termios::SetArg::TCSANOW, &raw).ok();
    }

    let exit_code = run_relay(
        pair.master,
        reader,
        writer,
        &mut child,
        &session_id,
        &agent,
        &cwd,
        bridge_addr.as_deref(),
    );

    // Restore terminal
    if let Some(ref tc) = saved_termios {
        let fd = unsafe { std::os::fd::BorrowedFd::borrow_raw(stdin_fd) };
        nix::sys::termios::tcsetattr(fd, nix::sys::termios::SetArg::TCSANOW, tc).ok();
    }

    process::exit(exit_code);
}
```

- [ ] **Step 4: 重写 run_relay**

```rust
fn run_relay(
    master: Box<dyn portable_pty::MasterPty + Send>,
    reader: Box<dyn std::io::Read + Send>,
    writer: Box<dyn std::io::Write + Send>,
    child: &mut Box<dyn portable_pty::Child + Send + Sync>,
    session_id: &uuid::Uuid,
    agent: &str,
    cwd: &PathBuf,
    bridge_addr: Option<&str>,
) -> i32 {
    let socket_path = format!("/tmp/cw-{}.sock", session_id);
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("cw: failed to create tokio runtime");

    rt.block_on(async {
        let (tap_tx, tap_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        let bridge_state = BridgeConnection::start(
            bridge_addr, session_id, agent, cwd, &socket_path, tap_rx,
        ).await;

        let socket_listener = {
            let _ = std::fs::remove_file(&socket_path);
            tokio::net::UnixListener::bind(&socket_path).expect("cw: bind socket")
        };

        let writer = Arc::new(std::sync::Mutex::new(writer));
        let writer_for_socket = writer.clone();

        // PTY reader → stdout + tap (in dedicated thread, since reader is blocking)
        let (pty_out_tx, mut pty_out_rx) = mpsc::unbounded_channel::<Vec<u8>>();
        std::thread::spawn(move || {
            let mut reader = reader;
            let mut buf = [0u8; 32768];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if pty_out_tx.send(buf[..n].to_vec()).is_err() {
                            break;
                        }
                    }
                    Err(_) => break,
                }
            }
        });

        // stdin → PTY writer (in dedicated thread)
        let (stdin_done_tx, mut stdin_done_rx) = mpsc::channel::<()>(1);
        let writer_for_stdin = writer.clone();
        std::thread::spawn(move || {
            use std::io::Read;
            let mut stdin = std::io::stdin();
            let mut buf = [0u8; 4096];
            loop {
                match stdin.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if let Ok(mut w) = writer_for_stdin.lock() {
                            if w.write_all(&buf[..n]).is_err() {
                                break;
                            }
                        }
                    }
                    Err(_) => break,
                }
            }
            let _ = stdin_done_tx.blocking_send(());
        });

        // SIGWINCH
        let mut sigwinch = tokio::signal::unix::signal(
            tokio::signal::unix::SignalKind::window_change(),
        ).ok();

        let mut stdout = tokio::io::stdout();
        let mut child_done = false;

        loop {
            tokio::select! {
                biased;
                data = pty_out_rx.recv() => {
                    match data {
                        Some(chunk) => {
                            use tokio::io::AsyncWriteExt;
                            let _ = stdout.write_all(&chunk).await;
                            let _ = stdout.flush().await;
                            let _ = tap_tx.send(chunk);
                        }
                        None => break, // PTY reader closed
                    }
                }
                conn = socket_listener.accept() => {
                    if let Ok((stream, _)) = conn {
                        let w = writer_for_socket.clone();
                        tokio::spawn(async move {
                            handle_socket_client_pty(stream, w).await;
                        });
                    }
                }
                Some(()) = async {
                    if let Some(ref mut sig) = sigwinch {
                        sig.recv().await
                    } else {
                        std::future::pending::<Option<()>>().await
                    }
                } => {
                    if let Some((Width(cols), Height(rows))) = terminal_size() {
                        let _ = master.resize(PtySize {
                            rows, cols, pixel_width: 0, pixel_height: 0,
                        });
                    }
                }
                _ = stdin_done_rx.recv() => {
                    // stdin closed
                }
            }

            // Check child exit non-blocking
            if let Ok(Some(status)) = child.try_wait() {
                // Drain remaining PTY output
                while let Ok(chunk) = pty_out_rx.try_recv() {
                    use tokio::io::AsyncWriteExt;
                    let _ = stdout.write_all(&chunk).await;
                    let _ = stdout.flush().await;
                    let _ = tap_tx.send(chunk);
                }
                child_done = true;
                bridge_state.shutdown().await;
                let _ = std::fs::remove_file(&socket_path);
                return status.exit_code() as i32;
            }
        }

        bridge_state.shutdown().await;
        let _ = std::fs::remove_file(&socket_path);

        if !child_done {
            match child.wait() {
                Ok(status) => status.exit_code() as i32,
                Err(_) => 1,
            }
        } else {
            0
        }
    })
}
```

- [ ] **Step 5: 更新 handle_socket_client 使用 Write trait**

重命名为 `handle_socket_client_pty` 并接受 `Arc<Mutex<Box<dyn Write + Send>>>`：

```rust
async fn handle_socket_client_pty(
    stream: tokio::net::UnixStream,
    writer: Arc<std::sync::Mutex<Box<dyn std::io::Write + Send>>>,
) {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let (reader, mut sock_writer) = stream.into_split();
    let mut lines = BufReader::new(reader).lines();

    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&line) else {
            let _ = sock_writer.write_all(b"{\"ok\":false,\"error\":\"invalid json\"}\n").await;
            continue;
        };

        let msg_type = parsed.get("type").and_then(|v| v.as_str()).unwrap_or("");

        match msg_type {
            "input" => {
                let text = parsed.get("text").and_then(|v| v.as_str()).unwrap_or("");
                match writer.lock() {
                    Ok(mut w) => {
                        match w.write_all(text.as_bytes()) {
                            Ok(_) => { let _ = sock_writer.write_all(b"{\"ok\":true}\n").await; }
                            Err(e) => {
                                let resp = format!("{{\"ok\":false,\"error\":\"{}\"}}\n", e);
                                let _ = sock_writer.write_all(resp.as_bytes()).await;
                            }
                        }
                    }
                    Err(e) => {
                        let resp = format!("{{\"ok\":false,\"error\":\"lock: {}\"}}\n", e);
                        let _ = sock_writer.write_all(resp.as_bytes()).await;
                    }
                }
            }
            "status" => {
                let resp = "{\"ok\":true,\"alive\":true}\n";
                let _ = sock_writer.write_all(resp.as_bytes()).await;
            }
            _ => {
                let _ = sock_writer.write_all(b"{\"ok\":false,\"error\":\"unknown type\"}\n").await;
            }
        }
    }
}
```

- [ ] **Step 6: 保留 BridgeConnection 和 bridge_*_loop 不变**

这些函数与 PTY 无关，只做网络通信。确认 `tap_rx` 类型兼容。

- [ ] **Step 7: 编译验证**

Run: `cd apps/bridge/src-tauri && cargo build --bin cw`
Expected: 编译通过

- [ ] **Step 8: 手动测试**

Run: `./target/debug/cw claude --help`（或 `cw /bin/bash` 测试基础 PTY）
Expected: 终端正常显示，颜色/Ctrl+C 正常

- [ ] **Step 9: Commit**

```bash
git add -A && git commit -m "feat(cw): 用 portable-pty 替代 nix PTY 管理，消除 unsafe 和全局 static"
```

---

## Phase 3: iOS — xterm.js WebView

### Task 6: 安装 react-native-webview 依赖

**Files:**
- Modify: `apps/mobile/package.json`

- [ ] **Step 1: 安装依赖**

Run: `cd apps/mobile && npx expo install react-native-webview`

- [ ] **Step 2: Commit**

```bash
git add -A && git commit -m "chore(mobile): 安装 react-native-webview 依赖"
```

---

### Task 7: 创建 terminal.html 静态资源

**Files:**
- Create: `apps/mobile/assets/terminal.html`

- [ ] **Step 1: 创建 xterm.js WebView 页面**

```html
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: #0c0c0f; }
  #terminal { width: 100%; height: 100%; }
</style>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@xterm/xterm@5/css/xterm.min.css">
</head>
<body>
<div id="terminal"></div>
<script src="https://cdn.jsdelivr.net/npm/@xterm/xterm@5/lib/xterm.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/@xterm/addon-fit@0/lib/addon-fit.min.js"></script>
<script>
(function() {
  var term = new Terminal({
    fontSize: 13,
    fontFamily: "'Menlo', 'SF Mono', 'Monaco', monospace",
    theme: {
      background: '#0c0c0f',
      foreground: '#d4d4d8',
      cursor: '#f97316',
      selectionBackground: '#f9731644',
    },
    scrollback: 5000,
    convertEol: true,
    allowProposedApi: true,
  });
  var fitAddon = new FitAddon.FitAddon();
  term.loadAddon(fitAddon);
  term.open(document.getElementById('terminal'));
  fitAddon.fit();

  function postToRN(msg) {
    if (window.ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify(msg));
    }
  }

  function b64ToUint8(b64) {
    var raw = atob(b64);
    var arr = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  window.addEventListener('message', function(e) {
    var msg;
    try { msg = JSON.parse(e.data); } catch(_) { return; }
    switch (msg.type) {
      case 'init':
        term.reset();
        if (msg.data) term.write(b64ToUint8(msg.data));
        break;
      case 'write':
        if (msg.data) term.write(b64ToUint8(msg.data));
        break;
      case 'resize':
        if (msg.cols && msg.rows) term.resize(msg.cols, msg.rows);
        break;
      case 'clear':
        term.reset();
        break;
    }
  });

  document.addEventListener('message', function(e) {
    window.dispatchEvent(new MessageEvent('message', { data: e.data }));
  });

  new ResizeObserver(function() {
    fitAddon.fit();
    postToRN({ type: 'resize', cols: term.cols, rows: term.rows });
  }).observe(document.getElementById('terminal'));

  postToRN({ type: 'ready', cols: term.cols, rows: term.rows });
})();
</script>
</body>
</html>
```

- [ ] **Step 2: Commit**

```bash
git add -A && git commit -m "feat(mobile): 创建 xterm.js WebView 静态资源 terminal.html"
```

---

### Task 8: 创建 XTermWebView 组件

**Files:**
- Create: `apps/mobile/src/components/XTermWebView.tsx`

- [ ] **Step 1: 实现 XTermWebView**

```typescript
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { bridgeService } from '@/services/bridgeService'

const TERMINAL_HTML = require('../../assets/terminal.html')

interface XTermWebViewProps {
  sessionId: string
  onReady?: () => void
  onPtyRawReceived?: () => void
}

type PtyRawListener = (b64: string) => void
const listeners = new Map<string, PtyRawListener>()

export function subscribePtyRaw(sessionId: string, fn: PtyRawListener): () => void {
  listeners.set(sessionId, fn)
  return () => { listeners.delete(sessionId) }
}

export function emitPtyRaw(sessionId: string, b64: string): void {
  listeners.get(sessionId)?.(b64)
}

export function XTermWebView({ sessionId, onReady, onPtyRawReceived }: XTermWebViewProps) {
  const webViewRef = useRef<WebView>(null)
  const [ready, setReady] = useState(false)
  const lastOffsetRef = useRef<number>(0)

  const sendToWebView = useCallback((msg: Record<string, unknown>) => {
    webViewRef.current?.postMessage(JSON.stringify(msg))
  }, [])

  const initTerminal = useCallback(async () => {
    try {
      const result = await bridgeService.fetchPtyBuffer(sessionId)
      if (result) {
        sendToWebView({ type: 'init', data: result.data })
        lastOffsetRef.current = result.offset
      } else {
        sendToWebView({ type: 'clear' })
        lastOffsetRef.current = 0
      }
    } catch {
      sendToWebView({ type: 'clear' })
    }
  }, [sessionId, sendToWebView])

  const handleMessage = useCallback((event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data)
      if (msg.type === 'ready') {
        setReady(true)
        onReady?.()
        initTerminal()
      }
    } catch { /* ignore */ }
  }, [initTerminal, onReady])

  useEffect(() => {
    if (!ready) return
    return subscribePtyRaw(sessionId, (b64) => {
      sendToWebView({ type: 'write', data: b64 })
      onPtyRawReceived?.()
    })
  }, [sessionId, ready, sendToWebView, onPtyRawReceived])

  return (
    <View style={styles.container}>
      <WebView
        ref={webViewRef}
        source={TERMINAL_HTML}
        style={styles.webview}
        onMessage={handleMessage}
        onContentProcessDidTerminate={() => {
          setReady(false)
          webViewRef.current?.reload()
        }}
        javaScriptEnabled
        originWhitelist={['*']}
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
      />
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0c0c0f' },
  webview: { flex: 1, backgroundColor: '#0c0c0f' },
})
```

- [ ] **Step 2: Commit**

```bash
git add -A && git commit -m "feat(mobile): 创建 XTermWebView 组件（postMessage 通信 + 推拉同步）"
```

---

### Task 9: bridgeService 新增 fetchPtyBuffer

**Files:**
- Modify: `apps/mobile/src/services/bridgeService.ts`

- [ ] **Step 1: 添加 fetchPtyBuffer 方法**

在 `BridgeService` 类中 `sendCommand` 方法后添加：

```typescript
async fetchPtyBuffer(sessionId: string): Promise<{ data: string; offset: number } | null> {
  return this.get<{ data: string; offset: number }>(`/session/${sessionId}/pty-buffer`)
}
```

- [ ] **Step 2: Commit**

```bash
git add -A && git commit -m "feat(mobile): bridgeService 新增 fetchPtyBuffer 方法"
```

---

### Task 10: 更新 types — events.ts 和 session.ts

**Files:**
- Modify: `apps/mobile/src/types/events.ts`
- Modify: `apps/mobile/src/types/session.ts`

- [ ] **Step 1: 更新 events.ts**

添加 `PtyRawEvent`，删除旧事件类型：

```typescript
// 删除：ToolOutputEvent, PtyOutputEvent, PtySyncEvent,
// ChatMessageEvent, ChatThinkingEvent, ChatToolCallEvent,
// ChatToolResultEvent, ChatProgressEvent

// 新增：
export interface PtyRawEvent {
  type: 'pty-raw'
  sessionId?: string
  b: string
  off: number
}

// 更新 BridgeEvent 联合类型：
export type BridgeEvent =
  | SessionEvent
  | PtyRawEvent
  | PermissionRequestEvent
  | PermissionClearedEvent
  | TaskCompleteEvent
  | StopEvent
  | ErrorEvent
```

- [ ] **Step 2: 更新 session.ts**

删除 `TerminalLine` 接口。从 `Session` 接口中删除 `lines: TerminalLine[]`。

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "feat(mobile): 更新事件类型 — 新增 pty-raw，删除旧类型"
```

---

### Task 11: 精简 sessionStore

**Files:**
- Modify: `apps/mobile/src/stores/sessionStore.ts`

- [ ] **Step 1: 删除 chatMessages 和 lines 相关代码**

从 store 中删除：
- `chatMessages: Map<string, ChatMessage[]>` 字段和初始值
- `appendChatMessage` / `clearChatMessages` 方法及其 interface 声明
- `appendLine` / `clearLines` 方法及其 interface 声明
- `isDuplicateUserByText` 和 `normalizeChatTextForDedupe` 函数
- `DEDUPE_USER_TEXT_WINDOW_MS`、`DEDUPE_USER_LOOKBACK`、`MAX_LINES`、`CHAT_MAX_MESSAGES` 常量
- `import type { ChatMessage } from '@/types/chat'`

从 `Session` 构造处（`upsertSession`）删除 `lines: []`。
从 `syncFromBridge` 中删除 `chatMessages` 相关逻辑。
从 `reset` 中删除 `chatMessages: new Map()`。

- [ ] **Step 2: 编译验证**

Run: `cd apps/mobile && npx tsc --noEmit`
Expected: 类型错误（其他文件仍引用旧方法），后续 Task 修复

- [ ] **Step 3: Commit**

```bash
git add -A && git commit -m "feat(mobile): 精简 sessionStore — 删除 lines/chatMessages 及相关方法"
```

---

### Task 12: 精简 eventRouter

**Files:**
- Modify: `apps/mobile/src/services/eventRouter.ts`

- [ ] **Step 1: 重写 eventRouter**

删除所有旧 case（`tool-output`、`pty-output`、`pty-sync`、`chat-*`）。
添加 `pty-raw` case。保留的事件移除 `appendLine` 调用。

```typescript
import { syncSessionsFromBridge } from '@/services/sessionSync'
import { useApprovalStore } from '@/stores/approvalStore'
import { useSessionStore } from '@/stores/sessionStore'
import { emitPtyRaw } from '@/components/XTermWebView'
import type { BridgeEvent } from '@/types/events'
import type { AgentType, OptionItem } from '@/types/session'

export function targetSession(sessionId?: string): string {
  return sessionId ?? '_global'
}

// 保留自原 eventRouter — 解析权限请求中的 desc/question/options
function strField(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && v.length > 0) return v
  }
  return ''
}

function parsePermissionFields(tool_input: Record<string, unknown>): {
  desc: string; question?: string; options: OptionItem[]
} {
  let desc = strField(tool_input, 'description', 'desc')
  const cmd = tool_input.command
  const fp = tool_input.file_path ?? tool_input.path
  if (!desc && typeof cmd === 'string') desc = cmd
  if (!desc && typeof fp === 'string') desc = fp
  if (!desc) desc = 'Permission required'

  let question: string | undefined
  if (Array.isArray(tool_input.questions) && tool_input.questions.length > 0) {
    const q0 = tool_input.questions[0] as Record<string, unknown>
    const qText = strField(q0, 'question', 'text', 'prompt', 'message')
    if (qText) question = qText
  }
  if (!question && typeof tool_input.question === 'string') question = tool_input.question

  let options: OptionItem[] = []
  if (Array.isArray(tool_input.options)) {
    options = tool_input.options.map((o) => {
      if (typeof o === 'string') return { label: o }
      const obj = o as Record<string, unknown>
      return { label: strField(obj, 'label', 'name') || 'Option', description: typeof obj.description === 'string' ? obj.description : undefined }
    })
  }
  if (options.length === 0) options = [{ label: 'Allow' }, { label: 'Allow All' }, { label: 'Deny' }]
  return { desc, question, options }
}

function scheduleTaskCompleteNotification(summary?: string): void {
  void import('expo-notifications').then(({ scheduleNotificationAsync }) => {
    void scheduleNotificationAsync({
      content: {
        title: 'Task complete',
        body: summary && summary.length > 0 ? summary : 'Task completed',
      },
      trigger: null,
    })
  })
}

export function routeEvent(event: BridgeEvent): void {
  const session = useSessionStore.getState()
  const approvals = useApprovalStore.getState()

  switch (event.type) {
    case 'session': {
      const id = event.sessionId
      if (!id) break
      if (event.state === 'running' || event.state === 'connected') {
        const agent = (event.agent ?? 'claude') as AgentType
        session.upsertSession({
          id,
          agent,
          cwd: event.cwd ?? '',
          folderName: event.folderName ?? id,
          activity: 'running',
        })
      } else if (event.state === 'ended') {
        void syncSessionsFromBridge().then(() => {
          const st = useSessionStore.getState()
          const s = st.sessions.get(id)
          if (!s || s.activity !== 'ended') return
        })
      }
      break
    }
    case 'pty-raw': {
      const sid = targetSession(event.sessionId)
      emitPtyRaw(sid, event.b)
      break
    }
    case 'permission-request': {
      const sid = targetSession(event.sessionId)
      const { desc, question, options } = parsePermissionFields(event.tool_input)
      const receivedAt = Date.now()
      const ttlMs = 9 * 60 * 1000
      approvals.addApproval({
        permissionId: event.permissionId,
        sessionId: sid,
        toolName: event.tool_name,
        actionSummary: desc,
        question,
        options,
        receivedAt,
        expiresAt: receivedAt + ttlMs,
      })
      break
    }
    case 'permission-cleared': {
      approvals.clearApproval(event.permissionId)
      break
    }
    case 'task-complete': {
      scheduleTaskCompleteNotification(event.summary)
      break
    }
    case 'stop': {
      const sid = targetSession(event.sessionId)
      session.setActivity(sid, 'idle')
      break
    }
    case 'error': {
      console.warn('[eventRouter] error:', event.error)
      break
    }
  }
}
```

- [ ] **Step 2: Commit**

```bash
git add -A && git commit -m "feat(mobile): 精简 eventRouter — 新增 pty-raw，删除所有旧事件处理"
```

---

### Task 13: 改造 ChatInput 等待动画

**Files:**
- Modify: `apps/mobile/src/components/ChatInput.tsx`

- [ ] **Step 1: 添加等待动画状态机**

替换整个文件，添加 `waiting` 状态和脉冲动画：

```typescript
import React, { useState, useCallback, useRef, useEffect } from 'react'
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  ActivityIndicator,
} from 'react-native'
import { bridgeService } from '@/services/bridgeService'

type InputState = 'idle' | 'sending' | 'waiting' | 'disabled'

interface ChatInputProps {
  sessionId: string
  disabled?: boolean
  waitingRef?: React.MutableRefObject<{ clearWaiting: () => void } | null>
}

export function ChatInput({ sessionId, disabled, waitingRef }: ChatInputProps) {
  const [text, setText] = useState('')
  const [inputState, setInputState] = useState<InputState>(disabled ? 'disabled' : 'idle')
  const inputRef = useRef<TextInput>(null)
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>()
  const pulseAnim = useRef(new Animated.Value(0.3)).current

  useEffect(() => {
    if (disabled) setInputState('disabled')
    else if (inputState === 'disabled') setInputState('idle')
  }, [disabled])

  useEffect(() => {
    if (inputState === 'waiting') {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1, duration: 800, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 0.3, duration: 800, useNativeDriver: true }),
        ]),
      )
      loop.start()
      return () => loop.stop()
    }
  }, [inputState, pulseAnim])

  const clearWaiting = useCallback(() => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    setInputState((s) => (s === 'waiting' ? 'idle' : s))
  }, [])

  useEffect(() => {
    if (waitingRef) waitingRef.current = { clearWaiting }
  }, [waitingRef, clearWaiting])

  const canSend = text.trim().length > 0 && inputState === 'idle'

  const handleSend = useCallback(async () => {
    const trimmed = text.trim()
    if (!trimmed || inputState !== 'idle') return

    setInputState('sending')
    setText('')
    try {
      await bridgeService.sendCommand(trimmed, sessionId)
      setInputState('waiting')
      timeoutRef.current = setTimeout(() => {
        setInputState((s) => (s === 'waiting' ? 'idle' : s))
      }, 30_000)
    } catch {
      setText(trimmed)
      setInputState('idle')
    }
  }, [text, sessionId, inputState])

  const isEditable = inputState === 'idle'

  return (
    <View style={styles.container}>
      {inputState === 'waiting' ? (
        <Animated.View style={[styles.waitingBar, { opacity: pulseAnim }]}>
          <View style={styles.waitingDots}>
            <View style={[styles.dot, { backgroundColor: '#f97316' }]} />
            <View style={[styles.dot, { backgroundColor: '#f97316', opacity: 0.6 }]} />
            <View style={[styles.dot, { backgroundColor: '#f97316', opacity: 0.3 }]} />
          </View>
          <Text style={styles.waitingText}>Sent to Claude...</Text>
        </Animated.View>
      ) : (
        <TextInput
          ref={inputRef}
          style={[styles.input, !isEditable && styles.inputDisabled]}
          value={text}
          onChangeText={setText}
          placeholder={inputState === 'disabled' ? 'Session ended' : 'Message Claude...'}
          placeholderTextColor="#52525b"
          multiline
          maxLength={8000}
          numberOfLines={1}
          editable={isEditable}
          returnKeyType="default"
          blurOnSubmit={false}
          textAlignVertical="center"
        />
      )}
      <Pressable
        style={[styles.sendBtn, !canSend && styles.sendBtnDisabled]}
        onPress={handleSend}
        disabled={!canSend}
        hitSlop={8}
      >
        {inputState === 'sending' ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <Text style={[styles.sendIcon, !canSend && styles.sendIconDisabled]}>➤</Text>
        )}
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#27272a',
    backgroundColor: '#0c0c0f',
  },
  input: {
    flex: 1,
    backgroundColor: '#18181b',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: Platform.select({ ios: 10, default: 8 }),
    color: '#fafafa',
    fontSize: 15,
    maxHeight: 100,
    borderWidth: 1,
    borderColor: '#27272a',
  },
  inputDisabled: { opacity: 0.5 },
  waitingBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#18181b',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: Platform.select({ ios: 12, default: 10 }),
    gap: 8,
    borderWidth: 1,
    borderColor: '#f9731633',
  },
  waitingDots: { flexDirection: 'row', gap: 4 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  waitingText: { color: '#71717a', fontSize: 13 },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#f97316',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: Platform.select({ ios: 1, default: 0 }),
  },
  sendBtnDisabled: { backgroundColor: '#27272a' },
  sendIcon: { color: '#fff', fontSize: 16, fontWeight: '700' },
  sendIconDisabled: { color: '#52525b' },
})
```

- [ ] **Step 2: Commit**

```bash
git add -A && git commit -m "feat(mobile): ChatInput 等待动画状态机（idle/sending/waiting/disabled）"
```

---

### Task 14: 改造 Session 详情页

**Files:**
- Modify: `apps/mobile/app/session/[id].tsx`

- [ ] **Step 1: 删除 TabBar，替换为 XTermWebView**

```typescript
import React, { useCallback, useRef } from 'react'
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { useLocalSearchParams, router } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSessionStore } from '@/stores/sessionStore'
import { ApprovalSheet } from '@/components/ApprovalSheet'
import { XTermWebView } from '@/components/XTermWebView'
import { ChatInput } from '@/components/ChatInput'
import type { AgentType, SessionActivity } from '@/types/session'

const agentConfig: Record<AgentType, { letter: string; color: string }> = {
  claude: { letter: 'C', color: '#f97316' },
  codex: { letter: 'X', color: '#8b5cf6' },
  gemini: { letter: 'G', color: '#22d3ee' },
}

const activityLabels: Record<
  SessionActivity,
  { label: string; bg: string; fg: string }
> = {
  running: { label: 'Running', bg: '#166534', fg: '#4ade80' },
  waitingApproval: { label: 'Approval', bg: '#92400e', fg: '#fbbf24' },
  ended: { label: 'Ended', bg: '#3f3f46', fg: '#a1a1aa' },
  idle: { label: 'Idle', bg: '#27272a', fg: '#71717a' },
}

function StatusBadge({ activity }: { activity: SessionActivity }) {
  const { label, bg, fg } = activityLabels[activity]
  return (
    <View style={[styles.badge, { backgroundColor: bg }]}>
      <Text style={[styles.badgeText, { color: fg }]}>{label}</Text>
    </View>
  )
}

function AgentIcon({ agent }: { agent: AgentType }) {
  const { letter, color } = agentConfig[agent]
  return (
    <View style={[styles.agentIcon, { backgroundColor: color + '20' }]}>
      <Text style={[styles.agentLetter, { color }]}>{letter}</Text>
    </View>
  )
}

export default function SessionDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const insets = useSafeAreaInsets()
  const session = useSessionStore(
    useCallback((s) => s.sessions.get(id ?? ''), [id]),
  )
  const isEnded = session?.activity === 'ended'
  const waitingRef = useRef<{ clearWaiting: () => void } | null>(null)

  if (!session) {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.emptyContainer}>
          <Text style={styles.emptyText}>Session not found</Text>
          <Pressable onPress={() => router.back()} style={styles.backBtn}>
            <Text style={styles.backBtnText}>‹ Back</Text>
          </Pressable>
        </View>
        {id ? <ApprovalSheet sessionId={id} /> : null}
      </View>
    )
  }

  return (
    <KeyboardAvoidingView
      style={[styles.root, { paddingTop: insets.top }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={0}
    >
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12}>
          <Text style={styles.backArrow}>‹</Text>
        </Pressable>
        <AgentIcon agent={session.agent} />
        <View style={styles.headerInfo}>
          <Text style={styles.displayName} numberOfLines={1}>
            {session.displayName}
          </Text>
          <Text style={styles.cwd} numberOfLines={1}>
            {session.cwd}
          </Text>
        </View>
        <StatusBadge activity={session.activity} />
      </View>

      <XTermWebView
        sessionId={session.id}
        onPtyRawReceived={() => waitingRef.current?.clearWaiting()}
      />

      <View style={{ paddingBottom: Math.max(insets.bottom, 8) }}>
        <ChatInput sessionId={session.id} disabled={isEnded} waitingRef={waitingRef} />
      </View>

      <ApprovalSheet sessionId={id ?? ''} />
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0c0c0f' },
  emptyContainer: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 16 },
  emptyText: { color: '#71717a', fontSize: 16 },
  backBtn: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8, backgroundColor: '#27272a' },
  backBtnText: { color: '#f97316', fontSize: 14, fontWeight: '600' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#27272a',
  },
  backArrow: { color: '#f97316', fontSize: 28, fontWeight: '300', lineHeight: 28 },
  agentIcon: { width: 24, height: 24, borderRadius: 6, justifyContent: 'center', alignItems: 'center' },
  agentLetter: { fontSize: 13, fontWeight: '700' },
  headerInfo: { flex: 1, marginLeft: 2 },
  displayName: { color: '#fafafa', fontSize: 15, fontWeight: '600' },
  cwd: {
    color: '#71717a',
    fontSize: 10,
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
    marginTop: 1,
  },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10 },
  badgeText: { fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
})
```

- [ ] **Step 2: Commit**

```bash
git add -A && git commit -m "feat(mobile): Session 详情页改造 — xterm.js 全屏终端 + 等待动画联动"
```

---

### Task 14.5: 更新 SessionCard 移除终端预览

**Files:**
- Modify: `apps/mobile/src/components/SessionCard.tsx`

- [ ] **Step 1: 删除终端行预览**

删除 `import { stripTerminalEscapes } from '@/utils/terminalText'`。
删除 `const lastLine = session.lines...` 行。
删除 `{lastLine && (...)}` JSX 块和 `previewContainer` / `previewText` 样式。

SessionCard 只显示 agent 图标、displayName、cwd、状态 badge。

- [ ] **Step 2: Commit**

```bash
git add -A && git commit -m "feat(mobile): SessionCard 移除终端行预览"
```

---

### Task 15: 删除旧文件

**Files:**
- Delete: `apps/mobile/src/components/TerminalView.tsx`
- Delete: `apps/mobile/src/components/TerminalLine.tsx`
- Delete: `apps/mobile/src/components/ChatMessageList.tsx`
- Delete: `apps/mobile/src/components/ChatMessageCard.tsx`
- Delete: `apps/mobile/src/utils/terminalText.ts`
- Delete: `apps/mobile/src/types/chat.ts`

- [ ] **Step 1: 删除所有旧文件**

```bash
cd apps/mobile && rm -f \
  src/components/TerminalView.tsx \
  src/components/TerminalLine.tsx \
  src/components/ChatMessageList.tsx \
  src/components/ChatMessageCard.tsx \
  src/utils/terminalText.ts \
  src/types/chat.ts
```

- [ ] **Step 2: 清理残留 import**

搜索所有文件中对已删除模块的 import，确认已在前面的 Task 中修正（主要是 `eventRouter.ts`、`sessionStore.ts`、`session/[id].tsx`）。

- [ ] **Step 3: 编译验证**

Run: `cd apps/mobile && npx tsc --noEmit`
Expected: 编译通过

- [ ] **Step 4: Commit**

```bash
git add -A && git commit -m "chore(mobile): 删除旧组件（TerminalView/ChatMessageList/terminalText 等）"
```

---

## Phase 4: 集成验证

### Task 16: 全量编译 + 端到端验证

- [ ] **Step 1: Bridge Rust 编译**

Run: `cd apps/bridge/src-tauri && cargo build`
Expected: 编译通过

- [ ] **Step 2: cw 二进制编译**

Run: `cd apps/bridge/src-tauri && cargo build --bin cw`
Expected: 编译通过

- [ ] **Step 3: Mobile TypeScript 编译**

Run: `cd apps/mobile && npx tsc --noEmit`
Expected: 编译通过

- [ ] **Step 4: 端到端流程验证**

1. 启动 Bridge（`make dev` 或 Tauri 启动）
2. `cw claude` 在终端中启动
3. 确认 Bridge `/status` 显示 session
4. iOS 连接 Bridge，看到 session
5. 进入 Session 详情页 → xterm.js 渲染终端内容
6. iOS 发送消息 → 输入栏显示等待动画 → Claude 响应后恢复
7. 断线重连 → 自动 pull pty-buffer 恢复终端状态

- [ ] **Step 5: 最终 Commit**

```bash
git add -A && git commit -m "fix: 集成验证修复"
```
