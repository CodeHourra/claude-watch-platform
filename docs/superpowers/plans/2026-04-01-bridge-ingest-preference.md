# Bridge 全局 Ingest 偏好与 iOS Hooks 渲染 — 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Mac Bridge 实现 `ingestPreference`（`pty` | `hooks`）持久化与托盘切换；在 **双能力**（会话 PTY/`cw` 可用且已安装 CW HTTP hooks）时对叙事类 SSE 按偏好 **严格互斥**；`PermissionRequest` 不变；iOS 在 Hooks 模式下按阶段化卡片渲染；对齐 `pty-raw` / `pty-output` 与可选 hook 负载规范化。

**Architecture:** 新增 `ingest_router`（或 `BridgeInner` 方法），在 **叙事互斥列表** 内的 `sse.push` 前调用；依据 **能力语义** 的单源/双源（见 spec §3.1）与 `ingestPreference` 判定。spec §3.2「叙事类」采用 **列举 + 与时间线重复相关** 的解释；**`session` 生命周期事件不视为与 Hooks/PTY 重复的叙事**，**始终 `sse.push`，不经过互斥 gate**。**`permission-request` 全流程永不经过叙事 gate**（与 spec §2/§3.2 一致）。配置持久化用 tauri store 或应用目录 JSON；若新增 Tauri 插件或 IPC，需同步 **`Cargo.toml`、`tauri.conf.json`、capabilities**（如 `capabilities/default.json`）。

**Tech Stack:** Rust (Tauri/axum)、Swift/SwiftUI（`claude-watch` iOS）、现有 `hooks::get_hooks_status`。

**Spec:** [docs/superpowers/specs/2026-04-01-bridge-ingest-preference-design.md](../specs/2026-04-01-bridge-ingest-preference-design.md)

---

## 文件与职责总览

| 区域 | 文件 | 职责 |
|------|------|------|
| Bridge 路由 | `apps/bridge/src-tauri/src/ingest_router.rs`（新建） | 单源/双源判定、`should_emit_narrative_sse(...)` |
| 状态 | `apps/bridge/src-tauri/src/state.rs` | `BridgeInner.ingest_preference`、启动加载默认值 `pty` |
| HTTP | `apps/bridge/src-tauri/src/server.rs` | `handle_status` 增字段；hook handler 在 push 前调路由（permission 除外） |
| PTY | `apps/bridge/src-tauri/src/cw_pty.rs` | `ingest` 内叙事 push 前调路由 |
| 会话 | `apps/bridge/src-tauri/src/sessions.rs` | 若存在经 PTY 文本路径的 `sse.push`，同样接入路由；`session` 事件建议绕过互斥 |
| CW | `apps/bridge/src-tauri/src/cw_routes.rs` | 仅当存在叙事类 push 时接入（当前多为 `session`，确认后处理） |
| 桌面 | `apps/bridge/src-tauri/src/lib.rs`、`commands.rs` | 托盘切换、`get/set_ingest_preference_cmd` |
| 持久化 | 新建小模块或 `lib.rs` init | 读写到磁盘 |
| Fixtures | `apps/bridge/fixtures/hooks/`（建议） | Pre/Post `tool-output` 样例 JSON |
| iOS | `claude-watch/ios/.../BridgeClient.swift`、`RelayService.swift`、会话详情 View | `/status` 解析、`hooks` 模式 UI |

---

### Task 1: Hook 负载 fixtures（阻塞后续规范化与 iOS 解析）

**Files:**
- Create: `apps/bridge/fixtures/hooks/README.md`（说明抓取步骤与 Claude Code 版本号）
- Create: `apps/bridge/fixtures/hooks/pre-tool-use.sample.json`、`post-tool-use.sample.json`（占位可先 `{}`，联调后替换）

- [ ] **Step 1:** 用已安装 CW hooks 的 Claude Code 各触发一次 Pre/Post，从 Bridge 日志或临时 `println!` 打出 `handle_hook_tool_output` 收到的 `body`，脱敏后写入上述 sample。
- [ ] **Step 2:** 在 spec 或 README 记录：阶段字段键名、`tool` vs `tool_name`、是否存在 `tool_use_id`。
- [ ] **Step 3:** Commit fixtures + README。

```bash
git add apps/bridge/fixtures/hooks/
git commit -m "chore(bridge): add Claude HTTP hook JSON fixtures for ingest work"
```

---

### Task 2: `ingest_router` 单元测试（TDD）

**Files:**
- Create: `apps/bridge/src-tauri/src/ingest_router.rs`
- Create: `apps/bridge/src-tauri/src/ingest_router_test.rs` 或 `#[cfg(test)] mod tests` 同文件
- Modify: `apps/bridge/src-tauri/src/lib.rs` — `mod ingest_router;`

