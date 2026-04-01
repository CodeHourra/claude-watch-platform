---
name: cw session fixes
overview: "Fix 4 issues: cw PTY rendering speed, duplicate session creation on iOS input, chat UI improvements (optimistic update, markdown, hide Terminal tab), and history display."
todos:
  - id: t1
    content: cw PTY 非阻塞 + drain 优化 (cw.rs)
    status: completed
  - id: t2
    content: 阻止 one-shot spawn 在 cw 会话上触发 (server.rs)
    status: completed
  - id: t3
    content: Chat 发送后乐观更新 (ChatInput.tsx)
    status: completed
  - id: t4
    content: Markdown 渲染 (ChatMessageCard.tsx)
    status: completed
  - id: t5
    content: 移除 Terminal tab，仅保留 Chat ([id].tsx)
    status: completed
  - id: t6
    content: 加载 JSONL 历史消息 (claude_monitor.rs)
    status: completed
isProject: false
---

# CW Session + iOS Chat 修复计划

---

## 问题分析

### 问题 1: cw 输出渲染慢

`cw.rs` 的 relay 循环有三个性能问题：

- PTY master fd 和 stdin 未设置 `O_NONBLOCK`，与 `AsyncFd` 约定不符
- 每次 `readable()` 只读一次就 `clear_ready()`，高吞吐时不能读干净缓冲区
- 对 stdout 使用阻塞式 `nix::unistd::write`，可能卡住 tokio worker

修复：设置 `O_NONBLOCK`，在 guard 内循环读到 `EAGAIN`，增大 buffer。

### 问题 2: iOS 输入导致重复会话

根因链路：

1. cw heartbeat 每 10s 一次，但 Bridge 30s 超时检查会清掉 cw 字段并标记 session "ended"
2. cw 重新 re-discover 并 re-register，但使用 `sessions.insert()` 覆盖已存在的 slot——如果 heartbeat timeout 已经把它标记为 ended
3. 下次 iOS 发命令时，如果恰好在 cw 被清掉的窗口期：`slot.cw == None` → 走 one-shot `claude -p` spawn 路径（`server.rs:395-484`）
4. one-shot spawn 触发 Claude 写新 JSONL 文件 → `claude_monitor` 创建第三个会话

此外 one-shot spawn 路径本身就不该在 cw 会话上触发。当 `no_pty && cw.is_none()` 且会话是 cw 类型时，应该返回错误而不是 spawn 新进程。

修复方案：

- `handle_command` 中当 `no_pty && cw.is_none()` 时，检查 session 是否原本是 cw 管理的（可通过 agent == "claude" && state == "ended" 判断），返回重试提示而非 spawn
- 更好的方案：cw re-register 时恢复 state 为 "running"（当前 `cw_routes.rs:106-126` 的 `insert` 已经会覆盖，但需要确保 heartbeat timeout 不会在 cw 自动恢复前触发）

最简修复：在 `handle_command` 的 `no_pty` 分支，如果 `cw.is_none()` 就直接返回错误，不再 fall through 到 one-shot spawn。

### 问题 3: Chat UI 缺陷

三个子问题：

- **用户消息不立即显示**：`ChatInput.tsx` 发送时不做乐观更新，依赖 SSE 推送。但 cw 通道下用户消息写入 PTY，JSONL watcher 解析有延迟。修复：发送时立即 `appendChatMessage` 添加用户消息。
- **不支持 Markdown**：`ChatMessageCard.tsx` 所有文本用纯 `Text` 渲染。需要加入 markdown 渲染库。
- **分类型渲染已实现**（user/assistant/thinking/tool-call/tool-result/progress 各有样式），无需修改。

### 问题 4: 隐藏 Terminal，显示历史

- 当前 `[id].tsx` 已有逻辑：`isCwSession` 时 Terminal tab 禁用。如果还能切过去说明判断条件不对。直接移除 Terminal tab 和 `TerminalView`，仅保留 Chat。
- 历史消息：当前 `claude_monitor.rs::initialize_claude_session_file` bootstrap 阶段会跳过 chat 事件（`if bootstrap { return; }`）。改为 bootstrap 阶段也 emit chat 事件即可加载历史。

---

## 实施任务

### Task 1: cw PTY 非阻塞 + drain 优化

文件：[apps/bridge/src-tauri/src/bin/cw.rs](apps/bridge/src-tauri/src/bin/cw.rs)

- 在 `run_relay` 创建 `AsyncFd` 前，对 `master_fd` 和 `stdin_raw` 调用 `fcntl(fd, F_SETFL, O_NONBLOCK)`
- 在 `master_fd_async.readable()` guard 内，用 `loop` 读到 `EAGAIN` 再 `clear_ready()`，stdin 同理
- 增大 `buf_master` 到 `32768`

### Task 2: 阻止 one-shot spawn 在 cw 会话上触发

文件：[apps/bridge/src-tauri/src/server.rs](apps/bridge/src-tauri/src/server.rs)

在 `handle_command` 的 `if no_pty` 分支中（~line 351），当 `cw.is_none()` 时，直接返回错误而不是 fall through 到 one-shot spawn：

```rust
// 在 if let Some(ref cw_info) = slot.cw { ... } 之后，
// 删除 one-shot spawn 代码块(line 395-484)，替换为：
drop(inner);
return (StatusCode::SERVICE_UNAVAILABLE,
    Json(json!({ "error": "Session has no active PTY or cw connection" }))
).into_response();
```

### Task 3: Chat 发送后乐观更新

文件：[apps/mobile/src/components/ChatInput.tsx](apps/mobile/src/components/ChatInput.tsx)

发送成功后立即 `appendChatMessage`：

```typescript
import { useSessionStore } from '@/stores/sessionStore'

// handleSend 中，在 await bridgeService.sendCommand 之前：
useSessionStore.getState().appendChatMessage(sessionId, {
  id: `user_${Date.now()}`,
  type: 'user',
  text: trimmed,
  sessionId,
  timestamp: Date.now(),
})
```

### Task 4: Markdown 渲染

文件：[apps/mobile/src/components/ChatMessageCard.tsx](apps/mobile/src/components/ChatMessageCard.tsx)

- 安装 `react-native-markdown-display` 
- 在 `AssistantBlock` 和 `UserBubble` 中用 `Markdown` 组件替代纯 `Text`
- 配置深色主题 style rules

### Task 5: 移除 Terminal tab，仅保留 Chat

文件：[apps/mobile/app/session/[id].tsx](apps/mobile/app/session/%5Bid%5D.tsx)

- 移除 `ModeTabs` 组件和 `ViewMode` 状态
- 移除 `TerminalView` 引用
- 内容区始终渲染 `ChatMessageList`
- 底部始终渲染 `ChatInput`

### Task 6: 加载 JSONL 历史消息

文件：[apps/bridge/src-tauri/src/claude_monitor.rs](apps/bridge/src-tauri/src/claude_monitor.rs)

在 `handle_claude_jsonl_line` 的 `"user" | "assistant"` 分支中，移除 `if bootstrap { return; }`，改为 bootstrap 时也 emit chat 事件（但不 emit session 事件以避免重复会话创建）。

当前代码 (~line 338):

```rust
if bootstrap {
    return;
}
```

改为允许 chat 事件通过，只跳过 `touch_claude_session`。