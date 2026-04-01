import { create } from 'zustand'
import { bucketForStopHook } from '@/types/hookCategories'

const MAX_ROWS = 400

function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export type HookToolRow = {
  kind: 'tool'
  id: string
  at: number
  toolUseId: string
  toolName: string
  prePayload: Record<string, unknown> | null
  postPayload: Record<string, unknown> | null
}

export type HookAssistantRow = {
  kind: 'assistant'
  id: string
  at: number
  markdown: string
}

export type HookNotificationRow = {
  kind: 'notification'
  id: string
  at: number
  message: string
  notificationType?: string
}

export type HookPermissionRow = {
  kind: 'permission'
  id: string
  at: number
  permissionId: string
  toolName: string
  summary: string
}

export type HookTaskRow = {
  kind: 'task_complete'
  id: string
  at: number
  summary?: string
}

export type HookErrorRow = {
  kind: 'error_row'
  id: string
  at: number
  message: string
}

export type HookMetaRow = {
  kind: 'hook_meta'
  id: string
  at: number
  bucket: import('@/types/hookCategories').HookUiBucket
  hookName: string
  subtitle?: string
  detail?: string
}

export type HookTimelineRow =
  | HookToolRow
  | HookAssistantRow
  | HookNotificationRow
  | HookPermissionRow
  | HookTaskRow
  | HookErrorRow
  | HookMetaRow

function trimRows(rows: HookTimelineRow[]): HookTimelineRow[] {
  if (rows.length <= MAX_ROWS) return rows
  return rows.slice(rows.length - MAX_ROWS)
}

interface HookTimelineState {
  rowsBySession: Record<string, HookTimelineRow[]>

  clearSession: (sessionId: string) => void
  reset: () => void

  ingestToolOutput: (sessionId: string, raw: Record<string, unknown>) => void
  ingestStop: (sessionId: string, raw: Record<string, unknown>) => void
  ingestTaskComplete: (sessionId: string, summary?: string) => void
  ingestError: (sessionId: string, message: string) => void
  addPermissionRow: (sessionId: string, permissionId: string, toolName: string, summary: string) => void
  removePermissionRow: (sessionId: string, permissionId: string) => void
  removePermissionEverywhere: (permissionId: string) => void
}

