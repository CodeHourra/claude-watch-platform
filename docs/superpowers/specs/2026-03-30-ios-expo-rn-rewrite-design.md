# Agent Watch iOS 重写设计文档

> **技术栈**: Expo React Native (iOS) + Tauri (Mac Bridge, Phase 2)
> **范围**: Phase 1 — 仅 iOS 端重写，连接现有 Node.js Bridge
> **日期**: 2026-03-30

## 1. 背景与目标

### 1.1 现有问题

当前 SwiftUI iOS 客户端存在 10 个已确认的 Bug，影响三个核心体验：

**连接稳定性（Critical）：**
- SSE 断线后固定 1 秒重连，无指数退避；连续 3 次失败降级为 polling 后永远不会恢复 SSE
- 无网络可达性监控（NWPathMonitor），WiFi 断开→恢复后 SSE 不知道网络已恢复
- Bonjour 发现超时仅 5 秒，无重试机制

**多 Session 管理（Critical）：**
- Session 只标记 `.ended` 不从数组移除，长期使用后堆积大量已结束会话
- 终端输出可能投递到错误 Session（猜测"第一个 running"的 session）
- iOS 与 Watch 各自独立维护 session 列表，状态不同步
- `AgentSession.Equatable` 只比较 `terminalLines.count`，内容变化不触发 UI 刷新

**权限审批（High）：**
- WCSession 审批响应中 permissionId 不匹配（新建 UUID 丢失 bridge 原始 ID）
- 无超时处理，过期审批不清理
- 全局只有一个 `pendingApproval` 单值，并发审批被覆盖

### 1.2 目标

1. 用 Expo React Native 重写 iOS 客户端，从架构层面解决上述全部问题
2. 保持与现有 Node.js Bridge 的 HTTP/SSE 协议兼容
3. 现有 Watch app 不改动——Watch 已具备直连 Bridge 的能力（`WatchBridgeClient` 独立配对 + `WatchViewState` 直连 SSE），不依赖 iPhone 中继。Phase 1 移除 SwiftUI iOS app 后，Watch 通过直连通道继续工作。原 WCSession 中继路径在 Phase 1 暂时不可用（已知 trade-off），Phase 3 用 RN Native Module 恢复
4. 为 Phase 2（Tauri Bridge）和 Phase 3（Watch RN Native Module）打好基础

### 1.3 非目标

- 本阶段不改动 Node.js Bridge Server（除非某些改进点必须 Bridge 配合，见 3.3 节标注）
- 本阶段不改动 watchOS App（Watch 继续使用现有 SwiftUI 直连 Bridge）
- 不实现 Android 版本
- 不实现远程（非局域网）连接
- 不实现 WCSession iPhone↔Watch 中继（Phase 3）

## 2. 技术栈

| 组件 | 技术 | 说明 |
|------|------|------|
| 框架 | Expo SDK 52+ | 使用 expo-dev-client（需 native module） |
| 路由 | Expo Router v4 | 文件系统路由 |
| 语言 | TypeScript 5.x | 严格模式 |
| 状态管理 | Zustand 5.x | 轻量、无 boilerplate |
| 列表渲染 | @shopify/flash-list | 高性能虚拟列表 |
| 网络监控 | @react-native-community/netinfo | 网络可达性 |
| Bonjour | react-native-zeroconf | mDNS 发现（需 config plugin） |
| SSE | react-native-sse 或 EventSource polyfill | SSE 客户端 |
| 通知 | expo-notifications | 本地通知 |
| 持久化 | expo-secure-store + AsyncStorage | token 安全存储 + 缓存 |

## 3. 协议层 — Bridge API Contract

保持与现有 Node.js Bridge 完全兼容。

### 3.1 HTTP 端点

| 端点 | 方法 | 用途 |
|------|------|------|
| `GET /status` | GET | Bridge 状态（配对、活跃 session 等） |
| `POST /pair` | POST | 配对（6 位码 → token） |
| `GET /events` | GET | SSE 事件流（需 `Authorization: Bearer <token>`） |
| `POST /command` | POST | 发送命令 / 审批响应 |

### 3.2 SSE 事件类型

