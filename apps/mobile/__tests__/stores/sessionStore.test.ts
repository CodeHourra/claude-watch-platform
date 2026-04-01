import { useSessionStore } from '../../src/stores/sessionStore'

describe('sessionStore', () => {
  beforeEach(() => {
    useSessionStore.getState().reset()
  })

  it('upsertSession creates new session with correct displayName', () => {
    useSessionStore.getState().upsertSession({
      id: 'ses-1',
      agent: 'claude',
      cwd: '/home/user/projects/my-app',
      folderName: 'my-app',
      activity: 'running',
    })

    const session = useSessionStore.getState().sessions.get('ses-1')
    expect(session).toBeDefined()
    expect(session!.displayName).toBe('Claude · my-app')
    expect(session!.agent).toBe('claude')
    expect(session!.activity).toBe('running')
    expect(session!.pendingApprovals).toEqual([])
    expect(session!.startedAt).toBeDefined()
  })

  it('upsertSession updates existing session fields', () => {
    useSessionStore.getState().upsertSession({
      id: 'ses-1',
      agent: 'claude',
      cwd: '/home/user/projects/my-app',
      folderName: 'my-app',
      activity: 'running',
    })

    const startedAt = useSessionStore.getState().sessions.get('ses-1')!.startedAt

    useSessionStore.getState().upsertSession({
      id: 'ses-1',
      agent: 'claude',
      cwd: '/other/path',
      folderName: 'my-app',
      activity: 'idle',
    })

    const session = useSessionStore.getState().sessions.get('ses-1')
    expect(session!.activity).toBe('idle')
    expect(session!.cwd).toBe('/other/path')
    expect(session!.startedAt).toBe(startedAt)
  })

  it('setActivity updates activity and sets endedAt for ended', () => {
    useSessionStore.getState().upsertSession({
      id: 'ses-act',
      agent: 'claude',
      cwd: '/act',
      folderName: 'act',
      activity: 'running',
    })

    useSessionStore.getState().setActivity('ses-act', 'ended')
    const session = useSessionStore.getState().sessions.get('ses-act')
    expect(session!.activity).toBe('ended')
    expect(session!.endedAt).toBeDefined()
    expect(typeof session!.endedAt).toBe('number')
  })

  it('removeEnded removes expired sessions, keeps active', () => {
    const now = Date.now()
    const store = useSessionStore.getState()

    store.upsertSession({
      id: 'active',
      agent: 'claude',
      cwd: '/a',
      folderName: 'a',
      activity: 'running',
    })
    store.upsertSession({
      id: 'ended-old',
      agent: 'codex',
      cwd: '/b',
      folderName: 'b',
      activity: 'ended',
    })

    useSessionStore.setState((state) => {
      const ended = state.sessions.get('ended-old')
      if (ended) {
        const updated = new Map(state.sessions)
        updated.set('ended-old', { ...ended, endedAt: now - 60_000 })
        return { sessions: updated }
      }
      return state
    })

    useSessionStore.getState().removeEnded(30_000)

    const sessions = useSessionStore.getState().sessions
    expect(sessions.has('active')).toBe(true)
    expect(sessions.has('ended-old')).toBe(false)
  })

  it('displayName disambiguates same folder+agent with parent dir', () => {
    const store = useSessionStore.getState()
    store.upsertSession({
      id: 'ses-1',
      agent: 'claude',
      cwd: '/home/user/work/my-app',
      folderName: 'my-app',
      activity: 'running',
    })
    store.upsertSession({
      id: 'ses-2',
      agent: 'claude',
      cwd: '/home/user/personal/my-app',
      folderName: 'my-app',
      activity: 'running',
    })

    const sessions = useSessionStore.getState().sessions
    const name1 = sessions.get('ses-1')!.displayName
    const name2 = sessions.get('ses-2')!.displayName

    expect(name1).not.toBe(name2)
    expect(name1).toContain('work')
    expect(name2).toContain('personal')
  })

  it('setActive sets activeSessionId', () => {
    useSessionStore.getState().upsertSession({
      id: 'ses-a',
      agent: 'claude',
      cwd: '/a',
      folderName: 'a',
      activity: 'running',
    })

    useSessionStore.getState().setActive('ses-a')
    expect(useSessionStore.getState().activeSessionId).toBe('ses-a')
  })

  it('reset clears all state', () => {
    useSessionStore.getState().upsertSession({
      id: 'ses-r',
      agent: 'claude',
      cwd: '/r',
      folderName: 'r',
      activity: 'running',
    })
    useSessionStore.getState().setActive('ses-r')

    useSessionStore.getState().reset()

    expect(useSessionStore.getState().sessions.size).toBe(0)
    expect(useSessionStore.getState().activeSessionId).toBeNull()
  })
})
