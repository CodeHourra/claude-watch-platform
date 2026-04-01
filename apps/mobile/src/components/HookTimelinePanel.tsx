import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import Markdown from 'react-native-markdown-display'
import { useApprovalStore } from '@/stores/approvalStore'
import { useHookTimelineStore, type HookTimelineRow } from '@/stores/hookTimelineStore'
import { BUCKET_ACCENT, BUCKET_LABEL } from '@/types/hookCategories'

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' })

/** Stable fallback so zustand selector does not return a new `[]` every render (update depth loop). */
const EMPTY_ROWS: HookTimelineRow[] = []

const MD_STYLES = {
  body: { color: '#e4e4e7', fontSize: 15, lineHeight: 22 },
  paragraph: { marginTop: 0, marginBottom: 8 },
  heading1: { color: '#fafafa', fontSize: 20, marginBottom: 8 },
  heading2: { color: '#fafafa', fontSize: 17, marginBottom: 6 },
  code_inline: {
    backgroundColor: '#27272a',
    color: '#fbbf24',
    fontFamily: MONO,
    paddingHorizontal: 4,
    borderRadius: 4,
    fontSize: 13,
  },
  fence: {
    backgroundColor: '#18181b',
    color: '#a1a1aa',
    fontFamily: MONO,
    fontSize: 12,
    padding: 10,
    borderRadius: 8,
    marginVertical: 6,
  },
  link: { color: '#38bdf8' },
  bullet_list: { marginBottom: 8 },
  ordered_list: { marginBottom: 8 },
}

function jsonPreview(obj: unknown, max = 1800): string {
  try {
    const s = JSON.stringify(obj, null, 2)
    return s.length > max ? `${s.slice(0, max)}…` : s
  } catch {
    return String(obj)
  }
}

function ToolCard({ row }: { row: Extract<HookTimelineRow, { kind: 'tool' }> }) {
  const [openPre, setOpenPre] = useState(false)
  const [openPost, setOpenPost] = useState(false)
  const accent = BUCKET_ACCENT.tool

  return (
    <View style={[styles.card, { borderLeftColor: accent }]}>
      <Text style={styles.cardTitle}>工具 · {row.toolName}</Text>
      {row.prePayload ? (
        <Pressable onPress={() => setOpenPre(!openPre)}>
          <Text style={styles.phaseLabel}>PreToolUse {openPre ? '▼' : '▶'}</Text>
        </Pressable>
      ) : null}
      {openPre && row.prePayload ? (
        <Text style={styles.monoBlock} selectable>
          {jsonPreview(row.prePayload)}
        </Text>
      ) : null}
      {row.postPayload ? (
        <Pressable onPress={() => setOpenPost(!openPost)}>
          <Text style={styles.phaseLabel}>PostToolUse {openPost ? '▼' : '▶'}</Text>
        </Pressable>
      ) : (
        <Text style={styles.mutedSm}>等待结果…</Text>
      )}
      {openPost && row.postPayload ? (
        <Text style={styles.monoBlock} selectable>
          {jsonPreview(row.postPayload)}
        </Text>
      ) : null}
    </View>
  )
}

function MetaCard({ row }: { row: Extract<HookTimelineRow, { kind: 'hook_meta' }> }) {
  const [open, setOpen] = useState(false)
  const accent = BUCKET_ACCENT[row.bucket]
  const label = BUCKET_LABEL[row.bucket]

  return (
    <View style={[styles.card, { borderLeftColor: accent }]}>
      <Pressable onPress={() => setOpen(!open)}>
        <Text style={styles.cardTitle}>
          {label} · {row.hookName} {open ? '▼' : '▶'}
        </Text>
      </Pressable>
      {row.subtitle ? <Text style={styles.subtitle}>{row.subtitle}</Text> : null}
      {open && row.detail ? (
        <Text style={styles.monoBlock} selectable>
          {row.detail}
        </Text>
      ) : null}
    </View>
  )
}

