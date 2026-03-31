export interface ChatMessageBase {
  id: string
  timestamp: number
  sessionId: string
}

export type ChatMessage =
  | ChatMessageBase & { type: 'user'; text: string }
  | ChatMessageBase & { type: 'assistant'; text: string }
  | ChatMessageBase & { type: 'thinking'; text: string; durationMs?: number }
  | ChatMessageBase & { type: 'tool-call'; toolName: string; toolInput: Record<string, unknown> }
  | ChatMessageBase & { type: 'tool-result'; toolUseId: string; content: string; isError?: boolean }
  | ChatMessageBase & { type: 'progress'; hookEvent: string; hookName: string }
