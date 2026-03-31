# Agent Watch iOS (Expo RN) 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 Expo React Native 重写 Agent Watch iOS 客户端，解决连接不稳定、多 Session 错乱、权限审批不可靠三大核心问题。

**Architecture:** 四层架构（Transport → Service → Store → UI），严格单向数据流。SSE 事件经 eventRouter 按 sessionId 精确分发到 Zustand store，UI 通过 selector 自动响应。所有 session 数据用 Map 索引，不再使用数组遍历。

**Tech Stack:** Expo SDK 52+ / TypeScript 5.x / Zustand 5.x / Expo Router v4 / @shopify/flash-list / react-native-sse / react-native-zeroconf / @react-native-community/netinfo

**Spec:** `docs/superpowers/specs/2026-03-30-ios-expo-rn-rewrite-design.md`

---

## File Structure

```
apps/mobile/
├── app/
│   ├── _layout.tsx                 # 根布局，注入 providers
│   ├── index.tsx                   # 入口路由守卫
│   ├── pairing.tsx                 # 配对页
│   ├── dashboard.tsx               # 主面板
│   ├── session/[id].tsx            # Session 终端详情
│   └── settings.tsx                # 设置页
├── src/
│   ├── types/
│   │   ├── bridge.ts               # Bridge API 请求/响应类型
│   │   ├── events.ts               # SSE 事件类型 + 解析器
│   │   └── session.ts              # Session / Agent / TerminalLine 类型
│   ├── services/
│   │   ├── bridgeService.ts        # HTTP API 客户端
│   │   ├── sseService.ts           # SSE 连接 + 指数退避重连
│   │   ├── discoveryService.ts     # Bonjour mDNS 发现
│   │   └── eventRouter.ts          # SSE 事件 → store 分发
│   ├── stores/
│   │   ├── connectionStore.ts      # 连接/配对状态
│   │   ├── sessionStore.ts         # 多 Session 管理 (Map)
│   │   └── approvalStore.ts        # 权限审批队列 (Map)
│   ├── hooks/
│   │   ├── useSSE.ts               # SSE 生命周期 hook
│   │   ├── useNetworkStatus.ts     # 网络可达性 hook
│   │   └── useAppState.ts          # 前后台切换 hook
│   └── components/
│       ├── TerminalView.tsx         # 终端输出列表 (FlashList)
│       ├── TerminalLine.tsx         # 单行终端输出
│       ├── ApprovalSheet.tsx        # 权限审批底部弹窗
│       ├── SessionCard.tsx          # Session 列表卡片
│       └── ConnectionBadge.tsx      # 连接状态指示器
├── __tests__/
│   ├── services/
│   │   ├── bridgeService.test.ts
│   │   ├── sseService.test.ts
│   │   └── eventRouter.test.ts
│   └── stores/
│       ├── connectionStore.test.ts
│       ├── sessionStore.test.ts
│       └── approvalStore.test.ts
├── app.json
├── tsconfig.json
├── babel.config.js
└── package.json
```

---

## Task 1: 项目初始化

**Files:**
- Create: `apps/mobile/package.json`
- Create: `apps/mobile/app.json`
- Create: `apps/mobile/tsconfig.json`
- Create: `apps/mobile/babel.config.js`
- Create: `apps/mobile/app/_layout.tsx`
- Create: `apps/mobile/app/index.tsx`

- [ ] **Step 1: 创建 Expo 项目**

```bash
cd /Users/steve/Codes/xcode/claude-watch
npx create-expo-app@latest apps/mobile --template blank-typescript
```

- [ ] **Step 2: 安装核心依赖**

```bash
cd apps/mobile
npx expo install expo-router expo-dev-client expo-secure-store expo-notifications
npx expo install @react-native-community/netinfo @shopify/flash-list
npx expo install @react-native-async-storage/async-storage
npm install zustand react-native-sse react-native-zeroconf
npm install -D @types/react @testing-library/react-native jest-expo
```

- [ ] **Step 3: 配置 app.json**

```json
{
  "expo": {
    "name": "Agent Watch",
    "slug": "agent-watch",
    "version": "2.0.0",
    "scheme": "agent-watch",
    "platforms": ["ios"],
    "ios": {
      "bundleIdentifier": "com.shobhit.claudewatch",
      "supportsTablet": false,
      "infoPlist": {
        "NSBonjourServices": ["_claude-watch._tcp"],
        "NSLocalNetworkUsageDescription": "Agent Watch needs to find the bridge server on your local network.",
        "UIBackgroundModes": ["fetch", "remote-notification"]
      }
    },
    "plugins": [
      "expo-router",
      "expo-secure-store",
      "expo-notifications"
    ]
  }
}
```

- [ ] **Step 4: 配置 tsconfig.json**

```json
{
  "extends": "expo/tsconfig.base",
  "compilerOptions": {
    "strict": true,
    "baseUrl": ".",
    "paths": {
      "@/*": ["src/*"]
    }
  }
}
```

- [ ] **Step 5: 配置 Jest**

在 `package.json` 中添加 Jest preset：
```json
{
  "jest": {
    "preset": "jest-expo",
    "transformIgnorePatterns": [
      "node_modules/(?!((jest-)?react-native|@react-native(-community)?)|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|@sentry/react-native|native-base|react-native-svg|zustand)"
    ]
  }
}
```

验证 Jest 可运行：
```bash
npx jest --version
```

Expected: 输出版本号，无报错。

- [ ] **Step 6: 创建根布局骨架**

`app/_layout.tsx`:
```tsx
import { Stack } from 'expo-router'

export default function RootLayout() {
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="pairing" />
      <Stack.Screen name="dashboard" />
      <Stack.Screen name="session/[id]" />
      <Stack.Screen name="settings" />
    </Stack>
  )
}
```

`app/index.tsx`:
```tsx
import { Redirect } from 'expo-router'

export default function Index() {
  // 占位：后续接入 connectionStore
  return <Redirect href="/pairing" />
}
```

- [ ] **Step 7: 构建 dev client 并验证**

由于使用了 native module（zeroconf、netinfo 等），不能用 Expo Go，需构建 development build：

```bash
# 模拟器（首次需要构建，约 5-10 分钟）
npx expo run:ios

# 或用 EAS 构建（真机）
# eas build --profile development --platform ios
```

Expected: 模拟器上启动成功，显示配对页面骨架。

- [ ] **Step 8: 提交**

```bash
git add apps/mobile/
git commit -m "feat(mobile): 初始化 Expo RN 项目 + 依赖 + 路由骨架"
```

---

## Task 2: TypeScript 类型定义

**Files:**
- Create: `apps/mobile/src/types/session.ts`
- Create: `apps/mobile/src/types/events.ts`
- Create: `apps/mobile/src/types/bridge.ts`

- [ ] **Step 1: 定义 Session 和 TerminalLine 类型**

`src/types/session.ts`:
```typescript
export type AgentType = 'claude' | 'codex' | 'gemini'

export type SessionActivity = 'running' | 'waitingApproval' | 'ended' | 'idle'

export interface SessionMeta {
  pid?: number
  termProgram?: string
  termSession?: string
}

export interface TerminalLine {
  id: string
  text: string
  type: 'command' | 'output' | 'system' | 'error' | 'thinking'
  sessionId?: string
  timestamp: number
}

export interface Session {
  id: string
  agent: AgentType
  cwd: string
  folderName: string
  displayName: string
  activity: SessionActivity
  lines: TerminalLine[]
  pendingApprovals: string[]
  meta?: SessionMeta
  startedAt: number
  endedAt?: number
}

export interface OptionItem {
  label: string
  description?: string
}

export interface Approval {
  permissionId: string
  sessionId: string
  toolName: string
  actionSummary: string
  question?: string
  options: OptionItem[]
  receivedAt: number
  expiresAt: number
}

export type ConnectionStatus =
  | 'unpaired'
  | 'paired'
  | 'connecting'
  | 'connected'
  | 'disconnected'

export type SseState =
  | 'connected'
  | 'reconnecting'
  | 'polling'
  | 'disconnected'
```

- [ ] **Step 2: 定义 SSE 事件类型和解析器**

