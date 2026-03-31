import { useApprovalStore } from '../../src/stores/approvalStore'
import type { Approval } from '../../src/types/session'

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

const { bridgeService } = jest.requireMock('../../src/services/bridgeService') as {
  bridgeService: {
    respondToApproval: jest.Mock
    respondToApprovalDeny: jest.Mock
    respondToApprovalAllowAll: jest.Mock
  }
}

function makeApproval(overrides: Partial<Approval> = {}): Approval {
  return {
    permissionId: 'perm-1',
    sessionId: 'ses-1',
    toolName: 'file_write',
    actionSummary: 'Write to foo.txt',
    options: [
      { label: 'Allow' },
      { label: 'Allow All' },
      { label: 'Deny' },
    ],
    receivedAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    ...overrides,
  }
}

describe('approvalStore', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    useApprovalStore.getState().reset()
  })

  it('addApproval stores by permissionId and sets activeApprovalId', () => {
    const approval = makeApproval()
    useApprovalStore.getState().addApproval(approval)

    const state = useApprovalStore.getState()
    expect(state.approvals.get('perm-1')).toEqual(approval)
    expect(state.activeApprovalId).toBe('perm-1')
  })

  it('clearApproval removes by permissionId', () => {
    useApprovalStore.getState().addApproval(makeApproval())
    useApprovalStore.getState().clearApproval('perm-1')

    const state = useApprovalStore.getState()
    expect(state.approvals.has('perm-1')).toBe(false)
    expect(state.activeApprovalId).toBeNull()
  })

  it('clearApproval picks next available as activeApprovalId', () => {
    useApprovalStore.getState().addApproval(makeApproval({ permissionId: 'perm-1' }))
    useApprovalStore.getState().addApproval(makeApproval({ permissionId: 'perm-2' }))

    expect(useApprovalStore.getState().activeApprovalId).toBe('perm-2')

    useApprovalStore.getState().clearApproval('perm-2')

    const state = useApprovalStore.getState()
    expect(state.activeApprovalId).toBe('perm-1')
  })

  it('expireStale removes expired approvals', () => {
    const expired = makeApproval({
      permissionId: 'perm-old',
      expiresAt: Date.now() - 1000,
    })
    const valid = makeApproval({
      permissionId: 'perm-new',
      expiresAt: Date.now() + 60_000,
    })

    useApprovalStore.getState().addApproval(expired)
    useApprovalStore.getState().addApproval(valid)

    useApprovalStore.getState().expireStale()

    const state = useApprovalStore.getState()
    expect(state.approvals.has('perm-old')).toBe(false)
    expect(state.approvals.has('perm-new')).toBe(true)
  })

  it('expireStale updates activeApprovalId when active is expired', () => {
    const expired = makeApproval({
      permissionId: 'perm-active',
      expiresAt: Date.now() - 1000,
    })
    useApprovalStore.getState().addApproval(expired)
    expect(useApprovalStore.getState().activeApprovalId).toBe('perm-active')

    useApprovalStore.getState().expireStale()

    expect(useApprovalStore.getState().activeApprovalId).toBeNull()
  })

  it('supports multiple concurrent approvals', () => {
    useApprovalStore.getState().addApproval(makeApproval({ permissionId: 'p1' }))
    useApprovalStore.getState().addApproval(makeApproval({ permissionId: 'p2' }))
    useApprovalStore.getState().addApproval(makeApproval({ permissionId: 'p3' }))

    expect(useApprovalStore.getState().approvals.size).toBe(3)
  })

  it('respond with question option calls respondToApproval', async () => {
    const approval = makeApproval({
      question: 'Do you want to proceed?',
      options: [{ label: 'Yes' }, { label: 'No' }],
    })
    useApprovalStore.getState().addApproval(approval)

    await useApprovalStore.getState().respond('perm-1', 'Yes', 0)

    expect(bridgeService.respondToApproval).toHaveBeenCalledWith('perm-1', 'Yes', 0)
    expect(useApprovalStore.getState().approvals.has('perm-1')).toBe(false)
  })

  it('respond with "Allow All" option calls respondToApprovalAllowAll', async () => {
    const approval = makeApproval({
      options: [{ label: 'Allow' }, { label: 'Allow All' }, { label: 'Deny' }],
    })
    useApprovalStore.getState().addApproval(approval)

    await useApprovalStore.getState().respond('perm-1', 'Allow All', 1)

    expect(bridgeService.respondToApprovalAllowAll).toHaveBeenCalledWith('perm-1')
  })

  it('respond with last option calls respondToApprovalDeny', async () => {
    const approval = makeApproval({
      options: [{ label: 'Allow' }, { label: 'Allow All' }, { label: 'Deny' }],
    })
    useApprovalStore.getState().addApproval(approval)

    await useApprovalStore.getState().respond('perm-1', 'Deny', 2)

    expect(bridgeService.respondToApprovalDeny).toHaveBeenCalledWith('perm-1')
  })

  it('respond with normal allow option calls respondToApproval', async () => {
    const approval = makeApproval({
      options: [{ label: 'Allow' }, { label: 'Allow All' }, { label: 'Deny' }],
    })
    useApprovalStore.getState().addApproval(approval)

    await useApprovalStore.getState().respond('perm-1', 'Allow', 0)

    expect(bridgeService.respondToApproval).toHaveBeenCalledWith('perm-1', 'Allow', 0)
  })

  it('reset clears all state', () => {
    useApprovalStore.getState().addApproval(makeApproval())
    useApprovalStore.getState().reset()

    const state = useApprovalStore.getState()
    expect(state.approvals.size).toBe(0)
    expect(state.activeApprovalId).toBeNull()
  })
})
