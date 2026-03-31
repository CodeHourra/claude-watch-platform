import { useApprovalStore } from '../../src/stores/approvalStore'
import { useSessionStore } from '../../src/stores/sessionStore'
import { routeEvent } from '../../src/services/eventRouter'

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

describe('eventRouter', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    useSessionStore.getState().reset()
    useApprovalStore.getState().reset()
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

  it('routeEvent ToolOutputEvent(Bash, sessionId=s1) calls appendLine on session s1', () => {
    useSessionStore.getState().upsertSession({
      id: 's1',
      agent: 'claude',
      cwd: '/x',
      folderName: 'x',
      activity: 'running',
    })
    const appendLine = jest.spyOn(useSessionStore.getState(), 'appendLine')

    routeEvent({
      type: 'tool-output',
      sessionId: 's1',
      tool_name: 'Bash',
      tool_input: { command: 'ls -la' },
      tool_output: 'out1\nout2',
    })

    expect(appendLine).toHaveBeenCalled()
    const calls = appendLine.mock.calls.filter((c) => c[0] === 's1')
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.some((c) => c[1].type === 'command' && c[1].text.includes('ls -la'))).toBe(true)
    expect(calls.some((c) => c[1].type === 'output')).toBe(true)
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

  it('routeEvent without sessionId routes lines to _global', () => {
    const appendLine = jest.spyOn(useSessionStore.getState(), 'appendLine')

    routeEvent({
      type: 'tool-output',
      tool_name: 'Bash',
      tool_input: { command: 'pwd' },
    })

    expect(appendLine).toHaveBeenCalled()
    expect(appendLine.mock.calls.every((c) => c[0] === '_global')).toBe(true)
  })
})