`src/types/events.ts`:
```typescript
import type { OptionItem } from './session'

export interface SessionEvent {
  type: 'session'
  sessionId: string
  state: 'running' | 'ended' | 'connected'
  agent?: string
  cwd?: string
  folderName?: string
  meta?: Record<string, unknown>
}

export interface ToolOutputEvent {
  type: 'tool-output'
  sessionId?: string
  tool_name: string
  tool_input: Record<string, unknown>
  tool_output?: string
  source?: string
}

export interface PtyOutputEvent {
  type: 'pty-output'
  sessionId?: string
  text: string
}

export interface PermissionRequestEvent {
  type: 'permission-request'
  sessionId?: string
  permissionId: string
  tool_name: string
  tool_input: Record<string, unknown>
}

export interface PermissionClearedEvent {
  type: 'permission-cleared'
  sessionId?: string
  permissionId: string
}

export interface TaskCompleteEvent {
  type: 'task-complete'
  sessionId?: string
  summary?: string
}

export interface StopEvent {
  type: 'stop'
  sessionId?: string
}

export interface ErrorEvent {
  type: 'error'
  error: string
}

export type BridgeEvent =
  | SessionEvent
  | ToolOutputEvent
  | PtyOutputEvent
  | PermissionRequestEvent
  | PermissionClearedEvent
  | TaskCompleteEvent
  | StopEvent
  | ErrorEvent

export function parseSseData(eventType: string, data: string): BridgeEvent | null {
  try {
    const json = JSON.parse(data)
    return { type: eventType, ...json } as BridgeEvent
  } catch {
    return null
  }
}
```

- [ ] **Step 3: 定义 Bridge API 类型**

`src/types/bridge.ts`:
```typescript
export interface PairRequest {
  code: string
}

export interface PairResponse {
  token: string
  sessionId?: string
  bridgeId?: string
  availableAgents?: string[]
}

export interface CommandRequest {
  command?: string
  sessionId?: string
  permissionId?: string
  decision?: { behavior: 'allow' | 'deny'; message?: string }
  selectedOption?: string
  optionIndex?: number
  allowAll?: boolean
}

export interface BridgeStatus {
  state: string
  sessionId?: string
  bridgeId?: string
  hasPty: boolean
  activeAgent?: string
  availableAgents?: string[]
  sessions?: BridgeSessionInfo[]
  sseClients: number
  pendingPermissions: number
  eventBufferSize: number
}

export interface BridgeSessionInfo {
  id: string
  agent: string
  cwd: string
  folderName: string
  state: string
}

export interface BridgeError {
  error: string
}
```

- [ ] **Step 4: 提交**

```bash
git add apps/mobile/src/types/
git commit -m "feat(mobile): 定义 TypeScript 类型 — Session/Events/Bridge API"
```

---

## Task 3: bridgeService — HTTP API 客户端

**Files:**
- Create: `apps/mobile/src/services/bridgeService.ts`
- Create: `apps/mobile/__tests__/services/bridgeService.test.ts`

- [ ] **Step 1: 编写 bridgeService 测试**

`__tests__/services/bridgeService.test.ts`:
```typescript
import { bridgeService } from '../../src/services/bridgeService'

// Mock fetch
global.fetch = jest.fn()

beforeEach(() => {
  (fetch as jest.Mock).mockClear()
  bridgeService.configure('http://192.168.1.4:7860', 'test-token')
})

describe('bridgeService', () => {
  test('pair sends code and stores token', async () => {
    (fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ token: 'new-token' }),
    })

    const result = await bridgeService.pair('http://192.168.1.4:7860', '123456')
    expect(fetch).toHaveBeenCalledWith(
      'http://192.168.1.4:7860/pair',
      expect.objectContaining({ method: 'POST' })
    )
    expect(result.token).toBe('new-token')
  })

  test('respondToApproval sends permissionId and decision', async () => {
    (fetch as jest.Mock).mockResolvedValueOnce({ ok: true })

    await bridgeService.respondToApproval('perm-123', 'Yes', 0)
    const body = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body)
    expect(body.permissionId).toBe('perm-123')
    expect(body.selectedOption).toBe('Yes')
  })

  test('sendCommand includes sessionId', async () => {
    (fetch as jest.Mock).mockResolvedValueOnce({ ok: true })

    await bridgeService.sendCommand('hello\n', 'ses-abc')
    const body = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body)
    expect(body.command).toBe('hello\n')
    expect(body.sessionId).toBe('ses-abc')
  })
})
```

- [ ] **Step 2: 运行测试验证失败**

```bash
cd apps/mobile && npx jest __tests__/services/bridgeService.test.ts
```

Expected: FAIL — module not found

- [ ] **Step 3: 实现 bridgeService**

`src/services/bridgeService.ts`:
```typescript
import * as SecureStore from 'expo-secure-store'
import type { PairResponse, BridgeStatus, CommandRequest } from '../types/bridge'

class BridgeService {
  private baseURL: string | null = null
  private token: string | null = null

  configure(baseURL: string, token: string) {
    this.baseURL = baseURL
    this.token = token
  }

  get isPaired(): boolean {
    return this.baseURL !== null && this.token !== null
  }

  getBaseURL(): string | null {
    return this.baseURL
  }

  getToken(): string | null {
    return this.token
  }

  async loadCredentials(): Promise<boolean> {
    const url = await SecureStore.getItemAsync('bridge_url')
    const token = await SecureStore.getItemAsync('bridge_token')
    if (url && token) {
      this.baseURL = url
      this.token = token
      return true
    }
    return false
  }

  async pair(baseURL: string, code: string): Promise<PairResponse> {
    const response = await fetch(`${baseURL}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })

    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      if (response.status === 429) throw new Error('Too many attempts')
      if (response.status === 401) {
        throw new Error(body.error?.includes('expired') ? 'Code expired' : 'Invalid code')
      }
      throw new Error(body.error ?? `HTTP ${response.status}`)
    }

    const data: PairResponse = await response.json()
    this.baseURL = baseURL
    this.token = data.token

    await SecureStore.setItemAsync('bridge_url', baseURL)
    await SecureStore.setItemAsync('bridge_token', data.token)

    return data
  }

  async unpair(): Promise<void> {
    this.baseURL = null
    this.token = null
    await SecureStore.deleteItemAsync('bridge_url')
    await SecureStore.deleteItemAsync('bridge_token')
  }

  async fetchStatus(): Promise<BridgeStatus> {
    return this.get<BridgeStatus>('/status')
  }

  async sendCommand(text: string, sessionId?: string): Promise<void> {
    const body: CommandRequest = { command: text }
    if (sessionId) body.sessionId = sessionId
    await this.post('/command', body)
  }

  async respondToApproval(
    permissionId: string,
    optionLabel: string,
    index: number
  ): Promise<void> {
    await this.post('/command', {
      permissionId,
      decision: { behavior: 'allow' },
      selectedOption: optionLabel,
      optionIndex: index,
    })
  }

  async respondToApprovalDeny(permissionId: string): Promise<void> {
    await this.post('/command', {
      permissionId,
      decision: { behavior: 'deny', message: 'Denied from Agent Watch' },
    })
  }

  async respondToApprovalAllowAll(permissionId: string): Promise<void> {
    await this.post('/command', {
      permissionId,
      decision: { behavior: 'allow' },
      allowAll: true,
    })
  }

  private async get<T>(path: string): Promise<T> {
    if (!this.baseURL) throw new Error('Not configured')
    const headers: Record<string, string> = {}
    if (this.token) headers['Authorization'] = `Bearer ${this.token}`

    const response = await fetch(`${this.baseURL}${path}`, { headers })
    if (response.status === 401) throw new Error('TOKEN_REJECTED')
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response.json()
  }

  private async post(path: string, body: Record<string, unknown>): Promise<void> {
    if (!this.baseURL || !this.token) throw new Error('Not configured')

    const response = await fetch(`${this.baseURL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${this.token}`,
      },
      body: JSON.stringify(body),
    })

    if (response.status === 401) throw new Error('TOKEN_REJECTED')
    if (response.status === 404) return // permission expired, silent
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
  }
}

