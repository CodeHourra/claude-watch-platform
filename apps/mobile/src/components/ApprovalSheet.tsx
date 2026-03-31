import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Animated,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useApprovalStore } from '@/stores/approvalStore'
import { useSessionStore } from '@/stores/sessionStore'
import type { Approval } from '@/types/session'

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' })

function formatMmSs(remainingMs: number): string {
  const s = Math.max(0, Math.ceil(remainingMs / 1000))
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${r.toString().padStart(2, '0')}`
}

function letterForIndex(i: number): string {
  return String.fromCharCode(65 + i)
}

interface Props {
  sessionId: string
}

export function ApprovalSheet({ sessionId }: Props) {
  const insets = useSafeAreaInsets()
  const respond = useApprovalStore((s) => s.respond)

  const approval = useApprovalStore(
    useCallback(
      (s) => {
        const aid = s.activeApprovalId
        if (!aid) return null
        const a = s.approvals.get(aid)
        if (!a || a.sessionId !== sessionId) return null
        return a
      },
      [sessionId],
    ),
  )

  const displaySession = useSessionStore(
    useCallback((s) => (sessionId ? s.sessions.get(sessionId) : undefined), [sessionId]),
  )
  const sourceLabel = displaySession?.displayName ?? sessionId

  const [now, setNow] = useState(() => Date.now())
  const [dismissedPermissionId, setDismissedPermissionId] = useState<string | null>(null)

  useEffect(() => {
    setDismissedPermissionId(null)
  }, [approval?.permissionId])

  useEffect(() => {
    if (!approval) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [approval?.permissionId])

  const sheetOpen =
    !!approval && approval.permissionId !== dismissedPermissionId

  const { remainingMs, progress, urgent } = useMemo(() => {
    if (!approval) {
      return { remainingMs: 0, progress: 0, urgent: false }
    }
    const total = Math.max(1, approval.expiresAt - approval.receivedAt)
    const rem = approval.expiresAt - now
    const remainingMs = Math.max(0, rem)
    const progress = Math.min(1, Math.max(0, rem / total))
    const urgent = remainingMs <= 30_000
    return { remainingMs, progress, urgent }
  }, [approval, now])

  const pulse = useRef(new Animated.Value(1)).current
  useEffect(() => {
    if (!urgent || !sheetOpen) {
      pulse.setValue(1)
      return
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 0.55,
          duration: 450,
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 1,
          duration: 450,
          useNativeDriver: true,
        }),
      ]),
    )
    loop.start()
    return () => loop.stop()
  }, [urgent, sheetOpen, pulse])

  const panY = useRef(new Animated.Value(0)).current
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) =>
          g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
        onPanResponderMove: (_, g) => {
          if (g.dy > 0) panY.setValue(g.dy)
        },
        onPanResponderRelease: (_, g) => {
          if (g.dy > 72 && approval) {
            setDismissedPermissionId(approval.permissionId)
          }
          Animated.spring(panY, {
            toValue: 0,
            useNativeDriver: true,
            friction: 8,
          }).start()
        },
      }),
    [approval, panY],
  )

  const handleOption = useCallback(
    async (a: Approval, label: string, index: number) => {
      await respond(a.permissionId, label, index)
    },
    [respond],
  )

  if (!approval) return null

  return (
    <Modal
      visible={sheetOpen}
      transparent
      animationType="slide"
      onRequestClose={() => setDismissedPermissionId(approval.permissionId)}
      statusBarTranslucent
    >
      <View style={styles.overlay} pointerEvents="box-none">
        <Animated.View
          style={[
            styles.sheet,
            {
              paddingBottom: Math.max(insets.bottom, 16),
              transform: [{ translateY: panY }],
            },
          ]}
          {...panResponder.panHandlers}
        >
          <View style={styles.handleWrap} pointerEvents="none">
            <View style={styles.handle} />
          </View>

          <View style={styles.timerRow}>
            <View style={styles.timerTrack}>
              <Animated.View
                style={[
                  styles.timerFill,
                  {
                    width: `${progress * 100}%`,
                    backgroundColor: urgent ? '#ef4444' : '#f97316',
                    opacity: urgent ? pulse : 1,
                  },
                ]}
              />
            </View>
            <Text style={[styles.timerText, { fontFamily: MONO }]}>
              {formatMmSs(remainingMs)}
            </Text>
          </View>

          <Text style={styles.source}>{sourceLabel}</Text>
          <Text style={styles.summary}>{approval.actionSummary}</Text>
          {approval.question ? (
            <Text style={styles.question}>{approval.question}</Text>
          ) : null}

          <View style={styles.options}>
            {approval.question
              ? approval.options.map((opt, index) => (
                  <Pressable
                    key={`${opt.label}-${index}`}
                    onPress={() => void handleOption(approval, opt.label, index)}
                    style={({ pressed }) => [
                      styles.askRow,
                      pressed && styles.askRowPressed,
                    ]}
                  >
                    <View style={styles.askBadge}>
                      <Text style={styles.askBadgeText}>{letterForIndex(index)}</Text>
                    </View>
                    <View style={styles.askTextCol}>
                      <Text style={styles.askLabel}>{opt.label}</Text>
                      {opt.description ? (
                        <Text style={styles.askDesc}>{opt.description}</Text>
                      ) : null}
                    </View>
                  </Pressable>
                ))
              : approval.options.map((opt, index) => {
                  const isLast = index === approval.options.length - 1
                  return (
                    <Pressable
                      key={`${opt.label}-${index}`}
                      onPress={() => void handleOption(approval, opt.label, index)}
                      style={({ pressed }) => [
                        styles.stdBtn,
                        isLast ? styles.denyBtn : styles.allowBtn,
                        !isLast && pressed && styles.allowBtnPressed,
                        isLast && pressed && styles.denyBtnPressed,
                      ]}
                    >
                      <Text
                        style={[styles.stdBtnText, isLast && styles.denyBtnText]}
                        numberOfLines={2}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  )
                })}
          </View>
        </Animated.View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#18181b',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#3f3f46',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  handleWrap: {
    alignItems: 'center',
    paddingVertical: 8,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#52525b',
  },
  timerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 12,
  },
  timerTrack: {
    flex: 1,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#27272a',
    overflow: 'hidden',
  },
  timerFill: {
    height: '100%',
    borderRadius: 2,
  },
  timerText: {
    color: '#a1a1aa',
    fontSize: 13,
    fontVariant: ['tabular-nums'],
    minWidth: 42,
    textAlign: 'right',
  },
  source: {
    color: '#71717a',
    fontSize: 12,
    marginBottom: 6,
  },
  summary: {
    color: '#fafafa',
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 8,
  },
  question: {
    color: '#71717a',
    fontSize: 12,
    marginBottom: 12,
    lineHeight: 18,
  },
  options: {
    gap: 10,
    marginTop: 4,
  },
  askRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
    backgroundColor: '#27272a',
  },
  askRowPressed: {
    opacity: 0.85,
  },
  askBadge: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: 'rgba(59,130,246,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  askBadgeText: {
    color: '#3b82f6',
    fontSize: 14,
    fontWeight: '700',
  },
  askTextCol: {
    flex: 1,
  },
  askLabel: {
    color: '#fafafa',
    fontSize: 14,
    fontWeight: '600',
  },
  askDesc: {
    color: '#a1a1aa',
    fontSize: 12,
    marginTop: 4,
    lineHeight: 16,
  },
  stdBtn: {
    paddingVertical: 14,
    paddingHorizontal: 14,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  allowBtn: {
    backgroundColor: '#27272a',
    borderColor: '#3f3f46',
  },
  allowBtnPressed: {
    borderColor: '#f97316',
  },
  stdBtnText: {
    color: '#fafafa',
    fontSize: 14,
    fontWeight: '600',
    textAlign: 'center',
  },
  denyBtn: {
    backgroundColor: '#18181b',
    borderColor: '#ef4444',
  },
  denyBtnPressed: {
    backgroundColor: 'rgba(239,68,68,0.08)',
  },
  denyBtnText: {
    color: '#ef4444',
  },
})
