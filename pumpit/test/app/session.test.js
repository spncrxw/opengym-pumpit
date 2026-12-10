// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { actorOf, clearPumpitSession, setPumpitSession, usePumpitSession } from '../../src/app/session.js'

beforeEach(clearPumpitSession)

describe('actorOf', () => {
  it('reads a Member and a staff actor', () => {
    expect(actorOf({ actor: { kind: 'member' } })).toEqual({ kind: 'member' })
    expect(actorOf({ actor: { kind: 'staff', id: 'S-1', name: 'Sam', extra: 1 } })).toEqual({ kind: 'staff', id: 'S-1', name: 'Sam' })
  })

  it('refuses anything else', () => {
    for (const actor of [null, 'staff', [], { kind: 'staff' }, { kind: 'staff', id: 1, name: 'x' }, { kind: 'admin' }]) {
      expect(actorOf({ actor })).toBeNull()
    }

    expect(actorOf(null)).toBeNull()
  })
})

describe('the session of /api/me', () => {
  it('a Member profile, opened by a staff member', () => {
    setPumpitSession({ user: { id: 'u', name: 'Ana' }, actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'member', memberId: 'M-1' })
    expect(usePumpitSession.getState()).toEqual({ actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'member', memberId: 'M-1' })
  })

  it('the library has no Member', () => {
    setPumpitSession({ user: { id: 'u' }, actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'library', memberId: 'LIBRARY' })
    expect(usePumpitSession.getState()).toMatchObject({ profile: 'library', memberId: null })
  })

  it('a Member in their own session; no profile field means a Member profile', () => {
    setPumpitSession({ user: { id: 'u' }, actor: { kind: 'member' }, memberId: 'M-2' })
    expect(usePumpitSession.getState()).toEqual({ actor: { kind: 'member' }, profile: 'member', memberId: 'M-2' })
  })

  it('no user, no profile', () => {
    setPumpitSession({ actor: { kind: 'member' } })
    expect(usePumpitSession.getState().profile).toBeNull()
  })

  it('clears', () => {
    setPumpitSession({ user: { id: 'u' }, actor: { kind: 'member' }, memberId: 'M-2' })
    clearPumpitSession()
    expect(usePumpitSession.getState()).toEqual({ actor: null, profile: null, memberId: null })
  })
})