export const bridgeService = new BridgeService()
```

- [ ] **Step 4: 运行测试验证通过**

```bash
npx jest __tests__/services/bridgeService.test.ts
```

Expected: 3 tests PASS

- [ ] **Step 5: 提交**

```bash
git add src/services/bridgeService.ts __tests__/services/bridgeService.test.ts
git commit -m "feat(mobile): bridgeService — HTTP API 客户端 + 测试"
```

---

## Task 4: sseService — SSE 连接与指数退避重连

**Files:**
- Create: `apps/mobile/src/services/sseService.ts`
- Create: `apps/mobile/__tests__/services/sseService.test.ts`

- [ ] **Step 1: 编写 sseService 核心测试**

`__tests__/services/sseService.test.ts`:
```typescript
import { SseService } from '../../src/services/sseService'

describe('SseService', () => {
  test('calculates exponential backoff correctly', () => {
    const svc = new SseService()
    expect(svc.getBackoffDelay(0)).toBe(1000)
    expect(svc.getBackoffDelay(1)).toBe(2000)
    expect(svc.getBackoffDelay(2)).toBe(4000)
    expect(svc.getBackoffDelay(3)).toBe(8000)
    expect(svc.getBackoffDelay(10)).toBe(30000) // capped
  })

  test('shouldFallbackToPolling after 5 failures', () => {
    const svc = new SseService()
    for (let i = 0; i < 4; i++) svc.recordFailure()
    expect(svc.shouldFallbackToPolling()).toBe(false)
    svc.recordFailure()
    expect(svc.shouldFallbackToPolling()).toBe(true)
  })

  test('resetFailures clears failure count', () => {
    const svc = new SseService()
    for (let i = 0; i < 5; i++) svc.recordFailure()
    svc.resetFailures()
    expect(svc.shouldFallbackToPolling()).toBe(false)
  })
})
```

- [ ] **Step 2: 运行测试验证失败**

```bash
npx jest __tests__/services/sseService.test.ts
```

Expected: FAIL

- [ ] **Step 3: 实现 sseService**

`src/services/sseService.ts`:
```typescript
import EventSource from 'react-native-sse'
import type { BridgeEvent } from '../types/events'
import { parseSseData } from '../types/events'

export type SseConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'polling'

interface SseServiceConfig {
  onEvent: (event: BridgeEvent) => void
  onStateChange: (state: SseConnectionState) => void
}

const MAX_BACKOFF_MS = 30_000
const MAX_SSE_FAILURES = 5
const POLLING_INTERVAL_MS = 3_000
const POLLING_SSE_RETRY_MS = 60_000
const HEARTBEAT_TIMEOUT_MS = 20_000

export class SseService {
  private es: EventSource | null = null
  private config: SseServiceConfig | null = null
  private baseURL: string = ''
  private token: string = ''
  private lastEventId: string | null = null

  private failureCount = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setTimeout> | null = null
  private pollingTimer: ReturnType<typeof setInterval> | null = null
  private sseRetryTimer: ReturnType<typeof setInterval> | null = null

  private _state: SseConnectionState = 'disconnected'

  get state(): SseConnectionState {
    return this._state
  }

  private setState(s: SseConnectionState) {
    if (this._state !== s) {
      this._state = s
      this.config?.onStateChange(s)
    }
  }

  // Exposed for testing
  getBackoffDelay(attempt: number): number {
    return Math.min(1000 * Math.pow(2, attempt), MAX_BACKOFF_MS)
  }

  recordFailure() {
    this.failureCount++
  }

  resetFailures() {
    this.failureCount = 0
  }

  shouldFallbackToPolling(): boolean {
    return this.failureCount >= MAX_SSE_FAILURES
  }

  configure(config: SseServiceConfig) {
    this.config = config
  }

  connect(baseURL: string, token: string) {
    this.baseURL = baseURL
    this.token = token
    this.failureCount = 0
    this.startSSE()
  }

  disconnect() {
    this.stopSSE()
    this.stopPolling()
    this.clearTimers()
    this.setState('disconnected')
  }

  private startSSE() {
    this.stopSSE()
    this.setState('connecting')

    const url = `${this.baseURL}/events`
    const headers: Record<string, string> = {
      'Authorization': `Bearer ${this.token}`,
      'Accept': 'text/event-stream',
    }
    if (this.lastEventId) {
      headers['Last-Event-ID'] = this.lastEventId
    }

    const es = new EventSource(url, { headers })
    this.es = es

    es.addEventListener('open', () => {
      this.setState('connected')
      this.resetFailures()
      this.resetHeartbeat()
    })

    const eventTypes = [
      'session', 'tool-output', 'pty-output',
      'permission-request', 'permission-cleared',
      'task-complete', 'stop', 'error',
    ]

    for (const type of eventTypes) {
      es.addEventListener(type, (event: any) => {
        this.resetHeartbeat()
        if (event.lastEventId) this.lastEventId = event.lastEventId
        const parsed = parseSseData(type, event.data ?? '{}')
        if (parsed) this.config?.onEvent(parsed)
      })
    }

    // 监听通用 message 事件以捕获 heartbeat comment
    // 注意：react-native-sse 可能不触发 comment 事件。
    // 如果测试发现空闲期误判断线，改用 `es.addEventListener('message', ...)`
    // 或切换到自定义 fetch+streaming 实现来处理 `:heartbeat` comment。
    es.addEventListener('message', () => {
      this.resetHeartbeat()
    })

    es.addEventListener('error', () => {
      this.handleSSEError()
    })
  }

  private stopSSE() {
    this.es?.close()
    this.es = null
    this.clearHeartbeat()
  }

  private handleSSEError() {
    this.stopSSE()
    this.recordFailure()

    if (this.shouldFallbackToPolling()) {
      this.startPolling()
    } else {
      this.setState('reconnecting')
      const delay = this.getBackoffDelay(this.failureCount - 1)
      this.reconnectTimer = setTimeout(() => this.startSSE(), delay)
    }
  }

  private resetHeartbeat() {
    this.clearHeartbeat()
    this.heartbeatTimer = setTimeout(() => {
      this.handleSSEError()
    }, HEARTBEAT_TIMEOUT_MS)
  }