**类型建议：**

```rust
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum IngestPreference {
    #[default]
    Pty,
    Hooks,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum IngestSource {
    Hook,
    PtyOrCw,
}

pub fn narrative_sse_allowed(
    pref: IngestPreference,
    hooks_installed: bool,
    pty_path_capable: bool,
    source: IngestSource,
) -> bool {
    let dual = pty_path_capable && hooks_installed;
    if !dual {
        return true;
    }
    matches!(
        (pref, source),
        (IngestPreference::Pty, IngestSource::PtyOrCw)
            | (IngestPreference::Hooks, IngestSource::Hook)
    )
}
```

- [ ] **Step 1:** 编写表驱动测试：双源×偏好×来源；单源（`!pty || !hooks`）恒 `true`。
- [ ] **Step 2:** 在 `apps/bridge/src-tauri` 执行 `cargo test ingest_router`（或 `cargo test` 加过滤）直至通过。
- [ ] **Step 3:** Commit。

---

### Task 3: `BridgeInner` 字段 + 持久化 + 启动加载

**Files:**
- Modify: `apps/bridge/src-tauri/src/state.rs` — `ingest_preference: IngestPreference`
- Modify: `BridgeState::new()` 或 app setup — 从磁盘加载，缺省 `Pty`
- 新增：持久化辅助（与项目现有模式一致；若无则用 `tauri-plugin-store` 或 `~/.claude-watch/bridge-config.json` 仅存该键 — 实现时选一种并写死路径文档）

- [ ] **Step 1:** 持久化读写 API + 单测或手动验证重启后保留。
- [ ] **Step 2:** Commit。

---

### Task 4: Tauri commands + 托盘菜单

**Files:**
- Modify: `apps/bridge/src-tauri/src/commands.rs` — `get_ingest_preference_cmd` / `set_ingest_preference_cmd`
- Modify: `apps/bridge/src-tauri/src/lib.rs` — 注册 command；托盘增加两项或切换子菜单
- Modify: `apps/bridge/src-tauri/src/lib.rs` — `invoke_handler` 注册

- [ ] **Step 1:** 实现 set：更新 `BridgeInner` + 刷盘。
- [ ] **Step 2:** 手动验证菜单切换与重启持久化。
- [ ] **Step 3:** Commit。

---

### Task 5: HTTP `GET /status` 扩展

**Files:**
- Modify: `apps/bridge/src-tauri/src/server.rs` — `handle_status` 的 `json!` 增加 `ingestPreference`（字符串 `"pty"`/`hooks"`）、可选 `hooksInstalled`（调用 `hooks::get_hooks_status`）、可选 **`degradedReason`**（与 spec §4 一致：例如 `ingestPreference == hooks` 且未检测到已安装 CW hooks 时给弱提示字符串；若本迭代刻意省略，在计划脚注写明「延后」）。

- [ ] **Step 1:** `curl -s http://127.0.0.1:<port>/status | jq .ingestPreference`
- [ ] **Step 2:** Commit。

---

### Task 6: Hook 叙事 handler 接入路由（permission 除外）

**Files:**
- Modify: `apps/bridge/src-tauri/src/server.rs`

对每个 `handle_hook_tool_output`、`handle_hook_stop`、`handle_hook_task_complete`、`handle_hook_error`：

1. `resolve_hook_session` 后取得 `sid`。
2. 读 `inner`：`ingest_preference`、`SessionSlot` 判定 `pty_path_capable`（`pty.is_some()` 或 `cw.is_some()`，**detached 规则按 spec §3.1 实现注释+单测**）。
3. `hooks_installed`：`get_hooks_status(inner.bound_port)` 或等价。
4. 若 `!narrative_sse_allowed(..., Hook)` → **不** `sse.push`，仍返回现有 JSON 响应。

**勿修改** `handle_hook_permission` 的 SSE 与 pending 逻辑；**`handle_hook_permission` 不得调用叙事互斥 gate**。

- [ ] **Step 1:** 集成后双源场景手动测：偏好 PTY 时 `tool-output` 不进 SSE（可用测试 SSE 客户端或可选自动化断言双源不重复）。
- [ ] **Step 2:** Commit。

---

### Task 7: `cw_pty::ingest` 接入路由

**Files:**
- Modify: `apps/bridge/src-tauri/src/cw_pty.rs`

在 `bridge.sse.push("pty-raw", ...)` 前调用与 Task 6 相同判定，`source = PtyOrCw`。

- [ ] **Step 1:** `cargo test` / 手动 cw 会话验证。
- [ ] **Step 2:** Commit。

