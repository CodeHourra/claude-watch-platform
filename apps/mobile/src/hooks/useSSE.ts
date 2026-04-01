import { useEffect } from 'react'
import { router } from 'expo-router'
import { bridgeService } from '@/services/bridgeService'
import type { SseConnectionState } from '@/services/sseService'
import { sseService } from '@/services/sseService'
import { routeEvent } from '@/services/eventRouter'
import type { SseState } from '@/types/session'
import { useConnectionStore } from '@/stores/connectionStore'

function mapSseState(state: SseConnectionState): SseState {
  switch (state) {
    case 'connecting':
      return 'reconnecting'
    case 'reconnecting':
      return 'reconnecting'
    case 'polling':
      return 'polling'
    case 'connected':
      return 'connected'
    case 'disconnected':
    default:
      return 'disconnected'
  }
}

/** Subscribes via `bridgeURL` + `isPaired()` so `status` flips (e.g. paired→connected) do not reset SSE or internal reconnect. */
export function useSSE() {
  const bridgeURL = useConnectionStore((s) => s.bridgeURL)
  const setSseState = useConnectionStore((s) => s.setSseState)
  const unpair = useConnectionStore((s) => s.unpair)

  useEffect(() => {
    const paired = bridgeService.isPaired()
    const shouldConnect = bridgeURL.length > 0 && paired

    if (!shouldConnect) {
      sseService.disconnect()
      return
    }

    sseService.configure({
      onEvent: (event) => {
        if (event.type === 'error' && event.error === 'TOKEN_REJECTED') {
          void unpair().then(() => router.replace('/pairing'))
          return
        }
        routeEvent(event)
      },
      onStateChange: (state) => {
        setSseState(mapSseState(state))
        if (state === 'connected' || state === 'polling') {
          void bridgeService.fetchStatus().then((st) => {
            if (st) {
              useConnectionStore.getState().setBridgeMetaFromStatus(st)
            }
          })
        }
      },
    })

    sseService.connect(bridgeURL, bridgeService.getToken())

    return () => {
      sseService.disconnect()
    }
  }, [bridgeURL, setSseState, unpair])
}