  private clearHeartbeat() {
    if (this.heartbeatTimer) {
      clearTimeout(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private startPolling() {
    this.stopPolling()
    this.setState('polling')

    this.pollingTimer = setInterval(() => this.poll(), POLLING_INTERVAL_MS)
    this.poll()

    // Periodically try to restore SSE
    this.sseRetryTimer = setInterval(() => {
      this.stopPolling()
      this.resetFailures()
      this.startSSE()
    }, POLLING_SSE_RETRY_MS)
  }

  private stopPolling() {
    if (this.pollingTimer) {
      clearInterval(this.pollingTimer)
      this.pollingTimer = null
    }
    if (this.sseRetryTimer) {
      clearInterval(this.sseRetryTimer)
      this.sseRetryTimer = null
    }
  }

  private async poll() {
    try {
      const response = await fetch(`${this.baseURL}/status`, {
        headers: { 'Authorization': `Bearer ${this.token}` },
      })
      if (response.status === 401) {
        this.config?.onEvent({ type: 'error', error: 'TOKEN_REJECTED' })
        this.disconnect()
      }
    } catch {
      // polling failure, continue silently
    }
  }

  private clearTimers() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.clearHeartbeat()
    this.stopPolling()
  }
}

export const sseService = new SseService()
```

- [ ] **Step 4: 运行测试验证通过**

```bash
npx jest __tests__/services/sseService.test.ts
```

Expected: 3 tests PASS

- [ ] **Step 5: 提交**

```bash
git add src/services/sseService.ts __tests__/services/sseService.test.ts
git commit -m "feat(mobile): sseService — SSE 连接 + 指数退避重连 + polling 降级恢复"
```

---

## Task 5: 三个 Zustand Store

**Files:**
- Create: `apps/mobile/src/stores/connectionStore.ts`
- Create: `apps/mobile/src/stores/sessionStore.ts`
- Create: `apps/mobile/src/stores/approvalStore.ts`
- Create: `apps/mobile/__tests__/stores/connectionStore.test.ts`
- Create: `apps/mobile/__tests__/stores/sessionStore.test.ts`
- Create: `apps/mobile/__tests__/stores/approvalStore.test.ts`

- [ ] **Step 1: 编写 sessionStore 测试**

`__tests__/stores/sessionStore.test.ts`:
```typescript
import { useSessionStore } from '../../src/stores/sessionStore'

beforeEach(() => useSessionStore.getState().reset())

describe('sessionStore', () => {
  test('upsertSession creates new session', () => {
    const { upsertSession } = useSessionStore.getState()
    upsertSession({ id: 's1', agent: 'claude', cwd: '/proj', folderName: 'proj', activity: 'running' })

    const sessions = useSessionStore.getState().sessions
    expect(sessions.get('s1')).toBeDefined()
    expect(sessions.get('s1')!.agent).toBe('claude')
    expect(sessions.get('s1')!.displayName).toBe('Claude · proj')
  })

  test('upsertSession updates existing session', () => {
    const { upsertSession } = useSessionStore.getState()
    upsertSession({ id: 's1', agent: 'claude', cwd: '/proj', folderName: 'proj', activity: 'running' })
    upsertSession({ id: 's1', activity: 'ended' })

    expect(useSessionStore.getState().sessions.get('s1')!.activity).toBe('ended')
  })

  test('appendLine adds to correct session', () => {
    const { upsertSession, appendLine } = useSessionStore.getState()
    upsertSession({ id: 's1', agent: 'claude', cwd: '/a', folderName: 'a', activity: 'running' })
    upsertSession({ id: 's2', agent: 'codex', cwd: '/b', folderName: 'b', activity: 'running' })

    appendLine('s1', { id: '1', text: 'hello', type: 'output', timestamp: Date.now() })
    appendLine('s2', { id: '2', text: 'world', type: 'output', timestamp: Date.now() })

    expect(useSessionStore.getState().sessions.get('s1')!.lines).toHaveLength(1)
    expect(useSessionStore.getState().sessions.get('s2')!.lines).toHaveLength(1)
    expect(useSessionStore.getState().sessions.get('s1')!.lines[0].text).toBe('hello')
  })

  test('appendLine with unknown sessionId goes to _global', () => {
    const { appendLine } = useSessionStore.getState()
    appendLine('_global', { id: '1', text: 'orphan', type: 'output', timestamp: Date.now() })

    // _global session is auto-created
    expect(useSessionStore.getState().sessions.get('_global')!.lines).toHaveLength(1)
  })

  test('removeEnded removes sessions ended > threshold', () => {
    const { upsertSession, removeEnded } = useSessionStore.getState()
    upsertSession({ id: 's1', agent: 'claude', cwd: '/a', folderName: 'a', activity: 'ended', endedAt: Date.now() - 120_000 })
    upsertSession({ id: 's2', agent: 'claude', cwd: '/b', folderName: 'b', activity: 'running' })

    removeEnded(60_000)

    expect(useSessionStore.getState().sessions.has('s1')).toBe(false)
    expect(useSessionStore.getState().sessions.has('s2')).toBe(true)
  })

  test('displayName disambiguates same folder + agent', () => {
    const { upsertSession } = useSessionStore.getState()
    upsertSession({ id: 's1', agent: 'claude', cwd: '/a/proj', folderName: 'proj', activity: 'running' })
    upsertSession({ id: 's2', agent: 'claude', cwd: '/b/proj', folderName: 'proj', activity: 'running' })

    const s1 = useSessionStore.getState().sessions.get('s1')!
    const s2 = useSessionStore.getState().sessions.get('s2')!
    expect(s1.displayName).not.toBe(s2.displayName)
  })
})
```

- [ ] **Step 2: 运行测试验证失败**

```bash
npx jest __tests__/stores/sessionStore.test.ts
```

Expected: FAIL

- [ ] **Step 3: 实现 sessionStore**

`src/stores/sessionStore.ts`:
```typescript
import { create } from 'zustand'
import type { Session, TerminalLine, AgentType, SessionActivity } from '../types/session'

const MAX_LINES = 500
const AGENT_LABELS: Record<string, string> = {
  claude: 'Claude', codex: 'Codex', gemini: 'Gemini',
}

interface SessionStoreState {
  sessions: Map<string, Session>
  activeSessionId: string | null
}

interface SessionStoreActions {
  upsertSession(data: Partial<Session> & { id: string }): void
  appendLine(sessionId: string, line: TerminalLine): void
  setActivity(sessionId: string, activity: SessionActivity): void
  setActive(sessionId: string): void
  removeEnded(thresholdMs?: number): void
  clearLines(sessionId: string): void
  reset(): void
}

function generateDisplayName(
  sessions: Map<string, Session>,
  id: string,
  agent: AgentType,
  folderName: string,
  cwd: string,
): string {
  const label = AGENT_LABELS[agent] ?? agent
  const baseName = `${label} · ${folderName}`

  const duplicates = Array.from(sessions.values()).filter(
    s => s.id !== id && s.agent === agent && s.folderName === folderName
  )

  if (duplicates.length === 0) return baseName

  // Disambiguate with parent directory
  const parent = cwd.split('/').slice(-2, -1)[0] ?? ''
  return `${label} · ${parent}/${folderName}`
}

export const useSessionStore = create<SessionStoreState & SessionStoreActions>((set, get) => ({
  sessions: new Map(),
  activeSessionId: null,

  upsertSession(data) {
    set(state => {
      const sessions = new Map(state.sessions)
      const existing = sessions.get(data.id)

      if (existing) {
        sessions.set(data.id, { ...existing, ...data })
      } else {
        const agent = (data.agent ?? 'claude') as AgentType
        const folderName = data.folderName ?? ''
        const cwd = data.cwd ?? ''
        const displayName = generateDisplayName(sessions, data.id, agent, folderName, cwd)

        const newSession: Session = {
          id: data.id,
          agent,
          cwd,
          folderName,
          displayName,
          activity: data.activity ?? 'running',
          lines: [],
          pendingApprovals: [],
          meta: data.meta,
          startedAt: data.startedAt ?? Date.now(),
          endedAt: data.endedAt,
        }
        sessions.set(data.id, newSession)
      }

      // Refresh display names for all sessions with same folderName
      if (!existing) {
        for (const [sid, s] of sessions) {
          sessions.set(sid, {
            ...s,
            displayName: generateDisplayName(sessions, sid, s.agent, s.folderName, s.cwd),
          })
        }
      }

      return { sessions }
    })
  },

  appendLine(sessionId, line) {
    set(state => {
      const sessions = new Map(state.sessions)
      let session = sessions.get(sessionId)

      if (!session) {
        // Auto-create for _global or unknown
        session = {
          id: sessionId,
          agent: 'claude',
          cwd: '',
          folderName: sessionId === '_global' ? 'Global' : 'Unknown',
          displayName: sessionId === '_global' ? 'Global Log' : `Unknown (${sessionId.slice(0, 8)})`,
          activity: 'idle',
          lines: [],
          pendingApprovals: [],
          startedAt: Date.now(),
        }
      }

      const lines = [...session.lines, line]
      if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES)

      sessions.set(sessionId, { ...session, lines })
      return { sessions }
    })
  },

  setActivity(sessionId, activity) {
    set(state => {
      const sessions = new Map(state.sessions)
      const session = sessions.get(sessionId)
      if (!session) return state

      const update: Partial<Session> = { activity }
      if (activity === 'ended') update.endedAt = Date.now()

      sessions.set(sessionId, { ...session, ...update })
      return { sessions }
    })
  },

  setActive(sessionId) {
    set({ activeSessionId: sessionId })
  },

  removeEnded(thresholdMs = 60_000) {
    set(state => {
      const sessions = new Map(state.sessions)
      const now = Date.now()
      for (const [id, s] of sessions) {
        if (s.activity === 'ended' && s.endedAt && now - s.endedAt > thresholdMs) {
          sessions.delete(id)
        }
      }
      return { sessions }
    })
  },

  clearLines(sessionId) {
    set(state => {
      const sessions = new Map(state.sessions)
      const session = sessions.get(sessionId)
      if (!session) return state
      sessions.set(sessionId, { ...session, lines: [] })
      return { sessions }
    })
  },

  reset() {
    set({ sessions: new Map(), activeSessionId: null })
  },
}))
```

- [ ] **Step 4: 运行测试验证通过**

```bash
npx jest __tests__/stores/sessionStore.test.ts
```

Expected: 6 tests PASS

- [ ] **Step 5: 实现 approvalStore + 测试**

`__tests__/stores/approvalStore.test.ts`:
```typescript
import { useApprovalStore } from '../../src/stores/approvalStore'

beforeEach(() => useApprovalStore.getState().reset())

describe('approvalStore', () => {
  test('addApproval stores by permissionId', () => {
    const { addApproval } = useApprovalStore.getState()
    addApproval({
      permissionId: 'p1',
      sessionId: 's1',
      toolName: 'Bash',
      actionSummary: 'Run: npm install',
      options: [{ label: 'Yes' }, { label: 'No' }],
      receivedAt: Date.now(),
      expiresAt: Date.now() + 540_000,
    })

    expect(useApprovalStore.getState().pending.get('p1')).toBeDefined()
    expect(useApprovalStore.getState().activeApprovalId).toBe('p1')
  })

  test('clearApproval removes by permissionId', () => {
    const { addApproval, clearApproval } = useApprovalStore.getState()
    addApproval({
      permissionId: 'p1', sessionId: 's1', toolName: 'Bash',
      actionSummary: 'test', options: [], receivedAt: Date.now(),
      expiresAt: Date.now() + 540_000,
    })
    clearApproval('p1')

    expect(useApprovalStore.getState().pending.has('p1')).toBe(false)
  })

  test('expireStale removes expired approvals', () => {
    const { addApproval, expireStale } = useApprovalStore.getState()
    addApproval({
      permissionId: 'p1', sessionId: 's1', toolName: 'Bash',
      actionSummary: 'test', options: [], receivedAt: Date.now() - 600_000,
      expiresAt: Date.now() - 60_000, // already expired
    })
    expireStale()

    expect(useApprovalStore.getState().pending.has('p1')).toBe(false)
  })

  test('supports multiple concurrent approvals', () => {
    const { addApproval } = useApprovalStore.getState()
    addApproval({
      permissionId: 'p1', sessionId: 's1', toolName: 'Bash',
      actionSummary: 'cmd 1', options: [], receivedAt: Date.now(),
      expiresAt: Date.now() + 540_000,
    })
    addApproval({
      permissionId: 'p2', sessionId: 's2', toolName: 'Edit',
      actionSummary: 'cmd 2', options: [], receivedAt: Date.now(),
      expiresAt: Date.now() + 540_000,
    })

    expect(useApprovalStore.getState().pending.size).toBe(2)
  })
})
```

`src/stores/approvalStore.ts`:
```typescript
import { create } from 'zustand'
import type { Approval } from '../types/session'
import { bridgeService } from '../services/bridgeService'

interface ApprovalStoreState {
  pending: Map<string, Approval>
  activeApprovalId: string | null
}

interface ApprovalStoreActions {
  addApproval(approval: Approval): void
  respond(permissionId: string, optionLabel: string, index: number): Promise<void>
  clearApproval(permissionId: string): void
  expireStale(): void
  reset(): void
}

export const useApprovalStore = create<ApprovalStoreState & ApprovalStoreActions>((set, get) => ({
  pending: new Map(),
  activeApprovalId: null,

  addApproval(approval) {
    set(state => {
      const pending = new Map(state.pending)
      pending.set(approval.permissionId, approval)
      return { pending, activeApprovalId: approval.permissionId }
    })
  },

  async respond(permissionId, optionLabel, index) {
    const approval = get().pending.get(permissionId)
    if (!approval) return

    get().clearApproval(permissionId)

    const isLast = index === approval.options.length - 1
    const isAllowAll = optionLabel.toLowerCase().includes('allow all')

    try {
      if (approval.question) {
        await bridgeService.respondToApproval(permissionId, optionLabel, index)
      } else if (isAllowAll) {
        await bridgeService.respondToApprovalAllowAll(permissionId)
      } else if (isLast) {
        await bridgeService.respondToApprovalDeny(permissionId)
      } else {
        await bridgeService.respondToApproval(permissionId, optionLabel, index)
      }
    } catch (error) {
      console.warn('[approvalStore] respond failed:', error)
    }
  },

  clearApproval(permissionId) {
    set(state => {
      const pending = new Map(state.pending)
      pending.delete(permissionId)
      const activeApprovalId = state.activeApprovalId === permissionId
        ? (pending.size > 0 ? pending.keys().next().value ?? null : null)
        : state.activeApprovalId
      return { pending, activeApprovalId }
    })
  },

  expireStale() {
    set(state => {
      const pending = new Map(state.pending)
      const now = Date.now()
      for (const [id, a] of pending) {
        if (now > a.expiresAt) pending.delete(id)
      }
      const activeApprovalId = state.activeApprovalId && pending.has(state.activeApprovalId)
        ? state.activeApprovalId
        : (pending.size > 0 ? pending.keys().next().value ?? null : null)
      return { pending, activeApprovalId }
    })
  },

  reset() {
    set({ pending: new Map(), activeApprovalId: null })
  },
}))
```

- [ ] **Step 6: 编写 connectionStore 测试**

`__tests__/stores/connectionStore.test.ts`:
```typescript
import { useConnectionStore } from '../../src/stores/connectionStore'

describe('connectionStore', () => {
  test('initial status is unpaired', () => {
    expect(useConnectionStore.getState().status).toBe('unpaired')
  })

  test('setNetworkReachable updates state', () => {
    useConnectionStore.getState().setNetworkReachable(false)
    expect(useConnectionStore.getState().networkReachable).toBe(false)
    useConnectionStore.getState().setNetworkReachable(true)
    expect(useConnectionStore.getState().networkReachable).toBe(true)
  })

  test('setSseState updates status accordingly', () => {
    useConnectionStore.getState().setSseState('connected')
    expect(useConnectionStore.getState().sseState).toBe('connected')
    expect(useConnectionStore.getState().status).toBe('connected')
  })
})
```

- [ ] **Step 7: 实现 connectionStore**

`src/stores/connectionStore.ts`:
```typescript
import { create } from 'zustand'
import type { ConnectionStatus, SseState } from '../types/session'
import { bridgeService } from '../services/bridgeService'
import AsyncStorage from '@react-native-async-storage/async-storage'

interface ConnectionStoreState {
  status: ConnectionStatus
  bridgeURL: string | null
  machineName: string | null
  lastConnected: Date | null
  networkReachable: boolean
  sseState: SseState
}

interface ConnectionStoreActions {
  pair(code: string, baseURL: string): Promise<void>
  unpair(): Promise<void>
  setNetworkReachable(reachable: boolean): void
  setSseState(state: SseState): void
  loadSavedState(): Promise<void>
}

export const useConnectionStore = create<ConnectionStoreState & ConnectionStoreActions>((set) => ({
  status: 'unpaired',
  bridgeURL: null,
  machineName: null,
  lastConnected: null,
  networkReachable: true,
  sseState: 'disconnected',

  async pair(code, baseURL) {
    set({ status: 'connecting' })
    try {
      await bridgeService.pair(baseURL, code)
      const now = new Date()
      await AsyncStorage.setItem('last_connected', now.toISOString())
      await AsyncStorage.setItem('machine_name', baseURL)
      set({
        status: 'connected',
        bridgeURL: baseURL,
        lastConnected: now,
      })
    } catch (error) {
      set({ status: 'unpaired' })
      throw error
    }
  },

  async unpair() {
    await bridgeService.unpair()
    await AsyncStorage.multiRemove(['last_connected', 'machine_name'])
    set({
      status: 'unpaired',
      bridgeURL: null,
      machineName: null,
      lastConnected: null,
      sseState: 'disconnected',
    })
  },

  setNetworkReachable(reachable) {
    set({ networkReachable: reachable })
  },

  setSseState(sseState) {
    set(state => ({
      sseState,
      status: sseState === 'connected' ? 'connected'
        : sseState === 'disconnected' ? 'disconnected'
        : state.status,
    }))
  },

  async loadSavedState() {
    const hasCreds = await bridgeService.loadCredentials()
    if (hasCreds) {
      set({
        status: 'paired',
        bridgeURL: bridgeService.getBaseURL(),
      })
    }
  },
}))
```

- [ ] **Step 7: 运行所有 store 测试**

```bash
npx jest __tests__/stores/
```

Expected: 所有测试 PASS

- [ ] **Step 8: 提交**

```bash
git add src/stores/ __tests__/stores/
git commit -m "feat(mobile): Zustand stores — connection/session/approval 状态管理"
```

---

## Task 6: eventRouter — SSE 事件分发

**Files:**
- Create: `apps/mobile/src/services/eventRouter.ts`
- Create: `apps/mobile/__tests__/services/eventRouter.test.ts`

- [ ] **Step 1: 编写 eventRouter 测试**

`__tests__/services/eventRouter.test.ts`:
```typescript
import { routeEvent } from '../../src/services/eventRouter'
import { useSessionStore } from '../../src/stores/sessionStore'
import { useApprovalStore } from '../../src/stores/approvalStore'
import type { ToolOutputEvent, PermissionRequestEvent, SessionEvent } from '../../src/types/events'

beforeEach(() => {
  useSessionStore.getState().reset()
  useApprovalStore.getState().reset()
})

describe('eventRouter', () => {
  test('routes session(running) to sessionStore.upsertSession', () => {
    const event: SessionEvent = {
      type: 'session', sessionId: 's1', state: 'running',
      agent: 'claude', cwd: '/proj', folderName: 'proj',
    }
    routeEvent(event)
    expect(useSessionStore.getState().sessions.has('s1')).toBe(true)
  })

  test('routes tool-output to sessionStore.appendLine', () => {
    useSessionStore.getState().upsertSession({ id: 's1', agent: 'claude', cwd: '/a', folderName: 'a', activity: 'running' })

    const event: ToolOutputEvent = {
      type: 'tool-output', sessionId: 's1',
      tool_name: 'Bash', tool_input: { command: 'ls' }, tool_output: 'file.txt',
    }
    routeEvent(event)
    expect(useSessionStore.getState().sessions.get('s1')!.lines.length).toBeGreaterThan(0)
  })

  test('routes permission-request to approvalStore', () => {
    const event: PermissionRequestEvent = {
      type: 'permission-request', sessionId: 's1',
      permissionId: 'p1', tool_name: 'Bash',
      tool_input: { command: 'rm -rf /' },
    }
    routeEvent(event)
    expect(useApprovalStore.getState().pending.has('p1')).toBe(true)
  })

  test('routes event without sessionId to _global', () => {
    const event: ToolOutputEvent = {
      type: 'tool-output', tool_name: 'Bash',
      tool_input: { command: 'echo hi' }, tool_output: 'hi',
    }
    routeEvent(event)
    expect(useSessionStore.getState().sessions.has('_global')).toBe(true)
  })
})
```

- [ ] **Step 2: 运行测试验证失败**

```bash
npx jest __tests__/services/eventRouter.test.ts
```

Expected: FAIL

- [ ] **Step 3: 实现 eventRouter**

`src/services/eventRouter.ts`:
```typescript
import type { BridgeEvent, ToolOutputEvent, PermissionRequestEvent } from '../types/events'
import type { TerminalLine, OptionItem } from '../types/session'
import { useSessionStore } from '../stores/sessionStore'
import { useApprovalStore } from '../stores/approvalStore'

const APPROVAL_TTL_MS = 9 * 60 * 1000

let lineIdCounter = 0
function nextLineId(): string {
  return `l_${++lineIdCounter}_${Date.now()}`
}

function makeLine(text: string, type: TerminalLine['type'], sessionId?: string): TerminalLine {
  return { id: nextLineId(), text, type, sessionId, timestamp: Date.now() }
}

export function routeEvent(event: BridgeEvent): void {
  switch (event.type) {
    case 'session':
      handleSession(event)
      break
    case 'tool-output':
      handleToolOutput(event)
      break
    case 'pty-output':
      handlePtyOutput(event)
      break
    case 'permission-request':
      handlePermissionRequest(event)
      break
    case 'permission-cleared':
      useApprovalStore.getState().clearApproval(event.permissionId)
      break
    case 'task-complete':
      handleTaskComplete(event)
      break
    case 'stop':
      handleStop(event)
      break
    case 'error':
      break
  }
}

function targetSession(sessionId?: string): string {
  return sessionId ?? '_global'
}

function handleSession(event: { sessionId: string; state: string; agent?: string; cwd?: string; folderName?: string }) {
  const store = useSessionStore.getState()
  switch (event.state) {
    case 'running':
      store.upsertSession({
        id: event.sessionId,
        agent: (event.agent as any) ?? 'claude',
        cwd: event.cwd ?? '',
        folderName: event.folderName ?? '',
        activity: 'running',
      })
      break
    case 'ended':
      store.setActivity(event.sessionId, 'ended')
      store.appendLine(event.sessionId, makeLine('Session ended', 'system', event.sessionId))
      break
  }
}

function handleToolOutput(event: ToolOutputEvent) {
  const sid = targetSession(event.sessionId)
  const store = useSessionStore.getState()
  const source = event.source ?? 'claude'
  const prefix = source === 'codex' ? '[codex] ' : ''
  const toolName = event.tool_name
  const toolInput = event.tool_input ?? {}
  const toolOutput = event.tool_output

  switch (toolName) {
    case 'Bash': {
      const cmd = (toolInput.command as string) ?? ''
      store.appendLine(sid, makeLine(`${prefix}$ ${cmd}`, 'command', sid))
      if (toolOutput?.trim()) {
        const lines = toolOutput.split('\n').filter(l => l.trim()).slice(0, 10)
        for (const l of lines) {
          store.appendLine(sid, makeLine(l.trim(), 'output', sid))
        }
        const total = toolOutput.split('\n').length
        if (total > 10) {
          store.appendLine(sid, makeLine(`  ... (${total - 10} more lines)`, 'system', sid))
        }
      }
      break
    }
    case 'Read': {
      const path = (toolInput.file_path as string) ?? ''
      const name = path.split('/').pop() ?? path
      store.appendLine(sid, makeLine(`${prefix}Read ${name}`, 'system', sid))
      break
    }
    case 'Write': {
      const path = (toolInput.file_path as string) ?? ''
      const name = path.split('/').pop() ?? path
      store.appendLine(sid, makeLine(`${prefix}Write ${name}`, 'system', sid))
      break
    }
    case 'Edit': {
      const path = (toolInput.file_path as string) ?? ''
      const name = path.split('/').pop() ?? path
      store.appendLine(sid, makeLine(`${prefix}Edit ${name}`, 'system', sid))
      break
    }
    case 'Grep': {
      const pattern = (toolInput.pattern as string) ?? ''
      store.appendLine(sid, makeLine(`${prefix}grep "${pattern}"`, 'command', sid))
      break
    }
    default:
      store.appendLine(sid, makeLine(`${prefix}[${toolName}]`, 'system', sid))
      break
  }
}

function handlePtyOutput(event: { sessionId?: string; text: string }) {
  const sid = targetSession(event.sessionId)
  const cleaned = event.text
    .replace(/\x1B\[[0-9;]*[a-zA-Z]/g, '')
    .trim()
  if (cleaned) {
    useSessionStore.getState().appendLine(sid, makeLine(cleaned, 'output', sid))
  }
}

function handlePermissionRequest(event: PermissionRequestEvent) {
  const toolInput = event.tool_input ?? {}
  let desc = event.tool_name
  let question: string | undefined
  let options: OptionItem[] = []

  const questions = toolInput.questions as Array<Record<string, unknown>> | undefined
  if (questions?.length) {
    const firstQ = questions[0]
    question = firstQ.question as string | undefined
    desc = (toolInput.command as string) ?? (firstQ.header as string) ?? event.tool_name
    const opts = firstQ.options as Array<Record<string, unknown>> | undefined
    if (opts) {
      options = opts.map(o => ({
        label: (o.label as string) ?? '',
        description: o.description as string | undefined,
      }))
    }
  } else if (toolInput.file_path) {
    const name = (toolInput.file_path as string).split('/').pop() ?? ''
    desc = `${event.tool_name} ${name}`
    options = [{ label: 'Yes' }, { label: 'Yes, allow all' }, { label: 'No' }]
  } else if (toolInput.command) {
    desc = `Run: ${String(toolInput.command).slice(0, 100)}`
    options = [{ label: 'Yes' }, { label: 'Yes, allow all' }, { label: 'No' }]
  } else {
    options = [{ label: 'Yes' }, { label: 'No' }]
  }

  useApprovalStore.getState().addApproval({
    permissionId: event.permissionId,
    sessionId: event.sessionId ?? '_global',
    toolName: event.tool_name,
    actionSummary: desc,
    question,
    options,
    receivedAt: Date.now(),
    expiresAt: Date.now() + APPROVAL_TTL_MS,
  })

  const sid = targetSession(event.sessionId)
  useSessionStore.getState().appendLine(sid, makeLine(`⚠ Permission: ${desc}`, 'system', sid))
}

async function handleTaskComplete(event: { sessionId?: string; summary?: string }) {
  const sid = targetSession(event.sessionId)
  useSessionStore.getState().appendLine(sid, makeLine('Task completed', 'system', sid))

  // 触发本地通知（App 在后台或非当前 session 时提醒用户）
  const Notifications = await import('expo-notifications')
  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'Task Complete',
      body: event.summary ?? 'Claude has finished the task.',
      sound: true,
    },
    trigger: null, // 立即触发
  })
}

