// Pump It: messages to the portal page that frames this app. The portal is always the same
// origin (it proxies /opengym/ on its own host), so that is the only targetOrigin ever used.
// No store import here, so the store itself can call it without a cycle.

export function postToParent(msg, win = window) {
  try {
    if (!win.parent || win.parent === win) return false
    win.parent.postMessage(msg, win.location.origin)
    return true
  } catch {
    return false
  }
}

// After each successful push in a library session: the portal refreshes its template list.
export const notifyLibraryChanged = (profile, win) =>
  profile === 'library' ? postToParent({ type: 'pumpit:library-changed' }, win) : false

export const readyMessage = ({ profile, memberId }) => ({
  type: 'pumpit:ready',
  profile: profile === 'library' ? 'library' : 'member',
  ...(profile !== 'library' && memberId ? { memberId } : {})
})
