# xterm.js + portable-pty 终端优化设计

> 日期: 2026-04-01
> 状态: Draft
> 前置: `docs/superpowers/specs/2026-03-31-cw-pty-proxy-ios-interaction-design.md`

## 目标

优化 CW 终端输出架构，使 iOS 端获得与 Mac 终端一致的完整终端渲染体验：

- **渲染升级**：用 xterm.js WebView 替代当前的纯文本 FlashList，完整保留 ANSI 颜色、光标、diff 高亮
- **PTY 简化**：用 portable-pty 替代手动 nix PTY 管理，减少 unsafe 代码和维护负担
- **数据流优化**：原始 PTY 字节直达 xterm.js，去除中间 vt100 解析和 ANSI 剥离
- **推拉同步**：环形缓冲 + SSE 实时推送，支持断线恢复和 App 生命周期切换
- **输入体验**：独立输入栏 + 发送等待动画，清晰的状态反馈

## 架构变化

### 当前数据流（Before）

```
PTY raw bytes → cw (nix fork/exec) → POST /cw/pty (4B framed)
→ Bridge vt100 解析器 → 干净文本行 → SSE "pty-output"
→ iOS stripTerminalEscapes() → FlashList 纯文本
```

三层中间处理，丢失颜色、光标、滚动信息。

### 优化后数据流（After）

```
PTY raw bytes → cw (portable-pty) → POST /cw/pty (4B framed)
→ Bridge 环形缓冲 (256KB) → SSE "pty-raw" (base64)
→ iOS RN → postMessage(base64) → WebView xterm.js.write()
```

零中间处理，原始字节直达 xterm.js。

### 输入路径（不变）

```
iOS 输入栏 → bridgeService.sendCommand()
→ Bridge POST /command → Unix socket → cw → PTY stdin → Claude
```

### Bridge-spawn session 路径

Bridge 直接 spawn 的 session（PTY 在 Bridge 进程内），其 PTY 读取同样调用 `ingest()` 写入 `PtyRingBuffer` 并推 `pty-raw` SSE。两种 session 来源共享同一条渲染路径，iOS 端无需区分。

## 组件 1：Bridge 端改造

### 1.1 删除项

| 删除 | 原因 |
|------|------|
| vt100 解析器（`cw_pty.rs` 中的 `ScreenState`、`SCREENS`） | xterm.js 接管渲染 |
| `pty-output` SSE 事件 | 被 `pty-raw` 替代 |
| `pty-sync` SSE 事件 | 重连走 pull 端点 |
| `cw_pty_transcript: HashMap<Uuid, String>` | 被 `PtyRingBuffer` 替代 |
| `cw_pty_sse_buf` | 不再需要 |
| `get_screen_snapshot()` | pull 走环形缓冲 |
| `flush_loop` 中的 vt100 diff 逻辑 | ingest 时直接推 SSE |
| `vt100` crate 依赖 | 从 Cargo.toml 移除 |
| `claude_monitor.rs`（JSONL watcher） | 其输出（`chat-*` 事件）已全部删除，无消费者；如已实现则移除，如未实现则跳过 |
| `chat-*` SSE 事件类型（`chat-message`, `chat-thinking`, `chat-tool-call`, `chat-tool-result`, `chat-progress`） | xterm.js 直接渲染终端输出，不再需要结构化消息 |

### 1.2 新增 PtyRingBuffer

在 `state.rs` 中新增：

```rust
pub struct PtyRingBuffer {
    buf: Vec<u8>,        // 固定 256KB
    write_pos: usize,    // 环形写入位置
    total_written: u64,  // 自启动以来总写入字节数（用于 offset 追踪）
    wrapped: bool,       // 是否已环绕
}
```

在 `BridgeInner` 中：
- 删除 `cw_pty_transcript`
- 新增 `pty_buffers: HashMap<Uuid, PtyRingBuffer>`

`PtyRingBuffer` 方法：
- `write(data: &[u8])` — 环形写入，更新 write_pos 和 total_written
- `snapshot() -> (Vec<u8>, u64)` — 返回按时间顺序排列的缓冲内容 + 当前 total_written

