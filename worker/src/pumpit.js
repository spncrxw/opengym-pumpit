/* Pump It additions: the handoff token check, session actors, staff-write area diffing, the
   signed-out page and the security headers. Pure (WebCrypto only) so node:test can load it. */

const SKEW_S = 30 // clock skew allowed either way, in seconds
const MAX_LIFETIME_S = 90 // the contract mints 60; allow a little slack, nothing longer
const enc = new TextEncoder()

// pumpit_member_id of the one shared Template library profile.
export const LIBRARY_ID = 'LIBRARY'

const b64uToBytes = s => {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('bad base64url')
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(b, ch => ch.charCodeAt(0))
}
const b64uJson = s => JSON.parse(new TextDecoder().decode(b64uToBytes(s)))

export const bytesToB64u = bytes =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

const isStr = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max

/* Verifies a Pump It handoff token (compact JWS, HS256 only).
   Returns { ok: true, claims } (claims.profile is 'library' for the Template library) or { ok: false, reason } where reason is one of the four the
   signed-out page knows: expired | invalid | wrong-portal. (replayed comes from the jti burn.)
   `portal` is the x-pumpit-portal header value the request arrived with. */
export async function verifyHandoffToken(token, secret, portal, nowMs = Date.now()) {
  const bad = { ok: false, reason: 'invalid' }
  if (!secret || typeof token !== 'string' || token.length > 4096) return bad
  const parts = token.split('.')
  if (parts.length !== 3) return bad
  let header, claims, sig
  try {
    header = b64uJson(parts[0])
    sig = b64uToBytes(parts[2])
  } catch {
    return bad
  }
  // alg is pinned: "none", RS256, HS384... are all refused rather than interpreted.
  if (!header || header.alg !== 'HS256') return bad
  let ok = false
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      enc.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    )
    // subtle.verify compares the MAC in constant time.
    ok = await crypto.subtle.verify('HMAC', key, sig, enc.encode(parts[0] + '.' + parts[1]))
  } catch {
    return bad
  }
  if (!ok) return bad
  try {
    claims = b64uJson(parts[1])
  } catch {
    return bad
  }
  if (!claims || typeof claims !== 'object') return bad
  if (claims.iss !== 'pumpit-api' || claims.aud !== 'opengym') return bad
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(claims.sub || ''))) return bad
  if (!isStr(claims.name, 120)) return bad
  if (!isStr(claims.jti, 128) || claims.jti.length < 16) return bad
  if (!Number.isFinite(claims.iat) || !Number.isFinite(claims.exp)) return bad
  if (claims.portal !== 'member' && claims.portal !== 'staff') return bad
  if (claims.portal === 'staff') {
    if (!claims.staff || !isStr(claims.staff.id, 64) || !isStr(claims.staff.name, 120)) return bad
  } else if (claims.staff !== undefined) return bad
  // The Template library: `profile: "library"` goes with sub "LIBRARY" on the staff portal and
  // nowhere else, and that sub never opens without it. Member tokens never carry a profile.
  if (claims.profile !== undefined && claims.profile !== 'library') return bad
  const isLibrary = claims.profile === 'library'
  if (isLibrary !== (claims.sub === LIBRARY_ID)) return bad
  if (isLibrary && claims.portal !== 'staff') return bad

  const now = Math.floor(nowMs / 1000)
  if (claims.iat > now + SKEW_S) return bad // minted in the future
  if (claims.exp <= claims.iat || claims.exp - claims.iat > MAX_LIFETIME_S) return bad
  if (now > claims.exp + SKEW_S) return { ok: false, reason: 'expired' }
  if (claims.portal !== portal) return { ok: false, reason: 'wrong-portal' }
  return { ok: true, claims }
}

/* ---------- session actor ---------- */

// Carried inside the signed session cookie. base64url has no ':' or '.', the two characters the
// cookie format splits on, so a staff name can never break the parse.
export function encodeActor(actor) {
  if (!actor || actor.kind !== 'staff') return 'm'
  return 's' + bytesToB64u(enc.encode(JSON.stringify({ id: actor.id, name: actor.name })))
}

export function decodeActor(text) {
  if (!text || text === 'm') return { kind: 'member' }
  if (text[0] !== 's') return null
  try {
    const o = b64uJson(text.slice(1))
    if (isStr(o.id, 64) && isStr(o.name, 120)) return { kind: 'staff', id: o.id, name: o.name }
  } catch {}
  return null
}

