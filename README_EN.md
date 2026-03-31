<p align="center">
  <img src="logo.png" width="140" alt="Agent Watch Logo" />
</p>

<h1 align="center">Agent Watch Platform</h1>

<p align="center">
  Control Claude Code from your iPhone.<br/>
  See terminal output, approve permissions, and send commands — all from your pocket.
</p>

<p align="center">
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT" />
  </a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20iOS-lightgrey.svg" alt="Platform" />
  <img src="https://img.shields.io/badge/Tauri-2-orange.svg" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/Expo-54-blue.svg" alt="Expo 54" />
</p>

<p align="center">
  English | <a href="README.md">中文</a>
</p>

---

## What Is This?

Agent Watch Platform is the evolution of [Agent Watch](https://github.com/anthropics/agent-watch), bringing your Claude Code sessions from Mac to iPhone through a local Bridge with real-time event streaming and remote permission approvals.

```
 iPhone (Expo RN)  <──── SSE ────>  Mac Bridge (Tauri)
   Bonjour discovery     HTTP          System tray
   Permission approval  Hooks            |
   Terminal preview                      v
                                  Claude Code Session
```

### Key Features

- **Live terminal output** — Watch Claude Code operations in real-time on your iPhone
- **Permission approvals** — Approve or deny Claude's actions from your phone
- **Multi-session management** — Track multiple Claude Code sessions simultaneously
- **Auto-discovery** — Bonjour/mDNS LAN auto-discovery, no manual IP entry needed
- **System tray** — Bridge runs in the background as a macOS menu bar app

## Architecture

The project consists of two applications:

### 🖥 Bridge — macOS Desktop

A **Tauri 2 + Rust (axum)** desktop application that:

- Runs HTTP + SSE server (ports `7860–7869`)
- Lives in the system tray with one-click Claude Code Hooks installation
- Broadcasts mDNS (`_claude-watch._tcp`)
- Uses 6-digit pairing code + token authentication
- Fully protocol-compatible with the [Phase 1 Node Bridge](https://github.com/anthropics/agent-watch)

### 📱 Mobile — iOS Client

An **Expo 54 + React Native 0.81** iPhone app that:

- Auto-discovers Bridge via Bonjour
- Streams events via SSE with automatic reconnection (exponential backoff)
- Manages state with Zustand
- Uses Expo Router for file-based routing
- Handles permission approvals (9-min countdown) + multi-session isolation

## Quick Start

### Prerequisites

| Component | Minimum Version |
|-----------|----------------|
| macOS | 13.0+ |
| Node.js | 20.19+ |
| Rust | 1.70+ |
| Xcode | 16+ (for iOS builds) |
| Claude Code | 2.1+ |

### 1. Clone the repository

```bash
git clone https://github.com/anthropics/agent-watch-platform.git
cd agent-watch-platform
```

### 2. Install dependencies

```bash
make setup
```

Or install separately:

```bash
make setup-bridge    # Bridge: npm + cargo
make setup-mobile    # Mobile: npm
```

### 3. Check environment

```bash
make doctor
```

### 4. Start Bridge (Mac)

```bash
make dev-bridge
```

The Bridge will show a system tray icon and start broadcasting mDNS.

### 5. Build and run the iOS client

```bash
make dev-mobile-ios
```

> **Note**: This project uses native modules (zeroconf, netinfo) and requires a development build. **Expo Go is not supported**.

### 6. Pair

1. Open Agent Watch on iPhone — it auto-discovers the Bridge on your LAN
2. Enter the 6-digit pairing code shown on the Bridge dashboard
3. Connected!

### 7. Use Claude Code normally

Start a Claude Code session in your terminal. All operations will stream to your iPhone in real-time.

## Project Structure

```
claude-watch-platform/
├── apps/
│   ├── bridge/                # Tauri macOS desktop app
│   │   ├── src/               # React dashboard (Vite)
│   │   ├── src-tauri/
│   │   │   └── src/
│   │   │       ├── server.rs  # axum HTTP/SSE routes
│   │   │       ├── hooks.rs   # Claude Code Hooks management
│   │   │       └── lib.rs     # Tauri entry + tray
│   │   └── package.json
│   │
│   └── mobile/                # Expo React Native iOS app
│       ├── app/               # Expo Router pages
│       │   ├── pairing.tsx    # Pairing flow
│       │   ├── dashboard.tsx  # Session list
│       │   └── session/       # Terminal detail + command input
│       ├── src/
│       │   ├── services/      # Bridge/SSE/Discovery services
│       │   ├── stores/        # Zustand state management
│       │   ├── hooks/         # Custom hooks
│       │   └── components/    # UI components
│       └── package.json
│
├── Makefile                   # Unified build commands
├── LICENSE
├── CONTRIBUTING.md
└── README.md
```

## Available Commands

| Command | Description |
|---------|-------------|
| `make setup` | Install all dependencies |
| `make dev-bridge` | Start Bridge in dev mode |
| `make dev-mobile` | Start Expo dev server |
| `make dev-mobile-ios` | Run on iOS simulator |
| `make build-bridge` | Build Bridge (.dmg/.app) |
| `make build-mobile` | Build Mobile (EAS) |
| `make test` | Run all tests |
| `make lint` | Run all linters |
| `make doctor` | Check environment |
| `make clean` | Clean build artifacts |

## How It Works

### Event Flow (Mac → iPhone)

1. Claude Code runs a tool (e.g., edit a file)
2. The `PostToolUse` HTTP hook fires, POSTing to the Bridge
3. Bridge pushes the event to all connected SSE clients
4. iPhone receives the SSE event and renders it as terminal output

### Permission Flow (Mac → iPhone → Mac)

1. Claude Code hits a permission prompt (e.g., "Edit this file?")
2. The `PermissionRequest` hook fires — Bridge **blocks** the response
3. Bridge pushes a `permission-request` SSE event to the iPhone
4. User taps approve/deny on the iPhone
5. Bridge returns the decision to Claude Code — session continues or stops

### Claude Code Hooks

The Bridge automatically installs these hooks in `~/.claude/settings.json`:

| Hook Event | Purpose | Blocking? |
|-----------|---------|-----------|
| `PostToolUse` | Capture tool output | No |
| `PreToolUse` | Capture tool invocations | No |
| `PermissionRequest` | Forward permission prompts | **Yes** (up to 10 min) |
| `Stop` | Detect Claude finish | No |
| `Notification` | Idle/permission notifications | No |

## Relationship with Agent Watch

This project is the platform evolution of [Agent Watch](https://github.com/anthropics/agent-watch):

| Feature | Agent Watch (Original) | Agent Watch Platform |
|---------|----------------------|---------------------|
| Bridge | Node.js script | Tauri + Rust desktop app |
| iOS Client | SwiftUI native | Expo React Native |
| watchOS | ✅ Supported | 🚧 Planned |
| Install Hooks | Manual script | One-click (Tauri GUI) |
| Background | Keep terminal open | System tray |
| Cross-platform | Apple only | Expo enables Android |

## Troubleshooting

### iPhone shows "Bridge not found"

- Ensure Bridge is running (tray icon should be visible in menu bar)
- Confirm iPhone and Mac are on the same LAN
- Check if firewall is blocking ports 7860-7869

### iPhone shows "Connection failed"

- Run `curl http://127.0.0.1:7860/status` to verify Bridge is healthy
- iPhone and Mac must be on the same LAN

### Permission prompts not appearing

- Verify hooks are installed: check `~/.claude/settings.json`
- Check Bridge logs for "Hook: PermissionRequest received"
- Confirm iPhone is connected to Bridge (green status dot)

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) for details.

## License

This project is licensed under the [MIT License](LICENSE).