### 1.3 cw_pty.rs 精简

```rust
pub async fn ingest(bridge: &Arc<BridgeState>, session_id: Uuid, chunk: &[u8]) {
    if chunk.is_empty() { return; }
    let start_offset = {
        let mut inner = bridge.inner.write().await;
        let ring = inner.pty_buffers.entry(session_id).or_insert_with(PtyRingBuffer::new);
        let before = ring.total_written;
        ring.write(chunk);
        before  // 写入前的偏移，用于 iOS 端衔接判断
    };
    let b64 = base64::engine::general_purpose::STANDARD.encode(chunk);
    bridge.sse.push("pty-raw", json!({ "b": b64, "off": start_offset }), Some(session_id));
}

pub async fn get_buffer(bridge: &Arc<BridgeState>, session_id: Uuid) -> Option<(Vec<u8>, u64)> {
    let inner = bridge.inner.read().await;
    inner.pty_buffers.get(&session_id).map(|r| r.snapshot())
}
```

- `flush_loop` 删除（ingest 时即时推送，无需定时 diff）
- `handle_cw_pty_stream` 保留，内部改为调用精简后的 `ingest`

### 1.4 新增 HTTP 端点

`GET /session/{id}/pty-buffer`：

```json
// Response 200
{
  "data": "<base64 encoded raw PTY bytes>",
  "offset": 1048576
}

// Response 404（session 不存在或无缓冲）
{ "error": "No PTY buffer for session" }
```

- 复用现有 Bearer token 校验
- 返回环形缓冲中所有有效数据的 base64 编码 + 当前 offset

### 1.5 Session 列表预览

不再显示终端文本摘要。SessionCard 只显示：
- Agent 类型图标
- 文件夹名
- 运行状态
- 时间戳

## 组件 2：cw.rs 重构（portable-pty）

### 2.1 依赖变更

```toml
# Cargo.toml
[dependencies]
portable-pty = "0.8"

# 删除 nix 的 PTY 相关 features（如果 nix 仅用于 PTY，可完全移除）
# nix 如仍需用于 termios raw mode，保留 "term" feature
```

### 2.2 PTY 创建和子进程管理

替换 ~200 行手动 PTY/fork/exec 代码：

```rust
let pty_system = portable_pty::native_pty_system();
let pair = pty_system.openpty(PtySize {
    rows: ws.ws_row,
    cols: ws.ws_col,
    pixel_width: 0,
    pixel_height: 0,
})?;

let mut cmd = CommandBuilder::new(&agent);
for arg in &cli_args {
    cmd.arg(arg);
}
cmd.cwd(&cwd);
cmd.env("TERM", env::var("TERM").unwrap_or_else(|_| "xterm-256color".into()));

let mut child = pair.slave.spawn_command(cmd)?;
let mut reader = pair.master.try_clone_reader()?;
let mut writer = pair.master.try_clone_writer()?;
```

### 2.3 删除项

| 删除 | 替代 |
|------|------|
| `SIGWINCH_RECEIVED: AtomicBool` | `pair.master.resize(PtySize{..})` |
| `CHILD_PID / CHILD_EXITED / CHILD_EXIT_CODE` 全局 static | `child.wait()` / `child.try_wait()` |
| `handle_sigwinch` / `handle_sigchld` extern C 函数 | tokio signal + portable-pty API |
| `get_terminal_size()` / `set_pty_size()` ioctl | `terminal_size` crate + `PtySize` |
| `set_fd_nonblocking()` / `flush_stdout_nonblock()` | tokio `AsyncRead`/`AsyncWrite` |
| `drain_master()` / `drain_stdout_pending()` | 标准异步 IO |
| `unsafe { fork() }` / `setsid()` / `dup2()` / `execvp()` | `pair.slave.spawn_command()` |
| `borrow_fd()` unsafe helper | 不需要 |

### 2.4 SIGWINCH 处理

