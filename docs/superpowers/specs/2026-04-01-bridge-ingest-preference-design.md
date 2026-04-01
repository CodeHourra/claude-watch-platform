# Bridge 全局 Ingest 偏好（PTY / Hooks）与 iOS Hooks 渲染设计

> 日期: 2026-04-01  
> 状态: Approved（用户整体批准）

## 1. 背景与目标

当前系统同时存在两条将 Claude 会话暴露给 Watch / iOS 的路径：

- **PTY / `cw` 路径**：终端侧通过 `cw` 代理或 Bridge 托管 PTY，输出经环形缓冲、`pty-raw`（或同类）SSE 等进入客户端。
- **Hooks 路径**：Claude Code 按 `~/.claude/settings.json` 配置向 Bridge 的 `POST /hooks/*` 发送 HTTP 回调，Bridge 再经 SSE 推送 `tool-output`、`permission-request`、`stop`、`error`、`task-complete` 等。

用户希望在 **Mac Bridge 侧提供持久化的全局偏好**，在两条路径 **同时可能产生叙事类事件** 时 **只采纳一条**（严格互斥），以便按习惯选择体验；**不自动修改** `settings.json`（hooks 安装/卸载仍由现有菜单或手动完成）。**`PermissionRequest` 因阻塞式 HTTP 契约，不参与叙事互斥**。

在 **Hooks 为主数据源** 时，iOS 端需 **按 Hooks 负载结构** 做 **专门渲染**（卡片化时间线），而非假设持续 PTY 文本流。

## 2. 需求摘要（已确认决策）

| 项 | 决策 |
|----|------|
| 偏好作用域 | **B**：Bridge / 桌面端 **全局** `ingestPreference` |
| 双源时行为 | **A**：**严格互斥**——仅首选路径写入 SSE 叙事；另一路 HTTP 仍正常响应 Claude，但 **不**向 SSE 推送叙事类事件 |
| `settings.json` | **B**：切换偏好 **仅改 Bridge 内部配置**，**不**自动安装/卸载 CW 合并的 HTTP hooks |
| 单源时 | **叙事能力** 上仅一侧成立时（见 §3.1「单源」定义）**始终采纳该侧**，忽略偏好；避免「未装 hooks 仅 `cw`」等场景被错误抑制 |
| 权限 | **`PermissionRequest` 不参与互斥**——完整走现有 `permission-request` + 阻塞响应流程 |
| iOS | Hooks 模式下 **必须** 完成数据契约对齐与 **阶段化卡片 UI**（见第 6、7 节） |
| 默认值 | 未持久化或新装：**`ingestPreference = pty`** |

## 3. 架构方案

**推荐：单一 Ingest 路由（出口裁决）**

在 **`SseHub.push` 之前** 设统一决策点（如 `ingest_router` 模块或 `BridgeInner` 方法）：

- 输入：**事件来源** `IngestSource`（如 `Hook` / `PtyOrCw`）、**`session_id`**、事件类别（叙事 vs 权限豁免列表）。
- 依据：**全局 `ingestPreference`**、`SessionSlot`（是否含 **活跃** `cw` / `pty`）、**hooks 是否已安装**（复用 `hooks::get_hooks_status` 或等价逻辑）。
- 输出：是否允许本次 **叙事类** SSE 写入。

**不推荐**：各模块分散 `if (pref)`；也不推荐靠强制用户只装一侧实现互斥（与「不自动改 settings」矛盾）。

### 3.1 双源判定

对给定 `session_id`：

- **PTY 路径可用**：`SessionSlot` 上 **`pty.is_some()`** 或 **`cw.is_some()`**；**`cw_detached_at_ms` 仅表示 socket 断开、槽位仍为 hook 解析服务**——实现时需明确：**detached 后是否仍视 PTY 侧为「活跃双源之一」**（建议：**无活跃 `cw` socket 且无新 PTY 写入时不算 PTY 源占先**，避免误判；具体以代码注释与单测锁死）。
- **Hooks 路径可用**：检测到 CW 合并的 HTTP hooks 已存在于 `settings.json`（与现有 `get_hooks_status` 一致）。

