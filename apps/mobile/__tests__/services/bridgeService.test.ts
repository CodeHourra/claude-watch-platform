import { bridgeService } from '../../src/services/bridgeService'

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}))

const SecureStore = jest.requireMock('expo-secure-store') as {
  getItemAsync: jest.Mock
  setItemAsync: jest.Mock
  deleteItemAsync: jest.Mock
}

describe('bridgeService', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    global.fetch = jest.fn()
    bridgeService.unpair()
    ;(SecureStore.getItemAsync as jest.Mock).mockResolvedValue(null)
    ;(SecureStore.setItemAsync as jest.Mock).mockResolvedValue(undefined)
    ;(SecureStore.deleteItemAsync as jest.Mock).mockResolvedValue(undefined)
  })

  afterAll(() => {
    bridgeService.unpair()
  })

  function mockJsonResponse(body: unknown) {
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    }
  }

  it('pair sends POST to /pair with code, returns PairResponse with token', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue(
      mockJsonResponse({
        token: 'new-token',
        sessionId: 'sid-1',
        bridgeId: 'bid-1',
      }),
    )

    const result = await bridgeService.pair('http://192.168.0.10:8765', 'PAIRCODE')

    expect(global.fetch as jest.Mock).toHaveBeenCalledWith(
      'http://192.168.0.10:8765/pair',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/json',
          Authorization: expect.stringMatching(/^Bearer /),
        }),
        body: JSON.stringify({ code: 'PAIRCODE' }),
      }),
    )
    expect(result.token).toBe('new-token')
    expect(result.sessionId).toBe('sid-1')
    expect(SecureStore.setItemAsync).toHaveBeenCalled()
  })

  it('respondToApproval sends permissionId and selectedOption to /command', async () => {
    bridgeService.configure('http://bridge.local:8080', 'tok-xyz')
    ;(global.fetch as jest.Mock).mockResolvedValue(mockJsonResponse({}))

    await bridgeService.respondToApproval('perm-42', 'Allow edit', 0)

    expect(global.fetch as jest.Mock).toHaveBeenCalledWith(
      'http://bridge.local:8080/command',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer tok-xyz',
          'Content-Type': 'application/json',
        }),
        body: JSON.stringify({
          permissionId: 'perm-42',
          decision: { behavior: 'allow' },
          selectedOption: 'Allow edit',
          optionIndex: 0,
        }),
      }),
    )
  })

  it('sendCommand includes sessionId in request body when provided', async () => {
    bridgeService.configure('http://h.test', 't1')
    ;(global.fetch as jest.Mock).mockResolvedValue(mockJsonResponse({}))

    await bridgeService.sendCommand('run tests', 'session-abc')

    expect(global.fetch as jest.Mock).toHaveBeenCalledWith(
      'http://h.test/command',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          command: 'run tests',
          sessionId: 'session-abc',
        }),
        headers: expect.objectContaining({
          Authorization: 'Bearer t1',
        }),
      }),
    )
  })

  it('authenticated requests use Bearer token authorization', async () => {
    bridgeService.configure('http://api.example/', 'secret-token')
    ;(global.fetch as jest.Mock).mockResolvedValue(
      mockJsonResponse({
        state: 'idle',
        hasPty: false,
        sseClients: 0,
        pendingPermissions: 0,
        eventBufferSize: 0,
      }),
    )

    await bridgeService.fetchStatus()

    const [, init] = (global.fetch as jest.Mock).mock.calls[0] as [string, RequestInit]
    expect(init.headers).toEqual(
      expect.objectContaining({
        Authorization: 'Bearer secret-token',
      }),
    )
  })
})