| 事件类型 | 数据字段 | 说明 |
|---------|---------|------|
| `session` | `sessionId, state, agent, cwd, folderName, meta?` | Session 生命周期 |
| `tool-output` | `sessionId, tool_name, tool_input, tool_output, source` | 工具执行结果 |
| `pty-output` | `sessionId, text` | 原始终端输出 |
| `permission-request` | `sessionId, permissionId, tool_name, tool_input` | 权限请求 |
| `permission-cleared` | `sessionId?, permissionId` | 权限已被处理 |
| `task-complete` | `sessionId?, summary` | 任务完成 |
| `stop` | `sessionId?` | Session 停止 |
| `error` | `error` | 错误信息 |

### 3.3 协议改进点

| # | 改进 | 归属 | 说明 |
|---|------|------|------|
| 1 | `permissionId` 全链路透传 | `[iOS 适配]` | iOS 端不再生成新 UUID，直接使用 Bridge 传来的 permissionId |
| 2 | SSE 事件强制 `sessionId` | `[Bridge 已支持]` | 当前 Bridge 的 `pushSseEvent` 已在大多数事件中携带 sessionId；iOS 端对缺失 sessionId 的事件投递到全局日志 |
| 3 | `Last-Event-ID` 恢复 | `[Bridge 已支持]` | Bridge 已实现递增 event id；iOS 端重连时携带 `Last-Event-ID` header |
| 4 | Session meta 信息 | `[Phase 2]` | hook 脚本增强（附带 pid、TERM_PROGRAM 等），推迟到 Tauri Bridge 阶段。Phase 1 的 `SessionMeta` 字段为可选，不影响核心功能 |

## 4. iOS App 架构

### 4.1 四层架构

严格单向数据流：Transport → Service → Store → UI。上层不能绕过中间层直接访问下层。

```
┌──────────────────────────────────────────┐
│ UI 层 (React)                             │
│  Expo Router · TerminalView · ApprovalSheet│
├──────────────────────────────────────────┤
│ 状态层 (Zustand)                          │
│  connectionStore · sessionStore · approvalStore │
├──────────────────────────────────────────┤
│ 服务层 (Business)                         │
│  bridgeService · eventRouter · discoveryService │
├──────────────────────────────────────────┤
│ 传输层 (Network)                          │
│  sseService · react-native-zeroconf · netinfo │
└──────────────────────────────────────────┘
```

### 4.2 项目目录结构

```
apps/mobile/
├── app/                          # Expo Router 文件路由
│   ├── _layout.tsx               # 根布局（Provider 注入）
│   ├── index.tsx                 # 入口：根据配对状态路由
│   ├── pairing.tsx               # 配对页（输入码 / 手动 IP）
│   ├── dashboard.tsx             # 主面板（连接状态 + session 列表）
│   ├── session/[id].tsx          # 单 session 终端详情页
│   └── settings.tsx              # 设置页
│
├── src/
│   ├── stores/                   # Zustand 状态管理
│   │   ├── connectionStore.ts    # 连接状态 + 配对信息
│   │   ├── sessionStore.ts       # 多 session 管理（Map 结构）
│   │   └── approvalStore.ts      # 权限审批队列
│   │
│   ├── services/                 # 业务服务层
│   │   ├── bridgeService.ts      # HTTP API 封装
│   │   ├── sseService.ts         # SSE 连接 + 自动重连
│   │   ├── discoveryService.ts   # Bonjour/mDNS 发现
│   │   └── eventRouter.ts        # SSE 事件分发到 stores
│   │
│   ├── components/               # 可复用 UI 组件
│   │   ├── TerminalView.tsx      # 终端输出列表（FlashList）
│   │   ├── TerminalLine.tsx      # 单行终端输出
│   │   ├── ApprovalSheet.tsx     # 权限审批底部弹窗
│   │   ├── SessionCard.tsx       # session 卡片（列表项）
│   │   └── ConnectionBadge.tsx   # 连接状态指示器
│   │
│   ├── hooks/                    # 自定义 hooks
│   │   ├── useSSE.ts             # SSE 连接生命周期管理
│   │   ├── useNetworkStatus.ts   # 网络可达性监控
│   │   └── useAppState.ts        # 前后台切换处理
│   │
│   └── types/                    # TypeScript 类型定义
│       ├── bridge.ts             # Bridge API 类型
│       ├── session.ts            # Session / Agent 类型
│       └── events.ts             # SSE 事件类型
│
├── app.json
├── tsconfig.json
└── package.json
```

