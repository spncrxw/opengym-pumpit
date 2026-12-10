// @vitest-environment happy-dom
/* The portal bridge on the real 1.4.6 store. An import goes through update() and pushState(), so
   the server's 409 merge protects a Member's concurrent edit (R210, apps/training/UPSTREAM.md). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEF, useStore } from '../../../upstream/frontend/src/store/useStore.js'
import { applyAndPush, startPumpitBridge } from '../../src/app/bridge.js'
import { clearPumpitSession, setPumpitSession } from '../../src/app/session.js'

const clone = value => JSON.parse(JSON.stringify(value))

const USER = { id: 'user-1', name: 'Ana' }

const fresh = { offline: false, pending: false, auth: false, lastError: null, lastSynced: 0, server: null }

// The server, as far as the app can tell: the real api.js talks to this fetch. `answers` queues what
// the next PUTs of the profile get; a function answer is run (to throw a network error).
const server = { calls: [], answers: [], templates: null }

const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function fakeFetch(url, init = {}) {
  const path = new URL(url, 'http://localhost/').pathname
  const method = (init.method || 'GET').toUpperCase()
  server.calls.push({ path, method, body: init.body ? JSON.parse(init.body) : null })

  if (path === '/api/pumpit/templates') return answer(200, server.templates)

  if (method === 'PUT' && path === '/api/data') {
    const next = server.answers.shift() ?? { status: 200, body: { rev: 9 } }

    if (next.fail) throw new TypeError('Failed to fetch')

    return answer(next.status, next.body)
  }

  return answer(200, {})
}

const puts = () => server.calls.filter(call => call.method === 'PUT').map(call => call.body)

const LIBRARY = {
  routines: [{ id: 'L1', name: 'Push', emoji: 'p', exercises: 1, routine: { id: 'L1', name: 'Push', emoji: 'p', ex: [{ id: '0025', sets: 3 }] } }],
  customEx: [],
  plans: [{ id: 'P1', name: 'Week', note: '', week: { 1: 'L1' } }]
}

const memberState = (over = {}) => ({ ...clone(DEF), _ts: 100, routines: [{ id: 'mine', name: 'Mine', _ts: 100, ex: [] }], ...over })

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('gym_owner', USER.id)
  server.calls = []
  server.answers = []
  server.templates = LIBRARY
  vi.stubGlobal('fetch', fakeFetch)
  useStore.setState({ S: memberState(), user: USER, ready: true, sync: { ...fresh } })
  setPumpitSession({ user: USER, actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'member', memberId: 'M-1' })
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  clearPumpitSession()
  useStore.setState({ S: clone(DEF), user: null, ready: false, sync: { ...fresh } })
})

describe('applyAndPush', () => {
  it('updates the store, pushes at once, and says true when the server took it', async () => {
    server.answers.push({ status: 200, body: { rev: 5 } })
    const pushed = await applyAndPush(s => s.routines.push({ id: 'new', name: 'New', ex: [] }))
    expect(pushed).toBe(true)
    expect(useStore.getState().S.routines.map(r => r.id)).toEqual(['mine', 'new'])
    expect(puts()).toHaveLength(1)
    expect(puts()[0].state.routines.map(r => r.id)).toEqual(['mine', 'new'])
  })

  it('says false when the server could not be reached', async () => {
    server.answers.push({ fail: true })
    expect(await applyAndPush(s => s.routines.push({ id: 'new', name: 'New', ex: [] }))).toBe(false)
  })

  it('meets a 409 with the store\'s own merge: the other edit and the import both reach the server', async () => {
    const theirs = memberState({ _ts: 200, routines: [{ id: 'mine', name: 'Mine', _ts: 100, ex: [] }, { id: 'theirs', name: 'Theirs', _ts: 200, ex: [] }] })
    server.answers.push({ status: 409, body: { error: 'conflict', state: theirs, rev: 7 } }, { status: 200, body: { rev: 8 } })
    const pushed = await applyAndPush(s => s.routines.push({ id: 'imported', name: 'Imported', ex: [] }))
    expect(pushed).toBe(true)
    expect(puts()).toHaveLength(2)
    expect(puts()[1].baseRev).toBe(7)
    expect(puts()[1].state.routines.map(r => r.id).sort()).toEqual(['imported', 'mine', 'theirs'])
  })
})

describe('the portal messages', () => {
  const portal = () => window.parent
  let stop
  let posted
  beforeEach(() => {
    posted = []
    vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage: (message, origin) => posted.push({ message, origin }) })
  })
  afterEach(() => {
    stop?.()
    vi.restoreAllMocks()
    vi.stubGlobal('fetch', fakeFetch)
  })

  const send = data => window.dispatchEvent(new MessageEvent('message', { data, origin: location.origin, source: portal() }))
  const settle = () => new Promise(resolve => setTimeout(resolve, 20))

  it('answers an import from the portal and pushes it', async () => {
    stop = startPumpitBridge()
    posted.length = 0
    send({ type: 'pumpit:import', requestId: 'r1', kind: 'routine', id: 'L1' })
    await settle()
    expect(posted.at(-1)).toEqual({ message: { type: 'pumpit:imported', requestId: 'r1', ok: true, name: 'Push' }, origin: location.origin })
    expect(useStore.getState().S.routines.map(r => r.name)).toEqual(['Mine', 'Push'])
    expect(puts()).toHaveLength(1)
  })

  it('says nothing to a message from another origin or another window', async () => {
    stop = startPumpitBridge()
    posted.length = 0
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'pumpit:import', requestId: 'r2', kind: 'routine', id: 'L1' }, origin: 'https://evil.example', source: portal() }))
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'pumpit:import', requestId: 'r3', kind: 'routine', id: 'L1' }, origin: location.origin, source: window }))
    await settle()
    expect(posted).toEqual([])
    expect(useStore.getState().S.routines).toHaveLength(1)
  })

  it('refuses a Member\'s own session', async () => {
    setPumpitSession({ user: USER, actor: { kind: 'member' }, profile: 'member', memberId: 'M-1' })
    stop = startPumpitBridge()
    posted.length = 0
    send({ type: 'pumpit:import', requestId: 'r4', kind: 'plan', id: 'P1' })
    await settle()
    expect(posted.at(-1).message).toEqual({ type: 'pumpit:imported', requestId: 'r4', ok: false, error: 'not-allowed' })
    expect(useStore.getState().S.routines).toHaveLength(1)
  })

  it('says ready once, when the session is known, and again for another profile', async () => {
    useStore.setState({ ready: false })
    clearPumpitSession()
    stop = startPumpitBridge()
    expect(posted).toEqual([])
    setPumpitSession({ user: USER, actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'member', memberId: 'M-1' })
    useStore.setState({ ready: true })
    useStore.setState({ ready: true, S: memberState({ _ts: 300 }) })
    expect(posted).toEqual([{ message: { type: 'pumpit:ready', profile: 'member', memberId: 'M-1' }, origin: location.origin }])
    // Signed out, then in as the library, the way boot does it: the session first, then the user.
    useStore.setState({ user: null })
    clearPumpitSession()
    setPumpitSession({ user: { id: 'library' }, actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'library', memberId: 'LIBRARY' })
    useStore.setState({ user: { id: 'library', name: 'Template library' } })
    expect(posted.at(-1).message).toEqual({ type: 'pumpit:ready', profile: 'library' })
    expect(posted).toHaveLength(2)
  })

  it('tells the portal after a library push, and only then', async () => {
    await useStore.getState().pushState()
    expect(posted).toEqual([])
    setPumpitSession({ user: USER, actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'library' })
    await useStore.getState().pushState()
    expect(posted).toEqual([{ message: { type: 'pumpit:library-changed' }, origin: location.origin }])
  })
})
