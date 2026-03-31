import { create } from 'zustand'
import type { ChatMessage } from '@/types/chat'
import type { AgentType, Session, SessionActivity, TerminalLine } from '@/types/session'

const MAX_LINES = 500

interface SessionUpsertData {
  id: string
  agent: AgentType
  cwd: string
  folderName: string
  activity: SessionActivity
  meta?: Session['meta']
}

interface SessionState {
  sessions: Map<string, Session>
  activeSessionId: string | null

  upsertSession: (data: SessionUpsertData) => void
  appendLine: (sessionId: string, line: TerminalLine) => void
  setActivity: (sessionId: string, activity: SessionActivity) => void
  removeEnded: (thresholdMs: number) => void
  clearEnded: () => void
  setActive: (sessionId: string) => void
  clearLines: (sessionId: string) => void
  chatMessages: Map<string, ChatMessage[]>
  appendChatMessage: (sessionId: string, msg: ChatMessage) => void
  clearChatMessages: (sessionId: string) => void
  reset: () => void
}

function capitalize(s: string): string {
  if (!s) return s
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function parentDir(cwd: string): string {
  const parts = cwd.split('/').filter(Boolean)
  return parts.length >= 2 ? parts[parts.length - 2] : ''
}

function generateDisplayName(
  agent: AgentType,
  folderName: string,
  cwd: string,
  sessions: Map<string, Session>,
  selfId: string,
): string {
  const agentLabel = capitalize(agent)
  const baseName = `${agentLabel} · ${folderName}`

  let needsDisambiguation = false
  for (const [id, session] of sessions) {
    if (id !== selfId && session.agent === agent && session.folderName === folderName) {
      needsDisambiguation = true
      const otherParent = parentDir(session.cwd)
      const otherUpdated = new Map(sessions)
      otherUpdated.set(id, {
        ...session,
        displayName: `${agentLabel} · ${otherParent}/${folderName}`,
      })
      break
    }
  }

  if (needsDisambiguation) {
    const parent = parentDir(cwd)
    return `${agentLabel} · ${parent}/${folderName}`
  }
  return baseName
}

function refreshDisplayNames(sessions: Map<string, Session>): Map<string, Session> {
  const updated = new Map(sessions)
  for (const [id, session] of updated) {
    const newName = generateDisplayName(
      session.agent,
      session.folderName,
      session.cwd,
      updated,
      id,
    )
    if (newName !== session.displayName) {
      updated.set(id, { ...session, displayName: newName })
    }
  }
  return updated
}

export const useSessionStore = create<SessionState>()((set) => ({
  sessions: new Map<string, Session>(),
  activeSessionId: null,
  chatMessages: new Map<string, ChatMessage[]>(),

  upsertSession: (data) => {
    set((state) => {
      const existing = state.sessions.get(data.id)
      const updated = new Map(state.sessions)

      if (existing) {
        updated.set(data.id, {
          ...existing,
          agent: data.agent,
          cwd: data.cwd,
          folderName: data.folderName,
          activity: data.activity,
          meta: data.meta ?? existing.meta,
        })
      } else {
        const newSession: Session = {
          id: data.id,
          agent: data.agent,
          cwd: data.cwd,
          folderName: data.folderName,
          displayName: '',
          activity: data.activity,
          lines: [],
          pendingApprovals: [],
          meta: data.meta,
          startedAt: Date.now(),
        }
        updated.set(data.id, newSession)
      }

      const refreshed = refreshDisplayNames(updated)
      return { sessions: refreshed }
    })
  },

  appendLine: (sessionId, line) => {
    set((state) => {
      const updated = new Map(state.sessions)
      let session = updated.get(sessionId)

      if (!session) {
        session = {
          id: sessionId,
          agent: 'claude',
          cwd: '',
          folderName: sessionId,
          displayName: `${capitalize('claude')} · ${sessionId}`,
          activity: 'idle',
          lines: [],
          pendingApprovals: [],
          startedAt: Date.now(),
        }
        updated.set(sessionId, session)
      }

      let newLines = [...session.lines, line]
      if (newLines.length > MAX_LINES) {
        newLines = newLines.slice(newLines.length - MAX_LINES)
      }

      updated.set(sessionId, { ...session, lines: newLines })
      return { sessions: updated }
    })
  },

  setActivity: (sessionId, activity) => {
    set((state) => {
      const session = state.sessions.get(sessionId)
      if (!session) return state

      const updated = new Map(state.sessions)
      updated.set(sessionId, {
        ...session,
        activity,
        endedAt: activity === 'ended' ? Date.now() : session.endedAt,
      })
      return { sessions: updated }
    })
  },

  removeEnded: (thresholdMs) => {
    set((state) => {
      const now = Date.now()
      const updated = new Map<string, Session>()
      for (const [id, session] of state.sessions) {
        const isExpired =
          session.activity === 'ended' &&
          session.endedAt != null &&
          now - session.endedAt > thresholdMs
        if (!isExpired) {
          updated.set(id, session)
        }
      }
      return { sessions: updated }
    })
  },

  clearEnded: () => {
    set((state) => {
      const updated = new Map<string, Session>()
      for (const [id, session] of state.sessions) {
        if (session.activity !== 'ended') {
          updated.set(id, session)
        }
      }
      return { sessions: updated }
    })
  },

  setActive: (sessionId) => {
    set({ activeSessionId: sessionId })
  },

  clearLines: (sessionId) => {
    set((state) => {
      const session = state.sessions.get(sessionId)
      if (!session) return state
      const updated = new Map(state.sessions)
      updated.set(sessionId, { ...session, lines: [] })
      return { sessions: updated }
    })
  },

  appendChatMessage: (sessionId, msg) => {
    set((state) => {
      const updated = new Map(state.chatMessages)
      const existing = updated.get(sessionId) ?? []
      let newMessages = [...existing, msg]
      if (newMessages.length > 500) {
        newMessages = newMessages.slice(newMessages.length - 500)
      }
      updated.set(sessionId, newMessages)
      return { chatMessages: updated }
    })
  },

  clearChatMessages: (sessionId) => {
    set((state) => {
      const updated = new Map(state.chatMessages)
      updated.delete(sessionId)
      return { chatMessages: updated }
    })
  },

  reset: () => {
    set({ sessions: new Map(), activeSessionId: null, chatMessages: new Map() })
  },
}))
