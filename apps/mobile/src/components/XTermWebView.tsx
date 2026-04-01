import React, { useCallback, useEffect, useRef, useState } from 'react'
import { StyleSheet, View } from 'react-native'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import { bridgeService } from '@/services/bridgeService'

const TERMINAL_HTML = require('../../assets/terminal.html')

interface XTermWebViewProps {
  sessionId: string
  onReady?: () => void
  onPtyRawReceived?: () => void
}

type PtyRawListener = (b64: string) => void
const listeners = new Map<string, PtyRawListener>()

export function subscribePtyRaw(sessionId: string, fn: PtyRawListener): () => void {
  listeners.set(sessionId, fn)
  return () => { listeners.delete(sessionId) }
}

export function emitPtyRaw(sessionId: string, b64: string): void {
  listeners.get(sessionId)?.(b64)
}

export function XTermWebView({ sessionId, onReady, onPtyRawReceived }: XTermWebViewProps) {
  const webViewRef = useRef<WebView>(null)
  const [ready, setReady] = useState(false)
  const lastOffsetRef = useRef<number>(0)

  const sendToWebView = useCallback((msg: Record<string, unknown>) => {
    webViewRef.current?.postMessage(JSON.stringify(msg))
  }, [])

  const initTerminal = useCallback(async () => {
    try {
      const result = await bridgeService.fetchPtyBuffer(sessionId)
      if (result) {
        sendToWebView({ type: 'init', data: result.data })
        lastOffsetRef.current = result.offset
      } else {
        sendToWebView({ type: 'clear' })
        lastOffsetRef.current = 0
      }
    } catch {
      sendToWebView({ type: 'clear' })
    }
  }, [sessionId, sendToWebView])

  const handleMessage = useCallback((event: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(event.nativeEvent.data)
      if (msg.type === 'ready') {
        setReady(true)
        onReady?.()
        initTerminal()
      }
    } catch { /* ignore */ }
  }, [initTerminal, onReady])

  useEffect(() => {
    if (!ready) return
    return subscribePtyRaw(sessionId, (b64) => {
      sendToWebView({ type: 'write', data: b64 })
      onPtyRawReceived?.()
    })
  }, [sessionId, ready, sendToWebView, onPtyRawReceived])

  return (
    <View style={styles.container}>
      <WebView
        ref={webViewRef}
        source={TERMINAL_HTML}
        style={styles.webview}
        onMessage={handleMessage}
        onContentProcessDidTerminate={() => {
          setReady(false)
          webViewRef.current?.reload()
        }}
        javaScriptEnabled
        originWhitelist={['*']}
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
      />
    </View>
  )
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0c0c0f' },
  webview: { flex: 1, backgroundColor: '#0c0c0f' },
})
