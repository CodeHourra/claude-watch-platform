import React, { useCallback, useRef, useEffect } from 'react'
import { FlatList, StyleSheet, Text, View } from 'react-native'
import { useSessionStore } from '@/stores/sessionStore'
import { ChatMessageCard } from './ChatMessageCard'
import type { ChatMessage } from '@/types/chat'

const EMPTY_MESSAGES: ChatMessage[] = []

interface ChatMessageListProps {
  sessionId: string
}

export function ChatMessageList({ sessionId }: ChatMessageListProps) {
  const messages = useSessionStore(
    useCallback(
      (s) => s.chatMessages.get(sessionId) ?? EMPTY_MESSAGES,
      [sessionId],
    ),
  )
  const listRef = useRef<FlatList<ChatMessage>>(null)

  useEffect(() => {
    if (messages.length > 0) {
      const timer = setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: true })
      }, 100)
      return () => clearTimeout(timer)
    }
  }, [messages.length])

  const renderItem = useCallback(
    ({ item }: { item: ChatMessage }) => <ChatMessageCard message={item} />,
    [],
  )

  const keyExtractor = useCallback((item: ChatMessage) => item.id, [])

  if (messages.length === 0) {
    return (
      <View style={styles.emptyContainer}>
        <Text style={styles.emptyIcon}>💬</Text>
        <Text style={styles.emptyText}>Chat messages will appear here</Text>
        <Text style={styles.emptyHint}>
          Send a message or wait for Claude's output
        </Text>
      </View>
    )
  }

  return (
    <FlatList
      ref={listRef}
      data={messages}
      renderItem={renderItem}
      keyExtractor={keyExtractor}
      style={styles.list}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      initialNumToRender={20}
      maxToRenderPerBatch={10}
      windowSize={11}
    />
  )
}

const styles = StyleSheet.create({
  list: {
    flex: 1,
  },
  content: {
    paddingVertical: 8,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 32,
  },
  emptyIcon: {
    fontSize: 32,
    marginBottom: 4,
  },
  emptyText: {
    color: '#71717a',
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center',
  },
  emptyHint: {
    color: '#52525b',
    fontSize: 13,
    textAlign: 'center',
  },
})
