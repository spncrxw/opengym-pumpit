import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import worker from '../src/index.js'
import { verifyHandoffToken, changedAreas, CSP } from '../src/pumpit.js'
import { makeDb } from './d1-shim.js'

const SECRET = 'test-handoff-secret-not-real'
const HOST = 'https://members-dev.pumpit.ca'
const b64u = x => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url')

function mint(over = {}, { secret = SECRET, header = { alg: 'HS256', typ: 'JWT' }, now } = {}) {
  const iat = Math.floor((now ?? Date.now()) / 1000)
  const claims = {
    iss: 'pumpit-api',
    aud: 'opengym',
    sub: 'M-TRAINSTF',
    name: 'Mia Member',
    portal: 'member',
    iat,
    exp: iat + 60,
    jti: crypto.randomBytes(16).toString('base64url'),
    ...over
  }
  for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k]
  const signing = b64u(header) + '.' + b64u(claims)
  const sig = crypto.createHmac('sha256', secret).update(signing).digest('base64url')
  return signing + '.' + sig
}

function env(extra = {}) {
  return {
    DB: makeDb(),
    SESSION_SECRET: 'session-secret-for-tests',
    TRAINING_HANDOFF_SECRET: SECRET,
    BASE_PATH: '/opengym',
    ORIGIN: HOST,
    ORIGINS: HOST + ',https://staff-dev.pumpit.ca',
    MEDIA: 'on',
    ASSETS: { fetch: async req => new Response('asset:' + new URL(req.url).pathname) },
    ...extra
  }
}
const ctx = { waitUntil: p => p.catch?.(() => {}) }

const handoff = (e, token, { portal = 'member', host = HOST, type } = {}) =>
  worker.fetch(
    new Request(host + '/opengym/pumpit/handoff', {
      method: 'POST',
      headers: {
        'content-type': type ?? 'application/x-www-form-urlencoded',
        ...(portal ? { 'x-pumpit-portal': portal } : {})
      },
      body: 'token=' + encodeURIComponent(token)
    }),
    e,
    ctx
  )

const reasonOf = r => new URL(r.headers.get('location'), HOST).searchParams.get('reason')
const cookieOf = r => (r.headers.get('set-cookie') || '').split(';')[0]
const call = (e, method, path, cookie, body, host = HOST) =>
  worker.fetch(
    new Request(host + path, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
        'sec-fetch-site': 'same-origin'
      },
      body: body ? JSON.stringify(body) : undefined
    }),
    e,
    ctx
  )

test('a good member token opens a session and 303s to /opengym/', async () => {
  const e = env()
  const r = await handoff(e, mint())
  assert.equal(r.status, 303)
  assert.equal(r.headers.get('location'), '/opengym/')
  const sc = r.headers.get('set-cookie')
  assert.match(sc, /Path=\/opengym;/)
  assert.match(sc, /HttpOnly/)
  assert.match(sc, /Secure/)
  assert.match(sc, /SameSite=Lax/)
  const me = await (await call(e, 'GET', '/opengym/api/me', cookieOf(r))).json()
  assert.equal(me.user.name, 'Mia Member')
  assert.deepEqual(me.actor, { kind: 'member' })
})

test('find-or-create: same member = same user, name refreshed; portal does not matter', async () => {
  const e = env()
  const a = await handoff(e, mint())
  const b = await handoff(e, mint({ name: 'Mia Renamed' }))
  const s = await handoff(
    e,
    mint({ name: 'Mia Renamed', portal: 'staff', staff: { id: 'S-1', name: 'Sam Staff' } }),
    { portal: 'staff', host: 'https://staff-dev.pumpit.ca' }
  )
  assert.equal(s.status, 303)
  assert.equal(s.headers.get('location'), '/opengym/')
  const n = e.DB.raw.prepare('SELECT COUNT(*) n FROM users').get().n
  assert.equal(n, 1)
  const me = await (await call(e, 'GET', '/opengym/api/me', cookieOf(b))).json()
  assert.equal(me.user.name, 'Mia Renamed')
  const me0 = await (await call(e, 'GET', '/opengym/api/me', cookieOf(a))).json()
  assert.equal(me0.user.id, me.user.id)
})

