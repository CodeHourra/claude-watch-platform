import { syncSessionsFromBridge } from '@/services/sessionSync'
import { ptyTextToLines, stripTerminalEscapes } from '@/utils/terminalText'
import { useApprovalStore } from '@/stores/approvalStore'
import { useSessionStore } from '@/stores/sessionStore'
import type { ChatMessage } from '@/types/chat'
import type { BridgeEvent } from '@/types/events'
import type { AgentType, OptionItem, TerminalLine } from '@/types/session'

let seqCounter = 0

function nextSeqId(prefix: string): string {
  seqCounter += 1
  return `${prefix}_${seqCounter}_${Date.now()}`
}

export function targetSession(sessionId?: string): string {
  return sessionId ?? '_global'
}

function nextLineId(): string {
  return nextSeqId('l')
}

function nowLine(
  sessionId: string,
  text: string,
  type: TerminalLine['type'],
): TerminalLine {
  return {
    id: nextLineId(),
    text,
    type,
    sessionId,
    timestamp: Date.now(),
  }
}

function codexPrefix(source?: string): string {
  return source === 'codex' ? '[codex] ' : ''
}

function strField(obj: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = obj[k]
    if (typeof v === 'string' && v.length > 0) return v
  }
  return ''
}

function formatToolOutputLines(
  event: Extract<BridgeEvent, { type: 'tool-output' }>,
): { text: string; type: TerminalLine['type'] }[] {
  const prefix = codexPrefix(event.source)
  const name = event.tool_name.trim()
  const input = event.tool_input
  const upper = name.toLowerCase()

  if (upper === 'bash' || upper.endsWith('bash')) {
    const cmd = strField(input, 'command', 'cmd') || '(command)'
    const lines: { text: string; type: TerminalLine['type'] }[] = [
      { text: `${prefix}$ ${cmd}`, type: 'command' },
    ]
    const out = event.tool_output ?? ''
    const parts = out.split('\n')
    const max = 10
    const head = parts.slice(0, max)
    for (const row of head) {
      if (row.length > 0) lines.push({ text: `${prefix}${row}`, type: 'output' })
    }
    const rest = parts.length - max
    if (rest > 0) lines.push({ text: `${prefix}... ${rest} more`, type: 'output' })
    return lines
  }

  const filePath =
    strField(input, 'file_path', 'path', 'filename', 'file') || '?'

  if (/^read/.test(upper) || upper === 'read_file') {
    return [{ text: `${prefix}Read ${filePath}`, type: 'system' }]
  }
  if (/^write/.test(upper) || upper === 'write_file' || upper === 'file_write') {
    return [{ text: `${prefix}Write ${filePath}`, type: 'system' }]
  }
  if (/^edit/.test(upper) || upper === 'str_replace' || upper === 'search_replace') {
    return [{ text: `${prefix}Edit ${filePath}`, type: 'system' }]
  }

  if (upper === 'grep' || upper.endsWith('grep')) {
    const pattern = strField(input, 'pattern', 'regex', 'query') || ''
    return [{ text: `${prefix}grep "${pattern}"`, type: 'command' }]
  }

  return [{ text: `${prefix}[${name}]`, type: 'system' }]
}

