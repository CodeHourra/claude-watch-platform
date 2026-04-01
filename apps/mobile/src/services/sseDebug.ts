/**
 * Dev-only summaries for SSE inspection (Metro / Xcode console).
 * Avoids logging bearer tokens; truncates large/binary-ish fields.
 */

const PREVIEW_LEN = 160

function stripAnsi(s: string): string {
  return s.replace(/\u001b\[[0-9;]*m/g, '')
}

/** Safe one-line summary per SSE `event:` + JSON `data:` payload. */
export function summarizeSsePayload(eventType: string, data: string): Record<string, unknown> {
  let parsed: Record<string, unknown> = {}
  try {
    parsed = JSON.parse(data) as Record<string, unknown>
  } catch {
    return { eventType, parseError: true, dataLen: data.length }
  }

  const sessionId = parsed.sessionId ?? parsed.session_id
  const keys = Object.keys(parsed)

  if (eventType === 'pty-raw' || eventType === 'pty-output') {
    const b = parsed.b
    const len = typeof b === 'string' ? b.length : 0
    const preview =
      typeof b === 'string' ? stripAnsi(b.slice(0, PREVIEW_LEN)).replace(/\r/g, '\\r').replace(/\n/g, '\\n') : ''
    return {
      eventType,
      sessionId,
      bLen: len,
      off: parsed.off,
      bPreview: preview.length > 0 ? preview : undefined,
    }
  }

  if (eventType === 'tool-output') {
    return {
      eventType,
      sessionId,
      toolName: parsed.toolName ?? parsed.tool_name,
      hookPhase: parsed.hookPhase ?? parsed.hook_event_name,
      hasToolInput: parsed.tool_input != null,
      hasToolResponse: parsed.tool_response != null,
      hasToolOutput: parsed.tool_output != null,
      keys,
    }
  }

  if (eventType === 'permission-request') {
    return {
      eventType,
      sessionId,
      permissionId: parsed.permissionId,
      tool_name: parsed.tool_name,
      keys,
    }
  }

  const shallow: Record<string, unknown> = { eventType, sessionId, keys }
  for (const k of keys) {
    const v = parsed[k]
    if (v == null || typeof v === 'boolean' || typeof v === 'number') {
      shallow[k] = v
    } else if (typeof v === 'string') {
      shallow[k] = v.length > PREVIEW_LEN ? `${v.slice(0, PREVIEW_LEN)}…` : v
    } else {
      shallow[k] = Array.isArray(v) ? `[array:${v.length}]` : '[object]'
    }
  }
  return shallow
}
