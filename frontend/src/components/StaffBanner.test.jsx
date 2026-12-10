// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import StaffBanner from './StaffBanner.jsx'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({ state: {} }))
vi.mock('../store/useStore.js', () => ({ useStore: sel => sel(mocks.state) }))

function render(state) {
  mocks.state = state
  const el = document.createElement('div')
  const root = createRoot(el)
  act(() => root.render(<StaffBanner />))
  const text = el.textContent
  act(() => root.unmount())
  return text
}
const staff = { kind: 'staff', id: 'S-1', name: 'Sam' }

describe('StaffBanner', () => {
  it('names the member in a member session', () => {
    expect(render({ actor: staff, user: { name: 'Mia' }, profile: 'member' })).toBe(
      'Staff: Sam is editing Mia’s Training'
    )
  })
  it('names the Template library in a library session', () => {
    expect(render({ actor: staff, user: { name: 'Template library' }, profile: 'library' })).toBe(
      'Staff: Sam is editing the Template library'
    )
  })
  it('shows nothing for a member session', () => {
    expect(render({ actor: { kind: 'member' }, user: { name: 'Mia' }, profile: 'member' })).toBe('')
  })
})
