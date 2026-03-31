import AsyncStorage from '@react-native-async-storage/async-storage'
import Zeroconf from 'react-native-zeroconf'

const SERVICE_TYPE = '_claude-watch._tcp.'
const BONJOUR_TIMEOUT_MS = 4_000
const CACHE_KEY = 'last_bridge_address'
const STATUS_FETCH_TIMEOUT_MS = 2_000
const PORT_START = 7860
const PORT_END = 7869

export interface DiscoveredBridge {
  host: string
  port: number
  name: string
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
      console.log('[discovery] using cached bridge:', cached.host, cached.port)
      return cached
    }

    try {
      console.log('[discovery] trying bonjour...')
      const bridge = await this.bonjourDiscover()
      console.log('[discovery] bonjour found:', bridge.host, bridge.port)
      await this.cacheAddress(bridge)
      return bridge
    } catch {
      console.log('[discovery] bonjour failed, skipping')
    }

    throw new Error('未发现 Bridge，请在 Bridge 端复制 IP 后手动连接')
  }

  async discoverAtIP(ip: string): Promise<DiscoveredBridge> {
    console.log(`[discovery] scanning IP ${ip} ports ${PORT_START}-${PORT_END}`)
    const checks = []
    for (let port = PORT_START; port <= PORT_END; port++) {
      checks.push(
        this.checkReachable(ip, port).then((ok) => {
          console.log(`[discovery] ${ip}:${port} => ${ok ? 'OK' : 'unreachable'}`)
          return ok ? port : null
        }),
      )
    }
    const results = await Promise.all(checks)
    const found = results.find((p) => p !== null)
    if (found != null) {
      console.log(`[discovery] found bridge at ${ip}:${found}`)
      const bridge: DiscoveredBridge = { host: ip, port: found, name: 'manual' }
      await this.cacheAddress(bridge)
      return bridge
    }
    throw new Error(`未在 ${ip} 的 ${PORT_START}-${PORT_END} 端口找到 Bridge`)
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
        try { zc.stop() } catch { /* ignore */ }
        if (this.zc === zc) this.zc = null
        if (bridge) resolve(bridge)
        else reject(err ?? new Error('discovery failed'))
      }

      const timer = setTimeout(() => finish(new Error('timeout')), BONJOUR_TIMEOUT_MS)

      zc.on('resolved', (service: { name: string; addresses?: string[]; port: number }) => {
        const addrs = service.addresses ?? []
        const host = addrs.find((a) => !a.includes(':')) ?? addrs[0] ?? null
        if (!host) return
        void (async () => {
          try {
            if (await this.checkReachable(host, service.port)) {
              finish(undefined, { host, port: service.port, name: service.name })
            }
          } catch { /* wait */ }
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
    const url = statusUrl(host, port)
    const controller = new AbortController()
    const t = setTimeout(() => controller.abort(), STATUS_FETCH_TIMEOUT_MS)
    try {
      const res = await fetch(url, { signal: controller.signal })
      return res.ok
    } catch (e) {
      console.warn(`[discovery] fetch ${url} failed:`, (e as Error)?.message ?? e)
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
      try { this.zc.stop() } catch { /* ignore */ }
      this.zc = null
    }
  }

  stop() {
    this.stopZeroconfInstance()
  }
}

export const discoveryService = new DiscoveryService()