function renderRow(
  row: HookTimelineRow,
  onFocusPermission: (id: string) => void,
): React.ReactElement {
  switch (row.kind) {
    case 'assistant':
      return (
        <View style={[styles.card, { borderLeftColor: BUCKET_ACCENT.assistant }]}>
          <Text style={styles.cardTitle}>{BUCKET_LABEL.assistant}</Text>
          <Markdown style={MD_STYLES as never}>{row.markdown}</Markdown>
        </View>
      )
    case 'notification':
      return (
        <View style={styles.notifStrip}>
          <Text style={styles.notifText} numberOfLines={3}>
            {row.notificationType ? `[${row.notificationType}] ` : ''}
            {row.message}
          </Text>
        </View>
      )
    case 'tool':
      return <ToolCard row={row} />
    case 'permission':
      return (
        <Pressable
          onPress={() => onFocusPermission(row.permissionId)}
          style={[styles.card, styles.permissionCard, { borderLeftColor: BUCKET_ACCENT.permission }]}
        >
          <Text style={styles.cardTitle}>{BUCKET_LABEL.permission} · {row.toolName}</Text>
          <Text style={styles.subtitle} numberOfLines={4}>
            {row.summary}
          </Text>
          <Text style={styles.tapHint}>点按打开审批</Text>
        </Pressable>
      )
    case 'task_complete':
      return (
        <View style={[styles.card, { borderLeftColor: BUCKET_ACCENT.task }]}>
          <Text style={styles.cardTitle}>{BUCKET_LABEL.task}完成</Text>
          <Text style={styles.subtitle}>{row.summary ?? '—'}</Text>
        </View>
      )
    case 'error_row':
      return (
        <View style={[styles.card, { borderLeftColor: BUCKET_ACCENT.stop_failure }]}>
          <Text style={styles.cardTitle}>错误</Text>
          <Text style={styles.errorText}>{row.message}</Text>
        </View>
      )
    case 'hook_meta':
      return <MetaCard row={row} />
    default:
      return <View />
  }
}

export function HookTimelinePanel({ sessionId }: { sessionId: string }) {
  const rows = useHookTimelineStore(
    useCallback((s) => s.rowsBySession[sessionId] ?? EMPTY_ROWS, [sessionId]),
  )
  const listRef = useRef<FlatList<HookTimelineRow>>(null)
  const prevLenRef = useRef(0)

  const onFocusPermission = useCallback((permissionId: string) => {
    useApprovalStore.getState().focusApproval(permissionId)
  }, [])

  useEffect(() => {
    prevLenRef.current = 0
  }, [sessionId])

  useEffect(() => {
    if (rows.length === 0) {
      prevLenRef.current = 0
      return
    }
    if (rows.length <= prevLenRef.current) return
    prevLenRef.current = rows.length
    requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({ animated: true })
    })
  }, [rows.length])

  return (
    <View style={styles.container}>
      <FlatList
        ref={listRef}
        data={rows}
        keyExtractor={(item) => item.id}
        renderItem={({ item }) => renderRow(item, onFocusPermission)}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>Hooks 时间线</Text>
            <Text style={styles.emptySub}>
              等待 tool-output、Stop、权限等事件。请确认 Bridge 数据源为 Hooks 且 Hooks 已安装。
            </Text>
          </View>
        }
        contentContainerStyle={styles.listContent}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    minHeight: 120,
    backgroundColor: '#0c0c0f',
  },
  listContent: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexGrow: 1,
  },
  card: {
    backgroundColor: '#18181b',
    borderRadius: 10,
    padding: 12,
    marginBottom: 10,
    borderLeftWidth: 3,
    borderLeftColor: '#52525b',
  },
  permissionCard: {
    borderStyle: 'solid',
  },
  cardTitle: {
    color: '#fafafa',
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 6,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  subtitle: {
    color: '#a1a1aa',
    fontSize: 14,
    lineHeight: 20,
  },
  tapHint: {
    marginTop: 8,
    color: '#fbbf24',
    fontSize: 12,
    fontWeight: '600',
  },
  monoBlock: {
    fontFamily: MONO,
    fontSize: 11,
    color: '#d4d4d8',
    marginTop: 6,
  },
  phaseLabel: {
    color: '#22d3ee',
    fontSize: 13,
    fontWeight: '600',
    marginTop: 6,
  },
  mutedSm: {
    color: '#71717a',
    fontSize: 12,
    marginTop: 4,
  },
  notifStrip: {
    paddingVertical: 6,
    paddingHorizontal: 10,
    marginBottom: 8,
    backgroundColor: '#27272a',
    borderRadius: 8,
  },
  notifText: {
    color: '#a1a1aa',
    fontSize: 12,
  },
  errorText: {
    color: '#fca5a5',
    fontSize: 14,
  },
  empty: {
    flex: 1,
    paddingVertical: 48,
    paddingHorizontal: 20,
    alignItems: 'center',
  },
  emptyTitle: {
    color: '#e4e4e7',
    fontSize: 16,
    fontWeight: '600',
    marginBottom: 8,
  },
  emptySub: {
    color: '#71717a',
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 20,
  },
})