export const useHookTimelineStore = create<HookTimelineState>()((set) => ({
  rowsBySession: {},

  clearSession: (sessionId) => {
    set((s) => {
      const next = { ...s.rowsBySession }
      delete next[sessionId]
      return { rowsBySession: next }
    })
  },

  reset: () => set({ rowsBySession: {} }),

  ingestToolOutput: (sessionId, raw) => {
    const phase = String(raw.hookPhase ?? raw.hook_event_name ?? '')
    const toolUseId = raw.tool_use_id != null ? String(raw.tool_use_id) : ''
    const toolName = String(raw.toolName ?? raw.tool_name ?? 'Tool')
    let isPost = phase === 'PostToolUse' || phase === 'PostToolUseFailure'
    let isPre = phase === 'PreToolUse' || phase === 'PreToolUseFailure'
    if (!isPost && !isPre) {
      if (raw.tool_response != null) isPost = true
      else if (raw.tool_input != null) isPre = true
      else isPre = true
    }

    set((state) => {
      const prev = [...(state.rowsBySession[sessionId] ?? [])]

      if (!toolUseId) {
        prev.push({
          kind: 'tool',
          id: newId('tool'),
          at: Date.now(),
          toolUseId: '',
          toolName,
          prePayload: isPost ? null : raw,
          postPayload: isPost ? raw : null,
        })
        return { rowsBySession: { ...state.rowsBySession, [sessionId]: trimRows(prev) } }
      }

      const rowId = `tool-${toolUseId}`
      const idx = prev.findIndex((r) => r.kind === 'tool' && r.toolUseId === toolUseId)

      if (idx === -1) {
        prev.push({
          kind: 'tool',
          id: rowId,
          at: Date.now(),
          toolUseId,
          toolName,
          prePayload: isPre || (!isPost && !isPre) ? raw : null,
          postPayload: isPost ? raw : null,
        })
      } else {
        const cur = prev[idx] as HookToolRow
        prev[idx] = {
          ...cur,
          toolName: toolName || cur.toolName,
          prePayload: isPre ? raw : cur.prePayload,
          postPayload: isPost ? raw : cur.postPayload,
        }
      }
      return { rowsBySession: { ...state.rowsBySession, [sessionId]: trimRows(prev) } }
    })
  },

  ingestStop: (sessionId, raw) => {
    const hookName = String(raw.hook_event_name ?? '')
    const lastAssistant =
      typeof raw.last_assistant_message === 'string' ? raw.last_assistant_message.trim() : ''
    const notifMsg = typeof raw.message === 'string' ? raw.message.trim() : ''
    const notifType =
      typeof raw.notification_type === 'string' ? raw.notification_type : undefined

    set((state) => {
      const prev = [...(state.rowsBySession[sessionId] ?? [])]

      if (hookName === 'Stop' && lastAssistant.length > 0) {
        prev.push({
          kind: 'assistant',
          id: newId('asst'),
          at: Date.now(),
          markdown: lastAssistant,
        })
        return { rowsBySession: { ...state.rowsBySession, [sessionId]: trimRows(prev) } }
      }

      if (hookName === 'Notification' && notifMsg.length > 0) {
        prev.push({
          kind: 'notification',
          id: newId('note'),
          at: Date.now(),
          message: notifMsg,
          notificationType: notifType,
        })
        return { rowsBySession: { ...state.rowsBySession, [sessionId]: trimRows(prev) } }
      }

      const bucket = bucketForStopHook(hookName || 'generic')
      const detailKeys = ['cwd', 'session_id', 'transcript_path', 'stop_hook_active', 'permission_mode']
      const parts: string[] = []
      for (const k of detailKeys) {
        const v = raw[k]
        if (v != null && String(v).length > 0) parts.push(`${k}: ${String(v)}`)
      }
      prev.push({
        kind: 'hook_meta',
        id: newId('meta'),
        at: Date.now(),
        bucket,
        hookName: hookName || 'Stop',
        subtitle: notifMsg || undefined,
        detail: parts.length > 0 ? parts.join('\n') : undefined,
      })
      return { rowsBySession: { ...state.rowsBySession, [sessionId]: trimRows(prev) } }
    })
  },

  ingestTaskComplete: (sessionId, summary) => {
    set((state) => {
      const prev = [...(state.rowsBySession[sessionId] ?? [])]
      prev.push({
        kind: 'task_complete',
        id: newId('task'),
        at: Date.now(),
        summary,
      })
      return { rowsBySession: { ...state.rowsBySession, [sessionId]: trimRows(prev) } }
    })
  },

  ingestError: (sessionId, message) => {
    set((state) => {
      const prev = [...(state.rowsBySession[sessionId] ?? [])]
      prev.push({
        kind: 'error_row',
        id: newId('err'),
        at: Date.now(),
        message,
      })
      return { rowsBySession: { ...state.rowsBySession, [sessionId]: trimRows(prev) } }
    })
  },

  addPermissionRow: (sessionId, permissionId, toolName, summary) => {
    set((state) => {
      const prev = [...(state.rowsBySession[sessionId] ?? [])]
      const exists = prev.some((r) => r.kind === 'permission' && r.permissionId === permissionId)
      if (exists) return state
      prev.push({
        kind: 'permission',
        id: `perm-${permissionId}`,
        at: Date.now(),
        permissionId,
        toolName,
        summary,
      })
      return { rowsBySession: { ...state.rowsBySession, [sessionId]: trimRows(prev) } }
    })
  },

  removePermissionRow: (sessionId, permissionId) => {
    set((state) => {
      const prev = (state.rowsBySession[sessionId] ?? []).filter(
        (r) => !(r.kind === 'permission' && r.permissionId === permissionId),
      )
      return { rowsBySession: { ...state.rowsBySession, [sessionId]: prev } }
    })
  },

  removePermissionEverywhere: (permissionId) => {
    set((state) => {
      const next = { ...state.rowsBySession }
      for (const sid of Object.keys(next)) {
        next[sid] = next[sid].filter(
          (r) => !(r.kind === 'permission' && r.permissionId === permissionId),
        )
      }
      return { rowsBySession: next }
    })
  },
}))