function handleStop(event: { sessionId?: string }) {
  const sid = targetSession(event.sessionId)
  const store = useSessionStore.getState()
  store.appendLine(sid, makeLine('— stopped —', 'system', sid))
  if (event.sessionId) store.setActivity(event.sessionId, 'idle')
}
```

- [ ] **Step 4: 运行测试验证通过**

```bash
npx jest __tests__/services/eventRouter.test.ts
```

Expected: 4 tests PASS

- [ ] **Step 5: 提交**

```bash
git add src/services/eventRouter.ts __tests__/services/eventRouter.test.ts
git commit -m "feat(mobile): eventRouter — SSE 事件按 sessionId 精确分发到 stores"
```

---

## Task 7: discoveryService + Hooks

**Files:**
- Create: `apps/mobile/src/services/discoveryService.ts`
- Create: `apps/mobile/src/hooks/useSSE.ts`
- Create: `apps/mobile/src/hooks/useNetworkStatus.ts`
- Create: `apps/mobile/src/hooks/useAppState.ts`

- [ ] **Step 1: 实现 discoveryService**

`src/services/discoveryService.ts`:
```typescript
import Zeroconf from 'react-native-zeroconf'
import AsyncStorage from '@react-native-async-storage/async-storage'

const SERVICE_TYPE = '_claude-watch._tcp.'
const DISCOVERY_TIMEOUT_MS = 10_000
const MAX_RETRIES = 3
const CACHE_KEY = 'last_bridge_address'

