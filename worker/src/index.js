/* opengym-worker — the api/server.js route table, on Cloudflare Workers.
   Same route keys, same request/response shapes, same audit events. What changes is underneath:
   node:http becomes fetch, the two JSON files become D1 (see store.js), and the process-memory
   Maps and timers become D1 rows and a Durable Object alarm.

   Handlers keep upstream's (req, res) shape via the shim at the bottom of this file, with a third
   `c` argument carrying per-request context — a Worker has no module-scope env to read from. */

import crypto from 'node:crypto'
import { Store } from './store.js'
import { config, sendPush } from './runtime.js'
// Imported from the upstream tree rather than copied: both are pure, dependency-free ESM, so they
// stay on the rebase path and the two runtimes can never disagree about wording or error text.
import { dayReminderPush, restTimerPush, testPush } from './push-messages.js'
import {
  verifyHandoffToken,
  encodeActor,
  decodeActor,
  changedAreas,
  LIBRARY_ID,
  isPlanId,
  validatePlan,
  buildTemplates,
  withSecurityHeaders,
  signedOutPage
} from './pumpit.js'

const MAX_BODY = 5 * 1024 * 1024
const MAX_SUBS_PER_USER = 20
const PRESENCE_TTL = 70000 // ~3.5x the 20s client heartbeat, as upstream
const HANDOFF_SKEW_MS = 30000
const MAX_FORM = 8 * 1024

/* ---------- sessions (signed cookie) ---------- */

const sign = (secret, payload) =>
  payload + '.' + crypto.createHmac('sha256', secret).update(payload).digest('base64url')

function verifySig(secret, token) {
  const i = token.lastIndexOf('.')
  if (i < 0) return null
  const payload = token.slice(0, i),
    mac = token.slice(i + 1)
  const expect = crypto.createHmac('sha256', secret).update(payload).digest('base64url')
  try {
    if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null
  } catch {
    return null
  }
  return payload
}

const sessionVersion = user => user.sv || 0

// Cookie value: uid:exp:sv:actor, signed. The actor says who is driving this session ("m" the
// member, or "s<b64url>" a Pump It staff member) and, being inside the MAC, cannot be changed
// by the client. A staff session is capped at STAFF_SESSION_MS.
function makeSession(c, user, actor = { kind: 'member' }) {
  const life = actor.kind === 'staff' ? c.cfg.STAFF_SESSION_MS : c.cfg.SESSION_DAYS * 86400000
  const exp = Date.now() + life
  return {
    value: sign(
      c.cfg.SECRET,
      user.id + ':' + exp + ':' + sessionVersion(user) + ':' + encodeActor(actor)
    ),
    maxAge: Math.floor(life / 1000)
  }
}

// Path=/opengym: the portal hosts serve a different backend at /api, and nothing outside the
// app's prefix should ever see this cookie.
const cookieAttrs = c =>
  `HttpOnly; Path=${c.cfg.BASE_PATH || '/'}; SameSite=Lax;${c.cfg.SECURE ? ' Secure;' : ''}`

function sessionCookie(c, user, actor) {
  const { value, maxAge } = makeSession(c, user, actor)
  return `${c.cfg.COOKIE}=${value}; ${cookieAttrs(c)} Max-Age=${maxAge}`
}

const clearCookie = c => `${c.cfg.COOKIE}=; ${cookieAttrs(c)} Max-Age=0`

// Every value for a given name, in the order the browser sent them. Not reduced to one entry:
// picking a winner silently would hand a shadowing cookie the session.
function cookieValues(req, name) {
  const out = []
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    if (part.slice(0, i).trim() === name) out.push(part.slice(i + 1).trim())
  }
  return out
}

function sessionTokens(c, req) {
  const names =
    c.cfg.COOKIE === c.cfg.LEGACY_COOKIE ? [c.cfg.COOKIE] : [c.cfg.COOKIE, c.cfg.LEGACY_COOKIE]
  const out = []
  for (const name of names) out.push(...cookieValues(req, name))
  // Pump It: no bearer tokens. The cookie is the only credential (the paired mobile app is off).
  return out
}