---

### Task 8: 其他叙事 push 盘点

**Files:**
- Modify: `apps/bridge/src-tauri/src/sessions.rs`（若存在 `pty-output` 类）、`cw_routes.rs`

- [ ] **Step 1:** 确认除 `pty-raw`、hook 叙事外是否还有 PTY 叙事 SSE；若有则同样 gate。**`session` 事件永不经过叙事 gate**。spawn 失败等 `error` 是否与互斥列表一致：若属系统级非重复叙事，建议 **不 gate**（与 Task 6 叙事列表对齐）。

- [ ] **Step 2:** Commit。

---

### Task 9: `handle_hook_tool_output` 薄层规范化（可选但推荐）

**Files:**
- Modify: `apps/bridge/src-tauri/src/server.rs`

基于 Task 1 fixtures：若缺字段则注入 `hookPhase`、`toolName`（见 spec §6.3）。

- [ ] **Step 1:** 用 fixtures 做 serde 解析测试或集成测试。
- [ ] **Step 2:** Commit。

---

### Task 10: iOS — `/status` 与模式状态

**Files（路径以仓库 `claude-watch` 为准）：**
- Modify: `ios/ClaudeWatch/ClaudeWatch iOS/Networking/BridgeClient.swift`（或等价）— 拉取并解析 `ingestPreference`
- Modify: `ios/ClaudeWatch/ClaudeWatch iOS/Services/RelayService.swift` — `@Published var ingestPreference: ...`，在 `connect`/`reconnect`/前台刷新时更新

- [ ] **Step 1:** 打印或 UI 调试显示当前偏好。
- [ ] **Step 2:** Commit（`claude-watch` 仓库）。

---

### Task 11: iOS — Hooks 模式卡片时间线

**依赖：** 优先完成 **Task 9**（规范化字段），再实现本任务，避免 iOS 侧重复解析易变的原始 Claude 负载。

**Files:**
- Modify: `RelayService.swift` — `ingestPreference == hooks` 时，`tool-output` 走新解析路径：按 `hookPhase` 生成 `TimelineItem`（枚举：preTool / postTool / milestone / error）
- Create/Modify: 会话详情 SwiftUI — `hooks` 模式用 `LazyVStack` + 卡片视图；`pty` 模式保持现有 `TerminalLine` 列表

- [ ] **Step 1:** 用 Task 9 规范化后的 JSON 或 fixtures 做预览/单元测试（若工程支持）。
- [ ] **Step 2:** Commit。

---

### Task 12: 统一 `pty-raw` / `pty-output`

**Files:**
- 二选一（spec §6.5）：Bridge 改事件名为 `pty-output` **或** iOS `handleBridgeEvent` 同时处理 `pty-raw` 与 `pty-output`

- [ ] **Step 1:** 选一种方案，全链路验证 PTY 模式仍有输出。
- [ ] **Step 2:** Commit（涉及侧提交对应仓库）。

---

### Task 13: Watch 摘要（可选调参）

**Files:**
- Modify: `RelayService.swift` — Hooks 模式下 `scheduleBatchSend` 间隔或批大小

- [ ] **Step 1:** 真机/模拟器验证 Watch 仍可读。
- [ ] **Step 2:** Commit。

---

### Task 14: 文档交叉引用

**Files:**
- Modify: `docs/superpowers/specs/2026-03-31-cw-pty-proxy-ios-interaction-design.md` — 增加指向本 spec 的一小段

- [ ] **Step 1:** Commit（`claude-watch-platform`）。

---

## 验证命令摘要

```bash
# Bridge（在 src-tauri 包目录执行；包名 bridge，通常无需 -p）
cd /Users/steve/Codes/xcode/claude-watch-platform/apps/bridge/src-tauri && cargo test

# iOS（仓库 claude-watch 根目录；scheme 为 ClaudeWatch）
cd /Users/steve/Codes/xcode/claude-watch && xcodebuild -project ios/ClaudeWatch/ClaudeWatch.xcodeproj -scheme ClaudeWatch -destination 'platform=iOS Simulator,name=iPhone 16' build
```

---

## Plan 评审与执行交接

本计划写完后应由 **plan-document-reviewer**（见 writing-plans skill）评审一次；通过后按 skill 提供 **Subagent-Driven** 或 **Inline Execution** 两种执行方式由你选择。

**Plan complete and saved to** `docs/superpowers/plans/2026-04-01-bridge-ingest-preference.md`. **Two execution options:**

1. **Subagent-Driven (recommended)** — 每任务独立子代理、任务间 review  
2. **Inline Execution** — 本会话内用 executing-plans 批量执行与检查点  

**Which approach?**
