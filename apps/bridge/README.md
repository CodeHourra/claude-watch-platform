# Claude Watch Bridge (Tauri)

macOS 桌面应用：内置与 Phase 1 **Node `skill/bridge/server.js` 同协议** 的 HTTP/SSE 服务（`7860–7869`）、系统托盘、mDNS (`_claude-watch._tcp`)、以及 `setup-hooks.sh` 等价的 Hooks 安装逻辑。

## 开发

```bash
cd apps/bridge
npm install
npm run tauri dev
```

## 与 iOS（Expo）集成自测

1. **不要**同时运行 Node 版 bridge 与 Tauri（会抢同一端口段）。
2. 启动本应用后，在菜单栏托盘或仪表板查看 **配对码** 与 **端口**。
3. 在 iOS 上与 Phase 1 相同流程：Bonjour 发现或手动 IP + 端口，`POST /pair` 提交配对码，`GET /events`（Bearer token）订阅 SSE。
4. 确认 Claude Code 已通过「安装 Hooks」写入 `~/.claude/settings.json`（URL 含当前 bridge 端口）。

## 构建

```bash
npm run tauri build
```

## 目录

- `src-tauri/src/server.rs` — axum 路由（`/pair`, `/command`, `/events`, `/status`, `/hooks/*`）
- `src-tauri/src/hooks.rs` — `settings.json` + `codex-watch`
- `src/` — React 仪表板
