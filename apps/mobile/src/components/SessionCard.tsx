import { View, Text, Pressable, StyleSheet } from 'react-native'
import { stripTerminalEscapes } from '@/utils/terminalText'
import type { Session, AgentType } from '@/types/session'

interface Props {
  session: Session
  onPress: () => void
}

const agentConfig: Record<AgentType, { letter: string; colors: [string, string] }> = {
  claude: { letter: 'C', colors: ['#f97316', '#ea580c'] },
  codex: { letter: 'X', colors: ['#3b82f6', '#8b5cf6'] },
  gemini: { letter: 'G', colors: ['#06b6d4', '#22d3ee'] },
}

function AgentIcon({ agent }: { agent: AgentType }) {
  const cfg = agentConfig[agent] ?? agentConfig.claude
  return (
    <View style={[styles.agentIcon, { backgroundColor: cfg.colors[0] }]}>
      <Text style={styles.agentLetter}>{cfg.letter}</Text>
    </View>
  )
}

function StatusBadge({ activity }: { activity: Session['activity'] }) {
  const cfg = statusConfig[activity]
  if (!cfg) return null
  return (
    <View style={[styles.statusBadge, { backgroundColor: cfg.bg }]}>
      <Text style={[styles.statusText, { color: cfg.color }]}>{cfg.label}</Text>
    </View>
  )
}

const statusConfig: Record<string, { label: string; color: string; bg: string }> = {
  running: { label: 'Running', color: '#22c55e', bg: 'rgba(34,197,94,0.15)' },
  idle: { label: 'Running', color: '#22c55e', bg: 'rgba(34,197,94,0.15)' },
  waitingApproval: { label: 'Approval', color: '#f97316', bg: 'rgba(249,115,22,0.15)' },
  ended: { label: 'Ended', color: '#71717a', bg: 'rgba(113,113,122,0.15)' },
}

export function SessionCard({ session, onPress }: Props) {
  const lastLine = session.lines.length > 0 ? session.lines[session.lines.length - 1] : null
  const isEnded = session.activity === 'ended'

  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.card, pressed && styles.cardPressed, isEnded && styles.cardEnded]}
    >
      <View style={styles.row}>
        <AgentIcon agent={session.agent} />
        <View style={styles.info}>
          <View style={styles.nameRow}>
            <Text style={styles.displayName} numberOfLines={1}>
              {session.displayName}
            </Text>
            <StatusBadge activity={session.activity} />
          </View>
          <Text style={styles.cwd} numberOfLines={1}>
            {session.cwd}
          </Text>
        </View>
      </View>
      {lastLine && (
        <View style={styles.previewContainer}>
          <Text style={styles.previewText} numberOfLines={1}>
            {stripTerminalEscapes(lastLine.text)}
          </Text>
        </View>
      )}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: '#18181b',
    borderRadius: 12,
    padding: 14,
    marginHorizontal: 16,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#27272a',
  },
  cardPressed: {
    backgroundColor: '#27272a',
  },
  cardEnded: {
    opacity: 0.5,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  agentIcon: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  agentLetter: {
    color: '#fafafa',
    fontSize: 14,
    fontWeight: '700',
  },
  info: {
    flex: 1,
    marginLeft: 10,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  displayName: {
    color: '#fafafa',
    fontSize: 15,
    fontWeight: '600',
    flex: 1,
    marginRight: 8,
  },
  cwd: {
    color: '#71717a',
    fontSize: 12,
    fontFamily: 'Courier',
    marginTop: 2,
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 6,
  },
  statusText: {
    fontSize: 11,
    fontWeight: '600',
  },
  previewContainer: {
    backgroundColor: '#09090b',
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginTop: 10,
  },
  previewText: {
    color: '#a1a1aa',
    fontSize: 12,
    fontFamily: 'Courier',
  },
})
