# 更新日志 | Changelog

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.1.0] - 2026-03-31

### 新增

- **Bridge (Tauri)**
  - 基于 Tauri 2 + Rust (axum) 的 macOS 桌面应用
  - HTTP + SSE 服务（端口 7860–7869）
  - mDNS 自动广播 (`_claude-watch._tcp`)
  - 6 位配对码 + Token 安全认证
  - 系统托盘常驻 + 快捷菜单
  - 一键安装 Claude Code Hooks
  - 关闭窗口最小化到托盘
  - React 仪表板（连接状态、配对码、日志）
  - 响应式暗色主题布局

- **Mobile (Expo React Native)**
  - 基于 Expo 54 + React Native 0.81 的 iOS 应用
  - Bonjour 局域网自动发现 Bridge
  - SSE 实时事件流 + 断线重连（指数退避）
  - Zustand 状态管理（连接、会话、审批）
  - Expo Router 文件式路由
  - 配对流程页面
  - 多会话管理仪表板
  - 终端输出实时预览
  - 权限审批（9 分钟倒计时）
  - 网络状态监测
  - 应用前后台生命周期管理

- **基础设施**
  - Makefile 统一构建命令
  - EAS 构建配置
  - Jest 测试框架集成
