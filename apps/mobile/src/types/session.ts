export type AgentType = 'claude' | 'codex' | 'gemini'

export type SessionActivity = 'running' | 'waitingApproval' | 'ended' | 'idle'

export interface SessionMeta {
  pid?: number
  termProgram?: string
  termSession?: string
}

export interface Session {
  id: string
  agent: AgentType
  cwd: string
  folderName: string
  displayName: string
  activity: SessionActivity
  pendingApprovals: string[]
  meta?: SessionMeta
  startedAt: number
  endedAt?: number
}

export interface OptionItem {
  label: string
  description?: string
}

export interface Approval {
  permissionId: string
  sessionId: string
  toolName: string
  actionSummary: string
  question?: string
  options: OptionItem[]
  receivedAt: number
  expiresAt: number
}

export type ConnectionStatus =
  | 'unpaired'
  | 'paired'
  | 'connecting'
  | 'connected'
  | 'disconnected'

export type SseState =
  | 'connected'
  | 'reconnecting'
  | 'polling'
  | 'disconnected'
