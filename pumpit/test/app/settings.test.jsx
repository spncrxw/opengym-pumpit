// @vitest-environment happy-dom
/* Settings → Account and About with the Pump It switch on: no passkeys, passwords, device codes,
   pairing, sign-out-everywhere or account deletion; a way out, the staff changes, and the source. */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Settings from '../../../upstream/frontend/src/views/Settings.jsx'
import { OFF_MODULES, setPumpit } from '../../src/app/features.js'
import { presetCopy } from '../../../upstream/frontend/src/lib/modules-copy.js'
import { setUnavailableModules } from '../../../upstream/frontend/src/lib/modules.js'
import { clearPumpitSession, setPumpitSession } from '../../src/app/session.js'
import { DEF, useStore } from '../../../upstream/frontend/src/store/useStore.js'
import { useUI } from '../../../upstream/frontend/src/store/useUI.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

// The app's own store and the real api.js, with only the network answered by hand.
const clone = value => JSON.parse(JSON.stringify(value))

const fresh = { status: 'ok', offline: false, pending: false, auth: false, lastError: null, lastSynced: Date.now(), server: 'https://members.pumpit.ca' }

const server = { calls: [], changes: [] }

const answer = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

// Only the staff-changes list is answered with changes; anything else the page asks for gets {}.
async function fakeFetch(url, init = {}) {
  const path = new URL(url, 'http://localhost/').pathname
  server.calls.push(`${(init.method || 'GET').toUpperCase()} ${path}`)

  return answer(path === '/api/pumpit/staff-changes' ? { changes: server.changes } : {})
}

globalThis.__APP_VERSION__ ??= '1.4.6'

const mounted = []

function mount(element) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  act(() => root.render(<MemoryRouter>{element}</MemoryRouter>))

  return host
}

// A plain tick, as upstream's Settings tests have it: the promise handlers run, nothing re-renders in a loop.
const settle = () => new Promise(resolve => setTimeout(resolve, 0))


const titles = host => [...host.querySelectorAll('.lrow-t')].map(el => el.textContent)

const sectionTitles = host => [...host.querySelectorAll('.sect-t')].map(el => el.textContent)

const USER = { id: 'u1', name: 'Ana' }

beforeEach(() => {
  localStorage.clear()
  server.calls = []
  server.changes = [{ ts: Date.UTC(2026, 11, 9, 15, 0), staff: 'Sam Lee', area: 'Routines' }]
  vi.stubGlobal('fetch', fakeFetch)
  useStore.setState({ S: clone(DEF), user: USER, ready: true, config: {}, sync: { ...fresh } })
  useUI.setState({ sheets: [] })
  setPumpit(true)
  setPumpitSession({ user: USER, actor: { kind: 'member' }, profile: 'member', memberId: 'M-1' })
})

afterEach(() => {
  act(() => {
    mounted.splice(0).forEach(({ root, host }) => {
      root.unmount()
      host.remove()
    })
  })
  vi.unstubAllGlobals()
  setPumpit(false)
  clearPumpitSession()
  useStore.setState({ user: null, ready: false })
})

