---
name: Tauri Mac Bridge
overview: 用 Tauri v2 (Rust + WebView) 重写 Mac Bridge Server，替换当前 Node.js 版本，集成 hooks 安装/卸载管理功能，提供系统托盘 + WebView 仪表板 GUI。
todos:
  - id: t2-1
    content: "Task 1: Tauri 项目初始化 (Rust + Vite + React + 依赖)"
    status: completed
  - id: t2-2
    content: "Task 2: state + pairing 模块 (AppState + 配对码/token)"
    status: completed
  - id: t2-3
    content: "Task 3: sse 模块 (SSE 管理器 + 环形缓冲 + 心跳)"
    status: completed
  - id: t2-4
    content: "Task 4: sessions + permissions 模块"
    status: completed
  - id: t2-5
    content: "Task 5: server 模块 (axum HTTP 路由)"
    status: completed
  - id: t2-6
    content: "Task 6: hooks 模块 (settings.json + codex-watch)"
    status: completed
  - id: t2-7
    content: "Task 7: discovery 模块 (mDNS 广播)"
    status: completed
  - id: t2-8
    content: "Task 8: Tauri IPC commands + main + 系统托盘"
    status: completed
  - id: t2-9
    content: "Task 9: WebView UI (Dashboard + Hooks 管理 + 日志)"
    status: completed
  - id: t2-10
    content: "Task 10: 与 iOS app 集成测试"
    status: completed
isProject: false
---

# Phase 2: Tauri Mac Bridge 实施计划

## 目标

用 Tauri v2 替换 `skill/bridge/server.js`（1591 行 Node.js），提供：

- 同协议的 HTTP/SSE 服务器（与 Phase 1 iOS app 兼容）
- 系统托盘 + WebView 仪表板（当前 Node.js 无 GUI）
- 内置 hooks 管理（替代 `skill/setup-hooks.sh`）
- 独立可执行文件（~10-15MB，无需 Node.js 运行时）

## 架构

```mermaid
graph TB
    subgraph tauri [Tauri App]
        subgraph rust [Rust Backend]
            HttpServer["axum HTTP Server"]
            SseManager["SSE Manager"]
            SessionMgr["Session Manager"]
            PermissionMgr["Permission Manager"]
            HooksMgr["Hooks Manager"]
            Mdns["mDNS Advertiser"]
        end
        subgraph webview [WebView Frontend]
            Tray["System Tray Menu"]
            Dashboard["Dashboard UI"]
        end
    end

    ClaudeCLI["Claude Code CLI"] -->|"POST /hooks/*"| HttpServer
    HttpServer -->|"SSE /events"| iOSApp["iOS App"]
    HttpServer -->|"SSE /events"| WatchApp["Watch App"]
    HooksMgr -->|"Read/Write"| SettingsJson["~/.claude/settings.json"]
    HooksMgr -->|"Create/Remove"| CodexWrapper["~/.local/bin/codex-watch"]
    Mdns -->|"_claude-watch._tcp"| LAN["Local Network"]
    rust <-->|"Tauri IPC"| webview
```



## 项目位置

新目录：`apps/bridge/` (Tauri 项目)

## 核心对照：Node.js -> Rust


| Node.js (`server.js`)                  | Rust 模块                          | 说明                                     |
| -------------------------------------- | -------------------------------- | -------------------------------------- |
| `http.createServer` + 路由 (~1410-1420行) | `src-tauri/src/server.rs` (axum) | 6个路由端点                                 |
| SSE 心跳 + 环形缓冲 (~68-69行)                | `src-tauri/src/sse.rs`           | 500条缓冲 + 10s心跳                         |
| 配对码 + token (~65-67行)                  | `src-tauri/src/pairing.rs`       | 5分钟TTL + 速率限制                          |
| session 管理 (~1237-1270行)               | `src-tauri/src/sessions.rs`      | HashMap + hook session 解析              |
| 权限阻塞 (~911-918行)                       | `src-tauri/src/permissions.rs`   | oneshot channel, 10分钟超时                |
| Bonjour (~1482-1494行)                  | `src-tauri/src/discovery.rs`     | mdns-sd crate                          |
| `setup-hooks.sh` (261行)                | `src-tauri/src/hooks.rs`         | 读写 settings.json + codex-watch wrapper |


## Hooks Manager 设计（集成 setup-hooks.sh）

从 `[skill/setup-hooks.sh](skill/setup-hooks.sh)` 移植到 Rust：

**安装 Claude Code hooks** — 读取 `~/.claude/settings.json`，合并 7 个事件的 HTTP hook 配置：

- `PostToolUse` / `PreToolUse` -> `/hooks/tool-output` (timeout: 5s)
- `PermissionRequest` -> `/hooks/permission` (timeout: 600s)
- `Stop` -> `/hooks/stop` (timeout: 5s)
- `PostToolUseFailure` / `StopFailure` -> `/hooks/error` (timeout: 5s)
- `Notification` (matcher: `idle_prompt|permission_prompt`) -> `/hooks/stop`

