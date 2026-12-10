import { describe, it, expect, vi } from 'vitest'
import {
  copyRoutine,
  addRoutineFromTemplate,
  applyPlanFromTemplate,
  planDays,
  parseImportMessage,
  importAllowed,
  runImport
} from './training-import.js'
import { readyMessage, notifyLibraryChanged } from './pumpit-parent.js'

const TPL = () => ({
  routines: [
    {
      id: 'L1',
      name: 'Push',
      emoji: 'p',
      exercises: 3,
      routine: {
        id: 'L1',
        name: 'Push',
        emoji: 'p',
        ex: [
          { id: 'c1', sets: 3, sg: 'g1' },
          { id: 'bench', sets: 4, sg: 'g1' },
          { id: 'c2', sets: 2 }
        ]
      }
    },
    {
      id: 'L2',
      name: 'Pull',
      emoji: 'q',
      exercises: 2,
      routine: {
        id: 'L2',
        name: 'Pull',
        emoji: 'q',
        ex: [
          { id: 'c1', sets: 3 },
          { id: 'row', sets: 3 }
        ]
      }
    }
  ],
  customEx: [
    { id: 'c1', n: 'Sled push', bp: 'legs' },
    { id: 'c2', n: 'Farmer walk', bp: 'core', desc: 'carry' }
  ],
  plans: [{ id: 'P1', name: 'PPL', note: '', week: { 1: 'L1', 3: 'L2', 5: 'L1', 6: 'gone' } }]
})
const member = () => ({
  routines: [{ id: 'mine', name: 'Mine', ex: [] }],
  week: { 2: 'mine', 3: 'mine' },
  customEx: [{ id: 'm9', n: 'sled PUSH', bp: 'legs' }]
})

describe('addRoutineFromTemplate', () => {
  it('copies with new ids, reuses a custom exercise the member has, adds the missing one', () => {
    const s = member()
    const t = TPL()
    const r = addRoutineFromTemplate(s, t, 'L1')
    expect(r).toEqual({ name: 'Push' })
    expect(s.routines).toHaveLength(2)
    const copy = s.routines[1]
    expect(copy.id).not.toBe('L1')
    expect(copy.name).toBe('Push')
    expect(copy.ex[0].id).toBe('m9') // matched by name + body part
    expect(copy.ex[1].id).toBe('bench') // catalogue ids untouched
    expect(s.customEx).toHaveLength(2)
    const added = s.customEx[1]
    expect(added).toMatchObject({ n: 'Farmer walk', bp: 'core', desc: 'carry' })
    expect(added.id).not.toBe('c2')
    expect(copy.ex[2].id).toBe(added.id)
    expect(copy.ex[0].sg).toBe(copy.ex[1].sg)
    expect(copy.ex[0].sg).not.toBe('g1')
    expect(s.week).toEqual({ 2: 'mine', 3: 'mine' }) // week untouched
    expect(t).toEqual(TPL()) // template payload not mutated
  })

  it('does not duplicate custom exercises when importing twice', () => {
    const s = member()
    const t = TPL()
    addRoutineFromTemplate(s, t, 'L1')
    addRoutineFromTemplate(s, t, 'L2')
    addRoutineFromTemplate(s, t, 'L1')
    expect(s.customEx).toHaveLength(2)
    expect(new Set(s.routines.map(r => r.id)).size).toBe(4)
  })

  it('is null for an unknown routine and starts a fresh state when fields are missing', () => {
    expect(addRoutineFromTemplate(member(), TPL(), 'nope')).toBeNull()
    const s = {}
    addRoutineFromTemplate(s, TPL(), 'L2')
    expect(s.routines).toHaveLength(1)
    expect(s.customEx).toHaveLength(1)
  })
})

describe('applyPlanFromTemplate', () => {
  it('copies each routine once, sets only the plan days, skips deleted routines', () => {
    const s = member()
    const r = applyPlanFromTemplate(s, TPL(), 'P1')
    expect(r).toEqual({ name: 'PPL', days: [1, 3, 5] })
    expect(s.routines).toHaveLength(3) // mine + Push + Pull (Push used on two days, copied once)
    expect(s.week[1]).toBe(s.week[5])
    expect(s.week[3]).not.toBe(s.week[1])
    expect(s.routines.find(x => x.id === s.week[3]).name).toBe('Pull')
    expect(s.week[2]).toBe('mine') // days outside the plan keep their routine
    expect(s.week[6]).toBeUndefined()
    expect(s.routines[0].id).toBe('mine') // existing routines kept
    expect(s.customEx).toHaveLength(2) // c1 shared by both routines resolves to m9
  })

  it('is null for an unknown plan or one with no live routine', () => {
    expect(applyPlanFromTemplate(member(), TPL(), 'nope')).toBeNull()
    const t = TPL()
    t.plans[0].week = { 1: 'gone' }
    expect(applyPlanFromTemplate(member(), t, 'P1')).toBeNull()
  })

  it('planDays lists valid weekdays ascending', () => {
    expect(planDays({ week: { 5: 'a', 0: 'b', 9: 'c' } })).toEqual([0, 5])
    expect(planDays(null)).toEqual([])
  })
})

describe('copyRoutine', () => {
  it('re-mints superset groups per copy', () => {
    const s = member()
    const t = TPL()
    const ctx = {
      nextId: (() => {
        let n = 0
        return () => 'id' + ++n
      })(),
      exMap: {}
    }
    copyRoutine(s, t.routines[0].routine, t.customEx, ctx)
    copyRoutine(s, t.routines[0].routine, t.customEx, ctx)
    expect(s.routines[1].ex[0].sg).not.toBe(s.routines[2].ex[0].sg)
  })
})

