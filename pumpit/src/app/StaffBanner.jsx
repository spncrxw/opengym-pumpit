// Pump It: shown for the whole of a staff session, on every screen, and not dismissible. The
// Member's name is the profile's own name (the handoff refreshes it from Pump It each time).

import { useEffect } from 'react'
import { useStore } from '../../../upstream/frontend/src/store/useStore.js'
import { usePumpitSession } from './session.js'
import './pumpit.css'

/** The banner's words, or null outside a staff session. */
export function bannerText({ actor, profile, user }) {
  if (actor?.kind !== 'staff' || !user) return null

  return profile === 'library'
    ? `Staff: ${actor.name} is editing the Template library`
    : `Staff: ${actor.name} is editing ${user.name}’s Training`
}

export default function StaffBanner() {
  const actor = usePumpitSession(s => s.actor)
  const profile = usePumpitSession(s => s.profile)
  const user = useStore(s => s.user)
  const text = bannerText({ actor, profile, user })
  useEffect(() => {
    document.documentElement.classList.toggle('has-staff-banner', text !== null)

    return () => document.documentElement.classList.remove('has-staff-banner')
  }, [text])

  return text === null ? null : (
    <div className="staff-banner" role="status">
      {text}
    </div>
  )
}