```rust
let mut sigwinch = tokio::signal::unix::signal(SignalKind::window_change())?;
// 在 select 中：
_ = sigwinch.recv() => {
    let (cols, rows) = terminal_size::terminal_size()
        .map(|(w, h)| (w.0, h.0))
        .unwrap_or((80, 24));
    pair.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })?;
}
```

### 2.5 termios raw mode

portable-pty 不管理用户终端的 raw mode，这部分保留：

```rust
let saved = termios::tcgetattr(stdin)?;
let mut raw = saved.clone();
termios::cfmakeraw(&mut raw);
termios::tcsetattr(stdin, SetArg::TCSANOW, &raw)?;
// ... relay loop ...
termios::tcsetattr(stdin, SetArg::TCSANOW, &saved)?;
```

这是唯一保留的底层操作。

### 2.6 保留不变

- Bridge 连接管理（`BridgeConnection`、discover/register/heartbeat/unregister）
- Unix socket 服务端（`handle_socket_client`）
- 日志系统（`cw_log!`）
- 参数解析

### 2.7 预估效果

| 指标 | Before | After |
|------|--------|-------|
| cw.rs 行数 | ~890 | ~500 |
| unsafe 块 | 8+ | 1（termios） |
| 信号处理全局 static | 4 | 0 |

## 组件 3：iOS 端改造

### 3.1 删除项

| 删除 | 原因 |
|------|------|
| `components/TerminalView.tsx` | 被 xterm.js WebView 替代 |
| `components/TerminalLine.tsx` | 不再需要 |
| `components/ChatMessageList.tsx` | 全屏终端替代 Chat 模式 |
| `components/ChatMessageCard.tsx` | 不再需要 |
| `utils/terminalText.ts` | xterm.js 原生处理 ANSI |
| `types/chat.ts` | 不再需要 ChatMessage 类型 |
| Session 详情页 TabBar | 只有一个视图 |
| sessionStore 中 `chatMessages` Map | 不再需要 |
| sessionStore 中 `lines: TerminalLine[]` | 不再需要 |
| sessionStore 中 `appendLine` / `clearLines` / `appendChatMessage` / `clearChatMessages` | 不再需要 |
| eventRouter 中 `pty-output` / `pty-sync` / `chat-*` 所有 case | 被 `pty-raw` 替代 |

### 3.2 新增 xterm.js WebView

创建 `assets/terminal.html`，内嵌：
- xterm.js（从 CDN 或打包到 assets）
- xterm-addon-fit（自动适配容器尺寸）
- RN ↔ WebView 通信逻辑

**RN → WebView 消息协议**：

```typescript
type ToTerminal =
  | { type: 'init'; data: string }    // base64 环形缓冲全量，初始化回放
  | { type: 'write'; data: string }   // base64 PTY 增量块
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'clear' }
```

**WebView → RN 消息协议**：

```typescript
type FromTerminal =
  | { type: 'ready' }                                // 加载完成
  | { type: 'resize'; cols: number; rows: number }   // fit 计算的尺寸
```

### 3.3 Session 详情页结构

```
┌──────────────────────────────────────────┐
│  ‹  C  project-a              Running    │  header（保留）
├──────────────────────────────────────────┤
│                                          │
│         xterm.js WebView                 │  全屏终端
│         （完整 ANSI 渲染）                │
│                                          │
├──────────────────────────────────────────┤
│  ┌──────────────────────────────┐  [➤]  │  输入栏
│  │  Message Claude...           │        │
│  └──────────────────────────────┘        │
└──────────────────────────────────────────┘
```

- 无 TabBar
- ApprovalSheet 作为覆盖层保留

### 3.4 输入栏等待动画

状态机：

```
idle → sending → waiting → idle
 │                           ↑
 └── (session ended) ──→ disabled
```

