import { create } from 'zustand'
import type { BridgeStatus } from '@/types/bridge'
import type { ConnectionStatus, SseState } from '@/types/session'
import { bridgeService } from '@/services/bridgeService'
import { useHookTimelineStore } from '@/stores/hookTimelineStore'

interface ConnectionState {
  status: ConnectionStatus
  bridgeURL: string
  machineName: string
  lastConnected: number | null
  networkReachable: boolean
  sseState: SseState
  /** 与 Bridge `GET /status` 的 `ingestPreference` 对齐。 */
  ingestPreference: 'pty' | 'hooks'
  hooksInstalled: boolean | null
  degradedReason: string | null

  pair: (code: string, baseURL: string) => Promise<void>
  unpair: () => Promise<void>
  setNetworkReachable: (reachable: boolean) => void
  setSseState: (state: SseState) => void
  setBridgeMetaFromStatus: (st: BridgeStatus) => void
  loadSavedState: () => Promise<void>
  reset: () => void
}

const initialState = {
  status: 'unpaired' as ConnectionStatus,
  bridgeURL: '',
  machineName: '',
  lastConnected: null as number | null,
  networkReachable: true,
  sseState: 'disconnected' as SseState,
  ingestPreference: 'pty' as const,
  hooksInstalled: null as boolean | null,
  degradedReason: null as string | null,
}

export const useConnectionStore = create<ConnectionState>()((set, get) => ({
  ...initialState,

  pair: async (code, baseURL) => {
    set({ status: 'connecting' })
    try {
      await bridgeService.pair(baseURL, code)
      set({
        status: 'paired',
        bridgeURL: bridgeService.getBaseURL(),
      })
      const st = await bridgeService.fetchStatus()
      if (st) {
        get().setBridgeMetaFromStatus(st)
      }
    } catch (err) {
      set({ status: 'unpaired' })
      throw err
    }
  },

  unpair: async () => {
    await bridgeService.unpair()
    set({ ...initialState })
  },

  setNetworkReachable: (reachable) => {
    set({ networkReachable: reachable })
  },

  setSseState: (sseState) => {
    let status: ConnectionStatus
    switch (sseState) {
      case 'connected':
        status = 'connected'
        break
      case 'disconnected':
        status = 'disconnected'
        break
      default:
        status = 'connecting'
    }
    set((prev) => ({
      sseState,
      status,
      lastConnected: sseState === 'connected' ? Date.now() : prev.lastConnected,
    }))
  },

  setBridgeMetaFromStatus: (st) => {
    set({
      ingestPreference: st.ingestPreference === 'hooks' ? 'hooks' : 'pty',
      hooksInstalled: typeof st.hooksInstalled === 'boolean' ? st.hooksInstalled : null,
      degradedReason: st.degradedReason ?? null,
    })
  },

  loadSavedState: async () => {
    await bridgeService.loadCredentials()
    if (bridgeService.isPaired()) {
      set({
        status: 'paired',
        bridgeURL: bridgeService.getBaseURL(),
      })
    }
  },

  reset: () => {
    useHookTimelineStore.getState().reset()
    set({ ...initialState })
  },
}))