async function readSession(c, req) {
  for (const token of sessionTokens(c, req)) {
    const payload = verifySig(c.cfg.SECRET, token)
    if (!payload) continue
    const [uid, exp, ver, act] = payload.split(':')
    if (!uid || !(+exp > Date.now())) continue
    // Cookies without an actor field are not ours (and a malformed one is refused): every
    // session this fork mints carries one.
    const actor = decodeActor(act)
    if (!actor) continue
    const user = await c.store.getUser(uid)
    if (!user || user.disabled) continue
    // Cookies minted before `sv` existed have no third field and read as version 0, matching a
    // user who has never bumped — they stay valid until they expire.
    if (sessionVersion(user) !== (+ver || 0)) continue
    return { ...user, actor }
  }
  return null
}

/* ---------- CSRF ---------- */

function csrfOk(c, req) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return true
  // Sec-Fetch-Site is set by the browser itself and no page can forge it, and it states exactly
  // the property wanted here — more precisely than comparing origins can.
  const site = req.headers['sec-fetch-site']
  if (site) return site === 'same-origin' || site === 'none'
  const origin = req.headers.origin
  if (!origin) return true
  return c.cfg.ORIGINS.includes(origin.replace(/\/+$/, ''))
}

const randB64 = n => crypto.randomBytes(n).toString('base64url')

/* ---------- audit ---------- */

// All three headers are only as trustworthy as the proxy in front. On Cloudflare, CF-Connecting-IP
// is set by the edge and cannot be forged by the client, so it is the one that matters here.
function clientIp(c, req) {
  if (c.cfg.AUDIT_IP === 'off') return null
  const raw =
    String(req.headers['cf-connecting-ip'] || '').trim() ||
    String(req.headers['x-forwarded-for'] || '')
      .split(',')[0]
      .trim() ||
    String(req.headers['x-real-ip'] || '').trim()
  const ip = raw.replace(/^\[|\]$/g, '').slice(0, 45)
  if (!/^[0-9a-fA-F:.]{3,45}$/.test(ip)) return null // never store a header verbatim
  if (c.cfg.AUDIT_IP === 'full') return ip
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip.replace(/\.\d{1,3}$/, '.0/24')
  const g = ip.split(':').filter(Boolean).slice(0, 3).join(':')
  return g ? g + '::/48' : null
}

// Never throws: a log that cannot be written must not break signing in.
function audit(c, req, ev, f = {}) {
  if (!c.cfg.AUDIT_ON) return
  const rec = { ts: Date.now(), ev, ok: f.ok !== false }
  if (f.user) {
    rec.uid = f.user.id
    rec.name = String(f.user.name || '').slice(0, 40)
  } else {
    if (f.uid) rec.uid = f.uid
    if (f.name) rec.name = String(f.name).slice(0, 40)
  }
  if (f.target) {
    rec.tgt = f.target.id
    rec.tname = String(f.target.name || '').slice(0, 40)
  }
  if (f.msg) rec.msg = String(f.msg).slice(0, 120)
  const ip = clientIp(c, req)
  if (ip) rec.ip = ip
  // Deliberately not awaited: the response should not wait on the log. waitUntil keeps the
  // Worker alive until the insert lands.
  c.ctx.waitUntil(c.store.audit(rec).catch(e => console.error('audit write failed', e.message)))
}

/* ---------- push ---------- */

// Upstream refuses endpoints that resolve to a private address, because its api container sits on
// the self-hoster's Docker network. A Worker has no private network to reach, so only the shape
// of the URL is still worth checking.
function pushEndpointError(endpoint) {
  let u
  try {
    u = new URL(endpoint)
  } catch {
    return 'invalid endpoint'
  }
  if (u.protocol !== 'https:') return 'endpoint must be https'
  return null
}

/* ---------- day reminders ---------- */

// Duplicated (not imported) from frontend/src/lib/history.js effectiveRoutineId, exactly as
// api/server.js duplicates it — a tiny pure helper, not worth sharing across runtimes.
function effectiveRoutineId(S, iso) {
  const ov = S.dayPlan?.[iso]
  if (ov === 'rest') return null
  if (ov && S.routines?.some(r => r.id === ov)) return ov
  const wd = new Date(iso + 'T12:00:00').getDay()
  return S.week?.[wd] || null
}