export interface DiscoveredBridge {
  host: string
  port: number
  name: string
}

class DiscoveryService {
  private zc: Zeroconf | null = null

  async discover(): Promise<DiscoveredBridge> {
    // Try cached address first
    const cached = await this.getCachedAddress()
    if (cached) {
      const reachable = await this.checkReachable(cached.host, cached.port)
      if (reachable) return cached
    }

    // Bonjour discovery with retries
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        const bridge = await this.bonjourDiscover()
        await this.cacheAddress(bridge)
        return bridge
      } catch {
        if (attempt < MAX_RETRIES - 1) continue
      }
    }

    throw new Error('Bridge not found. Try entering the IP address manually.')
  }

  async discoverAtIP(ip: string): Promise<DiscoveredBridge> {
    for (let port = 7860; port <= 7869; port++) {
      const reachable = await this.checkReachable(ip, port)
      if (reachable) {
        const bridge = { host: ip, port, name: ip }
        await this.cacheAddress(bridge)
        return bridge
      }
    }
    throw new Error('No bridge found at this IP address.')
  }

  private bonjourDiscover(): Promise<DiscoveredBridge> {
    return new Promise((resolve, reject) => {
      const zc = new Zeroconf()
      this.zc = zc
      const timer = setTimeout(() => {
        zc.stop()
        reject(new Error('Discovery timed out'))
      }, DISCOVERY_TIMEOUT_MS)

      zc.on('resolved', (service: any) => {
        clearTimeout(timer)
        zc.stop()
        resolve({
          host: service.host,
          port: service.port,
          name: service.name ?? service.host,
        })
      })

      zc.on('error', (err: any) => {
        clearTimeout(timer)
        zc.stop()
        reject(err)
      })

      zc.scan(SERVICE_TYPE)
    })
  }

  private async checkReachable(host: string, port: number): Promise<boolean> {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3000)
      const response = await fetch(`http://${host}:${port}/status`, {
        signal: controller.signal,
      })
      clearTimeout(timer)
      return response.ok
    } catch {
      return false
    }
  }

  private async cacheAddress(bridge: DiscoveredBridge): Promise<void> {
    await AsyncStorage.setItem(CACHE_KEY, JSON.stringify(bridge))
  }

  private async getCachedAddress(): Promise<DiscoveredBridge | null> {
    const data = await AsyncStorage.getItem(CACHE_KEY)
    return data ? JSON.parse(data) : null
  }

  stop() {
    this.zc?.stop()
  }
}