**单源（能力语义）**：**并非**（PTY 路径可用 **且** Hooks 已安装）→ 叙事上只有一侧可能成立 → **忽略 `ingestPreference`**，凡该侧产生的叙事事件一律放行。  
与「某一时刻只有一侧在出流量」不同：若 **双能力** 成立，即使暂时只有 PTY 在推流、偏好为 Hooks，仍按 **严格互斥** 抑制 PTY 叙事 SSE（时间线可能短暂稀疏，属已确认的 trade-off；若产品后续要改为「按活跃源 fallback」，需另开变更）。

**双源（能力语义）**：PTY 路径可用 **且** Hooks 已安装 → 按 **`ingestPreference`** 对叙事类事件做来源过滤。

### 3.2 叙事类事件范围（参与互斥）

至少包括：`tool-output`、`stop`、`error`、`task-complete` 等与 **时间线重复** 相关、且 **非权限阻塞** 的 SSE 类型。

**明确豁免**：`permission-request` 全流程（含 `sse.push` 与 pending map）**始终执行**，不受 `ingestPreference` 抑制。

### 3.3 HTTP 与 CLI 契约

Hook handler 在 **丢弃叙事 SSE** 时仍须返回 Claude 期望的 JSON（如 `{"ok": true}`），避免阻塞或超时 CLI。

## 4. 配置、UI 与可观测性

- **持久化**：`BridgeInner`（或等价）增加 `ingest_preference: Pty | Hooks`；落盘可采用 **tauri-plugin-store** 或应用目录 JSON（实现计划细化）。
- **桌面**：托盘菜单增加 **「数据源偏好：PTY / Hooks」**（或等价文案），调用 Tauri command 更新并持久化。
- **`GET /status`**：增加 **`ingestPreference`**（camelCase）；可选 **`hooksInstalled`**、**`degradedReason`**（例如首选 Hooks 但未检测到已安装 hooks——弱提示即可）。
- **配对/鉴权**：不变；旧客户端忽略未知 JSON 字段。

## 5. 与现有文档的关系

- 与 [cw PTY Proxy + iOS 交互设计](./2026-03-31-cw-pty-proxy-ios-interaction-design.md) **交叉引用**：PTY + JSONL 为主路径时叙事可能来自 PTY/结构化管道；**本 spec 定义全局偏好下与 HTTP hooks 的互斥规则**。
- 实现落地后可在该文档增加一节「Bridge ingest 偏好」链接本文。

## 6. Hooks 数据契约与 Bridge 规范化

### 6.1 与外部参考文档的边界

