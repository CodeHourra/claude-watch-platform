import React, { useCallback } from 'react'
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { useLocalSearchParams, router } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useSessionStore } from '@/stores/sessionStore'
import { ApprovalSheet } from '@/components/ApprovalSheet'
import { TerminalView } from '@/components/TerminalView'
import type { AgentType, SessionActivity } from '@/types/session'


const agentConfig: Record<AgentType, { letter: string; color: string }> = {
  claude: { letter: 'C', color: '#f97316' },
  codex: { letter: 'X', color: '#8b5cf6' },
  gemini: { letter: 'G', color: '#22d3ee' },
}

const activityLabels: Record<SessionActivity, { label: string; bg: string; fg: string }> = {
  running: { label: 'Running', bg: '#166534', fg: '#4ade80' },
  waitingApproval: { label: 'Approval', bg: '#92400e', fg: '#fbbf24' },
  ended: { label: 'Ended', bg: '#3f3f46', fg: '#a1a1aa' },
  idle: { label: 'Idle', bg: '#27272a', fg: '#71717a' },
}

function StatusBadge({ activity }: { activity: SessionActivity }) {
  const { label, bg, fg } = activityLabels[activity]
  return (
    <View style={[styles.badge, { backgroundColor: bg }]}>
      <Text style={[styles.badgeText, { color: fg }]}>{label}</Text>
    </View>
  )
}

function AgentIcon({ agent }: { agent: AgentType }) {
  const { letter, color } = agentConfig[agent]
  return (
    <View style={[styles.agentIcon, { backgroundColor: color + '20' }]}>
      <Text style={[styles.agentLetter, { color }]}>{letter}</Text>
    </View>
  )
}

export default function SessionDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const insets = useSafeAreaInsets()
  const session = useSessionStore(
    useCallback((s) => s.sessions.get(id ?? ''), [id]),
  )
  const clearLines = useSessionStore((s) => s.clearLines)

  if (!session) {
    return (
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <View style={styles.emptyContainer}>
          <Text style={styles.emptyText}>Session not found</Text>
          <Pressable onPress={() => router.back()} style={styles.backBtn}>
            <Text style={styles.backBtnText}>‹ Back</Text>
          </Pressable>
        </View>
        {id ? <ApprovalSheet sessionId={id} /> : null}
      </View>
    )
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* Header */}
      <View style={styles.header}>
        <Pressable onPress={() => router.back()} hitSlop={12}>
          <Text style={styles.backArrow}>‹</Text>
        </Pressable>

        <AgentIcon agent={session.agent} />

        <View style={styles.headerInfo}>
          <Text style={styles.displayName} numberOfLines={1}>
            {session.displayName}
          </Text>
          <Text style={styles.cwd} numberOfLines={1}>
            {session.cwd}
          </Text>
        </View>

        <StatusBadge activity={session.activity} />
      </View>

      {/* Terminal */}
      <TerminalView sessionId={session.id} />

      {/* Toolbar */}
      <View style={[styles.toolbar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
        <Pressable onPress={() => clearLines(session.id)} hitSlop={8} style={styles.clearBtn}>
          <Text style={styles.clearIcon}>🗑</Text>
        </Pressable>
        <Text style={styles.toolbarHint}>会话输出 · 只读</Text>
      </View>

      <ApprovalSheet sessionId={id ?? ''} />
    </View>
  )
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0c0c0f',
  },
  // Empty state
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 16,
  },
  emptyText: {
    color: '#71717a',
    fontSize: 16,
  },
  backBtn: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    backgroundColor: '#27272a',
  },
  backBtnText: {
    color: '#f97316',
    fontSize: 14,
    fontWeight: '600',
  },
  // Header
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#27272a',
  },
  backArrow: {
    color: '#f97316',
    fontSize: 28,
    fontWeight: '300',
    lineHeight: 28,
  },
  agentIcon: {
    width: 24,
    height: 24,
    borderRadius: 6,
    justifyContent: 'center',
    alignItems: 'center',
  },
  agentLetter: {
    fontSize: 13,
    fontWeight: '700',
  },
  headerInfo: {
    flex: 1,
    marginLeft: 2,
  },
  displayName: {
    color: '#fafafa',
    fontSize: 15,
    fontWeight: '600',
  },
  cwd: {
    color: '#71717a',
    fontSize: 10,
    fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }),
    marginTop: 1,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  // Toolbar
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingTop: 8,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#27272a',
    backgroundColor: '#0c0c0f',
  },
  clearBtn: {
    width: 36,
    height: 36,
    justifyContent: 'center',
    alignItems: 'center',
  },
  clearIcon: {
    fontSize: 16,
  },
  toolbarHint: {
    color: '#52525b',
    fontSize: 12,
  },
})