// "Now" in an arbitrary IANA zone, so each user's reminder fires by their own clock.
function userNow(tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    }).formatToParts(new Date())
    const g = t => parts.find(p => p.type === t)?.value
    return { date: `${g('year')}-${g('month')}-${g('day')}`, hhmm: `${g('hour')}:${g('minute')}` }
  } catch {
    return null
  } // unknown/invalid tz string — skip this user rather than guess
}

/* ---------- routes ---------- */

const routes = {
  'GET /api/health': async (req, res, c) => {
    json(res, 200, { ok: true })
  },

  'GET /api/config': async (req, res, c) =>
    // Pump It: sign-in is the handoff only, so the invite/guest switches are fixed off. `media`
    // tells the UI whether to ask for exercise stills/animations at all.
    json(res, 200, { invite_only: false, allow_guest: false, pumpit: true, media: c.cfg.MEDIA }),

  'GET /api/me': async (req, res, c) => {
    const user = await readSession(c, req)
    if (!user) return json(res, 200, { user: null })
    // profile/memberId tell the app which Training it is showing (the Template library or one
    // Member's), for the postMessage protocol with the portal.
    const library = user.pumpitMemberId === LIBRARY_ID
    json(res, 200, {
      user: { id: user.id, name: user.name, admin: false },
      actor: user.actor,
      profile: library ? 'library' : 'member',
      ...(library || !user.pumpitMemberId ? {} : { memberId: user.pumpitMemberId })
    })
  },

  // Template library: routine templates are the library profile's saved routines, read the way
  // /api/data reads any user's state. Any staff session may read; member sessions are refused.
  'GET /api/pumpit/templates': async (req, res, c) => {
    const user = await readSession(c, req)
    if (!user) return json(res, 401, { error: 'not signed in' })
    if (user.actor.kind !== 'staff') return json(res, 403, { error: 'staff only' })
    const lib = await c.store.getUserByMember(LIBRARY_ID)
    const state = lib ? await c.store.readState(lib.id) : null
    json(res, 200, buildTemplates(state, await c.store.listPlans()))
  },

  'POST /api/pumpit/templates/plans': async (req, res, c) => {
    const user = await libraryWriter(c, req, res)
    if (!user) return
    const v = await checkedPlan(c, user, readBody(req), false, res)
    if (!v) return
    const plan = { id: 'P-' + randB64(9), ...v }
    await planAudit(c, req, user, 'POST', '/api/pumpit/templates/plans')
    await c.store.insertPlan(plan)
    json(res, 200, { plan: publicPlan(plan) })
  },

  'PUT /api/pumpit/templates/plans/:id': async (req, res, c) => {
    const user = await libraryWriter(c, req, res)
    if (!user) return
    const cur = isPlanId(req.params.id) && (await c.store.getPlan(req.params.id))
    if (!cur) return json(res, 404, { error: 'not found' })
    const v = await checkedPlan(c, user, readBody(req), true, res)
    if (!v) return
    const plan = { ...cur, ...v }
    await planAudit(c, req, user, 'PUT', '/api/pumpit/templates/plans/' + cur.id)
    await c.store.updatePlan(plan)
    json(res, 200, { plan: publicPlan(plan) })
  },

  'DELETE /api/pumpit/templates/plans/:id': async (req, res, c) => {
    const user = await libraryWriter(c, req, res)
    if (!user) return
    if (!isPlanId(req.params.id) || !(await c.store.getPlan(req.params.id)))
      return json(res, 404, { error: 'not found' })
    await planAudit(c, req, user, 'DELETE', '/api/pumpit/templates/plans/' + req.params.id)
    await c.store.deletePlan(req.params.id)
    json(res, 200, { ok: true })
  },

  // What Pump It staff changed in this profile. Newest first; the member's own sessions and
  // staff sessions can both read it.
  'GET /api/pumpit/staff-changes': async (req, res, c) => {
    const user = await readSession(c, req)
    if (!user) return json(res, 401, { error: 'not signed in' })
    json(res, 200, { changes: await c.store.staffChanges(user.id) })
  },

  // The cookie is cleared either way; a logout with no valid session is not worth an entry.
  'POST /api/logout': async (req, res, c) => {
    const user = await readSession(c, req)
    if (user) audit(c, req, 'auth.logout', { user })
    json(res, 200, { ok: true }, { 'Set-Cookie': clearCookie(c) })
  },

  'GET /api/data': async (req, res, c) => {
    const user = await readSession(c, req)
    if (!user) return json(res, 401, { error: 'not signed in' })
    json(res, 200, { state: await c.store.readState(user.id) })
  },

  'PUT /api/data': async (req, res, c) => {
    const user = await readSession(c, req)
    if (!user) return json(res, 401, { error: 'not signed in' })
    const body = await readBody(req)
    if (!body.state || typeof body.state !== 'object')
      return json(res, 400, { error: 'state required' })
    delete body.state.active // in-progress workouts stay device-local
    if (user.actor.kind === 'staff') {
      // Audited BEFORE the write and awaited: if the record cannot be made, the change is refused.
      // A save that changes nothing (the client re-pushes on load) leaves no record.
      const areas = changedAreas(await c.store.readState(user.id), body.state)
      for (const area of areas) {
        await c.store.staffAudit({
          ts: Date.now(),
          userId: user.id,
          staffId: user.actor.id,
          staffName: user.actor.name,
          area,
          method: req.method,
          path: '/api/data'
        })
      }
      if (areas.length) {
        audit(c, req, 'staff.write', {
          user,
          msg: `${user.actor.id} (${user.actor.name}): ${areas.join(', ')}`
        })
      }
    }
    await c.store.writeState(user.id, body.state)
    json(res, 200, { ok: true, ts: body.state._ts || null })
  },

  'GET /api/push/public-key': async (req, res, c) => json(res, 200, { key: c.cfg.VAPID_PUBLIC }),

  'POST /api/push/subscribe': async (req, res, c) => {
    const user = await readSession(c, req)
    if (!user) return json(res, 401, { error: 'not signed in' })
    const body = await readBody(req)
    const sub = body.subscription
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) {
      return json(res, 400, { error: 'invalid subscription' })
    }
    const bad = pushEndpointError(sub.endpoint)
    if (bad) return json(res, 400, { error: bad })
    // Only the two keys the push protocol needs are kept: `sub` is caller-supplied and would
    // otherwise put arbitrary fields into storage that every admin route reads back out.
    const keys = { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }
    await c.store.putSub(user.id, sub.endpoint, keys, MAX_SUBS_PER_USER)
    json(res, 200, { ok: true })
  },

  'POST /api/push/unsubscribe': async (req, res, c) => {
    const user = await readSession(c, req)
    if (!user) return json(res, 401, { error: 'not signed in' })
    const body = await readBody(req)
    await c.store.removeSub(user.id, String(body.endpoint || ''))
    json(res, 200, { ok: true })
  },

  'POST /api/push/test': async (req, res, c) => {
    const user = await readSession(c, req)
    if (!user) return json(res, 401, { error: 'not signed in' })
    await sendPush(c.store, c.cfg, user.id, testPush(user.lang))
    json(res, 200, { ok: true })
  },

  // Upstream holds an in-process setTimeout. Here the deadline goes to a Durable Object alarm,
  // which is the only thing on this platform that can outlive the request that set it.
  'POST /api/push/rest-timer': async (req, res, c) => {
    const user = await readSession(c, req)
    if (!user) return json(res, 401, { error: 'not signed in' })
    const body = await readBody(req)
    const sec = Math.max(1, Math.min(3600, Math.round(+body.seconds || 0)))
    if (!sec) return json(res, 400, { error: 'seconds required' })
    await restTimer(c, user.id).fetch('https://do/schedule', {
      method: 'POST',
      body: JSON.stringify({ userId: user.id, seconds: sec, lang: user.lang })
    })
    json(res, 200, { ok: true })
  },

  'POST /api/push/rest-timer/cancel': async (req, res, c) => {
    const user = await readSession(c, req)
    if (!user) return json(res, 401, { error: 'not signed in' })
    await restTimer(c, user.id).fetch('https://do/cancel', { method: 'POST' })
    json(res, 200, { ok: true })
  },

  // Live-workout heartbeat: client pings while a workout is on screen; { active:false } drops it.
  'POST /api/activity': async (req, res, c) => {
    const user = await readSession(c, req)
    if (!user) return json(res, 401, { error: 'not signed in' })
    const body = await readBody(req)
    if (body.active) {
      await c.store.setPresence(user.id, {
        name: String(body.name || '').slice(0, 60),
        exIdx: +body.exIdx || 0,
        exTotal: +body.exTotal || 0,
        setsDone: +body.setsDone || 0,
        setsTotal: +body.setsTotal || 0,
        startedAt: +body.startedAt || Date.now(),
        updatedAt: Date.now()
      })
    } else await c.store.clearPresence(user.id)
    json(res, 200, { ok: true })
  }
}