[claude-hooks HOOK_DEVELOPMENT_GUIDE.md](https://cnb.cool/svn/claude-hooks/-/blob/main/docs/HOOK_DEVELOPMENT_GUIDE.md) 描述的是 **本地脚本 / Go CLI** 场景下的生命周期与典型 **输入** 形态（如 **PreToolUse / PostToolUse** 的 `tool`、`tool_input`、`session_id`），适合作为 **iOS 信息架构（阶段分区）** 的参考。

**本仓库 Bridge 实际接收的是 Claude Code 的 HTTP Hook POST 体**，且 **`PreToolUse` 与 `PostToolUse` 均指向同一 `POST /hooks/tool-output`**（见 `apps/bridge/src-tauri/src/hooks.rs` 与 README）。**字段名与嵌套必须以 Claude Code 真实负载为准**；手册仅作 **页面分区** 对照，不能替代实参规格。

### 6.2 实现前必做：fixtures

在联调阶段用 **固定 Claude Code 版本** 抓取：

- 至少各一例 **PreToolUse**、**PostToolUse** 的 **`/hooks/tool-output` 原始 JSON**；
- 附录至本 spec 或仓库 `fixtures/hooks/`。

用于锁定：阶段判别字段（如是否存在 `hook_event_name` / `hookEventName` 等）、`tool` vs `tool_name`、输出字段 `tool_output` 等。

### 6.3 推荐：Bridge 薄层规范化

在 `handle_hook_tool_output` 推 SSE 前，若原始体缺少稳定判别信息，则 **注入或归一化** 供客户端依赖，例如：

- `hookPhase`: `"PreToolUse" | "PostToolUse"`（从官方字段映射）；
- `toolName`: 统一自 `tool_name` 或 `tool`。

目标：iOS 主要依赖 **稳定、版本可控的小合约**，减少与 CLI 升级漂移。若官方已提供等价稳定字段，可仅文档化而不重复注入。

### 6.4 SSE 事件与生命周期映射（页面结构参考）

| 手册中的阶段思路 | Bridge | SSE `event` | iOS 区块（Hooks 模式） |
|------------------|--------|-------------|-------------------------|
| PreToolUse | `/hooks/tool-output` | `tool-output` | **工具入参 / 待执行** 卡片 |
| PostToolUse | `/hooks/tool-output` | `tool-output` | **工具结果** 卡片 |
| PermissionRequest | `/hooks/permission` | `permission-request` | 现有审批 UI（豁免互斥） |
| Stop / Notification 相关 | `/hooks/stop` 等 | `stop` 等 | **轮次结束 / 空闲** |
| 失败类 | `/hooks/error` | `error` | **错误** |
| （若有） | `/hooks/task-complete` | `task-complete` | **任务完成** |

### 6.5 PTY 类事件名对齐

当前 Bridge `cw_pty` 推送 **`pty-raw`**，iOS `RelayService` 监听 **`pty-output`** 时不一致。实现阶段应 **统一事件名或在 iOS 同时兼容两者**，避免 PTY/Hooks 切换后一侧无声。

## 7. iOS：Hooks 模式渲染

**前提**：配对成功后从 **`GET /status`** 读取 **`ingestPreference`**，缓存于 `RelayService`（或等价层）；进入 **`hooks`** 时切换渲染模式。

**原则**：

- **不以「伪终端流」为主界面**；以 **时间线卡片** 为主。
- **按 `hookPhase`（或等价）** 区分 **Pre**（将执行 + 折叠 `tool_input`）与 **Post**（结果 + 折叠 `tool_output`）。
- **`stop` / `task-complete` / `error`** 使用独立 **里程碑 / 错误** 行类型。
- **权限**：沿用现有 `permission-request` 路径。
- **Pre/Post 成组**：若负载含 **`tool_use_id`** 或官方关联 id，可做垂直成组；否则首版 **严格时间序** 即可。
- **Watch**：Hooks 模式下仍可将工具摘要打成短行推送；批量间隔可单独调参，避免依赖 PTY 节奏。

**PTY 残余**：Hooks 主路径下若仍收到 `pty-raw`/`pty-output`，可收入 **「原始流」折叠区** 或按互斥策略忽略（与 Bridge 一致）。

## 8. 测试建议

- **单元测试**：`ingest_router` 表驱动——双源×偏好×来源×单源兜底；权限类 handler **不受叙事互斥抑制**。
- **集成测试（可选）**：模拟同 `cwd` 下 hook 与 cw 同时推事件，断言 SSE 叙事不重复。
- **iOS**：对规范化后的 JSON fixture 做解析与快照测试（若项目引入相应测试手段）。

## 9. 非目标（YAGNI）

- 通过手机 App **修改** 全局 `ingestPreference`（首版不要求；若未来需要，另增鉴权写接口）。
- 自动改写用户 `settings.json`。
- 将 [claude-hooks](https://cnb.cool/svn/claude-hooks/-/blob/main/docs/HOOK_DEVELOPMENT_GUIDE.md) Go CLI 的 **`HookOutput`**（`continue` / `stop_reason` 等）与 Bridge HTTP 响应混为一谈——后者遵循 Claude Code HTTP Hook 规范。

## 10. 后续工作

- 用户审阅本 spec 定稿后，使用 **writing-plans** 技能生成 `docs/superpowers/plans/2026-04-01-bridge-ingest-preference.md`（或同主题文件名）的实现计划。
