import { useCallback, useEffect, useRef, useState } from 'react'
import {
  View,
  Text,
  TextInput,
  Pressable,
  Animated,
  Easing,
  Keyboard,
  StyleSheet,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
} from 'react-native'
import { router } from 'expo-router'
import { discoveryService, type DiscoveredBridge } from '@/services/discoveryService'
import { useConnectionStore } from '@/stores/connectionStore'

type Phase = 'discovering' | 'codeInput' | 'manualIP' | 'success'

export default function PairingScreen() {
  const [phase, setPhase] = useState<Phase>('discovering')
  const [bridge, setBridge] = useState<DiscoveredBridge | null>(null)
  const [code, setCode] = useState<string[]>(Array(6).fill(''))
  const [ipText, setIpText] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const codeRefs = useRef<(TextInput | null)[]>([])
  const pair = useConnectionStore((s) => s.pair)

  const spinAnim = useRef(new Animated.Value(0)).current
  const successScale = useRef(new Animated.Value(0)).current

  // --- Discovery ---
  const startDiscovery = useCallback(() => {
    setPhase('discovering')
    setError('')
    setBridge(null)

    discoveryService
      .discover()
      .then((found) => {
        setBridge(found)
        setPhase('codeInput')
      })
      .catch(() => {
        // stay on discovering — user can manually input
      })
  }, [])

  useEffect(() => {
    startDiscovery()
    return () => discoveryService.stop()
  }, [startDiscovery])

  // --- Scan animation ---
  useEffect(() => {
    if (phase !== 'discovering') return
    const loop = Animated.loop(
      Animated.timing(spinAnim, { toValue: 1, duration: 2400, easing: Easing.linear, useNativeDriver: true }),
    )
    loop.start()
    return () => loop.stop()
  }, [phase, spinAnim])

  // --- Success animation ---
  useEffect(() => {
    if (phase !== 'success') return
    Animated.spring(successScale, { toValue: 1, friction: 5, useNativeDriver: true }).start()
    const timer = setTimeout(() => router.replace('/dashboard'), 1500)
    return () => clearTimeout(timer)
  }, [phase, successScale])

  // --- Code input handlers ---
  const handleCodeChange = (index: number, value: string) => {
    const digit = value.replace(/[^0-9]/g, '').slice(-1)
    const updated = [...code]
    updated[index] = digit
    setCode(updated)
    setError('')

    if (digit && index < 5) {
      codeRefs.current[index + 1]?.focus()
    }

    if (digit && index === 5) {
      const full = updated.join('')
      if (full.length === 6) {
        Keyboard.dismiss()
        submitCode(full)
      }
    }
  }

  const handleCodeKeyPress = (index: number, e: NativeSyntheticEvent<TextInputKeyPressEventData>) => {
    if (e.nativeEvent.key === 'Backspace' && !code[index] && index > 0) {
      codeRefs.current[index - 1]?.focus()
    }
  }

  const submitCode = async (codeStr: string) => {
    if (submitting) return
    setSubmitting(true)
    setError('')
    try {
      let baseURL: string
      if (bridge) {
        baseURL = `http://${bridge.host}:${bridge.port}`
      } else {
        // No bridge discovered — try cached address, then auto-scan localhost
        const cached = await discoveryService.getCachedAddress()
        if (cached) {
          baseURL = `http://${cached.host}:${cached.port}`
        } else {
          // Scan localhost ports as last resort (simulator or same network)
          let found = false
          for (let port = 7860; port <= 7869; port++) {
            try {
              const resp = await fetch(`http://127.0.0.1:${port}/status`, {
                signal: AbortSignal.timeout(2000),
              })
              if (resp.ok) {
                baseURL = `http://127.0.0.1:${port}`
                found = true
                break
              }
            } catch { /* continue */ }
          }
          if (!found) {
            setError('未找到 Bridge，请使用 IP 地址连接')
            setCode(Array(6).fill(''))
            setTimeout(() => codeRefs.current[0]?.focus(), 100)
            setSubmitting(false)
            return
          }
        }
      }
      await pair(codeStr, baseURL!)
      setPhase('success')
    } catch (err) {
      setError(err instanceof Error ? err.message : '配对失败')
      setCode(Array(6).fill(''))
      setTimeout(() => codeRefs.current[0]?.focus(), 100)
    } finally {
      setSubmitting(false)
    }
  }

  // --- Manual IP ---
  const handleManualIP = async () => {
    if (!ipText.trim()) return
    setSubmitting(true)
    setError('')
    try {
      const found = await discoveryService.discoverAtIP(ipText.trim())
      setBridge(found)
      setPhase('codeInput')
    } catch (err) {
      setError(err instanceof Error ? err.message : '未找到 Bridge')
    } finally {
      setSubmitting(false)
    }
  }

  const spin = spinAnim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] })

  return (
    <View style={styles.container}>
      {/* Logo */}
      <View style={styles.logoContainer}>
        <View style={styles.logo}>
          <Text style={styles.logoText}>A</Text>
        </View>
        <Text style={styles.title}>Agent Watch</Text>
        <Text style={styles.subtitle}>
          {phase === 'codeInput' && bridge ? bridge.name : 'Claude Code 远程控制台'}
        </Text>
      </View>

      {/* State: Discovering */}
      {phase === 'discovering' && (
        <View style={styles.content}>
          <View style={styles.scanContainer}>
            <Animated.View style={[styles.scanRing, { transform: [{ rotate: spin }] }]}>
              <View style={styles.scanDot} />
            </Animated.View>
            <Text style={styles.scanIcon}>📡</Text>
          </View>
          <AnimatedDots text="正在搜索 Bridge 服务器" />
          <View style={styles.buttonRow}>
            <Pressable style={styles.secondaryBtn} onPress={() => setPhase('codeInput')}>
              <Text style={styles.secondaryBtnText}>📝 输入配对码</Text>
            </Pressable>
            <Pressable style={styles.secondaryBtn} onPress={() => setPhase('manualIP')}>
              <Text style={styles.secondaryBtnText}>🌐 IP 地址连接</Text>
            </Pressable>
          </View>
        </View>
      )}

      {/* State: Code Input */}
      {phase === 'codeInput' && (
        <View style={styles.content}>
          <Text style={styles.label}>输入 Bridge 配对码</Text>
          <View style={styles.codeRow}>
            {code.map((digit, i) => (
              <TextInput
                key={i}
                ref={(r) => { codeRefs.current[i] = r }}
                style={[
                  styles.codeBox,
                  digit ? styles.codeBoxFilled : null,
                  error ? styles.codeBoxError : null,
                ]}
                value={digit}
                onChangeText={(v) => handleCodeChange(i, v)}
                onKeyPress={(e) => handleCodeKeyPress(i, e)}
                keyboardType="number-pad"
                maxLength={1}
                selectTextOnFocus
                editable={!submitting}
              />
            ))}
          </View>
          {error ? (
            <View style={styles.errorBanner}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}
          {submitting && <Text style={styles.submittingText}>正在配对...</Text>}
          <Pressable style={styles.linkBtn} onPress={startDiscovery}>
            <Text style={styles.linkBtnText}>重新搜索</Text>
          </Pressable>
        </View>
      )}

      {/* State: Manual IP */}
      {phase === 'manualIP' && (
        <View style={styles.content}>
          <Text style={styles.label}>输入 Bridge IP 地址</Text>
          <TextInput
            style={styles.ipInput}
            value={ipText}
            onChangeText={setIpText}
            placeholder="192.168.1.100"
            placeholderTextColor="#71717a"
            keyboardType="decimal-pad"
            autoFocus
            editable={!submitting}
          />
          {error ? (
            <View style={styles.errorBanner}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}
          <Pressable
            style={[styles.primaryBtn, submitting && styles.btnDisabled]}
            onPress={handleManualIP}
            disabled={submitting}
          >
            <Text style={styles.primaryBtnText}>{submitting ? '扫描中...' : '扫描端口 7860–7869'}</Text>
          </Pressable>
          <Pressable style={styles.linkBtn} onPress={startDiscovery}>
            <Text style={styles.linkBtnText}>返回自动搜索</Text>
          </Pressable>
        </View>
      )}

      {/* State: Success */}
      {phase === 'success' && (
        <View style={styles.content}>
          <Animated.View style={[styles.successCircle, { transform: [{ scale: successScale }] }]}>
            <Text style={styles.successCheck}>✓</Text>
          </Animated.View>
          <Text style={styles.successTitle}>配对成功</Text>
          {bridge && <Text style={styles.successSubtitle}>{bridge.name}</Text>}
          {bridge && (
            <View style={styles.infoCard}>
              <InfoRow label="Bridge URL" value={`${bridge.host}:${bridge.port}`} />
              <InfoRow label="SSE 状态" value="已连接" />
              <InfoRow label="传输方式" value="Server-Sent Events" />
            </View>
          )}
          <Pressable style={styles.primaryBtn} onPress={() => router.replace('/dashboard')}>
            <Text style={styles.primaryBtnText}>进入控制台 →</Text>
          </Pressable>
        </View>
      )}
    </View>
  )
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  )
}