test('staff session: actor recorded, capped at 4 h, writes audited', async () => {
  const e = env()
  const r = await handoff(
    e,
    mint({ portal: 'staff', staff: { id: 'S-1', name: 'Sam: Staff.Name' } }),
    { portal: 'staff', host: 'https://staff-dev.pumpit.ca' }
  )
  assert.equal(r.status, 303)
  assert.match(r.headers.get('set-cookie'), /Max-Age=14400/)
  const ck = cookieOf(r)
  const staffHost = 'https://staff-dev.pumpit.ca'
  const me = await (await call(e, 'GET', '/opengym/api/me', ck, null, staffHost)).json()
  assert.deepEqual(me.actor, { kind: 'staff', id: 'S-1', name: 'Sam: Staff.Name' })

  const put = state => call(e, 'PUT', '/opengym/api/data', ck, { state }, staffHost)
  assert.equal((await put({ routines: [{ id: 'r1' }], theme: 'dark' })).status, 200)
  assert.equal((await put({ routines: [{ id: 'r1' }], theme: 'dark' })).status, 200) // no change
  const rows = e.DB.raw.prepare('SELECT * FROM staff_audit ORDER BY id').all()
  assert.deepEqual(rows.map(x => x.area).sort(), ['Routines', 'Settings'])
  assert.equal(rows[0].staff_id, 'S-1')
  assert.equal(rows[0].staff_name, 'Sam: Staff.Name')

  // The member reads it back from their own session.
  const m = await handoff(e, mint())
  const ch = await (await call(e, 'GET', '/opengym/api/pumpit/staff-changes', cookieOf(m))).json()
  assert.equal(ch.changes.length, 2)
  assert.equal(ch.changes[0].staff, 'Sam: Staff.Name')

  // A member session's own writes are not "staff changes".
  await call(e, 'PUT', '/opengym/api/data', cookieOf(m), { state: { workouts: [{ d: 'x' }] } })
  assert.equal(e.DB.raw.prepare('SELECT COUNT(*) n FROM staff_audit').get().n, 2)

  // Staff cannot touch the member's push subscriptions or presence.
  for (const p of [
    '/opengym/api/push/subscribe',
    '/opengym/api/push/rest-timer',
    '/opengym/api/activity'
  ]) {
    assert.equal((await call(e, 'POST', p, ck, {}, staffHost)).status, 403)
  }
})

test('member session lasts SESSION_DAYS (default 90)', async () => {
  const r = await handoff(env(), mint())
  assert.match(r.headers.get('set-cookie'), new RegExp('Max-Age=' + 90 * 86400))
})

test('refusals: bad signature, wrong secret, tampered claims', async () => {
  const e = env()
  assert.equal(reasonOf(await handoff(e, mint({}, { secret: 'other' }))), 'invalid')
  const good = mint()
  const [h, , sig] = good.split('.')
  const forged =
    h +
    '.' +
    b64u({
      iss: 'pumpit-api',
      aud: 'opengym',
      sub: 'M-OTHER',
      name: 'X',
      portal: 'member',
      iat: 1,
      exp: 99999999999,
      jti: 'a'.repeat(22)
    }) +
    '.' +
    sig
  assert.equal(reasonOf(await handoff(e, forged)), 'invalid')
  assert.equal(reasonOf(await handoff(e, 'not.a.token')), 'invalid')
  assert.equal(reasonOf(await handoff(e, '')), 'invalid')
  assert.equal(e.DB.raw.prepare('SELECT COUNT(*) n FROM users').get().n, 0)
})

test('refusals: alg other than HS256 (none, HS512)', async () => {
  const e = env()
  assert.equal(
    reasonOf(await handoff(e, mint({}, { header: { alg: 'HS512', typ: 'JWT' } }))),
    'invalid'
  )
  const none = b64u({ alg: 'none' }) + '.' + mint().split('.')[1] + '.'
  assert.equal(reasonOf(await handoff(e, none)), 'invalid')
})

test('refusals: iss, aud, missing claims', async () => {
  const e = env()
  assert.equal(reasonOf(await handoff(e, mint({ iss: 'someone-else' }))), 'invalid')
  assert.equal(reasonOf(await handoff(e, mint({ aud: 'other' }))), 'invalid')
  assert.equal(reasonOf(await handoff(e, mint({ sub: undefined }))), 'invalid')
  assert.equal(reasonOf(await handoff(e, mint({ jti: undefined }))), 'invalid')
  assert.equal(reasonOf(await handoff(e, mint({ portal: 'staff' }))), 'invalid') // staff without staff
})

test('refusals: expired (beyond 30 s skew) but accepted within skew', async () => {
  const e = env()
  const old = Date.now() - 100_000
  assert.equal(reasonOf(await handoff(e, mint({}, { now: old }))), 'expired')
  const slightly = Date.now() - 80_000 // exp = now-20s, inside the skew
  assert.equal((await handoff(e, mint({}, { now: slightly }))).headers.get('location'), '/opengym/')
})