### 4.3 Zustand Store 设计

#### connectionStore

```typescript
interface ConnectionStore {
  // State
  status: 'unpaired' | 'paired' | 'connecting' | 'connected' | 'disconnected'
  bridgeURL: string | null
  token: string | null
  machineName: string | null
  lastConnected: Date | null
  networkReachable: boolean
  sseState: 'connected' | 'reconnecting' | 'polling' | 'disconnected'

  // Actions
  pair(code: string, host?: string): Promise<void>
  unpair(): void
  reconnect(): void
  setNetworkReachable(reachable: boolean): void
  setSseState(state: SseState): void
}
```

#### sessionStore

```typescript
interface Session {
  id: string
  agent: 'claude' | 'codex' | 'gemini'
  cwd: string
  folderName: string
  displayName: string
  activity: 'running' | 'waitingApproval' | 'ended' | 'idle'
  lines: TerminalLine[]
  pendingApprovals: string[]   // permissionId 引用列表
  meta?: SessionMeta
  startedAt: number
  endedAt?: number
}

interface SessionMeta {
  pid?: number
  termProgram?: string         // "WezTerm" / "Apple_Terminal" / "iTerm2"
  termSession?: string
}

interface SessionStore {
  // State
  sessions: Map<string, Session>
  activeSessionId: string | null

  // Actions
  upsertSession(data: Partial<Session> & { id: string }): void
  appendLine(sessionId: string, line: TerminalLine): void
  setActivity(sessionId: string, activity: Session['activity']): void
  removeEnded(): void
  setActive(sessionId: string): void
  clearLines(sessionId: string): void
}
```

#### approvalStore

```typescript
interface Approval {
  permissionId: string         // Bridge 原始 ID，全链路透传
  sessionId: string
  toolName: string
  actionSummary: string
  question?: string
  options: OptionItem[]
  receivedAt: number
  expiresAt: number            // receivedAt + 9 分钟
}

interface ApprovalStore {
  // State
  pending: Map<string, Approval>   // key = permissionId
  activeApprovalId: string | null

  // Actions
  addApproval(approval: Approval): void
  respond(permissionId: string, optionLabel: string, index: number): Promise<void>
  clearApproval(permissionId: string): void
  expireStale(): void
}
```

### 4.4 数据流

```
Bridge SSE 事件
  → sseService（解析 SSE 文本 → 强类型事件对象）
    → eventRouter（按 event.type + sessionId 分发）
      ├─ tool-output / pty-output → sessionStore.appendLine(sessionId, line)
      ├─ session(running)         → sessionStore.upsertSession(...)
      ├─ session(ended)           → sessionStore.setActivity(sessionId, 'ended')
      ├─ permission-request       → approvalStore.addApproval(...)
      ├─ permission-cleared       → approvalStore.clearApproval(permissionId)
      ├─ task-complete            → 触发本地通知 + sessionStore 更新
      └─ stop                     → sessionStore.setActivity(sessionId, 'idle')
        ↓
      Zustand selector 自动触发对应组件 re-render
```

## 5. 连接稳定性设计

### 5.1 SSE 重连策略

```
断线
  → 指数退避重连：1s → 2s → 4s → 8s → 16s → 30s（上限）
  → 每次重连携带 Last-Event-ID header，补齐丢失事件
  → 连续失败 5 次 → 降级为 polling（每 3s 轮询 /status）
  → polling 期间每 60s 尝试恢复 SSE
  → SSE 恢复成功 → 自动切回 SSE，停止 polling，重置失败计数
```

### 5.2 网络可达性监控

`useNetworkStatus` hook 基于 `@react-native-community/netinfo`：

