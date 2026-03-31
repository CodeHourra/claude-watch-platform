import { Redirect } from 'expo-router'
import { useConnectionStore } from '@/stores/connectionStore'
import { useEffect, useState } from 'react'
import { View, ActivityIndicator } from 'react-native'

export default function Index() {
  const status = useConnectionStore((s) => s.status)
  const loadSavedState = useConnectionStore((s) => s.loadSavedState)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    loadSavedState().finally(() => setLoading(false))
  }, [loadSavedState])

  if (loading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#09090b' }}>
        <ActivityIndicator color="#f97316" />
      </View>
    )
  }

  if (status === 'unpaired') return <Redirect href="/pairing" />
  return <Redirect href="/dashboard" />
}
