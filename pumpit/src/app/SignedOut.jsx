// Pump It: there is no sign-in here. A session only ever starts from the portal (the handoff), so
// a visitor with no session is sent to the Worker's "Open Training again from the portal" page.
// Nothing about passkeys, passwords, guests or invites is offered, or even loaded.

import { useEffect } from 'react'
import { signedOutUrl } from './features.js'

export default function SignedOut() {
  useEffect(() => {
    location.replace(signedOutUrl('expired'))
  }, [])

  return null
}
