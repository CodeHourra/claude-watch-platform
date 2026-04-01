# Claude Code HTTP Hook 样例（`/hooks/tool-output`）

用于对齐 Bridge 规范化字段与 iOS 解析。**请在本机用真实 Claude Code 会话替换占位 JSON。**

## 如何抓取

1. 启动 Bridge，确认 `~/.claude/settings.json` 已安装指向本机 Bridge 的 HTTP hooks。
2. 在 `handle_hook_tool_output` 内临时增加日志（或抓包 `127.0.0.1:<port>`），分别触发一次 **PreToolUse** 与 **PostToolUse**（任意工具调用即可）。
3. 将脱敏后的完整 POST body 写入：
   - `pre-tool-use.sample.json`
   - `post-tool-use.sample.json`
4. 在提交中注明 **Claude Code 版本**（CLI `--version` 或关于信息）。

## 记录字段

在 PR 或本 README 附录中记下：

- 阶段字段键名（如 `hook_event_name` / `hookEventName` / 其他）
- 工具名：`tool` 还是 `tool_name`
- 是否存在 `tool_use_id` 或等价关联字段

占位文件仅为结构占位，**不能**代表真实负载。