/* ---------- template plan writes ---------- */

const publicPlan = p => ({ id: p.id, name: p.name, note: p.note || '', week: p.week })

// The signed-in staff user of a library session, or null after answering 401/403.
async function libraryWriter(c, req, res) {
  const user = await readSession(c, req)
  if (!user) return void json(res, 401, { error: 'not signed in' })
  if (user.actor.kind !== 'staff' || user.pumpitMemberId !== LIBRARY_ID)
    return void json(res, 403, { error: 'only in the Template library' })
  return user
}

// Parsed plan fields (week ids checked against the library's current routines), or null after 400.
async function checkedPlan(c, user, body, partial, res) {
  const state = await c.store.readState(user.id)
  const ids = new Set((state?.routines || []).map(r => r?.id))
  const v = validatePlan(body, ids, { partial })
  if (!v.ok) return void json(res, 400, { error: v.error })
  return v.plan
}

// Audited BEFORE the write and awaited, like PUT /api/data: no record, no change.
async function planAudit(c, req, user, method, path) {
  await c.store.staffAudit({
    ts: Date.now(),
    userId: user.id,
    staffId: user.actor.id,
    staffName: user.actor.name,
    area: 'Weekly plan templates',
    method,
    path
  })
  audit(c, req, 'staff.write', {
    user,
    msg: `${user.actor.id} (${user.actor.name}): Weekly plan templates`
  })
}

