import type { OptionItem } from './session'

export interface SessionEvent {
  type: 'session'
  sessionId: string
  state: 'running' | 'ended' | 'connected'
  agent?: string
  cwd?: string
  folderName?: string
  meta?: Record<string, unknown>
}

export interface ToolOutputEvent {
  type: 'tool-output'
  sessionId?: string
  tool_name: string
  tool_input: Record<string, unknown>
  tool_output?: string
  source?: string
}

export interface PtyOutputEvent {
  type: 'pty-output'
  sessionId?: string
  text: string
}

export interface PtySyncEvent {
  type: 'pty-sync'
  sessionId?: string
  text: string
  /** When true, replace terminal buffer before applying `text` (SSE reconnect). */
  full?: boolean
}

export interface PermissionRequestEvent {
  type: 'permission-request'
  sessionId?: string
  permissionId: string
  tool_name: string
  tool_input: Record<string, unknown>
}

export interface PermissionClearedEvent {
  type: 'permission-cleared'
  sessionId?: string
  permissionId: string
}

export interface TaskCompleteEvent {
  type: 'task-complete'
  sessionId?: string
  summary?: string
}

export interface StopEvent {
  type: 'stop'
  sessionId?: string
}

export interface ErrorEvent {
  type: 'error'
  error: string
}

export interface ChatMessageEvent {
  type: 'chat-message'
  sessionId?: string
  role: 'user' | 'assistant'
  text: string
}

export interface ChatThinkingEvent {
  type: 'chat-thinking'
  sessionId?: string
  text: string
}

export interface ChatToolCallEvent {
  type: 'chat-tool-call'
  sessionId?: string
  name: string
  input: Record<string, unknown>
}

export interface ChatToolResultEvent {
  type: 'chat-tool-result'
  sessionId?: string
  toolUseId: string
  content: string
  isError?: boolean
}

export interface ChatProgressEvent {
  type: 'chat-progress'
  sessionId?: string
  hookEvent: string
  hookName: string
}

export type BridgeEvent =
  | SessionEvent
  | ToolOutputEvent
  | PtyOutputEvent
  | PtySyncEvent
  | PermissionRequestEvent
  | PermissionClearedEvent
  | TaskCompleteEvent
  | StopEvent
  | ErrorEvent
  | ChatMessageEvent
  | ChatThinkingEvent
  | ChatToolCallEvent
  | ChatToolResultEvent
  | ChatProgressEvent

export function parseSseData(eventType: string, data: string): BridgeEvent | null {
  try {
    const json = JSON.parse(data)
    return { type: eventType, ...json } as BridgeEvent
  } catch {
    return null
  }
}
