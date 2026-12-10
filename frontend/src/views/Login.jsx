import { useEffect } from 'react'

// Pump It: there is no sign-in here. A session only ever starts from the portal (the handoff), so
// a visitor with no session is sent to the server's "Open Training again from the portal" page.
// Nothing about passkeys, passwords, guests or invites is offered or even loaded.
export default function Login() {
  useEffect(() => {
    location.replace(new URL('pumpit/signed-out?reason=expired', document.baseURI).href)
  }, [])
  return null
}