const restTimer = (c, userId) => c.env.REST_TIMER.get(c.env.REST_TIMER.idFromName(userId))

/* ---------- node:http shim ---------- */

// The handlers above are written against node's (req, res). Rebuilding them around Request and
// Response would touch every one of them and make each upstream release a manual merge, so the
// two objects are faked instead and the whole table stays a line-for-line comparison.

function json(res, code, obj, extraHeaders) {
  const body = JSON.stringify(obj)
  res.writeHead(code, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    ...(extraHeaders || {})
  })
  res.end(body)
}

function readBody(req) {
  return req._body
}

function makeRes() {
  return {
    _status: 200,
    _headers: {},
    _body: null,
    headersSent: false,
    setHeader(k, v) {
      this._headers[k] = v
    },
    writeHead(code, headers) {
      this._status = code
      if (headers) Object.assign(this._headers, headers)
      this.headersSent = true
      return this
    },
    end(body) {
      if (body != null) this._body = body
    },
    toResponse() {
      return new Response(this._body, { status: this._status, headers: this._headers })
    }
  }
}

// Things only the member should do: they act on the member's own devices, not on their data.
// A staff session is refused rather than letting it subscribe the staff browser to the member's
// push alerts or start the member's rest timer.
const STAFF_REFUSED = new Set([
  'POST /api/push/subscribe',
  'POST /api/push/unsubscribe',
  'POST /api/push/test',
  'POST /api/push/rest-timer',
  'POST /api/push/rest-timer/cancel',
  'POST /api/activity'
])