export const discoveryService = new DiscoveryService()
```

- [ ] **Step 2: 实现 useNetworkStatus hook**

`src/hooks/useNetworkStatus.ts`:
```typescript
import { useEffect } from 'react'
import NetInfo from '@react-native-community/netinfo'
import { useConnectionStore } from '../stores/connectionStore'
import { sseService } from '../services/sseService'

export function useNetworkStatus() {
  const setNetworkReachable = useConnectionStore(s => s.setNetworkReachable)
  const bridgeURL = useConnectionStore(s => s.bridgeURL)

  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener(state => {
      const reachable = state.isConnected === true && state.isInternetReachable !== false
      setNetworkReachable(reachable)

      if (reachable && bridgeURL && sseService.state === 'disconnected') {
        const token = require('../services/bridgeService').bridgeService.getToken()
        if (token) sseService.connect(bridgeURL, token)
      }

      if (!reachable) {
        sseService.disconnect()
      }
    })

    return unsubscribe
  }, [bridgeURL, setNetworkReachable])
}
```

- [ ] **Step 3: 实现 useAppState hook**

`src/hooks/useAppState.ts`:
```typescript
import { useEffect, useRef } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import { sseService } from '../services/sseService'
import { bridgeService } from '../services/bridgeService'
import { useConnectionStore } from '../stores/connectionStore'

export function useAppState() {
  const appState = useRef(AppState.currentState)
  const bridgeURL = useConnectionStore(s => s.bridgeURL)

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      const wasBackground = appState.current.match(/inactive|background/)
      const isNowActive = nextState === 'active'

      if (wasBackground && isNowActive && bridgeURL) {
        const token = bridgeService.getToken()
        if (token) sseService.connect(bridgeURL, token)
      }

      if (nextState.match(/inactive|background/)) {
        sseService.disconnect()
      }

      appState.current = nextState
    })

    return () => subscription.remove()
  }, [bridgeURL])
}
```

- [ ] **Step 4: 实现 useSSE hook**

`src/hooks/useSSE.ts`:
```typescript
import { useEffect } from 'react'
import { sseService } from '../services/sseService'
import { bridgeService } from '../services/bridgeService'
import { routeEvent } from '../services/eventRouter'
import { useConnectionStore } from '../stores/connectionStore'

