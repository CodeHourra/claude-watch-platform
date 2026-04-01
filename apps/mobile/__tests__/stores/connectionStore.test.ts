import { useConnectionStore } from '../../src/stores/connectionStore'

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}))

jest.mock('../../src/services/bridgeService', () => ({
  bridgeService: {
    pair: jest.fn(),
    unpair: jest.fn(),
    configure: jest.fn(),
    loadCredentials: jest.fn(),
    isPaired: jest.fn(),
    getBaseURL: jest.fn(),
    fetchStatus: jest.fn(),
  },
}))

const { bridgeService } = jest.requireMock('../../src/services/bridgeService') as {
  bridgeService: {
    pair: jest.Mock
    unpair: jest.Mock
    configure: jest.Mock
    loadCredentials: jest.Mock
    isPaired: jest.Mock
    getBaseURL: jest.Mock
    fetchStatus: jest.Mock
  }
}

describe('connectionStore', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    useConnectionStore.getState().reset()
  })

  it('initial status is unpaired', () => {
    const state = useConnectionStore.getState()
    expect(state.status).toBe('unpaired')
    expect(state.bridgeURL).toBe('')
    expect(state.machineName).toBe('')
    expect(state.networkReachable).toBe(true)
    expect(state.sseState).toBe('disconnected')
  })

  it('setNetworkReachable updates state', () => {
    useConnectionStore.getState().setNetworkReachable(false)
    expect(useConnectionStore.getState().networkReachable).toBe(false)

    useConnectionStore.getState().setNetworkReachable(true)
    expect(useConnectionStore.getState().networkReachable).toBe(true)
  })

  it('setSseState("connected") sets status to connected', () => {
    useConnectionStore.getState().setSseState('connected')
    const state = useConnectionStore.getState()
    expect(state.sseState).toBe('connected')
    expect(state.status).toBe('connected')
  })

  it('setSseState("disconnected") sets status to disconnected', () => {
    useConnectionStore.getState().setSseState('connected')
    useConnectionStore.getState().setSseState('disconnected')
    const state = useConnectionStore.getState()
    expect(state.sseState).toBe('disconnected')
    expect(state.status).toBe('disconnected')
  })

  it('setSseState("reconnecting") sets sseState but keeps status as connecting', () => {
    useConnectionStore.getState().setSseState('reconnecting')
    const state = useConnectionStore.getState()
    expect(state.sseState).toBe('reconnecting')
    expect(state.status).toBe('connecting')
  })

  it('pair calls bridgeService.pair and updates state on success', async () => {
    bridgeService.pair.mockResolvedValue({
      token: 'tok-1',
      sessionId: 'sid-1',
      bridgeId: 'bid-1',
    })
    bridgeService.getBaseURL.mockReturnValue('http://192.168.0.1:8765')
    bridgeService.fetchStatus.mockResolvedValue(null)

    await useConnectionStore.getState().pair('ABC123', 'http://192.168.0.1:8765')

    expect(bridgeService.pair).toHaveBeenCalledWith('http://192.168.0.1:8765', 'ABC123')
    const state = useConnectionStore.getState()
    expect(state.status).toBe('paired')
    expect(state.bridgeURL).toBe('http://192.168.0.1:8765')
  })

  it('unpair resets to unpaired state', async () => {
    bridgeService.unpair.mockResolvedValue(undefined)

    useConnectionStore.setState({ status: 'connected', bridgeURL: 'http://x' })
    await useConnectionStore.getState().unpair()

    expect(bridgeService.unpair).toHaveBeenCalled()
    const state = useConnectionStore.getState()
    expect(state.status).toBe('unpaired')
    expect(state.bridgeURL).toBe('')
  })

  it('loadSavedState restores paired state if credentials exist', async () => {
    bridgeService.loadCredentials.mockResolvedValue(undefined)
    bridgeService.isPaired.mockReturnValue(true)
    bridgeService.getBaseURL.mockReturnValue('http://saved.local:8765')

    await useConnectionStore.getState().loadSavedState()

    const state = useConnectionStore.getState()
    expect(state.status).toBe('paired')
    expect(state.bridgeURL).toBe('http://saved.local:8765')
  })

  it('loadSavedState stays unpaired if no credentials', async () => {
    bridgeService.loadCredentials.mockResolvedValue(undefined)
    bridgeService.isPaired.mockReturnValue(false)

    await useConnectionStore.getState().loadSavedState()

    expect(useConnectionStore.getState().status).toBe('unpaired')
  })
})
