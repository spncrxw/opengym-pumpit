import { useEffect } from 'react'
import { useStore } from '../store/useStore.js'

// Pump It: shown for the whole of a staff session, on every screen, and not dismissible. The
// member's name is the profile's own name (the handoff refreshes it from Pump It each time).
export default function StaffBanner() {
  const actor = useStore(s => s.actor)
  const user = useStore(s => s.user)
  const on = actor?.kind === 'staff' && !!user
  useEffect(() => {
    document.documentElement.classList.toggle('has-staff-banner', on)
    return () => document.documentElement.classList.remove('has-staff-banner')
  }, [on])
  if (!on) return null
  return (
    <div className="staff-banner" role="status">
      Staff: {actor.name} is editing {user.name}&rsquo;s Training
    </div>
  )
}