/* ---------- staff writes: which area changed ---------- */

// Top-level keys of the state blob -> the label a member sees. Anything not listed counts as
// settings. `active` (an in-progress workout) and `_ts` never reach the server or the diff.
const AREAS = {
  routines: 'Routines',
  week: 'Weekly plan',
  dayPlan: 'Weekly plan',
  workouts: 'Workout history',
  bodyweight: 'Body weight',
  targetW: 'Body weight',
  exWeights: 'Exercise weights',
  customEx: 'Custom exercises'
}

export function changedAreas(before, after) {
  const a = before || {},
    b = after || {}
  const out = new Set()
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (k === '_ts' || k === 'active') continue
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out.add(AREAS[k] || 'Settings')
  }
  return [...out]
}

/* ---------- Template library: weekly plan validation ---------- */

const PLAN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
export const isPlanId = v => typeof v === 'string' && PLAN_ID_RE.test(v)

// Validates a plan body. `routineIds` is the Set of current library routine ids. With `partial`
// (PUT) absent fields are left out of the result; otherwise name and week are required.
// Returns { ok: true, plan: { name?, note?, week? } } or { ok: false, error }.
export function validatePlan(body, routineIds, { partial = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return { ok: false, error: 'bad plan' }
  const plan = {}
  if (body.name !== undefined || !partial) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (!name || name.length > 80) return { ok: false, error: 'name must be 1-80 characters' }
    plan.name = name
  }
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string' || body.note.length > 500)
      return { ok: false, error: 'note must be at most 500 characters' }
    plan.note = body.note.trim()
  } else if (!partial || body.note === null) plan.note = ''
  if (body.week !== undefined || !partial) {
    const w = body.week
    if (!w || typeof w !== 'object' || Array.isArray(w))
      return { ok: false, error: 'week required' }
    const week = {}
    for (const [d, id] of Object.entries(w)) {
      if (!/^[0-6]$/.test(d)) return { ok: false, error: 'week keys are 0 to 6' }
      if (typeof id !== 'string' || !routineIds.has(id))
        return { ok: false, error: 'week has an unknown routine' }
      week[d] = id
    }
    plan.week = week
  }
  return { ok: true, plan }
}

// The GET payload: the library's routines, the custom exercises they use, and the plans (days
// whose routine has since been deleted are dropped from the plan as it is read).
export function buildTemplates(state, plans) {
  const routines = Array.isArray(state?.routines) ? state.routines.filter(r => r && r.id) : []
  const ids = new Set(routines.map(r => r.id))
  const used = new Set(routines.flatMap(r => (Array.isArray(r.ex) ? r.ex : []).map(e => e?.id)))
  const customEx = (Array.isArray(state?.customEx) ? state.customEx : []).filter(
    c => c && used.has(c.id)
  )
  return {
    routines: routines.map(r => ({
      id: r.id,
      name: r.name || '',
      emoji: r.emoji || '',
      exercises: Array.isArray(r.ex) ? r.ex.length : 0,
      routine: r
    })),
    customEx,
    plans: plans.map(p => ({
      id: p.id,
      name: p.name,
      note: p.note || '',
      week: Object.fromEntries(Object.entries(p.week || {}).filter(([, id]) => ids.has(id)))
    }))
  }
}

/* ---------- responses ---------- */

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  // React sets inline style attributes everywhere; nothing else inline is allowed.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'"
].join('; ')

// Applied to every response the Worker returns, including static assets and 404s. No
// X-Frame-Options: DENY (the portals frame this app); frame-ancestors 'self' does the job.
export function withSecurityHeaders(response) {
  const r = new Response(response.body, response)
  r.headers.set('Content-Security-Policy', CSP)
  r.headers.set('X-Robots-Tag', 'noindex')
  r.headers.set('X-Content-Type-Options', 'nosniff')
  r.headers.set('Referrer-Policy', 'same-origin')
  r.headers.delete('X-Frame-Options')
  return r
}

export function signedOutPage() {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Pump It Training</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0c0e12;color:#f2f2f7;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:24px}
h1{font-size:20px;margin:0 0 8px}p{margin:0;color:#a0a4ae}
</style></head><body><main>
<h1>Signed out of Training</h1>
<p>Open Training again from the portal.</p>
</main></body></html>`
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
  })
}
