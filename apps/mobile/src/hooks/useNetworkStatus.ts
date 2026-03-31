import NetInfo from '@react-native-community/netinfo'
import { useEffect } from 'react'
import { bridgeService } from '@/services/bridgeService'
import { sseService } from '@/services/sseService'
import { useConnectionStore } from '@/stores/connectionStore'

function isNetworkReachable(state: {
  isConnected: boolean | null
  isInternetReachable: boolean | null
}): boolean {
  if (state.isConnected !== true) return false
  if (state.isInternetReachable === false) return false
  return true
}

export function useNetworkStatus() {
  const bridgeURL = useConnectionStore((s) => s.bridgeURL)
  const setNetworkReachable = useConnectionStore((s) => s.setNetworkReachable)

  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      const reachable = isNetworkReachable(state)
      setNetworkReachable(reachable)

      if (!reachable) {
        sseService.disconnect()
        return
      }

      if (!bridgeURL) return
      if (sseService.state !== 'disconnected') return
      if (!bridgeService.isPaired()) return

      sseService.connect(bridgeService.getBaseURL(), bridgeService.getToken())
    })

    return unsubscribe
  }, [bridgeURL, setNetworkReachable])
}
