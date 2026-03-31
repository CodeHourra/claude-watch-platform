import React, { useState } from 'react'
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import type { ChatMessage } from '@/types/chat'

interface ChatMessageCardProps {
  message: ChatMessage
}

function UserBubble({ text }: { text: string }) {
  return (
    <View style={styles.userRow}>
      <View style={styles.userBubble}>
        <Text style={styles.userText}>{text}</Text>
      </View>
    </View>
  )
}

function AssistantBlock({ text }: { text: string }) {
  return (
    <View style={styles.assistantRow}>
      <Text style={styles.assistantText}>{text}</Text>
    </View>
  )
}

function ThinkingBlock({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false)
  const preview = text.length > 120 ? text.slice(0, 120) + '…' : text

  return (
    <Pressable
      style={styles.thinkingRow}
      onPress={() => setExpanded((p) => !p)}
    >
      <Text style={styles.thinkingLabel}>
        💭 Thinking {expanded ? '▾' : '▸'}
      </Text>
      <Text style={styles.thinkingText} numberOfLines={expanded ? undefined : 3}>
        {expanded ? text : preview}
      </Text>
    </Pressable>
  )
}

function ToolCallCard({ toolName, toolInput }: { toolName: string; toolInput: Record<string, unknown> }) {
  const [expanded, setExpanded] = useState(false)
  const summary = Object.entries(toolInput)
    .slice(0, 2)
    .map(([k, v]) => {
      const val = typeof v === 'string' ? v : JSON.stringify(v)
      const short = val.length > 60 ? val.slice(0, 60) + '…' : val
      return `${k}: ${short}`
    })
    .join('\n')

  return (
    <Pressable
      style={styles.toolCallCard}
      onPress={() => setExpanded((p) => !p)}
    >
      <View style={styles.toolCallHeader}>
        <Text style={styles.toolCallIcon}>⚙</Text>
        <Text style={styles.toolCallName}>{toolName}</Text>
        <Text style={styles.toolCallChevron}>{expanded ? '▾' : '▸'}</Text>
      </View>
      {expanded ? (
        <Text style={styles.toolCallDetail}>
          {JSON.stringify(toolInput, null, 2)}
        </Text>
      ) : summary ? (
        <Text style={styles.toolCallSummary} numberOfLines={2}>
          {summary}
        </Text>
      ) : null}
    </Pressable>
  )
}

function ToolResultBlock({ content, isError }: { content: string; isError?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const isLong = content.length > 200

  return (
    <Pressable
      style={[styles.toolResultCard, isError && styles.toolResultError]}
      onPress={() => isLong && setExpanded((p) => !p)}
    >
      <Text style={styles.toolResultLabel}>
        {isError ? '✗ Error' : '✓ Result'}{' '}
        {isLong ? (expanded ? '▾' : '▸') : ''}
      </Text>
      <Text
        style={styles.toolResultText}
        numberOfLines={expanded ? undefined : 6}
      >
        {content}
      </Text>
    </Pressable>
  )
}

function ProgressLine({ hookEvent, hookName }: { hookEvent: string; hookName: string }) {
  return (
    <View style={styles.progressRow}>
      <Text style={styles.progressText}>
        ⟳ {hookName || hookEvent}
      </Text>
    </View>
  )
}

export function ChatMessageCard({ message }: ChatMessageCardProps) {
  switch (message.type) {
    case 'user':
      return <UserBubble text={message.text} />
    case 'assistant':
      return <AssistantBlock text={message.text} />
    case 'thinking':
      return <ThinkingBlock text={message.text} />
    case 'tool-call':
      return <ToolCallCard toolName={message.toolName} toolInput={message.toolInput} />
    case 'tool-result':
      return <ToolResultBlock content={message.content} isError={message.isError} />
    case 'progress':
      return <ProgressLine hookEvent={message.hookEvent} hookName={message.hookName} />
    default:
      return null
  }
}

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' })

const styles = StyleSheet.create({
  userRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: 12,
    paddingVertical: 3,
  },
  userBubble: {
    backgroundColor: '#1d4ed8',
    borderRadius: 16,
    borderBottomRightRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
    maxWidth: '80%',
  },
  userText: {
    color: '#fff',
    fontSize: 15,
    lineHeight: 20,
  },

  assistantRow: {
    paddingHorizontal: 12,
    paddingVertical: 3,
  },
  assistantText: {
    color: '#e4e4e7',
    fontSize: 15,
    lineHeight: 22,
  },

  thinkingRow: {
    marginHorizontal: 12,
    marginVertical: 3,
    padding: 10,
    backgroundColor: '#18181b',
    borderRadius: 10,
    borderLeftWidth: 3,
    borderLeftColor: '#52525b',
  },
  thinkingLabel: {
    color: '#71717a',
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
  },
  thinkingText: {
    color: '#a1a1aa',
    fontSize: 13,
    fontStyle: 'italic',
    lineHeight: 18,
  },

  toolCallCard: {
    marginHorizontal: 12,
    marginVertical: 3,
    padding: 10,
    backgroundColor: '#18181b',
    borderRadius: 10,
    borderLeftWidth: 3,
    borderLeftColor: '#f97316',
  },
  toolCallHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  toolCallIcon: {
    fontSize: 14,
  },
  toolCallName: {
    color: '#f97316',
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
  },
  toolCallChevron: {
    color: '#71717a',
    fontSize: 12,
  },
  toolCallSummary: {
    color: '#a1a1aa',
    fontSize: 12,
    fontFamily: mono,
    marginTop: 6,
    lineHeight: 16,
  },
  toolCallDetail: {
    color: '#a1a1aa',
    fontSize: 11,
    fontFamily: mono,
    marginTop: 6,
    lineHeight: 15,
  },

  toolResultCard: {
    marginHorizontal: 12,
    marginVertical: 3,
    padding: 10,
    backgroundColor: '#18181b',
    borderRadius: 10,
    borderLeftWidth: 3,
    borderLeftColor: '#22c55e',
  },
  toolResultError: {
    borderLeftColor: '#ef4444',
  },
  toolResultLabel: {
    color: '#71717a',
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 4,
  },
  toolResultText: {
    color: '#a1a1aa',
    fontSize: 12,
    fontFamily: mono,
    lineHeight: 16,
  },

  progressRow: {
    paddingHorizontal: 12,
    paddingVertical: 2,
  },
  progressText: {
    color: '#52525b',
    fontSize: 11,
  },
})
