import { useSessionStore } from '../../src/stores/sessionStore'
import type { TerminalLine } from '../../src/types/session'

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
    expect(session!.lines).toEqual([])
  })

  it('upsertSession updates existing session without resetting lines', () => {
    const store = useSessionStore.getState()
    store.upsertSession({
      id: 'ses-1',
      agent: 'claude',
      cwd: '/home/user/projects/my-app',
      folderName: 'my-app',
      activity: 'running',
    })

    const line: TerminalLine = {
      id: 'l-1',
      text: 'hello',
      type: 'output',
      timestamp: Date.now(),
    }
    useSessionStore.getState().appendLine('ses-1', line)

    useSessionStore.getState().upsertSession({
      id: 'ses-1',
      agent: 'claude',
      cwd: '/home/user/projects/my-app',
      folderName: 'my-app',
      activity: 'idle',
    })

    const session = useSessionStore.getState().sessions.get('ses-1')
    expect(session!.activity).toBe('idle')
    expect(session!.lines).toHaveLength(1)
    expect(session!.lines[0].text).toBe('hello')
  })

  it('appendLine adds to correct session (isolation test)', () => {
    const store = useSessionStore.getState()
    store.upsertSession({
      id: 'ses-A',
      agent: 'claude',
      cwd: '/a',
      folderName: 'a',
      activity: 'running',
    })
    store.upsertSession({
      id: 'ses-B',
      agent: 'codex',
      cwd: '/b',
      folderName: 'b',
      activity: 'running',
    })

    const lineA: TerminalLine = { id: 'la', text: 'line-a', type: 'output', timestamp: 1 }
    const lineB: TerminalLine = { id: 'lb', text: 'line-b', type: 'output', timestamp: 2 }

    useSessionStore.getState().appendLine('ses-A', lineA)
    useSessionStore.getState().appendLine('ses-B', lineB)

    const sessions = useSessionStore.getState().sessions
    expect(sessions.get('ses-A')!.lines).toHaveLength(1)
    expect(sessions.get('ses-A')!.lines[0].text).toBe('line-a')
    expect(sessions.get('ses-B')!.lines).toHaveLength(1)
    expect(sessions.get('ses-B')!.lines[0].text).toBe('line-b')
  })

  it('appendLine with unknown sessionId auto-creates session', () => {
    const line: TerminalLine = {
      id: 'l-g',
      text: 'global msg',
      type: 'system',
      timestamp: Date.now(),
    }

    useSessionStore.getState().appendLine('_global', line)

    const session = useSessionStore.getState().sessions.get('_global')
    expect(session).toBeDefined()
    expect(session!.lines).toHaveLength(1)
    expect(session!.lines[0].text).toBe('global msg')
    expect(session!.displayName).toContain('_global')
  })

  it('appendLine caps at 500 lines', () => {
    useSessionStore.getState().upsertSession({
      id: 'ses-cap',
      agent: 'claude',
      cwd: '/cap',
      folderName: 'cap',
      activity: 'running',
    })

    for (let i = 0; i < 510; i++) {
      useSessionStore.getState().appendLine('ses-cap', {
        id: `l-${i}`,
        text: `line ${i}`,
        type: 'output',
        timestamp: i,
      })
    }

    const session = useSessionStore.getState().sessions.get('ses-cap')
    expect(session!.lines).toHaveLength(500)
    expect(session!.lines[0].text).toBe('line 10')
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

  it('clearLines clears lines for a session', () => {
    useSessionStore.getState().upsertSession({
      id: 'ses-cl',
      agent: 'claude',
      cwd: '/c',
      folderName: 'c',
      activity: 'running',
    })
    useSessionStore.getState().appendLine('ses-cl', {
      id: 'l-x',
      text: 'data',
      type: 'output',
      timestamp: 1,
    })

    useSessionStore.getState().clearLines('ses-cl')
    expect(useSessionStore.getState().sessions.get('ses-cl')!.lines).toHaveLength(0)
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
