// Pump It: messages to the portal page that frames this app. The portal is always the same
// origin (it proxies /opengym/ on its own host), so that is the only targetOrigin ever used.

import { usePumpitSession } from './session.js'

/** Posts to the framing page. False when there is none (a tab of its own) or the post failed. */
export function postToParent(message, win = window) {
  try {
    if (!win.parent || win.parent === win) return false
    win.parent.postMessage(message, win.location.origin)

    return true
  } catch {
    return false
  }
}

/** After a successful push in a library session, the portal refreshes its template list. */
export const notifyLibraryChanged = (profile, win) =>
  profile === 'library' ? postToParent({ type: 'pumpit:library-changed' }, win) : false

/** What the portal is told once a session is known. A Member's message names the Member. */
export function readyMessage({ profile, memberId }) {
  const message = { type: 'pumpit:ready', profile: profile === 'library' ? 'library' : 'member' }

  if (profile !== 'library' && memberId) message.memberId = memberId

  return message
}

/** The patched store calls this after each push the server accepted. */
export const notifyPushed = () => notifyLibraryChanged(usePumpitSession.getState().profile)
