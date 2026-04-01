import React, { useState, useCallback, useRef } from 'react'
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { bridgeService } from '@/services/bridgeService'
import { useSessionStore } from '@/stores/sessionStore'

interface ChatInputProps {
  sessionId: string
  disabled?: boolean
}

export function ChatInput({ sessionId, disabled }: ChatInputProps) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const inputRef = useRef<TextInput>(null)

  const canSend = text.trim().length > 0 && !disabled && !sending

  const handleSend = useCallback(async () => {
    const trimmed = text.trim()
    if (!trimmed || disabled || sending) return

    setSending(true)
    setText('')
    useSessionStore.getState().appendChatMessage(sessionId, {
      id: `user_${Date.now()}`,
      type: 'user',
      text: trimmed,
      sessionId,
      timestamp: Date.now(),
    })
    try {
      await bridgeService.sendCommand(trimmed, sessionId)
    } catch {
      setText(trimmed)
    } finally {
      setSending(false)
    }
  }, [text, sessionId, disabled, sending])

  return (
    <View style={styles.container}>
      <TextInput
        ref={inputRef}
        style={[styles.input, disabled && styles.inputDisabled]}
        value={text}
        onChangeText={setText}
        placeholder={disabled ? 'Session ended' : 'Message Claude...'}
        placeholderTextColor="#52525b"
        multiline
        maxLength={8000}
        numberOfLines={1}
        editable={!disabled}
        returnKeyType="default"
        blurOnSubmit={false}
        textAlignVertical="center"
      />
      <Pressable
        style={[styles.sendBtn, !canSend && styles.sendBtnDisabled]}
        onPress={handleSend}
        disabled={!canSend}
        hitSlop={8}
      >
        <Text style={[styles.sendIcon, !canSend && styles.sendIconDisabled]}>
          ➤
        </Text>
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
    fontFamily: Platform.select({ ios: undefined, default: undefined }),
    borderWidth: 1,
    borderColor: '#27272a',
  },
  inputDisabled: {
    opacity: 0.5,
  },
  sendBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#f97316',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: Platform.select({ ios: 1, default: 0 }),
  },
  sendBtnDisabled: {
    backgroundColor: '#27272a',
  },
  sendIcon: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  sendIconDisabled: {
    color: '#52525b',
  },
})
