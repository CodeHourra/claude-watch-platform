import React, { useEffect, useRef } from 'react'
import { Animated, Platform, StyleSheet, Text, View } from 'react-native'
import { stripTerminalEscapes } from '@/utils/terminalText'
import type { TerminalLine as TLine } from '@/types/session'

const MONO_FONT = Platform.select({ ios: 'Menlo', default: 'monospace' })

const colorMap = {
  command: '#4ade80',
  output: '#d4d4d8',
  system: '#60a5fa',
  error: '#f87171',
  thinking: '#f97316',
} as const

function ThinkingDots() {
  const dot1 = useRef(new Animated.Value(0.2)).current
  const dot2 = useRef(new Animated.Value(0.2)).current
  const dot3 = useRef(new Animated.Value(0.2)).current

  useEffect(() => {
    const pulse = (val: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(val, { toValue: 1, duration: 400, useNativeDriver: true }),
          Animated.timing(val, { toValue: 0.2, duration: 400, useNativeDriver: true }),
        ]),
      )

    const a1 = pulse(dot1, 0)
    const a2 = pulse(dot2, 200)
    const a3 = pulse(dot3, 400)
    a1.start()
    a2.start()
    a3.start()

    return () => {
      a1.stop()
      a2.stop()
      a3.stop()
    }
  }, [dot1, dot2, dot3])

  return (
    <View style={styles.dotsRow}>
      {[dot1, dot2, dot3].map((opacity, i) => (
        <Animated.View key={i} style={[styles.dot, { opacity }]} />
      ))}
    </View>
  )
}

interface Props {
  line: TLine
}

function formatCommandText(text: string): string {
  return text.startsWith('$') ? text : `$ ${text}`
}

export const TerminalLineComponent = React.memo(function TerminalLineComponent({ line }: Props) {
  if (line.type === 'thinking') {
    return (
      <View style={styles.container}>
        <ThinkingDots />
      </View>
    )
  }

  const color = colorMap[line.type]
  const base =
    line.type === 'output' || line.type === 'system' || line.type === 'error'
      ? stripTerminalEscapes(line.text)
      : line.text
  const displayText = line.type === 'command' ? formatCommandText(base) : base

  return (
    <View style={styles.container}>
      <Text style={[styles.text, { color }]}>{displayText}</Text>
    </View>
  )
})

const styles = StyleSheet.create({
  container: {
    paddingVertical: 2,
  },
  text: {
    fontFamily: MONO_FONT,
    fontSize: 11,
    lineHeight: 16,
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#f97316',
  },
})