- **idle**：正常输入框 + 橙色发送按钮
- **sending**：发送按钮变为 spinner（HTTP 请求中）
- **waiting**：输入框显示脉冲圆点动画 + "Sent to Claude..."，输入禁用
- **idle 恢复**：收到下一个 `pty-raw` 事件（Claude 开始响应）
- **超时恢复**：30 秒无 `pty-raw` → 自动恢复 idle + 提示
- **disabled**：session ended 时输入栏灰化

### 3.5 eventRouter 变更

```typescript
// 新增
case 'pty-raw': {
  emitPtyRaw(event.sessionId, event.b)
  break
}

// 删除
// 'pty-output', 'pty-sync'
// 'chat-message', 'chat-thinking', 'chat-tool-call', 'chat-tool-result', 'chat-progress'

// 保留不变（移除 appendLine 调用，仅保留核心逻辑）
// 'session' → upsertSession / setActivity
// 'permission-request' → approvals.addApproval()（不再 appendLine）
// 'permission-cleared' → approvals.clearApproval()
// 'task-complete' → scheduleNotification()（不再 appendLine）
// 'stop' → setActivity('idle')（不再 appendLine）
// 'error' → console.warn（不再 appendLine）
```

`emitPtyRaw` 通过 EventEmitter 或 Zustand 通知当前 Session 页的 WebView。

Bridge 侧 `/hooks/*` 路由保留不变，作为 `permission-request`、`task-complete`、`stop` 等事件的来源。

### 3.6 sessionStore 精简

Session 对象只保留元信息：

```typescript
interface Session {
  id: string
  agent: AgentType
  cwd: string
  folderName: string
  displayName: string
  activity: SessionActivity
  startedAt: number
  endedAt?: number
  pendingApprovals: string[]
  meta?: Record<string, unknown>
}
```

删除 `lines`、`chatMessages` 及其所有操作方法。

## 推拉同步机制

### Pull（初始化/重连）

iOS 打开 Session 页或 SSE 重连后：

1. WebView 加载完成 → 发送 `{ type: 'ready' }`
2. RN 调 `GET /session/{id}/pty-buffer` → 拿到 `{ data, offset }`
3. `postMessage({ type: 'init', data })` → xterm.js 回放缓冲内容
4. 记录 `lastOffset = offset`

### Push（实时）

SSE `pty-raw` 事件持续到达：

```json
{ "b": "<base64 chunk>", "off": 102400 }
```

- `off == lastOffset` → 正常衔接，write 到 xterm.js，`lastOffset += len(decode(b))`
- `off > lastOffset` → 有间隙（丢了数据），重新 pull pty-buffer
- `off < lastOffset` → 重复，丢弃

`off` 是该块写入前的 `total_written` 值。Pull 返回的 `offset` 是写入后的 `total_written`。
因此 Pull 后 `lastOffset = offset`，紧接着的 SSE `off` 正好等于 `lastOffset`，无缝衔接。

### 生命周期

| 场景 | 行为 |
|------|------|
| App 切后台 | SSE 断开，WebView 可能被回收 |
| App 回前台 | SSE 自动重连 → 如在 Session 页，pull + init xterm.js |
| WebView 被 iOS 回收 | 检测 `onContentProcessDidTerminate` → 重新加载 → pull + init |
| 网络断开 | 输入栏禁用，显示连接丢失提示 |
| 网络恢复 | SSE 重连 → pull → 恢复 |
| 等待中 SSE 断线 | 输入栏立即恢复 idle |
| Session ended | 输入栏 disabled，终端内容保留可查看 |

### 环形缓冲清理

- Session ended 时不立即清理缓冲
- Session 从 sessions map 移除时一并清理 pty_buffers
- Bridge 重启 → 缓冲丢失 → pull 返回空 → xterm.js 空屏

## 不在范围内

- xterm.js 内直接键入（逐键透传）
- WebView 直连 Bridge（所有网络通信经 RN 中转）
- vt100 服务端解析（完全移除）
- Chat 结构化消息视图（被 xterm.js 全屏终端替代）
- WebSocket 迁移（沿用 SSE + HTTP）
- 跨平台 cw（portable-pty 仅用于 API 简化，不追求 Windows 支持）
