import { useEffect, useMemo, useState } from 'react'
import {
  View,
  Text,
  Pressable,
  ScrollView,
  StyleSheet,
  Alert,
} from 'react-native'
import { router } from 'expo-router'
import { useConnectionStore } from '@/stores/connectionStore'
import { useSessionStore } from '@/stores/sessionStore'
import { useApprovalStore } from '@/stores/approvalStore'
import type { SseState } from '@/types/session'

function formatRelativeTime(ts: number | null): string {
  if (ts == null) return '—'
  const sec = Math.floor((Date.now() - ts) / 1000)
  if (sec < 10) return '刚刚'
  if (sec < 60) return `${sec} 秒前`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟前`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} 小时前`
  const day = Math.floor(hr / 24)
  return `${day} 天前`
}

function transportLabel(sseState: SseState): string {
  if (sseState === 'polling') return 'LAN (Polling)'
  if (sseState === 'connected' || sseState === 'reconnecting') return 'LAN (SSE)'
  return '—'
}

function sseDiagnostic(sseState: SseState): { label: string; color: string } {
  switch (sseState) {
    case 'connected':
      return { label: 'Connected', color: '#22c55e' }
    case 'polling':
    case 'reconnecting':
      return { label: sseState === 'polling' ? 'Polling' : 'Reconnecting', color: '#eab308' }
    case 'disconnected':
    default:
      return { label: 'Disconnected', color: '#ef4444' }
  }
}

export default function SettingsScreen() {
  const machineName = useConnectionStore((s) => s.machineName)
  const bridgeURL = useConnectionStore((s) => s.bridgeURL)
  const lastConnected = useConnectionStore((s) => s.lastConnected)
  const networkReachable = useConnectionStore((s) => s.networkReachable)
  const sseState = useConnectionStore((s) => s.sseState)
  const unpair = useConnectionStore((s) => s.unpair)

  const sessions = useSessionStore((s) => s.sessions)
  const approvals = useApprovalStore((s) => s.approvals)

  const [tick, setTick] = useState(0)

  const runningCount = useMemo(() => {
    let n = 0
    for (const [, s] of sessions) {
      if (s.activity === 'running') n += 1
    }
    return n
  }, [sessions])

  const pendingApprovalCount = approvals.size

  const relativeLast = useMemo(() => formatRelativeTime(lastConnected), [lastConnected, tick])
  const diag = sseDiagnostic(sseState)

  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 30_000)
    return () => clearInterval(id)
  }, [])

  const handleUnpair = () => {
    Alert.alert(
      '断开并忘记此 Mac？',
      '将清除配对信息和所有会话数据。需要重新输入配对码才能再次连接。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '确认断开',
          style: 'destructive',
          onPress: async () => {
            await unpair()
            router.replace('/pairing')
          },
        },
      ],
    )
  }

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12} style={styles.backBtn}>
          <Text style={styles.backChevron}>‹</Text>
        </Pressable>
        <Text style={styles.headerTitle}>设置</Text>
        <View style={styles.headerSpacer} />
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.sectionLabel}>BRIDGE 连接</Text>
        <View style={styles.card}>
          <Row label="主机名" value={machineName || '—'} isFirst />
          <Row label="地址" value={bridgeURL || '—'} />
          <Row label="传输" value={transportLabel(sseState)} />
          <Row label="上次连接" value={relativeLast} isLast />
        </View>

        <Text style={styles.sectionLabel}>诊断信息</Text>
        <View style={styles.card}>
          <View style={[styles.row, styles.rowFirst]}>
            <Text style={styles.rowLabel}>SSE 状态</Text>
            <View style={styles.rowValueRow}>
              <Text style={[styles.dot, { color: diag.color }]}>●</Text>
              <Text style={styles.rowValue}>{diag.label}</Text>
            </View>
          </View>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>网络</Text>
            <View style={styles.rowValueRow}>
              <Text style={[styles.dot, { color: networkReachable ? '#22c55e' : '#ef4444' }]}>●</Text>
              <Text style={styles.rowValue}>{networkReachable ? 'WiFi 可达' : '不可达'}</Text>
            </View>
          </View>
          <Row label="活跃 Session" value={String(runningCount)} />
          <Row label="待审批" value={String(pendingApprovalCount)} isLast />
        </View>

        <Text style={styles.sectionLabel}>操作</Text>
        <Pressable style={styles.dangerBtn} onPress={handleUnpair}>
          <Text style={styles.dangerBtnText}>断开并忘记此 Mac</Text>
        </Pressable>

        <Text style={styles.footer}>Agent Watch v2.0.0 · Expo RN</Text>
      </ScrollView>
    </View>
  )
}

function Row({
  label,
  value,
  isFirst,
  isLast,
}: {
  label: string
  value: string
  isFirst?: boolean
  isLast?: boolean
}) {
  return (
    <View style={[styles.row, isFirst && styles.rowFirst, isLast && styles.rowLast]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={styles.rowValue} numberOfLines={2}>
        {value}
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#09090b',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingTop: 56,
    paddingBottom: 12,
  },
  backBtn: {
    width: 44,
    justifyContent: 'center',
  },
  backChevron: {
    color: '#f97316',
    fontSize: 32,
    fontWeight: '300',
    lineHeight: 36,
  },
  headerTitle: {
    color: '#fafafa',
    fontSize: 18,
    fontWeight: '700',
  },
  headerSpacer: {
    width: 44,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingBottom: 32,
  },
  sectionLabel: {
    color: '#71717a',
    fontSize: 10,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 1.2,
    marginBottom: 8,
    marginTop: 20,
  },
  card: {
    backgroundColor: '#18181b',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#3f3f46',
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderTopColor: '#27272a',
    gap: 12,
  },
  rowFirst: {
    borderTopWidth: 0,
  },
  rowLast: {},
  rowLabel: {
    color: '#a1a1aa',
    fontSize: 14,
    flexShrink: 0,
  },
  rowValue: {
    color: '#fafafa',
    fontSize: 14,
    fontWeight: '500',
    textAlign: 'right',
    flex: 1,
  },
  rowValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    justifyContent: 'flex-end',
  },
  dot: {
    fontSize: 10,
    lineHeight: 14,
  },
  dangerBtn: {
    marginTop: 8,
    backgroundColor: 'rgba(239,68,68,0.15)',
    borderWidth: 1,
    borderColor: 'rgba(239,68,68,0.45)',
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: 'center',
  },
  dangerBtnText: {
    color: '#ef4444',
    fontSize: 16,
    fontWeight: '600',
  },
  footer: {
    marginTop: 28,
    textAlign: 'center',
    color: '#52525b',
    fontSize: 11,
  },
})