describe('parseImportMessage', () => {
  const parent = { name: 'parent' }
  const self = { name: 'self' }
  const base = { origin: 'https://staff-dev.pumpit.ca', parent, self }
  const good = {
    origin: base.origin,
    source: parent,
    data: { type: 'pumpit:import', requestId: 'r1', kind: 'plan', id: 'P1' }
  }
  it('accepts the portal parent on the same origin', () => {
    expect(parseImportMessage(good, base)).toEqual({ requestId: 'r1', kind: 'plan', id: 'P1' })
  })
  it('rejects other origins, other sources, and when not framed', () => {
    expect(parseImportMessage({ ...good, origin: 'https://evil.example' }, base)).toBeNull()
    expect(parseImportMessage({ ...good, source: {} }, base)).toBeNull()
    expect(parseImportMessage({ ...good, source: self }, base)).toBeNull()
    expect(parseImportMessage(good, { ...base, parent: self })).toBeNull()
    expect(parseImportMessage({ ...good, source: null }, { ...base, parent: null })).toBeNull()
  })
  it('rejects malformed payloads', () => {
    const d = o => ({ ...good, data: { ...good.data, ...o } })
    expect(parseImportMessage(d({ type: 'other' }), base)).toBeNull()
    expect(parseImportMessage(d({ kind: 'x' }), base)).toBeNull()
    expect(parseImportMessage(d({ id: '' }), base)).toBeNull()
    expect(parseImportMessage(d({ id: 5 }), base)).toBeNull()
    expect(parseImportMessage(d({ requestId: undefined }), base)).toBeNull()
    expect(parseImportMessage({ ...good, data: 'pumpit:import' }, base)).toBeNull()
    expect(parseImportMessage({ ...good, data: null }, base)).toBeNull()
  })
})

describe('runImport', () => {
  const staffMember = {
    actor: { kind: 'staff', id: 'S', name: 'Sam' },
    user: { id: 'u' },
    profile: 'member'
  }
  const deps = (over = {}) => ({
    session: staffMember,
    fetchTemplates: async () => TPL(),
    apply: vi.fn(async mut => {
      mut(member())
      return true
    }),
    ...over
  })
  const req = { requestId: 'q', kind: 'routine', id: 'L1' }

  it('importAllowed: staff actor on a member profile only', () => {
    expect(importAllowed(staffMember)).toBe(true)
    expect(importAllowed({ ...staffMember, profile: 'library' })).toBe(false)
    expect(importAllowed({ ...staffMember, actor: { kind: 'member' } })).toBe(false)
    expect(importAllowed({ ...staffMember, actor: null })).toBe(false)
    expect(importAllowed({ ...staffMember, user: null })).toBe(false)
  })

  it('imports and replies with the template name', async () => {
    expect(await runImport(req, deps())).toEqual({
      type: 'pumpit:imported',
      requestId: 'q',
      ok: true,
      name: 'Push'
    })
    expect(await runImport({ ...req, kind: 'plan', id: 'P1' }, deps())).toMatchObject({
      ok: true,
      name: 'PPL'
    })
  })

  it('refuses member and library sessions without fetching or applying', async () => {
    for (const session of [
      { ...staffMember, actor: { kind: 'member' } },
      { ...staffMember, profile: 'library' }
    ]) {
      const d = deps({ session, fetchTemplates: vi.fn() })
      expect(await runImport(req, d)).toMatchObject({ ok: false, error: 'not-allowed' })
      expect(d.fetchTemplates).not.toHaveBeenCalled()
      expect(d.apply).not.toHaveBeenCalled()
    }
  })

  it('maps failures: not-found, 403, fetch error, push failure, thrown apply', async () => {
    expect(await runImport({ ...req, id: 'zzz' }, deps())).toMatchObject({ error: 'not-found' })
    expect(await runImport({ ...req, kind: 'plan', id: 'zzz' }, deps())).toMatchObject({
      error: 'not-found'
    })
    const forbidden = Object.assign(new Error('x'), { status: 403 })
    expect(
      await runImport(
        req,
        deps({
          fetchTemplates: async () => {
            throw forbidden
          }
        })
      )
    ).toMatchObject({ error: 'not-allowed' })
    expect(
      await runImport(
        req,
        deps({
          fetchTemplates: async () => {
            throw new Error('net')
          }
        })
      )
    ).toMatchObject({ error: 'failed' })
    expect(
      await runImport(req, deps({ apply: async mut => (mut(member()), false) }))
    ).toMatchObject({
      ok: false,
      error: 'failed'
    })
    expect(
      await runImport(
        req,
        deps({
          apply: async () => {
            throw new Error('boom')
          }
        })
      )
    ).toMatchObject({ error: 'failed' })
  })
})

describe('parent messages', () => {
  it('ready message carries profile and member id', () => {
    expect(readyMessage({ profile: 'member', memberId: 'M-1' })).toEqual({
      type: 'pumpit:ready',
      profile: 'member',
      memberId: 'M-1'
    })
    expect(readyMessage({ profile: 'library', memberId: 'M-1' })).toEqual({
      type: 'pumpit:ready',
      profile: 'library'
    })
  })
  it('library-changed is posted to the parent at our own origin, in library sessions only', () => {
    const post = vi.fn()
    const win = { parent: { postMessage: post }, location: { origin: 'https://x' } }
    expect(notifyLibraryChanged('member', win)).toBe(false)
    expect(post).not.toHaveBeenCalled()
    expect(notifyLibraryChanged('library', win)).toBe(true)
    expect(post).toHaveBeenCalledWith({ type: 'pumpit:library-changed' }, 'https://x')
    const top = { location: { origin: 'https://x' } }
    top.parent = top
    expect(notifyLibraryChanged('library', top)).toBe(false)
  })
})
