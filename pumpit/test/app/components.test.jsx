// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import StaffBanner, { bannerText } from '../../src/app/StaffBanner.jsx'
import SignedOut from '../../src/app/SignedOut.jsx'
import AboutPumpit from '../../src/app/AboutPumpit.jsx'
import { clearPumpitSession, setPumpitSession } from '../../src/app/session.js'
import { useStore } from '../../../upstream/frontend/src/store/useStore.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const mounted = []

function mount(element) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  act(() => root.render(element))

  return host
}

beforeEach(() => {
  useStore.setState({ user: { id: 'u', name: 'Ana' } })
  setPumpitSession({ user: { id: 'u' }, actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'member', memberId: 'M-1' })
})

afterEach(() => {
  act(() => {
    mounted.splice(0).forEach(({ root, host }) => {
      root.unmount()
      host.remove()
    })
  })
  clearPumpitSession()
  useStore.setState({ user: null })
})

describe('the staff banner', () => {
  it('names the staff member and the Member', () => {
    expect(bannerText({ actor: { kind: 'staff', name: 'Sam' }, profile: 'member', user: { name: 'Ana' } })).toBe('Staff: Sam is editing Ana’s Training')
    const host = mount(<StaffBanner />)
    expect(host.querySelector('.staff-banner').textContent).toBe('Staff: Sam is editing Ana’s Training')
    expect(document.documentElement.classList.contains('has-staff-banner')).toBe(true)
  })

  it('names the Template library in a library session', () => {
    act(() => setPumpitSession({ user: { id: 'u' }, actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'library' }))
    const host = mount(<StaffBanner />)
    expect(host.querySelector('.staff-banner').textContent).toBe('Staff: Sam is editing the Template library')
  })

  it('is not there in a Member\'s own session, or with nobody signed in', () => {
    act(() => setPumpitSession({ user: { id: 'u' }, actor: { kind: 'member' }, profile: 'member', memberId: 'M-1' }))
    const host = mount(<StaffBanner />)
    expect(host.querySelector('.staff-banner')).toBeNull()
    expect(document.documentElement.classList.contains('has-staff-banner')).toBe(false)
    expect(bannerText({ actor: { kind: 'staff', name: 'Sam' }, profile: 'member', user: null })).toBeNull()
  })

  it('goes with the session', () => {
    const host = mount(<StaffBanner />)
    act(() => useStore.setState({ user: null }))
    expect(host.querySelector('.staff-banner')).toBeNull()
    expect(document.documentElement.classList.contains('has-staff-banner')).toBe(false)
  })
})

describe('the sign-in that is not one', () => {
  it('sends a visitor with no session to the signed-out page, next to the app', () => {
    const replace = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, replace, href: 'https://members.pumpit.ca/opengym/' })
    const host = mount(<SignedOut />)
    expect(host.textContent).toBe('')
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace.mock.calls[0][0]).toMatch(/\/pumpit\/signed-out\?reason=expired$/)
    vi.restoreAllMocks()
  })
})

describe('About', () => {
  it('links the source of this version, and says it is modified', () => {
    const host = mount(<AboutPumpit version="1.4.6" />)
    const link = host.querySelector('a')
    expect(link.getAttribute('href')).toBe('https://github.com/spncrxw/opengym-pumpit')
    expect(link.textContent).toBe('Source code')
    expect(host.textContent).toContain('Pump It Training · based on openGym v1.4.6 · modified from openGym')
  })
})
