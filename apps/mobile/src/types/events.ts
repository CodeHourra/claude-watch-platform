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

export type BridgeEvent =
  | SessionEvent
  | ToolOutputEvent
  | PtyOutputEvent
  | PermissionRequestEvent
  | PermissionClearedEvent
  | TaskCompleteEvent
  | StopEvent
  | ErrorEvent

export function parseSseData(eventType: string, data: string): BridgeEvent | null {
  try {
    const json = JSON.parse(data)
    return { type: eventType, ...json } as BridgeEvent
  } catch {
    return null
  }
}