function parsePermissionFields(tool_input: Record<string, unknown>): {
  desc: string
  question?: string
  options: OptionItem[]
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
  if (!question && typeof tool_input.question === 'string') {
    question = tool_input.question
  }

  let options: OptionItem[] = []
  if (Array.isArray(tool_input.options)) {
    options = tool_input.options.map((o) => {
      if (typeof o === 'string') return { label: o }
      const obj = o as Record<string, unknown>
      const label = strField(obj, 'label', 'name') || 'Option'
      const description =
        typeof obj.description === 'string' ? obj.description : undefined
      return { label, description }
    })
  }
  if (options.length === 0) {
    options = [{ label: 'Allow' }, { label: 'Allow All' }, { label: 'Deny' }]
  }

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
        // Reconcile with Bridge: ignore stale SSE (e.g. cw-socket blip) if /status still running.
        void syncSessionsFromBridge().then(() => {
          const st = useSessionStore.getState()
          const s = st.sessions.get(id)
          if (!s || s.activity !== 'ended') return
          const lines = s.lines
          const last = lines[lines.length - 1]
          if (last?.text === 'Session ended') return
          st.appendLine(id, nowLine(id, 'Session ended', 'system'))
        })
      }
      break
    }
    case 'tool-output': {
      const sid = targetSession(event.sessionId)
      for (const row of formatToolOutputLines(event)) {
        session.appendLine(sid, nowLine(sid, row.text, row.type))
      }
      break
    }
    case 'pty-output': {
      const sid = targetSession(event.sessionId)
      const raw = event.text
      const isScreen = (event as Record<string, unknown>).screen === true
      if (isScreen) {
        session.clearLines(sid)
        for (const line of raw.split('\n')) {
          if (line.length > 0) {
            session.appendLine(sid, nowLine(sid, line, 'output'))
          }
        }
      } else {
        const cleaned = stripTerminalEscapes(raw)
        for (const line of ptyTextToLines(cleaned)) {
          session.appendLine(sid, nowLine(sid, line, 'output'))
        }
      }
      break
    }
    case 'pty-sync': {
      const sid = targetSession(event.sessionId)
      const isScreen = (event as Record<string, unknown>).screen === true
      session.clearLines(sid)
      const text = isScreen ? event.text : stripTerminalEscapes(event.text)
      for (const line of isScreen ? text.split('\n') : ptyTextToLines(text)) {
        if (line.length > 0) {
          session.appendLine(sid, nowLine(sid, line, 'output'))
        }
      }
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
      session.appendLine(sid, nowLine(sid, `⚠ Permission: ${desc}`, 'system'))
      break
    }
    case 'permission-cleared': {
      approvals.clearApproval(event.permissionId)
      break
    }
    case 'task-complete': {
      const sid = targetSession(event.sessionId)
      session.appendLine(sid, nowLine(sid, 'Task completed', 'system'))
      scheduleTaskCompleteNotification(event.summary)
      break
    }
    case 'stop': {
      const sid = targetSession(event.sessionId)
      session.appendLine(sid, nowLine(sid, '— stopped —', 'system'))
      session.setActivity(sid, 'idle')
      break
    }
    case 'error': {
      const sid = targetSession(undefined)
      session.appendLine(sid, nowLine(sid, event.error, 'error'))
      break
    }
    case 'chat-message': {
      const sid = targetSession(event.sessionId)
      const chatType = event.role === 'user' ? 'user' : 'assistant'
      session.appendChatMessage(sid, {
        id: nextSeqId('chat'),
        type: chatType,
        text: event.text,
        sessionId: sid,
        timestamp: Date.now(),
      } as ChatMessage)
      break
    }
    case 'chat-thinking': {
      const sid = targetSession(event.sessionId)
      session.appendChatMessage(sid, {
        id: nextSeqId('chat'),
        type: 'thinking',
        text: event.text,
        sessionId: sid,
        timestamp: Date.now(),
      } as ChatMessage)
      break
    }
    case 'chat-tool-call': {
      const sid = targetSession(event.sessionId)
      session.appendChatMessage(sid, {
        id: nextSeqId('chat'),
        type: 'tool-call',
        toolName: event.name,
        toolInput: event.input,
        sessionId: sid,
        timestamp: Date.now(),
      } as ChatMessage)
      break
    }
    case 'chat-tool-result': {
      const sid = targetSession(event.sessionId)
      session.appendChatMessage(sid, {
        id: nextSeqId('chat'),
        type: 'tool-result',
        toolUseId: event.toolUseId,
        content: event.content,
        isError: event.isError,
        sessionId: sid,
        timestamp: Date.now(),
      } as ChatMessage)
      break
    }
    case 'chat-progress': {
      const sid = targetSession(event.sessionId)
      session.appendChatMessage(sid, {
        id: nextSeqId('chat'),
        type: 'progress',
        hookEvent: event.hookEvent,
        hookName: event.hookName,
        sessionId: sid,
        timestamp: Date.now(),
      } as ChatMessage)
      break
    }
  }
}