const notFound = () => Response.json({ error: 'not found' }, { status: 404 })

// `path` is the pathname with BASE_PATH already stripped ("/api/me"), so the route table keeps
// upstream's keys.
async function handle(request, env, ctx, cfg, path) {
  const url = new URL(request.url)
  const res = makeRes()
  // No CORS: the app is same-origin only (the portals frame it from the same host).
  if (request.method === 'OPTIONS') return notFound()

  const key = request.method + ' ' + path
  let handler = routes[key]
  let params = {}
  if (!handler) {
    const m = /^\/api\/pumpit\/templates\/plans\/([^/]+)$/.exec(path)
    if (m) {
      handler = routes[request.method + ' /api/pumpit/templates/plans/:id']
      params = { id: m[1] }
    }
  }
  if (!handler) return notFound()

  const headers = {}
  for (const [k, v] of request.headers) headers[k.toLowerCase()] = v
  const req = { method: request.method, url: path + url.search, headers, params, _body: {} }

  const c = { env, ctx, cfg, store: new Store(env.DB) }

  if (!csrfOk(c, req)) {
    // Logged, not audited: this is reachable without a session, and an entry per attempt would
    // let anyone fill the log.
    console.warn('refused cross-origin', key, 'origin=' + headers.origin)
    return Response.json({ error: 'cross-origin request refused' }, { status: 403 })
  }

  if (request.method === 'POST' || request.method === 'PUT') {
    const text = await request.text()
    if (text.length > MAX_BODY) return Response.json({ error: 'body too large' }, { status: 413 })
    try {
      req._body = text ? JSON.parse(text) : {}
    } catch {
      return Response.json({ error: 'bad json' }, { status: 400 })
    }
  }

  try {
    if (STAFF_REFUSED.has(key)) {
      const u = await readSession(c, req)
      if (u?.actor.kind === 'staff') {
        return Response.json({ error: 'not available in a staff session' }, { status: 403 })
      }
    }
    await handler(req, res, c)
  } catch (e) {
    console.error(key, e)
    if (!res.headersSent) return Response.json({ error: 'server error' }, { status: 500 })
  }
  return res.toResponse()
}

/* ---------- the handoff ---------- */

const redirect = (location, headers = {}) =>
  new Response(null, {
    status: 303,
    headers: { Location: location, 'Cache-Control': 'no-store', ...headers }
  })

// POST <base>/pumpit/handoff — the only way into a session. Every failure is the same 303 to the
// signed-out page, with a reason from a fixed list and nothing else about what went wrong.
export async function handoff(request, env, ctx, cfg) {
  const fail = reason => redirect(`${cfg.BASE_PATH}/pumpit/signed-out?reason=${reason}`)
  const type = (request.headers.get('content-type') || '').toLowerCase()
  if (!type.startsWith('application/x-www-form-urlencoded')) return fail('invalid')
  const text = await request.text()
  if (text.length > MAX_FORM) return fail('invalid')
  const token = new URLSearchParams(text).get('token')

  // The proxy deletes any client-sent copy and sets this from the host it chose; without it
  // (or with anything else) the request did not come through pumpit-master.
  const portal = request.headers.get('x-pumpit-portal') || ''
  const v = await verifyHandoffToken(token, cfg.HANDOFF_SECRET, portal)
  if (!v.ok) return fail(v.reason)
  const { claims } = v

  const store = new Store(env.DB)
  // Burn after every check has passed, so a refused token cannot be used up by an attacker, and
  // before any user is touched, so a replay creates nothing.
  const fresh = await store.burnJti(claims.jti, claims.exp * 1000 + 2 * HANDOFF_SKEW_MS)
  if (!fresh) return fail('replayed')

  const user = await store.upsertMemberUser(claims.sub, claims.name.trim() || 'Member', randB64(12))
  if (!user) return fail('invalid')
  const actor =
    claims.portal === 'staff'
      ? { kind: 'staff', id: claims.staff.id, name: claims.staff.name }
      : { kind: 'member' }
  const c = { env, ctx, cfg, store }
  audit(c, { headers: Object.fromEntries(request.headers) }, 'pumpit.handoff', {
    user,
    msg: actor.kind === 'staff' ? `staff ${actor.id}` : 'member'
  })
  return redirect(`${cfg.BASE_PATH}/`, { 'Set-Cookie': sessionCookie(c, user, actor) })
}

