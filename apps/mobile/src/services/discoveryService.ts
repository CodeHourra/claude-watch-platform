import AsyncStorage from '@react-native-async-storage/async-storage'
import Zeroconf from 'react-native-zeroconf'

const SERVICE_TYPE = '_claude-watch._tcp.'
const DISCOVERY_TIMEOUT_MS = 10_000
const MAX_RETRIES = 3
const CACHE_KEY = 'last_bridge_address'
const STATUS_FETCH_TIMEOUT_MS = 3_000
const RETRY_DELAY_MS = 800

export interface DiscoveredBridge {
  host: string
  port: number
  name: string
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function pickHost(addresses: string[]): string | null {
  if (!addresses.length) return null
  const v4 = addresses.find((a) => !a.includes(':'))
  return v4 ?? addresses[0] ?? null
}

function statusUrl(host: string, port: number): string {
  const h = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host
  return `http://${h}:${port}/status`
}

class DiscoveryService {
  private zc: Zeroconf | null = null

  async discover(): Promise<DiscoveredBridge> {
    const cached = await this.getCachedAddress()
    if (cached && (await this.checkReachable(cached.host, cached.port))) {
      return cached
    }

    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      try {
        const bridge = await this.bonjourDiscover()
        await this.cacheAddress(bridge)
        return bridge
      } catch {
        if (attempt < MAX_RETRIES - 1) await sleep(RETRY_DELAY_MS)
      }
    }

    throw new Error('Bridge not found. Try entering the IP address manually.')
  }

  async discoverAtIP(ip: string): Promise<DiscoveredBridge> {
    for (let port = 7860; port <= 7869; port++) {
      if (await this.checkReachable(ip, port)) {
        const bridge: DiscoveredBridge = { host: ip, port, name: 'manual' }
        await this.cacheAddress(bridge)
        return bridge
      }
    }
    throw new Error('Bridge not found. Try entering the IP address manually.')
  }

  private bonjourDiscover(): Promise<DiscoveredBridge> {
    return new Promise((resolve, reject) => {
      this.stopZeroconfInstance()
      const zc = new Zeroconf()
      this.zc = zc
      let settled = false

      const finish = (err?: Error, bridge?: DiscoveredBridge) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        zc.removeAllListeners()
        try {
          zc.stop()
        } catch {
          /* ignore */
        }
        if (this.zc === zc) this.zc = null
        if (bridge) resolve(bridge)
        else reject(err ?? new Error('discovery failed'))
      }

      const timer = setTimeout(() => {
        finish(new Error('timeout'))
      }, DISCOVERY_TIMEOUT_MS)

      zc.on('resolved', (service: { name: string; addresses?: string[]; port: number }) => {
        const host = pickHost(service.addresses ?? [])
        if (!host) return
        void (async () => {
          try {
            if (await this.checkReachable(host, service.port)) {
              finish(undefined, { host, port: service.port, name: service.name })
            }
          } catch {
            /* wait for another service or timeout */
          }
        })()
      })

      zc.on('error', (err: unknown) => {
        finish(err instanceof Error ? err : new Error(String(err)))
      })

      try {
        const scanType = SERVICE_TYPE.replace(/^_/, '').replace(/\._tcp\.$/, '')
        zc.scan(scanType, 'tcp', 'local.')
      } catch (e) {
        finish(e instanceof Error ? e : new Error(String(e)))
      }
    })
  }

  private async checkReachable(host: string, port: number): Promise<boolean> {
    const controller = new AbortController()
    const t = setTimeout(() => controller.abort(), STATUS_FETCH_TIMEOUT_MS)
    try {
      const res = await fetch(statusUrl(host, port), { signal: controller.signal })
      return res.ok
    } catch {
      return false
    } finally {
      clearTimeout(t)
    }
  }

  private async cacheAddress(bridge: DiscoveredBridge): Promise<void> {
    await AsyncStorage.setItem(CACHE_KEY, JSON.stringify(bridge))
  }

  async getCachedAddress(): Promise<DiscoveredBridge | null> {
    try {
      const raw = await AsyncStorage.getItem(CACHE_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw) as Partial<DiscoveredBridge>
      if (
        typeof parsed.host === 'string' &&
        typeof parsed.port === 'number' &&
        typeof parsed.name === 'string'
      ) {
        return { host: parsed.host, port: parsed.port, name: parsed.name }
      }
      return null
    } catch {
      return null
    }
  }

  private stopZeroconfInstance() {
    if (this.zc) {
      try {
        this.zc.stop()
      } catch {
        /* ignore */
      }
      this.zc = null
    }
  }

  stop() {
    this.stopZeroconfInstance()
  }
}

export const discoveryService = new DiscoveryService()
