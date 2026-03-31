import { useEffect } from 'react'
import { Stack } from 'expo-router'
import { useSSE } from '@/hooks/useSSE'
import { useNetworkStatus } from '@/hooks/useNetworkStatus'
import { useAppState } from '@/hooks/useAppState'
import { StatusBar } from 'expo-status-bar'
import { useApprovalStore } from '@/stores/approvalStore'
import { useSessionStore } from '@/stores/sessionStore'

function AppHooks() {
  useSSE()
  useNetworkStatus()
  useAppState()

  useEffect(() => {
    const approvalTimer = setInterval(() => {
      useApprovalStore.getState().expireStale()
    }, 10_000)
    const sessionTimer = setInterval(() => {
      useSessionStore.getState().removeEnded(30_000)
    }, 30_000)
    return () => {
      clearInterval(approvalTimer)
      clearInterval(sessionTimer)
    }
  }, [])

  return null
}

export default function RootLayout() {
  return (
    <>
      <StatusBar style="light" />
      <AppHooks />
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: '#09090b' } }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="pairing" />
        <Stack.Screen name="dashboard" />
        <Stack.Screen name="session/[id]" />
        <Stack.Screen name="settings" />
      </Stack>
    </>
  )
}