function AnimatedDots({ text }: { text: string }) {
  const [dots, setDots] = useState('')

  useEffect(() => {
    const timer = setInterval(() => {
      setDots((d) => (d.length >= 3 ? '' : d + '.'))
    }, 500)
    return () => clearInterval(timer)
  }, [])

  return <Text style={styles.scanText}>{text}{dots}</Text>
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#09090b',
    paddingTop: 80,
  },
  logoContainer: {
    alignItems: 'center',
    marginBottom: 40,
  },
  logo: {
    width: 64,
    height: 64,
    borderRadius: 16,
    backgroundColor: '#f97316',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  logoText: {
    color: '#fafafa',
    fontSize: 28,
    fontWeight: '800',
  },
  title: {
    color: '#fafafa',
    fontSize: 24,
    fontWeight: '700',
  },
  subtitle: {
    color: '#a1a1aa',
    fontSize: 14,
    marginTop: 4,
  },
  content: {
    alignItems: 'center',
    paddingHorizontal: 24,
  },

  // Discovering
  scanContainer: {
    width: 100,
    height: 100,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  scanRing: {
    position: 'absolute',
    width: 100,
    height: 100,
    borderRadius: 50,
    borderWidth: 2,
    borderColor: 'transparent',
    borderTopColor: '#f97316',
    borderRightColor: 'rgba(249,115,22,0.3)',
  },
  scanDot: {
    position: 'absolute',
    top: -3,
    left: '50%',
    marginLeft: -3,
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: '#f97316',
  },
  scanIcon: {
    fontSize: 32,
  },
  scanText: {
    color: '#a1a1aa',
    fontSize: 14,
    marginBottom: 32,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: 12,
  },
  secondaryBtn: {
    backgroundColor: '#18181b',
    borderWidth: 1,
    borderColor: '#3f3f46',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  secondaryBtnText: {
    color: '#fafafa',
    fontSize: 14,
    fontWeight: '500',
  },

  // Code Input
  label: {
    color: '#a1a1aa',
    fontSize: 14,
    marginBottom: 16,
  },
  codeRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 16,
  },
  codeBox: {
    width: 42,
    height: 50,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: '#3f3f46',
    backgroundColor: '#18181b',
    color: '#fafafa',
    fontSize: 22,
    fontWeight: '700',
    fontFamily: 'Courier',
    textAlign: 'center',
  },
  codeBoxFilled: {
    borderColor: '#f97316',
  },
  codeBoxError: {
    borderColor: '#ef4444',
  },
  errorBanner: {
    backgroundColor: 'rgba(239,68,68,0.1)',
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginBottom: 12,
    width: '100%',
  },
  errorText: {
    color: '#ef4444',
    fontSize: 13,
    textAlign: 'center',
  },
  submittingText: {
    color: '#a1a1aa',
    fontSize: 13,
    marginBottom: 12,
  },
  linkBtn: {
    marginTop: 16,
  },
  linkBtnText: {
    color: '#f97316',
    fontSize: 14,
    fontWeight: '500',
  },

  // Manual IP
  ipInput: {
    width: '100%',
    backgroundColor: '#18181b',
    borderWidth: 1,
    borderColor: '#3f3f46',
    borderRadius: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    color: '#fafafa',
    fontSize: 16,
    fontFamily: 'Courier',
    marginBottom: 16,
  },
  primaryBtn: {
    backgroundColor: '#f97316',
    borderRadius: 10,
    paddingHorizontal: 24,
    paddingVertical: 14,
    marginTop: 8,
    width: '100%',
    alignItems: 'center',
  },
  primaryBtnText: {
    color: '#fafafa',
    fontSize: 16,
    fontWeight: '700',
  },
  btnDisabled: {
    opacity: 0.6,
  },

  // Success
  successCircle: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: '#22c55e',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  successCheck: {
    color: '#fafafa',
    fontSize: 32,
    fontWeight: '800',
  },
  successTitle: {
    color: '#fafafa',
    fontSize: 22,
    fontWeight: '700',
    marginBottom: 4,
  },
  successSubtitle: {
    color: '#a1a1aa',
    fontSize: 14,
    marginBottom: 20,
  },
  infoCard: {
    backgroundColor: '#18181b',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#27272a',
    padding: 16,
    width: '100%',
    marginBottom: 20,
  },
  infoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 6,
  },
  infoLabel: {
    color: '#71717a',
    fontSize: 13,
  },
  infoValue: {
    color: '#fafafa',
    fontSize: 13,
    fontWeight: '500',
  },
})
