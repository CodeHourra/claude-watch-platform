import React, { useCallback, useState } from 'react'
import {
  KeyboardAvoidingView,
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
import { ChatMessageList } from '@/components/ChatMessageList'
import { TerminalView } from '@/components/TerminalView'
import { ChatInput } from '@/components/ChatInput'
import type { AgentType, SessionActivity } from '@/types/session'

const agentConfig: Record<AgentType, { letter: string; color: string }> = {
  claude: { letter: 'C', color: '#f97316' },
  codex: { letter: 'X', color: '#8b5cf6' },
  gemini: { letter: 'G', color: '#22d3ee' },
}

const activityLabels: Record<
  SessionActivity,
  { label: string; bg: string; fg: string }
> = {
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

type TabId = 'terminal' | 'chat'

function TabBar({ active, onSelect }: { active: TabId; onSelect: (t: TabId) => void }) {
  return (
    <View style={styles.tabBar}>
      {(['terminal', 'chat'] as const).map((t) => (
        <Pressable
          key={t}
          onPress={() => onSelect(t)}
          style={[styles.tab, active === t && styles.tabActive]}
        >
          <Text style={[styles.tabText, active === t && styles.tabTextActive]}>
            {t === 'terminal' ? 'Terminal' : 'Chat'}
          </Text>
        </Pressable>
      ))}
    </View>
  )
}

export default function SessionDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const insets = useSafeAreaInsets()
  const session = useSessionStore(
    useCallback((s) => s.sessions.get(id ?? ''), [id]),
  )
  const isEnded = session?.activity === 'ended'
  const [tab, setTab] = useState<TabId>('terminal')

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
    <KeyboardAvoidingView
      style={[styles.root, { paddingTop: insets.top }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={0}
    >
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

      <TabBar active={tab} onSelect={setTab} />

      {tab === 'terminal' ? (
        <TerminalView sessionId={session.id} />
      ) : (
        <ChatMessageList sessionId={session.id} />
      )}

      <View style={{ paddingBottom: Math.max(insets.bottom, 8) }}>
        <ChatInput sessionId={session.id} disabled={isEnded} />
      </View>

      <ApprovalSheet sessionId={id ?? ''} />
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0c0c0f',
  },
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
  tabBar: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#27272a',
  },
  tab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
  },
  tabActive: {
    borderBottomWidth: 2,
    borderBottomColor: '#f97316',
  },
  tabText: {
    color: '#52525b',
    fontSize: 13,
    fontWeight: '600',
  },
  tabTextActive: {
    color: '#fafafa',
  },
})
