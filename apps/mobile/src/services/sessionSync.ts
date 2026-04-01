import { bridgeService } from '@/services/bridgeService'
import { useSessionStore } from '@/stores/sessionStore'

/** Align local session list with Bridge `/status` (removes stale ids after hook/cw dedupe on server). */
export async function syncSessionsFromBridge(): Promise<void> {
  try {
    const status = await bridgeService.fetchStatus()
    if (!status?.sessions) return
    useSessionStore.getState().syncFromBridge(status.sessions)
  } catch {
    // ignore network errors
  }
}
