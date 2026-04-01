import * as SecureStore from 'expo-secure-store'
import type { BridgeStatus, CommandRequest, PairRequest, PairResponse } from '@/types/bridge'

const SECURE_KEY_BASE_URL = 'bridge.baseURL'
const SECURE_KEY_TOKEN = 'bridge.token'

function normalizeBaseURL(url: string): string {
  return url.replace(/\/+$/, '')
}

class BridgeService {
  private baseURL = ''
  private token = ''

  configure(baseURL: string, token: string): void {
    this.baseURL = normalizeBaseURL(baseURL)
    this.token = token
  }

  isPaired(): boolean {
    return Boolean(this.baseURL && this.token)
  }

  getBaseURL(): string {
    return this.baseURL
  }

  getToken(): string {
    return this.token
  }

  async loadCredentials(): Promise<void> {
    const [url, tok] = await Promise.all([
      SecureStore.getItemAsync(SECURE_KEY_BASE_URL),
      SecureStore.getItemAsync(SECURE_KEY_TOKEN),
    ])
    if (url) this.baseURL = normalizeBaseURL(url)
    if (tok) this.token = tok
  }

  async pair(baseURL: string, code: string): Promise<PairResponse> {
    const normalized = normalizeBaseURL(baseURL)
    const body: PairRequest = { code }
    const res = await fetch(`${normalized}/pair`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`,
      },
      body: JSON.stringify(body),
    })
    if (res.status === 401) throw new Error('TOKEN_REJECTED')
    if (!res.ok) {
      const text = await res.text()
      throw new Error(text || `HTTP ${res.status}`)
    }
    const data = (await res.json()) as PairResponse
    this.baseURL = normalized
    this.token = data.token
    await Promise.all([
      SecureStore.setItemAsync(SECURE_KEY_BASE_URL, normalized),
      SecureStore.setItemAsync(SECURE_KEY_TOKEN, data.token),
    ])
    return data
  }

  async unpair(): Promise<void> {
    this.baseURL = ''
    this.token = ''
    await Promise.all([
      SecureStore.deleteItemAsync(SECURE_KEY_BASE_URL),
      SecureStore.deleteItemAsync(SECURE_KEY_TOKEN),
    ])
  }

  async fetchStatus(): Promise<BridgeStatus | null> {
    return this.get<BridgeStatus>('/status')
  }

  async sendCommand(text: string, sessionId?: string): Promise<void> {
    const body: CommandRequest = { command: text }
    if (sessionId !== undefined) body.sessionId = sessionId
    await this.post('/command', body as Record<string, unknown>)
  }

  async fetchPtyBuffer(sessionId: string): Promise<{ data: string; offset: number } | null> {
    return this.get<{ data: string; offset: number }>(`/session/${sessionId}/pty-buffer`)
  }

  async respondToApproval(
    permissionId: string,
    optionLabel: string,
    index: number,
  ): Promise<void> {
    const body: CommandRequest = {
      permissionId,
      decision: { behavior: 'allow' },
      selectedOption: optionLabel,
      optionIndex: index,
    }
    await this.post('/command', body as Record<string, unknown>)
  }

  async respondToApprovalDeny(permissionId: string): Promise<void> {
    const body: CommandRequest = {
      permissionId,
      decision: { behavior: 'deny' },
    }
    await this.post('/command', body as Record<string, unknown>)
  }

  async respondToApprovalAllowAll(permissionId: string): Promise<void> {
    const body: CommandRequest = {
      permissionId,
      decision: { behavior: 'allow' },
      allowAll: true,
    }
    await this.post('/command', body as Record<string, unknown>)
  }

  private authHeaders(includeJson: boolean): Record<string, string> {
    const h: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
    }
    if (includeJson) h['Content-Type'] = 'application/json'
    return h
  }

  private async get<T>(path: string): Promise<T | null> {
    const url = `${this.baseURL}${path}`
    const res = await fetch(url, {
      method: 'GET',
      headers: this.authHeaders(false),
    })
    if (res.status === 404) {
      await res.text().catch(() => {})
      return null
    }
    if (res.status === 401) throw new Error('TOKEN_REJECTED')
    if (!res.ok) {
      const text = await res.text()
      throw new Error(text || `HTTP ${res.status}`)
    }
    return (await res.json()) as T
  }

  private async post(path: string, body: Record<string, unknown>): Promise<void> {
    const url = `${this.baseURL}${path}`
    const res = await fetch(url, {
      method: 'POST',
      headers: this.authHeaders(true),
      body: JSON.stringify(body),
    })
    if (res.status === 404) {
      await res.text().catch(() => {})
      return
    }
    if (res.status === 401) throw new Error('TOKEN_REJECTED')
    if (!res.ok) {
      const text = await res.text()
      throw new Error(text || `HTTP ${res.status}`)
    }
    await res.text().catch(() => {})
  }
}

export const bridgeService = new BridgeService()
