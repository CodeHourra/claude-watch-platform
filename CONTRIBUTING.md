# 参与贡献 | Contributing

感谢你对 Agent Watch Platform 的关注！以下是参与贡献的指南。

Thank you for your interest in Agent Watch Platform! Here's how to contribute.

## 开发环境 | Development Setup

### 环境要求

- macOS 13.0+
- Node.js 20.19+
- Rust 1.70+（含 `cargo`）
- Xcode 16+（iOS 构建）

### 快速开始

```bash
git clone https://github.com/anthropics/agent-watch-platform.git
cd agent-watch-platform
make setup
make doctor   # 检查环境
```

## 提交流程 | Workflow

### 1. Fork & 创建分支

```bash
git checkout -b feat/your-feature
```

分支命名规范：

- `feat/xxx` — 新功能
- `fix/xxx` — Bug 修复
- `refactor/xxx` — 重构
- `docs/xxx` — 文档更新

### 2. 开发 & 测试

```bash
make dev-bridge       # 启动 Bridge 开发模式
make dev-mobile-ios   # 启动 iOS 模拟器
make test             # 运行测试
make lint             # 运行 Linter
```

### 3. 提交信息规范

使用约定式提交（Conventional Commits）：

```
<类型>(<范围>): <主题>

<正文>

<页脚>
```

**类型**：

| 类型 | 说明 |
|------|------|
| `feat` | 新功能 |
| `fix` | Bug 修复 |
| `docs` | 文档更新 |
| `style` | 代码格式（不影响逻辑） |
| `refactor` | 重构 |
| `test` | 测试相关 |
| `chore` | 构建/工具链 |

**范围**：`bridge`、`mobile`、`docs`、`ci` 等。

示例：

```
feat(bridge): 添加系统托盘最小化功能

关闭窗口时最小化到系统托盘而非退出应用。
单击托盘图标展开快捷菜单。
```

### 4. 提交 Pull Request

- 确保所有测试通过
- 更新相关文档
- 填写 PR 模板中的信息
- 描述你的更改及其动机

## 代码规范 | Code Style

### TypeScript / React

- 使用 TypeScript 严格模式
- 组件使用函数式写法 + Hooks
- 遵循 Expo / React Native 社区最佳实践

### Rust

- `cargo clippy -- -D warnings` 无警告
- `cargo fmt` 格式化
- 错误处理使用 `thiserror` + `Result`

## 项目结构

- **`apps/bridge/`** — Tauri macOS 桌面应用（Rust + React）
- **`apps/mobile/`** — Expo React Native iOS 应用

每个子项目有独立的 `package.json` / `Cargo.toml`，通过根目录 `Makefile` 统一管理。

## 报告 Bug | Bug Reports

提交 Issue 时请包含：

1. 复现步骤
2. 期望行为 vs 实际行为
3. 环境信息（`make doctor` 的输出）
4. 相关日志或截图

## 功能建议 | Feature Requests

欢迎通过 Issue 提出功能建议，请描述：

1. 使用场景
2. 期望的功能表现
3. 可能的实现思路（可选）

## 许可证 | License

提交贡献即表示你同意将你的贡献以 [MIT 许可证](LICENSE) 授权。
