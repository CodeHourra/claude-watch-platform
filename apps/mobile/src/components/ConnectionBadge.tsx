import { useEffect, useRef } from 'react'
import { View, Text, Pressable, Animated, StyleSheet } from 'react-native'
import { useConnectionStore } from '@/stores/connectionStore'
import { sseService } from '@/services/sseService'
import { bridgeService } from '@/services/bridgeService'

export function ConnectionBadge() {
  const sseState = useConnectionStore((s) => s.sseState)
  const machineName = useConnectionStore((s) => s.machineName)
  const ingestPreference = useConnectionStore((s) => s.ingestPreference)
  const degradedReason = useConnectionStore((s) => s.degradedReason)
  const pulseAnim = useRef(new Animated.Value(1)).current

  useEffect(() => {
    if (sseState === 'reconnecting' || sseState === 'polling') {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 0.3, duration: 600, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1, duration: 600, useNativeDriver: true }),
        ]),
      )
      loop.start()
      return () => loop.stop()
    }
    pulseAnim.setValue(1)
  }, [sseState, pulseAnim])

  const handleReconnect = () => {
    if (bridgeService.isPaired()) {
      sseService.connect(bridgeService.getBaseURL(), bridgeService.getToken())
    }
  }

  const config = getStateConfig(sseState, machineName)

  const metaHint =
    sseState === 'connected' && degradedReason
      ? `数据源: ${ingestPreference === 'hooks' ? 'Hooks' : 'PTY'} · ${degradedReason}`
      : sseState === 'connected'
        ? `数据源: ${ingestPreference === 'hooks' ? 'Hooks' : 'PTY'}`
        : null

  return (
    <View style={[styles.container, { backgroundColor: config.bg }]}>
      <Animated.View style={[styles.dot, { backgroundColor: config.color, opacity: pulseAnim }]} />
      <View style={styles.textCol}>
        <Text style={[styles.text, { color: config.textColor }]} numberOfLines={1}>
          {config.label}
        </Text>
        {metaHint ? (
          <Text style={[styles.metaHint, { color: config.textColor }]} numberOfLines={2}>
            {metaHint}
          </Text>
        ) : null}
      </View>
      {sseState === 'disconnected' && (
        <Pressable onPress={handleReconnect} style={styles.reconnectBtn}>
          <Text style={styles.reconnectText}>重新连接</Text>
        </Pressable>
      )}
    </View>
  )
}

function getStateConfig(
  sseState: string,
  machineName: string,
): { color: string; bg: string; textColor: string; label: string } {
  const name = machineName || 'Bridge'
  switch (sseState) {
    case 'connected':
      return { color: '#22c55e', bg: 'rgba(34,197,94,0.1)', textColor: '#22c55e', label: `● ${name} · SSE` }
    case 'reconnecting':
    case 'polling':
      return { color: '#eab308', bg: 'rgba(234,179,8,0.1)', textColor: '#eab308', label: `正在重连 ${name}...` }
    case 'disconnected':
    default:
      return { color: '#ef4444', bg: 'rgba(239,68,68,0.1)', textColor: '#ef4444', label: '已断开连接' }
  }
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    marginHorizontal: 16,
    marginTop: 8,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: 8,
  },
  textCol: {
    flex: 1,
    minWidth: 0,
  },
  text: {
    fontSize: 13,
    fontWeight: '600',
  },
  metaHint: {
    fontSize: 11,
    fontWeight: '500',
    opacity: 0.85,
    marginTop: 2,
  },
  reconnectBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    backgroundColor: 'rgba(239,68,68,0.2)',
    borderRadius: 6,
  },
  reconnectText: {
    color: '#ef4444',
    fontSize: 12,
    fontWeight: '600',
  },
})
