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

export interface PtyRawEvent {
  type: 'pty-raw'
  sessionId?: string
  b: string
  off: number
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
  hook_event_name?: string
  last_assistant_message?: string
  message?: string
  notification_type?: string
  session_id?: string
  cwd?: string
  transcript_path?: string
  stop_hook_active?: boolean
  permission_mode?: string
  [key: string]: unknown
}

export interface ToolOutputEvent {
  type: 'tool-output'
  sessionId?: string
  hook_event_name?: string
  hookPhase?: string
  tool_name?: string
  toolName?: string
  tool_use_id?: string
  tool_input?: unknown
  tool_response?: unknown
  source?: string
  [key: string]: unknown
}

export interface ErrorEvent {
  type: 'error'
  error: string
  sessionId?: string
}

export type BridgeEvent =
  | SessionEvent
  | PtyRawEvent
  | PermissionRequestEvent
  | PermissionClearedEvent
  | TaskCompleteEvent
  | StopEvent
  | ToolOutputEvent
  | ErrorEvent

export function parseSseData(eventType: string, data: string): BridgeEvent | null {
  try {
    const json = JSON.parse(data)
    return { type: eventType, ...json } as BridgeEvent
  } catch {
    return null
  }
}
