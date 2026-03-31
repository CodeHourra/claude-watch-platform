# Agent Watch — iOS (Expo React Native)

Control Claude Code sessions from your iPhone. See terminal output, approve permissions, and send commands.

## Architecture

Four-layer architecture with unidirectional data flow:

- **Transport**: SSE (react-native-sse), Bonjour (react-native-zeroconf), Network monitoring (netinfo)
- **Service**: bridgeService (HTTP API), sseService (connection + reconnection), eventRouter (event dispatch)
- **State**: Zustand stores — connectionStore, sessionStore (Map), approvalStore (Map)
- **UI**: Expo Router pages + React components

## Prerequisites

- Node.js >= 20.19
- Expo CLI: `npm install -g expo-cli`
- iOS Simulator or physical device
- Agent Watch Bridge server running on Mac (`skill/bridge/server.js`)

## Quick Start

### 1. Install dependencies

```bash
cd apps/mobile
npm install
```

### 2. Build development client

```bash
npx expo run:ios
```

Note: This project uses native modules (zeroconf, netinfo) and requires a development build. Expo Go is not supported.

### 3. Start the bridge

In a separate terminal on your Mac:

```bash
cd skill/bridge
node server.js
```

### 4. Pair

1. Open the app — it auto-discovers the bridge via Bonjour
2. Enter the 6-digit pairing code shown in the bridge terminal
3. You're connected!

## Project Structure

```
app/                    # Expo Router pages
  _layout.tsx           # Root layout + hooks injection
  index.tsx             # Route guard
  pairing.tsx           # Pairing flow
  dashboard.tsx         # Session list + connection status
  session/[id].tsx      # Terminal detail + command input
  settings.tsx          # Settings + diagnostics

src/
  types/                # TypeScript type definitions
  services/             # bridgeService, sseService, discoveryService, eventRouter
  stores/               # Zustand stores (connection, session, approval)
  hooks/                # useSSE, useNetworkStatus, useAppState
  components/           # TerminalView, TerminalLine, ApprovalSheet, SessionCard, ConnectionBadge
```

## Testing

```bash
npm test
```

## Key Features

- **Connection stability**: Exponential backoff SSE reconnection, polling fallback with SSE recovery, network reachability monitoring
- **Multi-session isolation**: Map-based session store, sessionId routing, no guessing
- **Permission approval**: Map-based queue, 9-min countdown timer, concurrent approvals support
- **App lifecycle**: Auto-disconnect on background, reconnect with Last-Event-ID on foreground
