import { create } from 'zustand'
import type { Approval } from '@/types/session'
import { bridgeService } from '@/services/bridgeService'

interface ApprovalState {
  approvals: Map<string, Approval>
  activeApprovalId: string | null

  addApproval: (approval: Approval) => void
  focusApproval: (permissionId: string) => void
  respond: (permissionId: string, optionLabel: string, index: number) => Promise<void>
  clearApproval: (permissionId: string) => void
  expireStale: () => void
  reset: () => void
}

function pickNextActive(approvals: Map<string, Approval>, excluding?: string): string | null {
  for (const key of approvals.keys()) {
    if (key !== excluding) return key
  }
  return null
}

export const useApprovalStore = create<ApprovalState>()((set, get) => ({
  approvals: new Map<string, Approval>(),
  activeApprovalId: null,

  addApproval: (approval) => {
    set((state) => {
      const updated = new Map(state.approvals)
      updated.set(approval.permissionId, approval)
      return { approvals: updated, activeApprovalId: approval.permissionId }
    })
  },

  focusApproval: (permissionId) => {
    set((state) => {
      if (!state.approvals.has(permissionId)) return state
      return { activeApprovalId: permissionId }
    })
  },

  respond: async (permissionId, optionLabel, index) => {
    const approval = get().approvals.get(permissionId)
    if (!approval) return

    if (approval.question) {
      await bridgeService.respondToApproval(permissionId, optionLabel, index)
    } else if (/allow\s*all/i.test(optionLabel)) {
      await bridgeService.respondToApprovalAllowAll(permissionId)
    } else if (index === approval.options.length - 1) {
      await bridgeService.respondToApprovalDeny(permissionId)
    } else {
      await bridgeService.respondToApproval(permissionId, optionLabel, index)
    }

    get().clearApproval(permissionId)
  },

  clearApproval: (permissionId) => {
    set((state) => {
      const updated = new Map(state.approvals)
      updated.delete(permissionId)
      const activeApprovalId =
        state.activeApprovalId === permissionId
          ? pickNextActive(updated)
          : state.activeApprovalId
      return { approvals: updated, activeApprovalId }
    })
  },

  expireStale: () => {
    set((state) => {
      const now = Date.now()
      const updated = new Map<string, Approval>()
      for (const [id, approval] of state.approvals) {
        if (approval.expiresAt > now) {
          updated.set(id, approval)
        }
      }
      const activeApprovalId =
        state.activeApprovalId && updated.has(state.activeApprovalId)
          ? state.activeApprovalId
          : pickNextActive(updated)
      return { approvals: updated, activeApprovalId }
    })
  },

  reset: () => {
    set({ approvals: new Map(), activeApprovalId: null })
  },
}))