- WiFi 断开 → `networkReachable = false`，暂停 SSE 重连（省电）
- WiFi 恢复 → `networkReachable = true`，立即触发 SSE 重连
- 网络切换（WiFi → 蜂窝）→ 重置 SSE 连接（IP 变化，旧连接无效）

### 5.3 App 前后台处理

`useAppState` hook 基于 `AppState` API：

- 进入后台 → 主动断开 SSE（iOS 30s 后会杀连接）
- 回到前台 → 验证 token → 重连 SSE（带 Last-Event-ID 补齐）

### 5.4 Bonjour 发现改进

| 项目 | 旧版 | 新版 |
|------|------|------|
| 超时 | 5 秒，一次性 | 10 秒，最多重试 3 次 |
| 失败处理 | 直接报错 | 先重试 → 再提示手动输入 IP |
| 缓存 | 无 | 上次成功的 host:port 缓存到 AsyncStorage，下次优先直连 |

### 5.5 心跳 / 存活检测

- iOS 端以"收到任意 SSE 数据（事件或 comment）"作为存活信号
- 20 秒内无任何数据 → 判定连接丢失，触发重连
- 如果 Bridge 已发送 `: heartbeat` comment（当前 Node Bridge 需确认是否已有此行为），可直接利用；否则仅依赖事件流本身的数据频率判活，不要求 Bridge 改动

### 5.6 Token 失效 / Bridge 重启处理

- SSE 连接返回 401 → token 失效（Bridge 重启后旧 token 失效）
- 自动执行 `connectionStore.unpair()`，清除本地 token
- 跳转到配对页，提示 "Bridge 已重启，请重新配对"
- 不自动重试（避免死循环），等待用户手动输入新配对码

## 6. 多 Session 管理

### 6.1 Session 生命周期状态机

```
[不存在] ──SSE: session(running)──→ [active/running]
                                      │
                     SSE: session(running) ←── (重复事件幂等)
                                      │
                     SSE: permission-request ──→ [waitingApproval]
                                      │              │
                     SSE: permission-cleared ←───────┘
                                      │
                     SSE: session(ended) ──→ [ended]
                                               │
                                    60s 后 ──→ [从 Map 移除]
```

### 6.2 关键规则

1. **sessionId 是唯一标识** — `sessionStore.sessions` 是 `Map<string, Session>`，`upsertSession` 按 id 幂等更新
2. **终端行严格按 sessionId 隔离** — 无 sessionId 的事件投递到全局日志（`_global` key），不猜测
3. **用户指令绑定当前查看的 session** — `sendCommand` 取 `activeSessionId`
4. **已结束 session 保留 60 秒** — 供用户查看最终输出，之后自动移除
5. **UI 排序** — 活跃 session 排前面，已结束的灰显排后面

### 6.3 Session 识别与显示

每个 CLI 进程自带唯一 session ID，Bridge hook 额外捕获进程上下文：

```typescript
interface SessionMeta {
  pid?: number                // OS 进程 ID
  termProgram?: string        // "WezTerm" / "Apple_Terminal" / "iTerm2"
  termSession?: string        // 终端内部 pane/tab ID
}
```

`displayName` 生成逻辑：
1. 基础名：`"{Agent} · {folderName}"`（如 "Claude · my-api"）
2. 同目录同 agent 多 session → 追加终端名（如 "Claude · my-api `WezTerm`"）
3. 仍不唯一 → 追加 PID 或启动时间

### 6.4 Session 隔离保证链

```
CLI 进程 (唯一 PID + 唯一 session ID)
  → Hook 脚本 (携带 sessionId + meta)
    → Bridge (Map<sessionId, BridgeSession>)
      → SSE 事件 (携带 sessionId；部分全局事件可能缺失 sessionId)
        → iOS eventRouter (有 sessionId → 精确分发；无 sessionId → _global 日志，见 §6.2 规则 2)
          → sessionStore Map (O(1) 精确投递)
            → UI (只渲染当前查看的 session 的 lines)
```

## 7. 权限审批流程

### 7.1 完整生命周期

