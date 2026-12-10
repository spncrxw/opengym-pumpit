// @vitest-environment happy-dom
/* The real boot() of the 1.4.6 store with the Pump It patches: it records who drives the session
   (/api/me's actor, profile and memberId) before the user is set, and a legacy address does nothing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEF, useStore } from '../../../upstream/frontend/src/store/useStore.js'
import { setPumpit } from '../../src/app/features.js'
import { clearPumpitSession, usePumpitSession } from '../../src/app/session.js'

const clone = value => JSON.parse(JSON.stringify(value))

const answer = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const server = { calls: [], me: null }

async function fakeFetch(url) {
  const path = new URL(url, 'http://localhost/').pathname
  server.calls.push(path)

  if (path === '/api/config') return answer(200, { invite_only: false, allow_guest: false, signed_in: server.me !== null, pumpit: { media: true } })

  if (path === '/api/me') return server.me === null ? answer(401, { error: 'not signed in' }) : answer(200, server.me)

  if (path === '/api/data') return answer(200, { state: null, rev: 0 })

  return answer(404, {})
}

const STAFF_ME = { user: { id: 'u1', name: 'Ana' }, actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'member', memberId: 'M-1' }

beforeEach(() => {
  localStorage.clear()
  server.calls = []
  server.me = STAFF_ME
  vi.stubGlobal('fetch', fakeFetch)
  useStore.setState({ S: clone(DEF), user: null, ready: false, config: null, linkCode: null })
  setPumpit(true)
})

afterEach(() => {
  vi.unstubAllGlobals()
  setPumpit(false)
  clearPumpitSession()
  history.replaceState({}, '', '/')
  localStorage.clear()
})

describe('boot in Pump It Training', () => {
  it('reads the actor, profile and Member of the session from /api/me, before the user is set', async () => {
    const order = []
    const stopSession = usePumpitSession.subscribe(state => order.push(['session', state.actor?.kind]))
    const stopStore = useStore.subscribe((state, before) => { if (state.user !== before.user) order.push(['user', usePumpitSession.getState().actor?.kind]) })
    await useStore.getState().boot()
    stopSession()
    stopStore()
    expect(usePumpitSession.getState()).toEqual({ actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'member', memberId: 'M-1' })
    expect(useStore.getState()).toMatchObject({ user: { id: 'u1', name: 'Ana' }, ready: true })
    expect(order.find(([what]) => what === 'user')).toEqual(['user', 'staff'])
  })

  it('has no session and nobody signed in when the server says so (the app then shows the signed-out page)', async () => {
    server.me = null
    await useStore.getState().boot()
    expect(useStore.getState()).toMatchObject({ user: null, ready: true })
    expect(usePumpitSession.getState()).toEqual({ actor: null, profile: null, memberId: null })
    expect(server.calls).not.toContain('/api/me')
  })

  it('ignores a device-link address: no redeem sheet is asked for', async () => {
    history.replaceState({}, '', '/?link=abc123')
    await useStore.getState().boot()
    expect(useStore.getState().linkCode).toBeFalsy()
    expect(location.search).toBe('')
  })

  it('upstream, with the switch off, still takes the device-link code', async () => {
    setPumpit(false)
    history.replaceState({}, '', '/?link=abc123')
    await useStore.getState().boot()
    expect(useStore.getState().linkCode).toBe('abc123')
  })
})
