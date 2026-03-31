import { useEffect } from 'react'
import { AppState, type AppStateStatus } from 'react-native'
import { bridgeService } from '@/services/bridgeService'
import { sseService } from '@/services/sseService'

export function useAppState() {
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'background') {
        sseService.disconnect()
      } else if (next === 'active' && bridgeService.isPaired()) {
        sseService.connect(bridgeService.getBaseURL(), bridgeService.getToken())
      }
    })

    return () => sub.remove()
  }, [])
}
