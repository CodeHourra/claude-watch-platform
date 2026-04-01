import { emitPtyRaw } from '../../src/components/XTermWebView'
import { useApprovalStore } from '../../src/stores/approvalStore'
import { useConnectionStore } from '../../src/stores/connectionStore'
import { useHookTimelineStore } from '../../src/stores/hookTimelineStore'
import { useSessionStore } from '../../src/stores/sessionStore'
import { routeEvent } from '../../src/services/eventRouter'

jest.mock('../../src/components/XTermWebView', () => ({
  emitPtyRaw: jest.fn(),
}))

jest.mock('expo-notifications', () => ({
  scheduleNotificationAsync: jest.fn(),
}))

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}))

jest.mock('../../src/services/bridgeService', () => ({
  bridgeService: {
    respondToApproval: jest.fn().mockResolvedValue(undefined),
    respondToApprovalDeny: jest.fn().mockResolvedValue(undefined),
    respondToApprovalAllowAll: jest.fn().mockResolvedValue(undefined),
  },
}))

const mockedEmitPtyRaw = emitPtyRaw as jest.MockedFunction<typeof emitPtyRaw>

describe('eventRouter', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    useSessionStore.getState().reset()
    useApprovalStore.getState().reset()
    useHookTimelineStore.getState().reset()
    useConnectionStore.setState({ ingestPreference: 'pty' })
  })

  it('routeEvent SessionEvent(state=running) calls sessionStore.upsertSession', () => {
    const upsert = jest.spyOn(useSessionStore.getState(), 'upsertSession')

    routeEvent({
      type: 'session',
      sessionId: 'ses-run',
      state: 'running',
      agent: 'claude',
      cwd: '/proj/foo',
      folderName: 'foo',
    })

    expect(upsert).toHaveBeenCalledWith({
      id: 'ses-run',
      agent: 'claude',
      cwd: '/proj/foo',
      folderName: 'foo',
      activity: 'running',
    })
  })

  it('routeEvent PtyRawEvent calls emitPtyRaw with sessionId and base64 payload', () => {
    routeEvent({
      type: 'pty-raw',
      sessionId: 's-pty',
      b: 'aGVsbG8=',
      off: 0,
    })

    expect(mockedEmitPtyRaw).toHaveBeenCalledWith('s-pty', 'aGVsbG8=')
  })

  it('routeEvent PtyRawEvent without sessionId targets _global', () => {
    routeEvent({
      type: 'pty-raw',
      b: 'eA==',
      off: 0,
    })

    expect(mockedEmitPtyRaw).toHaveBeenCalledWith('_global', 'eA==')
  })

  it('routeEvent PermissionRequestEvent calls approvalStore.addApproval with permissionId', () => {
    useSessionStore.getState().upsertSession({
      id: 's-perm',
      agent: 'claude',
      cwd: '/p',
      folderName: 'p',
      activity: 'running',
    })
    const addApproval = jest.spyOn(useApprovalStore.getState(), 'addApproval')

    routeEvent({
      type: 'permission-request',
      sessionId: 's-perm',
      permissionId: 'p1',
      tool_name: 'Bash',
      tool_input: {
        description: 'Run dangerous command',
        options: [{ label: 'Allow' }, { label: 'Deny' }],
      },
    })

    expect(addApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        permissionId: 'p1',
        sessionId: 's-perm',
      }),
    )
    const approval = addApproval.mock.calls[0][0]
    expect(approval.expiresAt - approval.receivedAt).toBe(9 * 60 * 1000)
  })

  it('ingestPreference hooks skips pty-raw', () => {
    useConnectionStore.setState({ ingestPreference: 'hooks' })
    routeEvent({
      type: 'pty-raw',
      sessionId: 's-pty',
      b: 'aGVsbG8=',
      off: 0,
    })
    expect(mockedEmitPtyRaw).not.toHaveBeenCalled()
  })

  it('ingestPreference hooks records tool-output in hook timeline', () => {
    useConnectionStore.setState({ ingestPreference: 'hooks' })
    routeEvent({
      type: 'tool-output',
      sessionId: 's1',
      tool_use_id: 'tu-1',
      tool_name: 'Read',
      hookPhase: 'PreToolUse',
      tool_input: { file_path: '/x' },
    } as never)
    const rows = useHookTimelineStore.getState().rowsBySession.s1
    expect(rows?.length).toBe(1)
    expect(rows?.[0].kind).toBe('tool')
  })
})
