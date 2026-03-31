import { useMemo } from 'react'
import { View, Text, Pressable, FlatList, StyleSheet } from 'react-native'
import { router } from 'expo-router'
import { useSessionStore } from '@/stores/sessionStore'
import { useApprovalStore } from '@/stores/approvalStore'
import { ConnectionBadge } from '@/components/ConnectionBadge'
import { SessionCard } from '@/components/SessionCard'
import type { Approval, Session } from '@/types/session'

interface SectionItem {
  type: 'header'
  title: string
  count: number
  id: string
}

interface SessionItem {
  type: 'session'
  session: Session
  id: string
}

type ListItem = SectionItem | SessionItem

export default function DashboardScreen() {
  const sessions = useSessionStore((s) => s.sessions)
  const clearEnded = useSessionStore((s) => s.clearEnded)
  const approvals = useApprovalStore((s) => s.approvals)
  const activeApprovalId = useApprovalStore((s) => s.activeApprovalId)
  const activeSessionId = useSessionStore((s) => s.activeSessionId)

  const pendingBanner = useMemo(() => {
    const ordered: Approval[] = []
    const primary = activeApprovalId ? approvals.get(activeApprovalId) : undefined
    if (primary) ordered.push(primary)
    for (const [, approval] of approvals) {
      if (!primary || approval.permissionId !== primary.permissionId) {
        ordered.push(approval)
      }
    }
    for (const approval of ordered) {
      if (approval.sessionId !== activeSessionId) {
        const session = sessions.get(approval.sessionId)
        const name = session?.displayName ?? approval.sessionId
        const remaining = Math.max(0, Math.ceil((approval.expiresAt - Date.now()) / 1000))
        return { name, sessionId: approval.sessionId, remaining }
      }
    }
    return null
  }, [approvals, sessions, activeSessionId, activeApprovalId])

  const listData = useMemo<ListItem[]>(() => {
    const active: Session[] = []
    const ended: Session[] = []
    for (const [, s] of sessions) {
      if (s.activity === 'ended') ended.push(s)
      else active.push(s)
    }
    active.sort((a, b) => b.startedAt - a.startedAt)
    ended.sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))

    const items: ListItem[] = []
    if (active.length > 0) {
      items.push({ type: 'header', title: '活跃会话', count: active.length, id: 'h-active' })
      for (const s of active) items.push({ type: 'session', session: s, id: s.id })
    }
    if (ended.length > 0) {
      items.push({ type: 'header', title: '已结束', count: ended.length, id: 'h-ended' })
      for (const s of ended) items.push({ type: 'session', session: s, id: s.id })
    }
    return items
  }, [sessions])

  const isEmpty = sessions.size === 0

  return (
    <View style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <View style={styles.headerLogo}>
            <Text style={styles.headerLogoText}>A</Text>
          </View>
          <Text style={styles.headerTitle}>Agent Watch</Text>
        </View>
        <Pressable onPress={() => router.push('/settings')} hitSlop={12}>
          <Text style={styles.settingsIcon}>⚙️</Text>
        </Pressable>
      </View>

      {/* Connection Badge */}
      <ConnectionBadge />

      {/* Approval Banner */}
      {pendingBanner && (
        <Pressable
          style={styles.approvalBanner}
          onPress={() => router.push(`/session/${pendingBanner.sessionId}`)}
        >
          <View style={styles.approvalLeft}>
            <Text style={styles.approvalText}>{pendingBanner.name} 需要审批</Text>
            <Text style={styles.approvalCountdown}>{pendingBanner.remaining}s</Text>
          </View>
          <Text style={styles.approvalArrow}>›</Text>
        </Pressable>
      )}

      {/* Session List */}
      {isEmpty ? (
        <View style={styles.empty}>
          <Text style={styles.emptyIcon}>🖥</Text>
          <Text style={styles.emptyTitle}>等待 Session...</Text>
          <Text style={styles.emptySubtitle}>在 Mac 终端中启动 Claude Code</Text>
        </View>
      ) : (
        <FlatList<ListItem>
          data={listData}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.listContent}
          renderItem={({ item }) => {
            if (item.type === 'header') {
              return (
                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionTitle}>
                    {item.title} ({item.count})
                  </Text>
                  {item.id === 'h-ended' && (
                    <Pressable onPress={clearEnded} hitSlop={8}>
                      <Text style={styles.clearEndedBtn}>清除</Text>
                    </Pressable>
                  )}
                </View>
              )
            }
            return (
              <SessionCard
                session={item.session}
                onPress={() => router.push(`/session/${item.session.id}`)}
              />
            )
          }}
        />
      )}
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
    paddingHorizontal: 16,
    paddingTop: 60,
    paddingBottom: 8,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerLogo: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: '#f97316',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 10,
  },
  headerLogoText: {
    color: '#fafafa',
    fontSize: 14,
    fontWeight: '800',
  },
  headerTitle: {
    color: '#fafafa',
    fontSize: 20,
    fontWeight: '700',
  },
  settingsIcon: {
    fontSize: 22,
  },

  // Approval banner
  approvalBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(249,115,22,0.12)',
    marginHorizontal: 16,
    marginTop: 8,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  approvalLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
  },
  approvalText: {
    color: '#f97316',
    fontSize: 14,
    fontWeight: '600',
    flex: 1,
  },
  approvalCountdown: {
    color: '#f97316',
    fontSize: 13,
    fontWeight: '500',
    marginRight: 8,
  },
  approvalArrow: {
    color: '#f97316',
    fontSize: 22,
    fontWeight: '300',
  },

  // Section headers
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 8,
  },
  sectionTitle: {
    color: '#71717a',
    fontSize: 13,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  clearEndedBtn: {
    color: '#ef4444',
    fontSize: 13,
    fontWeight: '500',
  },

  listContent: {
    paddingBottom: 40,
  },

  // Empty state
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 80,
  },
  emptyIcon: {
    fontSize: 48,
    marginBottom: 16,
  },
  emptyTitle: {
    color: '#fafafa',
    fontSize: 18,
    fontWeight: '600',
    marginBottom: 6,
  },
  emptySubtitle: {
    color: '#71717a',
    fontSize: 14,
  },
})
