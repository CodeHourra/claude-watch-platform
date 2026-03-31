# CW PTY Proxy + iOS 交互设计

> 日期: 2026-03-31
> 状态: Draft

## 目标

实现 iOS 端与 Mac 终端中已运行的 Claude CLI 的持续双向交互：

- **输入方向**：iOS 用户输入 → Bridge → PTY proxy → Claude CLI stdin
- **输出方向**：Claude CLI → JSONL 文件 → Bridge 增量解析 → SSE → iOS 结构化渲染

## 背景与动机

当前系统中，Bridge 对 hook 检测到的 Claude CLI 会话没有 PTY 句柄，无法向其 stdin 写入。iOS 端的 session 详情页是只读的。输出仅有原始 PTY 文本（含 ANSI 转义码），在移动端难以友好展示。

## 方案选型

评估了三种输入注入方案：

| 方案 | 思路 | 结论 |
|------|------|------|
| 多策略击键注入 | 检测终端环境，用 AppleScript/tmux/CGEvent 注入 | 复杂度高，每种终端一套策略，辅助功能权限 |
| **PTY 代理包装器** | `cw` 命令在终端和 Claude 之间插入透明代理层 | **选中**：终端无关，可靠，复用现有 session 体系 |
| 剪贴板中继 | 写入剪贴板 + 模拟粘贴 | 破坏剪贴板，体验粗糙 |

评估了 SSE vs WebSocket：

- SSE + HTTP POST（现有方案）在局域网 + 消息级输入频率下收益更优
- WebSocket 迁移成本高，需重建环形缓冲和断点续传机制
- **结论：沿用 SSE**

评估了 Hooks 的必要性：

- `cw` wrapper 提供 PTY 写入通道后，权限审批可通过 PTY stdin 注入（`codex_monitor.rs` 已验证）
- JSONL watcher 替代了 hook 提供的 tool-output/stop/error 等事件
- **结论：`cw` 会话不再需要 hooks**，hooks 保留为 legacy 降级方案

## 整体架构

```
┌─────────────────────────────────────────────────────────┐
│                     Mac 端                               │
│                                                          │
│   任意终端 (WezTerm/iTerm2/Terminal.app/VSCode/...)     │
│   ┌───────────────────────────────────────────┐         │
│   │  $ cw claude                              │         │
│   │  ┌─────────────────────────────────────┐  │         │
│   │  │  cw (PTY Proxy)                     │  │         │
│   │  │  ├─ 创建 PTY pair (master/slave)    │  │         │
│   │  │  ├─ spawn claude → 连接 slave 端    │  │         │
│   │  │  ├─ 用户键盘 → 透传给 claude       │  │         │
│   │  │  ├─ claude 输出 → 透传给终端        │  │         │
│   │  │  └─ Unix socket → 接收 Bridge 注入  │  │         │
│   │  └────────────┬────────────────────────┘  │         │
│   └───────────────│───────────────────────────┘         │
│                   │ Unix socket                          │
│   ┌───────────────▼───────────────────────────┐         │
│   │  Bridge (Tauri/Rust)                      │         │
│   │  ├─ cw 注册表: session → socket 映射      │         │
│   │  ├─ Claude JSONL watcher                  │         │
│   │  │   (~/.claude/projects/<key>/<sid>.jsonl)│         │
│   │  ├─ SSE Hub (环形缓冲 + fan-out)          │         │
│   │  └─ HTTP API (axum)                       │         │
│   └───────────────┬───────────────────────────┘         │
│                   │ HTTP + SSE (局域网)                   │
└───────────────────│─────────────────────────────────────┘
                    │
┌───────────────────▼─────────────────────────────────────┐
│   iOS 端 (Expo React Native)                             │
│   ├─ SSE 订阅 → 接收结构化消息事件                       │
│   ├─ POST /command → 发送用户输入                         │
│   └─ 富文本渲染 (thinking/tool_use/text/tool_result)     │
└─────────────────────────────────────────────────────────┘
```

三个核心组件：

1. **`cw` CLI**：PTY 代理 + Bridge 注册 + Unix socket 监听
2. **Bridge 扩展**：`cw` 注册管理 + Claude JSONL watcher + `cw` 安装/卸载
3. **iOS 扩展**：输入框 UI + 结构化消息渲染

## 组件 1：`cw` CLI

### 定位

轻量 Rust 二进制（~2-3MB），打包在 Bridge 的 Tauri app bundle 中。在终端和 Claude CLI 之间插入透明 PTY 代理层，为 Bridge 提供远程写入通道。