/* ---------- entry points ---------- */

async function route(request, env, ctx) {
  const url = new URL(request.url)
  const cfg = config(env)
  const base = cfg.BASE_PATH
  const p = url.pathname
  if (base && p !== base && !p.startsWith(base + '/')) return notFound()
  if (base && p === base) return redirect(base + '/' + url.search)
  const rel = base ? p.slice(base.length) : p // always starts with "/"

  if (!cfg.SECRET) {
    console.error('SESSION_SECRET is not set — every session would be forgeable. Refusing.')
    return Response.json({ error: 'server misconfigured' }, { status: 500 })
  }

  if (rel === '/pumpit/handoff') {
    if (request.method !== 'POST') return notFound()
    return handoff(request, env, ctx, cfg)
  }
  if (rel === '/pumpit/signed-out') return request.method === 'GET' ? signedOutPage() : notFound()
  if (rel.startsWith('/api/')) return handle(request, env, ctx, cfg, rel)

  // Everything else is the built frontend. The assets binding knows nothing of the prefix, so the
  // request is re-aimed at the unprefixed path (run_worker_first sends all of it here first).
  if (request.method !== 'GET' && request.method !== 'HEAD') return notFound()
  // MEDIA=off: no stills or animations are served at all, so nothing can request them.
  if (!cfg.MEDIA && (rel.startsWith('/img/') || rel.startsWith('/gif/'))) return notFound()
  const inner = new URL(request.url)
  inner.pathname = rel
  const r = await env.ASSETS.fetch(new Request(inner, request))
  // An asset redirect (e.g. /index.html -> /) carries an unprefixed Location; put the prefix back.
  const loc = r.headers.get('location')
  if (loc && loc.startsWith('/')) {
    const out = new Response(r.body, r)
    out.headers.set('location', base + loc)
    return out
  }
  return r
}

export default {
  async fetch(request, env, ctx) {
    try {
      return withSecurityHeaders(await route(request, env, ctx))
    } catch (e) {
      console.error('unhandled', e)
      return withSecurityHeaders(Response.json({ error: 'server error' }, { status: 500 }))
    }
  },

  // Upstream scans every user every 10 seconds. A Cron Trigger fires at most once a minute, so a
  // reminder can land up to ~60s after its target minute instead of ~9s. Only users whose reminder
  // is on and whose minute matches cost a state read; the rest are settled from the users row.
  async scheduled(event, env, ctx) {
    const cfg = config(env)
    const store = new Store(env.DB)

    for (const user of await store.listUsers()) {
      try {
        if (!user.reminder?.on || user.disabled) continue
        const now = userNow(user.reminder.tz || 'UTC')
        if (!now || user.reminder.time !== now.hhmm) continue
        if (user.lastReminder === now.date) continue
        if (!(await store.hasPush(user.id))) continue

        const S = await store.readState(user.id)
        if (!S) continue
        if ((S.workouts || []).some(w => w.d === now.date)) continue
        const rid = effectiveRoutineId(S, now.date)
        if (!rid) continue // rest day — nothing planned
        const routine = (S.routines || []).find(r => r.id === rid)

        // Marked before sending: a push that fails is better than one that repeats every minute
        // for the rest of the hour.
        await store.updateUser(user.id, { lastReminder: now.date })
        await sendPush(store, cfg, user.id, dayReminderPush(S.lang, routine))
      } catch (e) {
        console.error('reminder failed for', user.id, e.message)
      }
    }

    // Housekeeping that upstream does on its own intervals.
    await store.sweepPresence(PRESENCE_TTL)
    await store.sweepExpired()
    if (new Date().getUTCMinutes() === 0 && cfg.AUDIT_ON) {
      await store.compactAudit(cfg.AUDIT_MAX, cfg.AUDIT_DAYS)
    }
  }
}
