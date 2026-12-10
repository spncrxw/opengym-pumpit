// Pump It: importing Template library routines and weekly plans into a Member's profile.
// Pure helpers over a draft state `s` (call inside the store's update) and the payload of
// GET api/pumpit/templates ({ routines: [{id, name, emoji, exercises, routine}], customEx, plans }).
// Nothing here touches the store, the network or the DOM.

import { uid } from '../../../upstream/frontend/src/lib/format.js'
import { isRecord, isText } from './json.js'

const clone = value => JSON.parse(JSON.stringify(value))

const sameExercise = (a, b) =>
  (a.n || '').trim().toLowerCase() === (b.n || '').trim().toLowerCase() && a.bp === b.bp

/** An id factory that never repeats itself and never returns an id in `taken`. */
function freshIds(taken, make = uid) {
  const seen = new Set(taken)

  return () => {
    let id = make()

    while (seen.has(id)) id = make()
    seen.add(id)

    return id
  }
}

const takenIds = s => [...(s.routines || []).map(r => r.id), ...(s.customEx || []).map(c => c.id)]

/**
 * Copies library routine `source` into draft `s`: a new routine id, and every custom exercise it
 * uses that the Member lacks (matched by name and body part, as plan sharing does) added once
 * under a new id. Superset group ids are re-minted so the copy shares nothing with the library.
 * `ctx` ({ nextId, exMap }) carries id state across the routines of one import. Returns the id.
 */
export function copyRoutine(s, source, libraryCustom, ctx) {
  s.routines = s.routines || []
  s.customEx = s.customEx || []
  const library = new Map((libraryCustom || []).map(c => [c.id, c]))
  const groups = {}

  const ex = (source.ex || []).map(entry => {
    const out = clone(entry)
    const custom = library.get(entry.id)

    if (custom) {
      if (!ctx.exMap[custom.id]) {
        const have = s.customEx.find(x => sameExercise(x, custom))

        if (have) ctx.exMap[custom.id] = have.id
        else {
          const id = ctx.nextId()
          s.customEx.push({ ...clone(custom), id })
          ctx.exMap[custom.id] = id
        }
      }

      out.id = ctx.exMap[custom.id]
    }

    if (out.sg) out.sg = groups[out.sg] ||= 'sg' + ctx.nextId()

    return out
  })

  const id = ctx.nextId()
  s.routines.push({ ...clone(source), id, ex })

  return id
}

const newContext = s => ({ nextId: freshIds(takenIds(s)), exMap: {} })

/** Adds a copy of library routine `routineId`. Returns { name }, or null when it is not there. */
export function addRoutineFromTemplate(s, templates, routineId) {
  const found = (templates?.routines || []).find(r => r.id === routineId)

  if (!found?.routine) return null
  copyRoutine(s, found.routine, templates.customEx, newContext(s))

  return { name: found.name }
}

/**
 * Applies library plan `planId`: copies each routine the plan uses (once, even when it is used on
 * several days) and points those weekdays at the copies. Only the plan's own days change; the
 * Member's other days and routines stay. Returns { name, days } (getDay() indexes) or null when
 * the plan is not there or uses no routine that still exists.
 */
export function applyPlanFromTemplate(s, templates, planId) {
  const plan = (templates?.plans || []).find(p => p.id === planId)

  if (!plan) return null
  const byId = new Map((templates.routines || []).map(r => [r.id, r]))

  const days = Object.keys(plan.week || {})
    .filter(day => /^[0-6]$/.test(day) && byId.get(plan.week[day])?.routine)
    .map(Number)
    .sort((a, b) => a - b)

  if (!days.length) return null
  const ctx = newContext(s)
  const copies = {}
  s.week = s.week || {}

  for (const day of days) {
    const routineId = plan.week[day]
    copies[routineId] ||= copyRoutine(s, byId.get(routineId).routine, templates.customEx, ctx)
    s.week[day] = copies[routineId]
  }

  return { name: plan.name, days }
}

const REQUEST_ID_MAX = 100

const ID_MAX = 100

/**
 * Whether `event` is a well-formed pumpit:import from the portal that frames this app: same
 * origin as this page, sent by the parent window (never this window or another frame), and
 * carrying a requestId, a kind and an id. Returns the request, or null.
 */
export function parseImportMessage(event, { origin, parent, self }) {
  if (!event || event.origin !== origin) return null

  if (!parent || parent === self || event.source !== parent) return null
  const data = event.data

  if (!isRecord(data) || data.type !== 'pumpit:import') return null

  if (!isText(data.requestId) || !data.requestId || data.requestId.length > REQUEST_ID_MAX) return null

  if (data.kind !== 'routine' && data.kind !== 'plan') return null

  if (!isText(data.id) || !data.id || data.id.length > ID_MAX) return null

  return { requestId: data.requestId, kind: data.kind, id: data.id }
}

/** Importing happens only in a staff-actor session on a Member's profile. */
export const importAllowed = ({ actor, user, profile }) =>
  actor?.kind === 'staff' && !!user && profile === 'member'

/**
 * Runs one import request. `deps`: { session, fetchTemplates(), apply(mutator) -> Promise<boolean>
 * pushed }. Always resolves to the reply to post:
 * { type: 'pumpit:imported', requestId, ok: true, name } or { ..., ok: false, error }.
 */
export async function runImport(request, deps) {
  const fail = error => ({ type: 'pumpit:imported', requestId: request.requestId, ok: false, error })

  if (!importAllowed(deps.session)) return fail('not-allowed')
  let templates

  try {
    templates = await deps.fetchTemplates()
  } catch (error) {
    return fail(error?.status === 403 ? 'not-allowed' : 'failed')
  }

  const found =
    request.kind === 'routine'
      ? (templates?.routines || []).some(r => r.id === request.id)
      : (templates?.plans || []).some(p => p.id === request.id)

  if (!found) return fail('not-found')
  let result = null

  try {
    const pushed = await deps.apply(s => {
      result =
        request.kind === 'routine'
          ? addRoutineFromTemplate(s, templates, request.id)
          : applyPlanFromTemplate(s, templates, request.id)
    })

    if (!result) return fail('not-found')

    if (!pushed) return fail('failed')
  } catch {
    return fail('failed')
  }

  return { type: 'pumpit:imported', requestId: request.requestId, ok: true, name: result.name }
}
