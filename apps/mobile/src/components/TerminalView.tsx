import React, { useCallback, useEffect, useRef } from 'react'
import { StyleSheet, View } from 'react-native'
import { FlashList } from '@shopify/flash-list'
import { useSessionStore } from '@/stores/sessionStore'
import { TerminalLineComponent } from '@/components/TerminalLine'
import type { TerminalLine } from '@/types/session'

const EMPTY_LINES: TerminalLine[] = []

interface Props {
  sessionId: string
}

export function TerminalView({ sessionId }: Props) {
  const lines = useSessionStore(
    useCallback((s) => s.sessions.get(sessionId)?.lines ?? EMPTY_LINES, [sessionId]),
  )
  const listRef = useRef<FlashList<TerminalLine>>(null)

  useEffect(() => {
    if (lines.length > 0) {
      requestAnimationFrame(() => {
        listRef.current?.scrollToEnd({ animated: true })
      })
    }
  }, [lines.length])

  const renderItem = useCallback(
    ({ item }: { item: TerminalLine }) => <TerminalLineComponent line={item} />,
    [],
  )

  const keyExtractor = useCallback((item: TerminalLine) => item.id, [])

  return (
    <View style={styles.container}>
      <FlashList
        ref={listRef}
        data={lines}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        estimatedItemSize={20}
        contentContainerStyle={styles.content}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0c0c0f',
  },
  content: {
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
})
