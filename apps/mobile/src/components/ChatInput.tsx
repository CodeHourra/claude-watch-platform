import React, { useState, useCallback, useRef, useEffect } from 'react'
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  ActivityIndicator,
} from 'react-native'
import { bridgeService } from '@/services/bridgeService'

type InputState = 'idle' | 'sending' | 'waiting' | 'disabled'

interface ChatInputProps {
  sessionId: string
  disabled?: boolean
  waitingRef?: React.MutableRefObject<{ clearWaiting: () => void } | null>
}

export function ChatInput({ sessionId, disabled, waitingRef }: ChatInputProps) {
  const [text, setText] = useState('')
  const [inputState, setInputState] = useState<InputState>(disabled ? 'disabled' : 'idle')
  const inputRef = useRef<TextInput>(null)
  const timeoutRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const pulseAnim = useRef(new Animated.Value(0.3)).current

  useEffect(() => {
    if (disabled) setInputState('disabled')
    else if (inputState === 'disabled') setInputState('idle')
  }, [disabled])

  useEffect(() => {
    if (inputState === 'waiting') {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1, duration: 800, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 0.3, duration: 800, useNativeDriver: true }),
        ]),
      )
      loop.start()
      return () => loop.stop()
    }
  }, [inputState, pulseAnim])

  const clearWaiting = useCallback(() => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current)
    setInputState((s) => (s === 'waiting' ? 'idle' : s))
  }, [])

  useEffect(() => {
    if (waitingRef) waitingRef.current = { clearWaiting }
  }, [waitingRef, clearWaiting])

  const canSend = text.trim().length > 0 && inputState === 'idle'

  const handleSend = useCallback(async () => {
    const trimmed = text.trim()
    if (!trimmed || inputState !== 'idle') return

    setInputState('sending')
    setText('')
    try {
      await bridgeService.sendCommand(trimmed, sessionId)
      setInputState('waiting')
      timeoutRef.current = setTimeout(() => {
        setInputState((s) => (s === 'waiting' ? 'idle' : s))
      }, 30_000)
    } catch {
      setText(trimmed)
      setInputState('idle')
    }
  }, [text, sessionId, inputState])

  const isEditable = inputState === 'idle'

  return (
    <View style={styles.container}>
      {inputState === 'waiting' ? (
        <Animated.View style={[styles.waitingBar, { opacity: pulseAnim }]}>
          <View style={styles.waitingDots}>
            <View style={[styles.dot, { backgroundColor: '#f97316' }]} />
            <View style={[styles.dot, { backgroundColor: '#f97316', opacity: 0.6 }]} />
            <View style={[styles.dot, { backgroundColor: '#f97316', opacity: 0.3 }]} />
          </View>
          <Text style={styles.waitingText}>Sent to Claude...</Text>
        </Animated.View>
      ) : (
        <TextInput
          ref={inputRef}
          style={[styles.input, !isEditable && styles.inputDisabled]}
          value={text}
          onChangeText={setText}
          placeholder={inputState === 'disabled' ? 'Session ended' : 'Message Claude...'}
          placeholderTextColor="#52525b"
          multiline
          maxLength={8000}
          numberOfLines={1}
          editable={isEditable}
          returnKeyType="default"
          blurOnSubmit={false}
          textAlignVertical="center"
        />
      )}
      <Pressable
        style={[styles.sendBtn, !canSend && styles.sendBtnDisabled]}
        onPress={handleSend}
        disabled={!canSend}
        hitSlop={8}
      >
        {inputState === 'sending' ? (
          <ActivityIndicator size="small" color="#fff" />
        ) : (
          <Text style={[styles.sendIcon, !canSend && styles.sendIconDisabled]}>➤</Text>
        )}
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#27272a',
    backgroundColor: '#0c0c0f',
  },
  input: {
    flex: 1,
    backgroundColor: '#18181b',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: Platform.select({ ios: 10, default: 8 }),
    color: '#fafafa',
    fontSize: 15,
    maxHeight: 100,
    borderWidth: 1,
    borderColor: '#27272a',
  },
  inputDisabled: { opacity: 0.5 },
  waitingBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#18181b',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: Platform.select({ ios: 12, default: 10 }),
    gap: 8,
    borderWidth: 1,
    borderColor: '#f9731633',
  },
  waitingDots: { flexDirection: 'row', gap: 4 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  waitingText: { color: '#71717a', fontSize: 13 },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#f97316',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: Platform.select({ ios: 1, default: 0 }),
  },
  sendBtnDisabled: { backgroundColor: '#27272a' },
  sendIcon: { color: '#fff', fontSize: 16, fontWeight: '700' },
  sendIconDisabled: { color: '#52525b' },
})