### 命令格式

```bash
cw claude                          # 等同于 claude，带远程输入能力
cw claude -p "fix the bug"         # 参数透传
cw codex                           # 支持 codex
cw --bridge 127.0.0.1:7860 claude  # 手动指定 Bridge 地址
```

### 生命周期

1. **发现 Bridge**：`--bridge` 参数 > `CW_BRIDGE` 环境变量 > 扫描端口 7860-7869
2. **创建 PTY pair**：master 由 cw 持有，slave 给 Claude 进程
3. **Spawn Claude**：连接 slave 端，透传所有参数，设置 `TERM=xterm-256color`
4. **创建 Unix socket**：路径 `/tmp/cw-<session_id>.sock`
5. **注册到 Bridge**：`POST /cw/register`
6. **主循环**（三路 select）：
   - 用户终端 stdin → PTY master → Claude
   - PTY master 输出 → 用户终端 stdout
   - Unix socket 输入 → PTY master → Claude（远程注入）
7. **Claude 退出**：`POST /cw/unregister`，清理 socket 文件，以 Claude exit code 退出

### Unix Socket 协议

```json
// Bridge → cw: 输入注入
{"type": "input", "text": "fix the login bug\n"}
// cw → Bridge: 响应
{"ok": true}

// Bridge → cw: 状态查询
{"type": "status"}
// cw → Bridge: 响应
{"alive": true, "pid": 12345, "agent": "claude"}
```

### Bridge 不可用时的行为

`cw` 不依赖 Bridge 才能工作。Bridge 不可用时 Claude 正常启动和使用，`cw` 在后台每 3 秒重试注册。Bridge 上线后自动完成注册，远程输入变为可用。

### 透明度保证

- 终端颜色、光标控制、ANSI 序列完整透传
- `SIGWINCH`（窗口大小变化）转发给 PTY
- `Ctrl+C` / `Ctrl+Z` 等信号正确传递
- exit code 与 Claude 进程一致

## 组件 2：Bridge 端扩展

### 2.1 新增 HTTP 路由

```
POST /cw/register     - cw 会话注册
POST /cw/unregister   - cw 会话注销
POST /cw/heartbeat    - cw 心跳保活
```

### 2.2 数据结构扩展

`SessionSlot`（`state.rs`）新增 `cw` 字段：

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

