// Pump It: who is driving this session, from GET /api/me. The sign-in, the staff banner, the
// import bridge and the ready message all read it. A separate store: upstream's own is left alone.

import { create } from 'zustand'
import { isRecord, isText } from './json.js'

const EMPTY = { actor: null, profile: null, memberId: null }

export const usePumpitSession = create(() => EMPTY)

/** The actor of an /api/me answer: { kind: 'member' } or { kind: 'staff', id, name }, else null. */
export function actorOf(me) {
  const actor = me?.actor

  if (!isRecord(actor)) return null

  if (actor.kind === 'staff' && isText(actor.id) && isText(actor.name)) {
    return { kind: 'staff', id: actor.id, name: actor.name }
  }

  return actor.kind === 'member' ? { kind: 'member' } : null
}

/** Called by the patched boot with the /api/me answer, before the user is set. */
export function setPumpitSession(me) {
  const profile = me?.user ? (me.profile === 'library' ? 'library' : 'member') : null
  usePumpitSession.setState({
    actor: actorOf(me),
    profile,
    memberId: profile === 'member' && isText(me?.memberId) ? me.memberId : null
  })
}

export const clearPumpitSession = () => usePumpitSession.setState(EMPTY)
