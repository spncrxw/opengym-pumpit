// Pump It: importing Template library routines and weekly plans into a Member's profile.
// Pure helpers over a draft state `s` (call inside store.update) and the payload of
// GET api/pumpit/templates ({ routines: [{id, name, emoji, exercises, routine}], customEx, plans }).
// Nothing here touches the store, the network or the DOM.

import { uid } from './format.js'

const clone = o => JSON.parse(JSON.stringify(o))
const same = (a, b) =>
  (a.n || '').trim().toLowerCase() === (b.n || '').trim().toLowerCase() && a.bp === b.bp

/** A copy of an id factory that never repeats itself (uid() is time-based, so two calls in the
 *  same millisecond could in principle collide) and never returns an id already in `taken`. */
function freshIds(taken, make = uid) {
  const seen = new Set(taken)
  return () => {
    let id
    do id = make()
    while (seen.has(id))
    seen.add(id)
    return id
  }
}

const takenIds = s => [...(s.routines || []).map(r => r.id), ...(s.customEx || []).map(c => c.id)]

/**
 * Copies library routine `tplRoutine` into draft `s`: new routine id, and every custom exercise
 * it uses that the Member lacks (matched by name + body part, as plan sharing does) is added
 * once under a new id. Superset group ids are re-minted so the copy shares nothing with the
 * library. `ctx` ({ nextId, exMap }) carries id state across several routines of one import.
 * Returns the new routine's id.
 */
export function copyRoutine(s, tplRoutine, libraryCustom, ctx) {
  s.routines = s.routines || []
  s.customEx = s.customEx || []
  const libCustom = new Map((libraryCustom || []).map(c => [c.id, c]))
  const sgMap = {}
  const ex = (tplRoutine.ex || []).map(e => {
    const out = clone(e)
    const c = libCustom.get(e.id)
    if (c) {
      if (!ctx.exMap[c.id]) {
        const have = s.customEx.find(x => same(x, c))
        if (have) ctx.exMap[c.id] = have.id
        else {
          const id = ctx.nextId()
          s.customEx.push({ ...clone(c), id })
          ctx.exMap[c.id] = id
        }
      }
      out.id = ctx.exMap[c.id]
    }
    if (out.sg) out.sg = sgMap[out.sg] ||= 'sg' + ctx.nextId()
    return out
  })
  const id = ctx.nextId()
  s.routines.push({ ...clone(tplRoutine), id, ex })
  return id
}

const newCtx = s => ({ nextId: freshIds(takenIds(s)), exMap: {} })

/** Adds a copy of library routine `routineId`. Returns { name } or null when it is not there. */
export function addRoutineFromTemplate(s, templates, routineId) {
  const t = (templates?.routines || []).find(r => r.id === routineId)
  if (!t || !t.routine) return null
  copyRoutine(s, t.routine, templates.customEx, newCtx(s))
  return { name: t.name }
}

/**
 * Applies library plan `planId`: copies each routine the plan uses (once, even when it is used
 * on several days) and points those weekdays at the copies. Only the plan's own days change;
 * routines the Member already has are untouched. Returns { name, days } (days changed, getDay()
 * indexes) or null when the plan is not there / uses no routine that still exists.
 */
export function applyPlanFromTemplate(s, templates, planId) {
  const plan = (templates?.plans || []).find(p => p.id === planId)
  if (!plan) return null
  const byId = new Map((templates.routines || []).map(r => [r.id, r]))
  const days = Object.keys(plan.week || {})
    .filter(d => /^[0-6]$/.test(d) && byId.get(plan.week[d])?.routine)
    .map(Number)
    .sort((a, b) => a - b)
  if (!days.length) return null
  const ctx = newCtx(s)
  const copies = {}
  s.week = s.week || {}
  for (const d of days) {
    const rid = plan.week[d]
    copies[rid] ||= copyRoutine(s, byId.get(rid).routine, templates.customEx, ctx)
    s.week[d] = copies[rid]
  }
  return { name: plan.name, days }
}

/** Days (getDay() indexes, ascending) a plan would set, for the portal's confirm text. */
export const planDays = plan =>
  Object.keys(plan?.week || {})
    .filter(d => /^[0-6]$/.test(d))
    .map(Number)
    .sort((a, b) => a - b)

/* ---------------------------- postMessage protocol ---------------------------- */

const REQUEST_ID_MAX = 100
const ID_MAX = 100

/**
 * Whether `event` is a well-formed pumpit:import from the portal that frames this app: same
 * origin as this page, sent by the parent window (never this window or another frame), and
 * carrying a requestId, a kind and an id. Returns the request or null.
 */
export function parseImportMessage(event, { origin, parent, self }) {
  if (!event || event.origin !== origin) return null
  if (!parent || parent === self || event.source !== parent) return null
  const d = event.data
  if (!d || typeof d !== 'object' || d.type !== 'pumpit:import') return null
  if (typeof d.requestId !== 'string' || !d.requestId || d.requestId.length > REQUEST_ID_MAX)
    return null
  if (d.kind !== 'routine' && d.kind !== 'plan') return null
  if (typeof d.id !== 'string' || !d.id || d.id.length > ID_MAX) return null
  return { requestId: d.requestId, kind: d.kind, id: d.id }
}

/** Importing happens only in a staff-actor session on a Member's profile. */
export const importAllowed = ({ actor, user, profile }) =>
  actor?.kind === 'staff' && !!user && profile === 'member'

/**
 * Runs one import request. `deps`: { session, fetchTemplates(), apply(mutator) -> Promise<bool>
 * pushed }. Always resolves to the reply to post:
 * { type: 'pumpit:imported', requestId, ok: true, name } or { ..., ok: false, error }.
 */
export async function runImport(req, deps) {
  const fail = error => ({ type: 'pumpit:imported', requestId: req.requestId, ok: false, error })
  if (!importAllowed(deps.session)) return fail('not-allowed')
  let templates
  try {
    templates = await deps.fetchTemplates()
  } catch (e) {
    return fail(e?.status === 403 ? 'not-allowed' : 'failed')
  }
  const found =
    req.kind === 'routine'
      ? (templates?.routines || []).some(r => r.id === req.id)
      : (templates?.plans || []).some(p => p.id === req.id)
  if (!found) return fail('not-found')
  let result = null
  try {
    const pushed = await deps.apply(s => {
      result =
        req.kind === 'routine'
          ? addRoutineFromTemplate(s, templates, req.id)
          : applyPlanFromTemplate(s, templates, req.id)
    })
    if (!result) return fail('not-found')
    if (!pushed) return fail('failed')
  } catch {
    return fail('failed')
  }
  return { type: 'pumpit:imported', requestId: req.requestId, ok: true, name: result.name }
}
