// Pump It: the portal <-> app message listener. Installed once at start-up. It answers every
// well-formed import request from the framing portal (training-import.js has the rules), and
// says pumpit:ready once a session is known.

import { api } from '../../../upstream/frontend/src/lib/api.js'
import { useStore } from '../../../upstream/frontend/src/store/useStore.js'
import { postToParent, readyMessage } from './parent.js'
import { usePumpitSession } from './session.js'
import { parseImportMessage, runImport } from './training-import.js'

/**
 * Applies `mutator` through the store's update(), then pushes at once through pushState(), so the
 * server's 409 merge (a staff member and the Member editing at the same time) applies to an import
 * exactly as it does to any edit. True when the server accepted the copy: pushState() does not
 * say, so the answer is read from the sync state it leaves behind.
 */
export async function applyAndPush(mutator, store = useStore) {
  const before = store.getState().sync?.lastSynced
  store.getState().update(mutator, false)
  await store.getState().pushState()
  const sync = store.getState().sync

  return sync?.status === 'ok' && sync.lastSynced !== before
}

const sessionOf = () => {
  const { actor, profile } = usePumpitSession.getState()

  return { actor, profile, user: useStore.getState().user }
}

async function onMessage(event) {
  const request = parseImportMessage(event, { origin: location.origin, parent: window.parent, self: window })

  if (!request) return // not from our portal: no reply, nothing happens

  const reply = await runImport(request, {
    session: sessionOf(),
    fetchTemplates: () => api('/api/pumpit/templates'),
    apply: applyAndPush
  })

  postToParent(reply)
}

/** Starts listening. Returns the function that stops it. */
export function startPumpitBridge() {
  window.addEventListener('message', onMessage)
  let told = null

  const tellReady = () => {
    const { actor, profile, memberId } = usePumpitSession.getState()
    const { user, ready } = useStore.getState()

    if (!ready || !user || !actor || !profile) return
    const key = `${user.id}:${profile}`

    if (told === key) return
    told = key
    postToParent(readyMessage({ profile, memberId }))
  }

  const stopStore = useStore.subscribe(tellReady)
  const stopSession = usePumpitSession.subscribe(tellReady)
  tellReady()

  return () => {
    window.removeEventListener('message', onMessage)
    stopStore()
    stopSession()
  }
}
