import { syncSessionsFromBridge } from '@/services/sessionSync'
import { useApprovalStore } from '@/stores/approvalStore'
import { useConnectionStore } from '@/stores/connectionStore'
import { useHookTimelineStore } from '@/stores/hookTimelineStore'
import { useSessionStore } from '@/stores/sessionStore'
import { emitPtyRaw } from '@/components/XTermWebView'
import type { BridgeEvent } from '@/types/events'
import type { AgentType, OptionItem } from '@/types/session'

export function targetSession(sessionId?: string): string {
  return sessionId ?? '_global'
}

function strField(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && v.length > 0) return v
  }
  return ''
}

function parsePermissionFields(tool_input: Record<string, unknown>): {
  desc: string; question?: string; options: OptionItem[]
} {
  let desc = strField(tool_input, 'description', 'desc')
  const cmd = tool_input.command
  const fp = tool_input.file_path ?? tool_input.path
  if (!desc && typeof cmd === 'string') desc = cmd
  if (!desc && typeof fp === 'string') desc = fp
  if (!desc) desc = 'Permission required'

  let question: string | undefined
  if (Array.isArray(tool_input.questions) && tool_input.questions.length > 0) {
    const q0 = tool_input.questions[0] as Record<string, unknown>
    const qText = strField(q0, 'question', 'text', 'prompt', 'message')
    if (qText) question = qText
  }
  if (!question && typeof tool_input.question === 'string') question = tool_input.question

  let options: OptionItem[] = []
  if (Array.isArray(tool_input.options)) {
    options = tool_input.options.map((o) => {
      if (typeof o === 'string') return { label: o }
      const obj = o as Record<string, unknown>
      return { label: strField(obj, 'label', 'name') || 'Option', description: typeof obj.description === 'string' ? obj.description : undefined }
    })
  }
  if (options.length === 0) options = [{ label: 'Allow' }, { label: 'Allow All' }, { label: 'Deny' }]
  return { desc, question, options }
}

function scheduleTaskCompleteNotification(summary?: string): void {
  void import('expo-notifications').then(({ scheduleNotificationAsync }) => {
    void scheduleNotificationAsync({
      content: {
        title: 'Task complete',
        body: summary && summary.length > 0 ? summary : 'Task completed',
      },
      trigger: null,
    })
  })
}

export function routeEvent(event: BridgeEvent): void {
  const session = useSessionStore.getState()
  const approvals = useApprovalStore.getState()
  const hooks = useHookTimelineStore.getState()
  const ingest = useConnectionStore.getState().ingestPreference

  switch (event.type) {
    case 'session': {
      const id = event.sessionId
      if (!id) break
      if (event.state === 'running' || event.state === 'connected') {
        const agent = (event.agent ?? 'claude') as AgentType
        session.upsertSession({
          id,
          agent,
          cwd: event.cwd ?? '',
          folderName: event.folderName ?? id,
          activity: 'running',
        })
      } else if (event.state === 'ended') {
        void syncSessionsFromBridge().then(() => {
          const st = useSessionStore.getState()
          const s = st.sessions.get(id)
          if (!s || s.activity !== 'ended') return
        })
      }
      break
    }
    case 'pty-raw': {
      if (ingest === 'hooks') break
      const sid = targetSession(event.sessionId)
      emitPtyRaw(sid, event.b)
      break
    }
    case 'permission-request': {
      const sid = targetSession(event.sessionId)
      const { desc, question, options } = parsePermissionFields(event.tool_input)
      const receivedAt = Date.now()
      const ttlMs = 9 * 60 * 1000
      approvals.addApproval({
        permissionId: event.permissionId,
        sessionId: sid,
        toolName: event.tool_name,
        actionSummary: desc,
        question,
        options,
        receivedAt,
        expiresAt: receivedAt + ttlMs,
      })
      if (ingest === 'hooks') {
        hooks.addPermissionRow(sid, event.permissionId, event.tool_name, desc)
      }
      break
    }
    case 'permission-cleared': {
      approvals.clearApproval(event.permissionId)
      hooks.removePermissionEverywhere(event.permissionId)
      break
    }
    case 'task-complete': {
      scheduleTaskCompleteNotification(event.summary)
      if (ingest === 'hooks') {
        const sid = targetSession(event.sessionId)
        hooks.ingestTaskComplete(sid, event.summary)
      }
      break
    }
    case 'tool-output': {
      if (ingest !== 'hooks') break
      const sid = targetSession(event.sessionId)
      hooks.ingestToolOutput(sid, event as unknown as Record<string, unknown>)
      break
    }
    case 'stop': {
      const sid = targetSession(event.sessionId)
      session.setActivity(sid, 'idle')
      if (ingest === 'hooks') {
        hooks.ingestStop(sid, event as unknown as Record<string, unknown>)
      }
      break
    }
    case 'error': {
      console.warn('[eventRouter] error:', event.error)
      if (ingest === 'hooks') {
        const sid = targetSession(event.sessionId)
        hooks.ingestError(sid, event.error)
      }
      break
    }
  }
}
