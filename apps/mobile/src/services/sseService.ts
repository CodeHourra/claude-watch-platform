import EventSource from 'react-native-sse'
import type { BridgeEvent } from '../types/events'
import { parseSseData } from '../types/events'

export type SseConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'polling'

interface SseServiceConfig {
  onEvent: (event: BridgeEvent) => void
  onStateChange: (state: SseConnectionState) => void
}

const MAX_BACKOFF_MS = 30_000
const MAX_SSE_FAILURES = 5
const POLLING_INTERVAL_MS = 3_000
const POLLING_SSE_RETRY_MS = 60_000
const HEARTBEAT_TIMEOUT_MS = 20_000

const SSE_EVENT_TYPES = [
  'session',
  'tool-output',
  'pty-output',
  'permission-request',
  'permission-cleared',
  'task-complete',
  'stop',
  'error',
] as const

export class SseService {
  private es: EventSource<string> | null = null
  private config: SseServiceConfig | null = null
  private baseURL = ''
  private token = ''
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

  getBackoffDelay(attempt: number): number {
    return Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS)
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
    this.baseURL = baseURL.replace(/\/$/, '')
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
      Authorization: `Bearer ${this.token}`,
      Accept: 'text/event-stream',
    }
    if (this.lastEventId) {
      headers['Last-Event-ID'] = this.lastEventId
    }

    const es = new EventSource<string>(url, { headers })
    this.es = es

    es.addEventListener('open', () => {
      this.setState('connected')
      this.resetFailures()
      this.resetHeartbeat()
    })

    for (const type of SSE_EVENT_TYPES) {
      es.addEventListener(type, (event) => {
        const e = event as { data?: string | null; lastEventId?: string | null }
        this.resetHeartbeat()
        if (e.lastEventId) this.lastEventId = e.lastEventId
        const parsed = parseSseData(type, e.data ?? '{}')
        if (parsed) this.config?.onEvent(parsed)
      })
    }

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
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    this.stopSSE()
    this.recordFailure()

    if (this.shouldFallbackToPolling()) {
      this.startPolling()
    } else {
      this.setState('reconnecting')
      const delay = this.getBackoffDelay(this.failureCount - 1)
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null
        this.startSSE()
      }, delay)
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

    this.pollingTimer = setInterval(() => {
      void this.poll()
    }, POLLING_INTERVAL_MS)
    void this.poll()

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
        headers: { Authorization: `Bearer ${this.token}` },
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
