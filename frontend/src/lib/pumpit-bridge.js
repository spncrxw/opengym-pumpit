// Pump It: the portal <-> app message listener. Installed once at start-up; answers every
// well-formed import request from the framing portal (see lib/training-import.js for the
// rules) and says pumpit:ready once a session is known.

import { api } from './api.js'
import { useStore } from '../store/useStore.js'
import { parseImportMessage, runImport } from './training-import.js'
import { postToParent, readyMessage } from './pumpit-parent.js'

async function applyAndPush(mutator) {
  const st = useStore.getState()
  st.update(mutator, false) // pushed right below instead of after the usual debounce
  await useStore.getState().pushState()
  return localStorage.getItem('gym_dirty') !== '1'
}

async function onMessage(event) {
  const req = parseImportMessage(event, {
    origin: location.origin,
    parent: window.parent,
    self: window
  })
  if (!req) return // not from our portal: no reply, nothing happens
  const reply = await runImport(req, {
    session: (({ actor, user, profile }) => ({ actor, user, profile }))(useStore.getState()),
    fetchTemplates: () => api('/api/pumpit/templates'),
    apply: applyAndPush
  })
  postToParent(reply)
}

export function startPumpitBridge() {
  window.addEventListener('message', onMessage)
  let sentFor = null
  const maybeReady = st => {
    if (!st.ready || !st.user || !st.actor || !st.profile) return
    const key = st.user.id + ':' + st.profile
    if (sentFor === key) return
    sentFor = key
    postToParent(readyMessage(st))
  }
  const unsub = useStore.subscribe(maybeReady)
  maybeReady(useStore.getState())
  return () => {
    window.removeEventListener('message', onMessage)
    unsub()
  }
}