合并策略与 `setup-hooks.sh` 一致：先删除旧的 claude-watch 条目（URL 以 `http://127.0.0.1:` 开头且含 `/hooks/`），再 extend 新条目。

**安装 Codex wrapper** — 如果 `codex` 在 PATH 中，生成 `~/.local/bin/codex-watch` 脚本（内容与 setup-hooks.sh 中相同）。

**卸载** — 反向操作：从 settings.json 删除 hook 条目，删除 codex-watch 文件。

**端口同步** — hooks 中的端口号与 Bridge 实际监听端口一致（解决当前 setup-hooks.sh 默认 7860 但 Bridge 可能绑 7861+ 的问题）。

**Tauri 集成**：

- App 首次启动时自动安装 hooks
- 系统托盘菜单提供"安装 Hooks"/"卸载 Hooks"操作
- WebView 仪表板显示 hooks 安装状态
- App 退出时可选自动卸载 hooks

## 目录结构

```
apps/bridge/
├── src-tauri/
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   ├── capabilities/
│   │   └── default.json
│   ├── icons/
│   └── src/
│       ├── main.rs               # Tauri 启动 + 系统托盘
│       ├── server.rs             # axum HTTP 路由 + 启动
│       ├── sse.rs                # SSE 管理 + 环形缓冲 + 心跳
│       ├── pairing.rs            # 配对码生成/验证 + token
│       ├── sessions.rs           # 多 session 生命周期
│       ├── permissions.rs        # 权限阻塞/释放 (oneshot)
│       ├── hooks.rs              # Hooks 安装/卸载/状态检测
│       ├── discovery.rs          # mDNS 广播
│       ├── state.rs              # 共享 AppState 类型
│       └── commands.rs           # Tauri IPC commands (前端调用)
├── src/                          # WebView 前端 (React + Vite)
│   ├── App.tsx
│   ├── main.tsx
│   ├── components/
│   │   ├── StatusPanel.tsx       # 连接状态 + session 列表
│   │   ├── PairingCode.tsx       # 配对码显示
│   │   ├── HooksManager.tsx      # Hooks 安装/卸载 UI
│   │   └── EventLog.tsx          # 事件日志
│   └── lib/
│       └── tauri.ts              # Tauri IPC 封装
├── index.html
├── package.json
└── vite.config.ts
```

## Rust 依赖 (Cargo.toml)

- `tauri` v2 — 框架
- `axum` — HTTP/SSE 服务器
- `tokio` — 异步运行时
- `serde` / `serde_json` — JSON 序列化
- `mdns-sd` — mDNS 广播
- `uuid` — 配对码/token 生成
- `rand` — 随机数
- `dirs` — 用户目录路径 (~/.claude, ~/.local/bin)

## 关键 IPC Commands (Rust -> 前端)


| Command            | 参数  | 返回                   | 说明                      |
| ------------------ | --- | -------------------- | ----------------------- |
| `get_status`       | -   | `AppStatus`          | Bridge 状态               |
| `get_sessions`     | -   | `Vec<Session>`       | 活跃 session 列表           |
| `install_hooks`    | -   | `Result<HookStatus>` | 安装 Claude + Codex hooks |
| `uninstall_hooks`  | -   | `Result<()>`         | 卸载所有 hooks              |
| `get_hooks_status` | -   | `HookStatus`         | 检测 hooks 是否已安装          |
| `get_pairing_code` | -   | `String`             | 当前配对码                   |


## API 兼容性

所有 HTTP 端点和 SSE 事件格式与 Phase 1 spec 完全一致：

- `POST /pair`, `POST /command`, `GET /events`, `GET /status`
- `POST /hooks/tool-output`, `/hooks/permission`, `/hooks/stop`, `/hooks/task-complete`, `/hooks/error`
- SSE 事件: `session`, `tool-output`, `pty-output`, `permission-request`, `permission-cleared`, `task-complete`, `stop`, `error`

Phase 1 的 Expo RN iOS app 和现有 Watch app 无需任何改动。

## 实施顺序

按依赖关系从底层到上层：

1. **项目初始化** — Tauri v2 + Vite + React + Rust 依赖
2. **state + pairing** — 共享状态 + 配对码/token 逻辑
3. **sse** — SSE 管理器 + 环形缓冲 + 心跳
4. **sessions + permissions** — 多 session + 权限阻塞
5. **server** — axum HTTP 路由（对接上述模块）
6. **hooks** — settings.json 读写 + codex-watch 生成
7. **discovery** — mDNS 广播
8. **commands** — Tauri IPC commands
9. **main + tray** — 系统托盘菜单 + App 生命周期
10. **WebView UI** — Dashboard + Hooks 管理 + 事件日志
11. **集成测试** — 与 iOS app 联调