```
Bridge PermissionRequest hook（阻塞）
  → SSE: permission-request（含 permissionId + sessionId）
    → eventRouter → approvalStore.addApproval()
      → UI 弹出 ApprovalSheet
        → 用户选择选项
          → bridgeService.respondToApproval(permissionId, option, index)
            → Bridge 解除阻塞 → 返回给 Claude Code
              → SSE: permission-cleared
                → approvalStore.clearApproval(permissionId)
```

### 7.2 并发审批支持

`approvalStore.pending` 是 `Map<permissionId, Approval>`，支持多个并发审批：

- 当前 session 有审批 → 弹出该 session 的 ApprovalSheet
- 其他 session 有审批 → 顶部横幅提示，点击切换
- 每个审批独立倒计时（9 分钟），互不影响

### 7.3 超时处理

- 收到审批后启动 9 分钟倒计时（Bridge hook 最长等 10 分钟）
- ApprovalSheet 显示剩余时间进度条
- 最后 30 秒高亮闪烁提醒
- 超时自动移除，UI 显示 "已过期"
- 超时后用户点击按钮 → bridgeService 收到 404 → 静默处理

### 7.4 AskUserQuestion 处理

当 `tool_input.questions` 存在时，渲染为问答形式：选项显示 label + description，发送 `selectedOption` + `optionIndex` 给 Bridge。

## 8. UI 页面结构

| 路由 | 页面 | 说明 |
|------|------|------|
| `/` | 入口 | 根据 `connectionStore.status` 路由到配对或主面板 |
| `/pairing` | 配对页 | Bonjour 自动发现 + 手动 IP 输入 + 6 位码输入 |
| `/dashboard` | 主面板 | 连接状态横幅 + session 列表 + 快速操作 |
| `/session/[id]` | Session 详情 | 终端输出（FlashList）+ 底部命令输入 + 审批弹窗 |
| `/settings` | 设置 | 取消配对 / Bridge 信息 / 诊断 |

## 9. 实施计划概要

### Phase 1：Expo RN iOS（本阶段）

1. 项目初始化（Expo + dev-client + 依赖）
2. 类型定义（Bridge API / SSE 事件 / Session / Approval）
3. 传输层（sseService + discoveryService）
4. 服务层（bridgeService + eventRouter）
5. 状态层（三个 Zustand store）
6. UI 层（配对 → 主面板 → Session 详情 → 审批 → 设置）
7. 集成测试（连接稳定性 / 多 session / 审批流程）

### Phase 2：Tauri Mac Bridge（后续）

用 Tauri v2 替换当前 Node.js Bridge Server，提供原生 macOS 桌面体验。

#### 技术栈

| 组件 | 技术 | 说明 |
|------|------|------|
| 框架 | Tauri v2 | Rust 后端 + WebView 前端，~10-15MB 安装包 |
| 后端语言 | Rust (2021 edition) | 类型安全 + 内存安全 + 高性能 |
| HTTP/SSE 框架 | axum | Tokio 生态，原生支持 SSE（`axum::response::Sse`） |
| mDNS/Bonjour | mdns-sd | 跨平台 mDNS 服务注册与发现 |
| 异步运行时 | Tokio | 异步 I/O，处理并发 SSE 连接和 HTTP hooks |
| 权限阻塞 | tokio::sync::oneshot | 优雅处理 PermissionRequest hook 的阻塞等待 |
| 会话管理 | HashMap<String, Session> | Rust 类型安全的多 session 状态管理 |
| 前端框架 | React (Vite) | 系统托盘 WebView UI |
| 前端语言 | TypeScript | 与 iOS 端共享类型定义 |

#### 架构

```
┌──────────────────────────────────────────────────┐
│ Tauri Shell (macOS)                               │
│                                                   │
│  ┌─────────────────────┐  ┌────────────────────┐ │
│  │ Rust Backend        │  │ WebView Frontend   │ │
│  │                     │  │                    │ │
│  │ • axum HTTP Server  │  │ • 系统托盘菜单     │ │
│  │   ├─ POST /pair     │  │ • 配对码显示       │ │
│  │   ├─ POST /command  │  │ • 连接状态面板     │ │
│  │   ├─ GET /events    │  │ • 活跃 Session 列表│ │
│  │   └─ GET /status    │  │ • 事件日志         │ │
│  │                     │  │                    │ │
│  │ • mdns-sd 广播      │◄─┤ Tauri IPC 通信    │ │
│  │ • Session 管理      │  │                    │ │
│  │ • Hook 接收         │  │                    │ │
│  │ • 权限阻塞/释放     │  │                    │ │
│  └─────────────────────┘  └────────────────────┘ │
└──────────────────────────────────────────────────┘
         ▲                          ▲
         │ HTTP Hooks               │ SSE + HTTP
         │                          │
   Claude Code CLI            iOS / Watch 客户端
```