describe('Settings → Account in Pump It Training', () => {
  it('offers the way out and nothing to sign in with', async () => {
    const page = mount(<Settings page="account" />)
    await settle()
    const rows = titles(page)
    expect(rows).toContain('Ana')
    expect(rows).toContain('Sign out')

    for (const gone of ['Sign out everywhere', 'Pair the mobile app', 'Use a code from your other device', 'Passkeys', 'Password', 'Admin dashboard', 'Trainer & gym', 'Delete account']) {
      expect(rows.some(row => row.startsWith(gone)), gone).toBe(false)
    }

    expect(page.textContent).toContain('Signed in from your Pump It portal')
  })

  it('asks before signing out', async () => {
    const page = mount(<Settings page="account" />)
    await settle()
    const row = [...page.querySelectorAll('.lrow')].find(el => el.querySelector('.lrow-t')?.textContent === 'Sign out')
    act(() => row.click())
    expect(useUI.getState().sheets).toHaveLength(1)
  })

  it('lists what Pump It staff changed, for a Member profile', async () => {
    const page = mount(<Settings page="account" />)
    await settle()
    expect(server.calls).toContain('GET /api/pumpit/staff-changes')
    expect(sectionTitles(page)).toContain('Changes by Pump It staff')
    expect(page.textContent).toContain('Routines')
    expect(page.textContent).toContain('Sam Lee')
  })

  it('says when there is nothing to list', async () => {
    server.changes = []
    const page = mount(<Settings page="account" />)
    await settle()
    expect(page.textContent).toContain('Pump It staff have not changed anything here.')
  })

  it('does not ask for the staff changes in the library', async () => {
    setPumpitSession({ user: USER, actor: { kind: 'staff', id: 'S-1', name: 'Sam' }, profile: 'library' })
    const page = mount(<Settings page="account" />)
    await settle()
    expect(server.calls).not.toContain('GET /api/pumpit/staff-changes')
    expect(sectionTitles(page)).not.toContain('Changes by Pump It staff')
  })

  it('asks for no passkey list', async () => {
    mount(<Settings page="account" />)
    await settle()
    expect(server.calls.filter(call => /passkey|account|device-link|pair/.test(call))).toEqual([])
  })
})

describe('Settings → Modules in Pump It Training', () => {
  it('does not ask a Zepp relay that is not there, and lists no module the Worker cannot serve', async () => {
    setUnavailableModules(OFF_MODULES)
    const page = mount(<Settings page="modules" />)
    await settle()
    expect(server.calls.filter(call => /watch|integrations/.test(call))).toEqual([])
    const rows = titles(page)

    for (const gone of ['AI Coach', 'Integrations', 'Community', 'Watch']) expect(rows, gone).not.toContain(gone)
    expect(rows).toContain('Effort')
    setUnavailableModules([])
  })
})

describe('Settings → About and Data in Pump It Training', () => {
  it('links this version\'s source, keeps openGym\'s credit and the Gym visual notice', () => {
    const page = mount(<Settings page="about" />)
    const links = [...page.querySelectorAll('a')].map(a => [a.textContent, a.getAttribute('href')])
    expect(links).toContainEqual(['Source code', 'https://github.com/spncrxw/opengym-pumpit'])
    expect(links).toContainEqual(['Source code', 'https://github.com/DuarteSantos8/openGym'])
    expect(links).toContainEqual(['Gym visual', 'https://gymvisual.com/'])
    expect(page.textContent).toContain('Pump It Training · based on openGym v1.4.6')
    expect(page.textContent).toContain('Exercise media © Aliaksandr Makatserchyk, Gym visual, gymvisual.com.')
    expect(page.textContent).toContain('Media licensed for use in openGym only; see NOTICE.md')
  })

  it('f9: no openGym bug report, Android app row or donation links, and no Coach in the first-run copy', () => {
    const page = mount(<Settings page="about" />)
    const rows = titles(page)

    for (const gone of ['Report a problem', 'Get the Android app']) expect(rows, gone).not.toContain(gone)
    expect(sectionTitles(page)).not.toContain('Support openGym')
    expect(rows).not.toContain('Buy me a coffee')
    expect(rows).toContain('Version')
    expect(page.textContent).not.toContain('The Android app installs its own updates')
    expect(presetCopy().all[1]).toBe('Streaks, themes, the lot.')

    setPumpit(false)
    expect(presetCopy().all[1]).toBe('Streaks, the Coach, themes, the lot.')
  })

  it('has no WebDAV backup and no Hevy import', () => {
    const page = mount(<Settings page="data" />)
    const rows = titles(page)
    expect(rows).not.toContain('Import from Hevy')
    expect(rows.some(row => /WebDAV/i.test(row))).toBe(false)
    expect(rows).toContain('Import from another app')
  })

  it('the root has no Integrations, AI Coach or assistants row', () => {
    const page = mount(<Settings />)
    const rows = titles(page)

    for (const gone of ['Integrations', 'AI Coach', 'Use your subscription', 'Zepp OS watch', 'Watches']) {
      expect(rows, gone).not.toContain(gone)
    }

    expect(rows).toContain('Ana')
  })
})
