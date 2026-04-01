import EventSource from 'react-native-sse'
import { syncSessionsFromBridge } from '@/services/sessionSync'
import { summarizeSsePayload } from '@/services/sseDebug'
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
  /** Bridge `cw_pty` narrative stream (terminal mirror). */
  'pty-raw',
  'pty-output',
  'pty-sync',
  'permission-request',
  'permission-cleared',
  'task-complete',
  'stop',
  'chat-message',
  'chat-thinking',
  'chat-tool-call',
  'chat-tool-result',
  'chat-progress',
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
      console.log(`[sse] ${this._state} -> ${s}`)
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
    console.log('[sse] connect to', baseURL)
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
      void syncSessionsFromBridge()
    })

    for (const type of SSE_EVENT_TYPES) {
      es.addEventListener(type, (event) => {
        const e = event as { data?: string | null; lastEventId?: string | null }
        this.resetHeartbeat()
        if (e.lastEventId) this.lastEventId = e.lastEventId
        const raw = e.data ?? '{}'
        if (__DEV__) {
          const line = JSON.stringify(summarizeSsePayload(type, raw))
          console.log(`[sse:push] id=${e.lastEventId ?? ''} ${line}`)
        }
        const parsed = parseSseData(type, raw)
        if (parsed) this.config?.onEvent(parsed)
      })
    }

    es.addEventListener('heartbeat', () => {
      this.resetHeartbeat()
    })

    es.addEventListener('message', () => {
      this.resetHeartbeat()
    })

    es.addEventListener('error', (e) => {
      const ev = e as { xhrStatus?: number; data?: string | null; lastEventId?: string | null }

      if (ev.data) {
        this.resetHeartbeat()
        if (ev.lastEventId) this.lastEventId = ev.lastEventId
        const parsed = parseSseData('error', ev.data)
        if (parsed) this.config?.onEvent(parsed)
        return
      }

      console.warn('[sse] connection error, failures:', this.failureCount + 1, 'status:', ev.xhrStatus)
      if (ev.xhrStatus === 401) {
        this.stopSSE()
        this.clearTimers()
        this.setState('disconnected')
        this.config?.onEvent({ type: 'error', error: 'TOKEN_REJECTED' })
        return
      }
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
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.token}`,
      }
      if (this.lastEventId) {
        headers['Last-Event-ID'] = this.lastEventId
      }
      const response = await fetch(`${this.baseURL}/events/poll`, { headers })
      if (response.status === 401) {
        this.config?.onEvent({ type: 'error', error: 'TOKEN_REJECTED' })
        this.disconnect()
        return
      }
      if (!response.ok) return
      const body = (await response.json()) as {
        events?: { id: number; event: string; data: string }[]
      }
      if (body.events) {
        for (const entry of body.events) {
          this.lastEventId = String(entry.id)
          if (__DEV__) {
            const line = JSON.stringify(summarizeSsePayload(entry.event, entry.data))
            console.log(`[sse:poll] id=${entry.id} ${line}`)
          }
          const parsed = parseSseData(entry.event, entry.data)
          if (parsed) this.config?.onEvent(parsed)
        }
      }
      void syncSessionsFromBridge()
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