#### 功能模块

| 模块 | 职责 | 对应当前 Node.js 代码 |
|------|------|----------------------|
| `src-tauri/src/server.rs` | axum HTTP/SSE 服务器主入口 | `server.js` 主文件 |
| `src-tauri/src/pairing.rs` | 配对码生成、验证、token 管理 | `server.js` pair 路由 |
| `src-tauri/src/sessions.rs` | 多 session 生命周期管理 | `server.js` session 逻辑 |
| `src-tauri/src/hooks.rs` | 接收 Claude Code HTTP hooks | `server.js` hook 端点 |
| `src-tauri/src/sse.rs` | SSE 事件推送 + 客户端管理 | `server.js` SSE 逻辑 |
| `src-tauri/src/permissions.rs` | 权限请求阻塞/释放（oneshot channel） | `server.js` permission 逻辑 |
| `src-tauri/src/discovery.rs` | mDNS/Bonjour 服务注册 | `server.js` bonjour 广播 |
| `src-tauri/src/tray.rs` | 系统托盘菜单 + 状态更新 | 无（新增能力） |
| `src/App.tsx` | WebView 仪表板 UI | 无（新增能力） |

#### 相比 Node.js 的改进

| 维度 | Node.js 当前 | Tauri 新版 |
|------|-------------|-----------|
| GUI | 无，纯 CLI 输出 | 系统托盘 + WebView 仪表板 |
| 安装 | 需 Node.js 运行时 (~70MB) | 独立可执行文件 (~10-15MB) |
| 启动 | `node server.js` 命令行 | 双击 .app 或开机自启 |
| 类型安全 | JavaScript 弱类型 | Rust 编译期检查 |
| 并发模型 | 单线程事件循环 | Tokio 多线程异步 |
| 内存 | ~50MB | ~5-10MB |
| 权限阻塞 | Promise + setTimeout | tokio::oneshot channel |
| Session 管理 | JS 对象 | Rust HashMap + 编译期生命周期保证 |

#### API 兼容性

Phase 2 的核心约束：**HTTP/SSE 接口协议与 Phase 1 完全一致**。所有端点路径、请求/响应格式、SSE 事件类型保持不变，确保：
- Phase 1 的 Expo RN iOS app 无需改动即可对接
- 现有 Watch app 直连通道无需改动
- hook 脚本的 POST 目标地址不变（仅端口可能不同）

### Phase 3：Watch 集成（后续）

- React Native Turbo Module 封装 WCSession
- 或保持现有 SwiftUI Watch app 直连 Bridge

## 10. 风险与缓解

| 风险 | 影响 | 缓解 |
|------|------|------|
| Expo 需 dev-client | 不能用 Expo Go 测试 | 使用 `eas build` 构建 dev client，这是 Expo 官方推荐方式 |
| iOS 后台 SSE 被杀 | 后台收不到事件 | 前台 SSE + 后台本地通知；回前台用 Last-Event-ID 补齐 |
| react-native-zeroconf 兼容性 | Bonjour 可能不稳定 | 缓存上次成功地址 + 手动 IP 兜底 |
| Watch 通信延后 | Phase 1 无 WCSession | Watch 继续直连 Bridge，协议不变 |
| Rust 学习曲线 (Phase 2) | Tauri 开发需 Rust 经验 | Bridge 逻辑属于入门级 Rust（HTTP 路由 + HashMap 状态），可用 axum examples 快速上手 |
| Tauri v2 生态成熟度 (Phase 2) | 部分 API 可能变化 | 核心功能（HTTP server、system tray、IPC）已稳定；非核心功能用 Tauri plugin 生态补充 |