export function useSSE() {
  const bridgeURL = useConnectionStore(s => s.bridgeURL)
  const status = useConnectionStore(s => s.status)
  const setSseState = useConnectionStore(s => s.setSseState)

  useEffect(() => {
    if (status !== 'paired' && status !== 'connected') return

    const token = bridgeService.getToken()
    if (!bridgeURL || !token) return

    sseService.configure({
      onEvent: (event) => {
        if (event.type === 'error' && (event as any).error === 'TOKEN_REJECTED') {
          useConnectionStore.getState().unpair()
          return
        }
        routeEvent(event)
      },
      onStateChange: setSseState,
    })

    sseService.connect(bridgeURL, token)

    return () => sseService.disconnect()
  }, [bridgeURL, status, setSseState])
}
```

- [ ] **Step 5: 提交**

```bash
git add src/services/discoveryService.ts src/hooks/
git commit -m "feat(mobile): discoveryService + hooks (SSE/网络/前后台生命周期)"
```

---

## Task 8: UI — 配对页 + 主面板

**Files:**
- Modify: `apps/mobile/app/_layout.tsx`
- Modify: `apps/mobile/app/index.tsx`
- Create: `apps/mobile/app/pairing.tsx`
- Create: `apps/mobile/app/dashboard.tsx`
- Create: `apps/mobile/src/components/ConnectionBadge.tsx`
- Create: `apps/mobile/src/components/SessionCard.tsx`

- [ ] **Step 1: 更新根布局注入 hooks**

`app/_layout.tsx` — 注入 `useSSE()`、`useNetworkStatus()`、`useAppState()` 三个 hook。全局定时器在 Task 11 统一添加，此处不加。

- [ ] **Step 2: 更新入口路由守卫**

`app/index.tsx` — 读取 connectionStore.status，unpaired → `/pairing`，其余 → `/dashboard`。

- [ ] **Step 3: 实现配对页**

`app/pairing.tsx` — Bonjour 自动发现动画 + 6 位码输入 + 手动 IP 输入兜底 + 配对错误处理。

- [ ] **Step 4: 实现主面板**

`app/dashboard.tsx` — 顶部 ConnectionBadge + session 列表（FlatList of SessionCard）+ 无 session 时的等待状态。

- [ ] **Step 5: 实现 ConnectionBadge 和 SessionCard 组件**

`src/components/ConnectionBadge.tsx` — 显示连接状态（绿点/黄点/红点 + 文字）。
`src/components/SessionCard.tsx` — 显示 displayName + activity 状态 + agent icon + 最后一行终端输出预览。

- [ ] **Step 6: 手动测试配对流程**

启动 Node.js bridge (`node skill/bridge/server.js`)，启动 Expo dev client，验证：
1. 自动发现 bridge（或手动 IP）
2. 输入配对码 → 成功跳转到 dashboard
3. dashboard 显示连接状态

- [ ] **Step 7: 提交**

```bash
git add app/ src/components/ConnectionBadge.tsx src/components/SessionCard.tsx
git commit -m "feat(mobile): 配对页 + 主面板 UI + ConnectionBadge + SessionCard"
```

---

## Task 9: UI — Session 详情 + 终端视图

**Files:**
- Create: `apps/mobile/app/session/[id].tsx`
- Create: `apps/mobile/src/components/TerminalView.tsx`
- Create: `apps/mobile/src/components/TerminalLine.tsx`

- [ ] **Step 1: 实现 TerminalLine 组件**

`src/components/TerminalLine.tsx` — 根据 type（command/output/system/error/thinking）渲染不同颜色和样式。command 为绿色带 $ 前缀，error 为红色，thinking 为脉冲动画。

- [ ] **Step 2: 实现 TerminalView 组件**

`src/components/TerminalView.tsx` — 使用 FlashList 渲染 session.lines，自动滚动到底部，下拉刷新清空。

- [ ] **Step 3: 实现 Session 详情页**

`app/session/[id].tsx` — 从 sessionStore 读取对应 session，TerminalView 占满屏幕，底部命令输入栏（TextInput + Send 按钮），顶部 header 显示 displayName + activity。

- [ ] **Step 4: 手动测试终端输出**

启动 bridge + Claude Code session，验证：
1. terminal 行实时更新
2. 不同 tool-output 类型正确渲染
3. 发送命令成功

- [ ] **Step 5: 提交**

```bash
git add app/session/ src/components/TerminalView.tsx src/components/TerminalLine.tsx
git commit -m "feat(mobile): Session 详情页 + TerminalView (FlashList) + 命令输入"
```

---

## Task 10: UI — 权限审批弹窗

**Files:**
- Create: `apps/mobile/src/components/ApprovalSheet.tsx`
- Modify: `apps/mobile/app/session/[id].tsx`
- Modify: `apps/mobile/app/dashboard.tsx`

- [ ] **Step 1: 实现 ApprovalSheet 组件**

`src/components/ApprovalSheet.tsx` — 底部弹窗（Modal），显示：
- 来源 session displayName
- 操作描述 (actionSummary)
- question 文字（如有）
- 倒计时进度条（最后 30 秒闪烁）
- 选项按钮列表（最后一个为红色/拒绝）

点击选项 → `approvalStore.respond(permissionId, label, index)`

- [ ] **Step 2: 在 Session 详情页接入 ApprovalSheet**

当 `approvalStore.activeApprovalId` 对应当前 session 时显示。

- [ ] **Step 3: 在 Dashboard 添加审批横幅**

当有其他 session 的 pending approval 时，顶部显示横幅 "Session X 需要审批"，点击跳转。

- [ ] **Step 4: 手动测试审批流程**

触发 Claude Code 权限请求，验证：
1. ApprovalSheet 弹出
2. 倒计时正确
3. 点击选项后 Claude Code 继续执行
4. permission-cleared 事件正确清理

- [ ] **Step 5: 提交**

```bash
git add src/components/ApprovalSheet.tsx app/session/ app/dashboard.tsx
git commit -m "feat(mobile): ApprovalSheet 权限审批弹窗 + 倒计时 + 多 session 横幅"
```

---

## Task 11: UI — 设置页 + 收尾

**Files:**
- Create: `apps/mobile/app/settings.tsx`
- Modify: `apps/mobile/app/_layout.tsx`

- [ ] **Step 1: 实现设置页**

`app/settings.tsx` — 显示 Bridge 信息（URL、machine name、last connected）+ Forget Mac 按钮（→ connectionStore.unpair）+ 诊断信息（SSE state、session count、network reachable）。

- [ ] **Step 2: 添加全局定时器（统一在 _layout.tsx）**

在 `_layout.tsx` 的根组件中用 `useEffect` 注册全局定时器（**仅在此处注册一次**，不在其他页面重复）：

```typescript
useEffect(() => {
  const approvalTimer = setInterval(() => useApprovalStore.getState().expireStale(), 10_000)
  const sessionTimer = setInterval(() => useSessionStore.getState().removeEnded(), 30_000)
  return () => {
    clearInterval(approvalTimer)
    clearInterval(sessionTimer)
  }
}, [])
```

- [ ] **Step 3: 全流程集成测试**

启动 bridge + app，完整测试：
1. 配对（Bonjour + 手动 IP）
2. 多 session（同时开 2+ Claude Code）→ session 列表正确
3. 终端输出隔离 → 各 session 输出不串
4. 权限审批 → 响应到达 Claude Code
5. 断网 → 重连 → SSE 恢复 + Last-Event-ID 补齐
6. 杀 bridge → 重启 → 401 → 自动 unpair
7. App 后台 → 前台 → 重连

- [ ] **Step 4: 提交**

```bash
git add app/settings.tsx app/_layout.tsx
git commit -m "feat(mobile): 设置页 + 全局定时器 + 集成验证"
```

---

## Task 12: 最终清理 + 文档

**Files:**
- Modify: `apps/mobile/README.md`
- Modify: `apps/mobile/package.json`

- [ ] **Step 1: 编写 README**

说明如何运行 dev client、构建、配对流程。

- [ ] **Step 2: 运行全部测试**

```bash
cd apps/mobile && npx jest --coverage
```

Expected: 所有测试通过，覆盖率 > 70%（services + stores）

- [ ] **Step 3: 最终提交**

```bash
git add .
git commit -m "docs(mobile): README + 测试覆盖率确认"
```