pub struct SessionSlot {
    // 现有字段不变
    pub id: Uuid,
    pub agent: String,
    pub cwd: PathBuf,
    pub folder_name: String,
    pub state: String,
    pub created_at: i64,
    pub pty: Option<Arc<Mutex<PtyBundle>>>,
    // 新增
    pub cw: Option<CwSession>,
}
```

Session 来源分类：

| 来源 | `pty` | `cw` | 输入能力 |
|------|-------|------|---------|
| Bridge spawn | 有 | 无 | PTY stdin 直写 |
| `cw` 注册 | 无 | 有 | Unix socket → PTY |
| Hook 检测 (legacy) | 无 | 无 | 降级 `claude -p --continue` |

### 2.3 输入转发优先级

`handle_command` 中的写入逻辑扩展：

1. 有 `pty` → 直接写 PTY stdin（Bridge spawn 的 session）
2. 有 `cw` → 写 Unix socket（`cw` 注册的 session）
3. 都没有 → 降级 one-shot `claude -p "prompt" --continue`

iOS 端调用 `POST /command` 完全不变，Bridge 内部自动选择通道。

### 2.4 心跳与超时

- `cw` 每 10 秒发送心跳
- Bridge 超过 30 秒未收到 → 标记 session `ended` → SSE 通知 iOS
- Bridge 重启后 `cw` 自动重新注册

### 2.5 Claude JSONL Watcher

新增 `claude_monitor.rs`，参照 `codex_monitor.rs` 模式。

扫描路径：`~/.claude/projects/<project-key>/<session-id>.jsonl`

增量读取逻辑：

1. 扫描 `~/.claude/projects/` 下最近修改的 JSONL 文件
2. 记录每个文件的读取偏移量（offset）
3. 读取新增部分，按行解析
4. 将 JSONL 条目转换为 SSE 事件推送

JSONL → SSE 事件映射：

| JSONL `type` | content block `type` | SSE 事件 | payload |
|---|---|---|---|
| `user` | text (string) | `chat-message` | `{role:"user", text}` |
| `user` | text (block) | `chat-message` | `{role:"user", text}` |
| `assistant` | text | `chat-message` | `{role:"assistant", text}` |
| `assistant` | thinking | `chat-thinking` | `{text, duration_ms}` |
| `assistant` | tool_use | `chat-tool-call` | `{name, input}` |
| `user` | tool_result | `chat-tool-result` | `{tool_use_id, content}` |
| `progress` | — | `chat-progress` | `{hookEvent, hookName}` |

轮询频率：每 1.5 秒一次（与 Codex monitor 一致）。

会话关联：通过 cwd → project key 映射将 JSONL 文件绑定到正确的 session。

### 2.6 `cw` 安装/卸载

Tauri IPC commands：

- `install_cw_cmd()`：从 app bundle 复制 cw 二进制到 `~/.local/bin/cw`，检查 PATH
- `uninstall_cw_cmd()`：删除 cw 二进制
- `get_cw_status_cmd()`：检查安装状态和版本匹配

## 组件 3：iOS 端扩展

### 3.1 Session 详情页改造

将只读 toolbar 替换为输入框 + 发送按钮：

```
┌──────────────────────────────────────────┐
│  ‹  C  project-a              Running    │  header
├──────────────────────────────────────────┤
│  [💬 Chat]  [🖥 Terminal]               │  模式切换
├──────────────────────────────────────────┤
│                                          │
│  用户消息 / 思考 / 工具调用 / 回复 ...    │  消息列表
│                                          │
├──────────────────────────────────────────┤
│  ┌──────────────────────────────┐  [➤]  │  输入框
│  │  Message Claude...           │        │
│  └──────────────────────────────┘        │
└──────────────────────────────────────────┘
```

### 3.2 新增组件

**`ChatInput`**：多行输入框（最大 4 行自动扩展）+ 发送按钮。调用 `bridgeService.sendCommand(text, sessionId)`。Session 结束时禁用。

**`ChatMessageList`**：替代 `TerminalView`，结构化消息渲染。

消息类型渲染规则：

| 类型 | 样式 | 交互 |
|------|------|------|
| user | 右对齐气泡，蓝色背景 | 无 |
| assistant | 左对齐，Markdown 渲染 | 可选中复制 |
| thinking | 灰色斜体，折叠面板 | 点击展开/收起 |
| tool-call | 橙色边框卡片，图标+工具名+参数 | 点击展开详情 |
| tool-result | 灰色代码块，折叠 | 点击展开完整输出 |
| progress | 小字灰色状态行 | 无 |

### 3.3 Store 扩展

`sessionStore` 新增：

```typescript
chatMessages: Map<string, ChatMessage[]>  // sessionId → 结构化消息
appendChatMessage(sessionId: string, msg: ChatMessage): void
clearChatMessages(sessionId: string): void
```

### 3.4 SSE 事件消费

`eventRouter.ts` 新增 `chat-*` 事件路由，将结构化 SSE 事件写入 `chatMessages` store。

### 3.5 双模式视图

- **Chat 模式**（默认）：结构化消息 + 输入框
- **Terminal 模式**：原始 PTY 输出（现有 `TerminalView`），保留为调试视图

有 `cw` session 且 JSONL 数据可用时默认 Chat，否则降级 Terminal。

### 3.6 权限审批

现有 `ApprovalSheet` 和 `bridgeService.respondToApproval()` 不变。变化仅在 Bridge 侧：事件来源从 hook 变为 JSONL watcher 检测，审批响应从 hook HTTP 返回变为 PTY stdin 写入。

## 时序与容错

无硬性启动顺序依赖，任意组件可独立启动：

| 场景 | 行为 |
|------|------|
| Bridge 未启动时运行 `cw` | Claude 正常工作，cw 后台重试注册 |
| iOS 先连接，无 session | 显示空状态，session 创建后实时更新 |
| Bridge 重启 | cw 重新注册，iOS SSE 自动重连 + Last-Event-ID 重放 |
| `cw` 退出/崩溃 | PTY 关闭 → Claude SIGHUP → Bridge 检测超时 → session ended |
| iOS 切后台再回来 | SSE 重连 + 环形缓冲重放，无缝恢复 |

## 不在范围内

- 逐键实时同步（当前为消息级粒度）
- Bridge spawn 的 session 改造（保持现有 PTY 直写方式）
- WebSocket 迁移（沿用 SSE + HTTP POST）
- 非 `cw` 会话的 hooks 机制变更（保留为 legacy）