test('refusals: iat in the future beyond skew', async () => {
  const e = env()
  assert.equal(reasonOf(await handoff(e, mint({}, { now: Date.now() + 120_000 }))), 'invalid')
  assert.equal(
    (await handoff(e, mint({}, { now: Date.now() + 10_000 }))).headers.get('location'),
    '/opengym/'
  )
})

test('refusals: portal must equal x-pumpit-portal (both directions, and when absent)', async () => {
  const e = env()
  const staffTok = () => mint({ portal: 'staff', staff: { id: 'S-1', name: 'Sam' } })
  assert.equal(reasonOf(await handoff(e, staffTok(), { portal: 'member' })), 'wrong-portal')
  assert.equal(reasonOf(await handoff(e, mint(), { portal: 'staff' })), 'wrong-portal')
  assert.equal(reasonOf(await handoff(e, mint(), { portal: null })), 'wrong-portal')
  assert.equal(reasonOf(await handoff(e, mint(), { portal: 'bogus' })), 'wrong-portal')
  assert.equal(e.DB.raw.prepare('SELECT COUNT(*) n FROM handoff_jti').get().n, 0) // not burned
})

test('replay: the second use of a token is refused, and creates no session', async () => {
  const e = env()
  const t = mint()
  const a = await handoff(e, t)
  assert.equal(a.headers.get('location'), '/opengym/')
  const b = await handoff(e, t)
  assert.equal(b.status, 303)
  assert.equal(reasonOf(b), 'replayed')
  assert.equal(b.headers.get('set-cookie'), null)
})

test('jti rows are swept after expiry', async () => {
  const e = env()
  await handoff(e, mint())
  e.DB.raw.prepare('UPDATE handoff_jti SET exp = 1').run()
  await handoff(e, mint())
  assert.equal(e.DB.raw.prepare('SELECT COUNT(*) n FROM handoff_jti').get().n, 1)
})

test('refusals: GET, JSON body, missing secret', async () => {
  const e = env()
  const get = await worker.fetch(new Request(HOST + '/opengym/pumpit/handoff'), e, ctx)
  assert.equal(get.status, 404)
  assert.equal(reasonOf(await handoff(e, mint(), { type: 'application/json' })), 'invalid')
  const noSecret = env({ TRAINING_HANDOFF_SECRET: '' })
  assert.equal(reasonOf(await handoff(noSecret, mint())), 'invalid')
})

test('signed-out page renders for every reason without reflecting it', async () => {
  const r = await worker.fetch(
    new Request(HOST + '/opengym/pumpit/signed-out?reason=<script>x</script>'),
    env(),
    ctx
  )
  assert.equal(r.status, 200)
  const html = await r.text()
  assert.match(html, /Open Training again from the portal/)
  assert.ok(!html.includes('<script>x'))
})

test('everything outside /opengym is 404; /opengym redirects to /opengym/', async () => {
  const e = env()
  for (const p of ['/', '/api/me', '/opengymx/', '/index.html', '/img/1.jpg'])
    assert.equal((await worker.fetch(new Request(HOST + p), e, ctx)).status, 404, p)
  const r = await worker.fetch(new Request(HOST + '/opengym'), e, ctx)
  assert.equal(r.headers.get('location'), '/opengym/')
})

test('the other ways in are gone', async () => {
  const e = env()
  const gone = [
    ['POST', '/api/register/options'],
    ['POST', '/api/register/verify'],
    ['POST', '/api/login/options'],
    ['POST', '/api/login/verify'],
    ['POST', '/api/pair/create'],
    ['POST', '/api/pair/redeem'],
    ['POST', '/api/logout/all'],
    ['GET', '/api/admin/users'],
    ['GET', '/api/admin/user?id=x'],
    ['POST', '/api/admin/user/disable'],
    ['GET', '/api/admin/invites'],
    ['POST', '/api/admin/invites/new'],
    ['POST', '/api/admin/invites/revoke'],
    ['GET', '/api/admin/audit'],
    ['POST', '/api/admin/audit/clear'],
    ['DELETE', '/api/account'],
    ['DELETE', '/api/me']
  ]
  for (const [m, p] of gone) {
    const r = await call(e, m, '/opengym' + p, null, m === 'GET' ? null : {})
    assert.equal(r.status, 404, m + ' ' + p)
  }
  // And a bearer token is not a credential.
  const t = await handoff(e, mint())
  const value = cookieOf(t).split('=').slice(1).join('=')
  const r = await worker.fetch(
    new Request(HOST + '/opengym/api/me', { headers: { authorization: 'Bearer ' + value } }),
    e,
    ctx
  )
  assert.equal((await r.json()).user, null)
})

