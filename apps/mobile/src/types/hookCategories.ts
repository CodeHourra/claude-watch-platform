/**
 * Maps Claude Code hook_event_name (and related phases) to UI buckets.
 * Aligned with agent lifecycle: session → loop → env/async → compact → stop.
 */

export type HookUiBucket =
  | 'assistant'
  | 'notification'
  | 'tool'
  | 'permission'
  | 'task'
  | 'session_loop'
  | 'compact'
  | 'environment'
  | 'stop_failure'
  | 'generic'

const SESSION_LOOP = new Set([
  'UserPromptSubmit',
  'SessionStart',
  'SessionEnd',
  'SubagentStart',
  'SubagentStop',
  'TaskCreated',
  'TeammateIdle',
])

const COMPACT = new Set(['PreCompact', 'PostCompact'])

const ENVIRONMENT = new Set([
  'CwdChanged',
  'FileChanged',
  'WorktreeCreate',
  'WorktreeRemove',
  'ConfigChange',
  'InstructionsLoaded',
])

/** Labels for meta cards (non-assistant / non-tool-merge). */
export const BUCKET_LABEL: Record<HookUiBucket, string> = {
  assistant: '助手',
  notification: '通知',
  tool: '工具',
  permission: '权限',
  task: '任务',
  session_loop: '会话 / 子代理',
  compact: '压缩',
  environment: '环境',
  stop_failure: '停止失败',
  generic: 'Hook',
}

export const BUCKET_ACCENT: Record<HookUiBucket, string> = {
  assistant: '#f97316',
  notification: '#71717a',
  tool: '#22d3ee',
  permission: '#eab308',
  task: '#4ade80',
  session_loop: '#a78bfa',
  compact: '#94a3b8',
  environment: '#38bdf8',
  stop_failure: '#f87171',
  generic: '#71717a',
}

export function bucketForStopHook(hookName: string): HookUiBucket {
  if (hookName === 'Stop') return 'assistant'
  if (hookName === 'Notification') return 'notification'
  if (hookName === 'StopFailure') return 'stop_failure'
  if (SESSION_LOOP.has(hookName)) return 'session_loop'
  if (COMPACT.has(hookName)) return 'compact'
  if (ENVIRONMENT.has(hookName)) return 'environment'
  return 'generic'
}