test('a cookie without a valid actor, or a forged one, is not a session', async () => {
  const e = env()
  const t = await handoff(e, mint())
  const value = cookieOf(t).split('=').slice(1).join('=')
  const [payload] = [value.slice(0, value.lastIndexOf('.'))]
  const parts = payload.split(':')
  parts[3] = 's' + b64u({ id: 'S-9', name: 'Evil' })
  const forged = parts.join(':') + '.' + value.slice(value.lastIndexOf('.') + 1)
  const r = await call(e, 'GET', '/opengym/api/me', cookieOf(t).split('=')[0] + '=' + forged)
  assert.equal((await r.json()).user, null)
})

test('cross-origin writes are refused', async () => {
  const e = env()
  const t = await handoff(e, mint())
  const r = await worker.fetch(
    new Request(HOST + '/opengym/api/data', {
      method: 'PUT',
      headers: {
        cookie: cookieOf(t),
        'content-type': 'application/json',
        'sec-fetch-site': 'cross-site'
      },
      body: JSON.stringify({ state: {} })
    }),
    e,
    ctx
  )
  assert.equal(r.status, 403)
})

test('security headers on every kind of response', async () => {
  const e = env()
  const urls = [
    '/opengym/',
    '/opengym/api/config',
    '/opengym/pumpit/signed-out',
    '/opengym/nothing/here.js',
    '/nope',
    '/opengym/api/nope'
  ]
  for (const u of urls) {
    const r = await worker.fetch(new Request(HOST + u), e, ctx)
    assert.equal(r.headers.get('content-security-policy'), CSP, u)
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'self'/)
    assert.equal(r.headers.get('x-robots-tag'), 'noindex', u)
    assert.equal(r.headers.get('x-frame-options'), null, u)
  }
  const h = await handoff(e, mint())
  assert.equal(h.headers.get('x-robots-tag'), 'noindex')
})

test('assets are served with the prefix stripped; MEDIA=off hides stills and animations', async () => {
  const on = env()
  assert.equal(
    await (await worker.fetch(new Request(HOST + '/opengym/img/0001.jpg'), on, ctx)).text(),
    'asset:/img/0001.jpg'
  )
  assert.equal(
    await (await worker.fetch(new Request(HOST + '/opengym/'), on, ctx)).text(),
    'asset:/'
  )
  const off = env({ MEDIA: 'off' })
  assert.equal(
    (await worker.fetch(new Request(HOST + '/opengym/img/0001.jpg'), off, ctx)).status,
    404
  )
  assert.equal(
    (await worker.fetch(new Request(HOST + '/opengym/gif/0001.gif'), off, ctx)).status,
    404
  )
  assert.equal(
    (await (await worker.fetch(new Request(HOST + '/opengym/api/config'), off, ctx)).json()).media,
    false
  )
  assert.equal(
    (await (await worker.fetch(new Request(HOST + '/opengym/api/config'), on, ctx)).json()).media,
    true
  )
})

test('logout clears the cookie on the same path', async () => {
  const e = env()
  const t = await handoff(e, mint())
  const r = await call(e, 'POST', '/opengym/api/logout', cookieOf(t), {})
  assert.match(r.headers.get('set-cookie'), /Max-Age=0/)
  assert.match(r.headers.get('set-cookie'), /Path=\/opengym;/)
})

test('verifyHandoffToken: constant inputs', async () => {
  assert.equal((await verifyHandoffToken(mint(), SECRET, 'member')).ok, true)
  assert.equal((await verifyHandoffToken(mint(), '', 'member')).ok, false)
  assert.equal((await verifyHandoffToken(undefined, SECRET, 'member')).ok, false)
})

test('changedAreas', () => {
  assert.deepEqual(changedAreas({ a: 1 }, { a: 1 }), [])
  assert.deepEqual(changedAreas(null, { routines: [1], week: { 1: 'x' } }).sort(), [
    'Routines',
    'Weekly plan'
  ])
  assert.deepEqual(changedAreas({ _ts: 1, active: 1 }, { _ts: 2 }), [])
  assert.deepEqual(changedAreas({ lang: 'en' }, { lang: 'fr' }), ['Settings'])
})
