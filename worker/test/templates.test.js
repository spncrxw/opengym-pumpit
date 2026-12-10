import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import worker from '../src/index.js'
import { verifyHandoffToken, validatePlan, buildTemplates } from '../src/pumpit.js'
import { makeDb } from './d1-shim.js'

const SECRET = 'test-handoff-secret-not-real'
const STAFF = 'https://staff-dev.pumpit.ca'
const MEMBERS = 'https://members-dev.pumpit.ca'
const b64u = x => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url')

function mint(over = {}) {
  const iat = Math.floor(Date.now() / 1000)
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
  const signing = b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u(claims)
  return signing + '.' + crypto.createHmac('sha256', SECRET).update(signing).digest('base64url')
}
const libTok = (over = {}) =>
  mint({
    sub: 'LIBRARY',
    name: 'Template library',
    portal: 'staff',
    staff: { id: 'S-1', name: 'Sam Staff' },
    profile: 'library',
    ...over
  })

const env = () => ({
  DB: makeDb(),
  SESSION_SECRET: 'session-secret-for-tests',
  TRAINING_HANDOFF_SECRET: SECRET,
  BASE_PATH: '/opengym',
  ORIGIN: MEMBERS,
  ORIGINS: MEMBERS + ',' + STAFF,
  MEDIA: 'on',
  ASSETS: { fetch: async req => new Response('asset:' + new URL(req.url).pathname) }
})
const ctx = { waitUntil: p => p.catch?.(() => {}) }

const handoff = (e, token, portal = 'staff') =>
  worker.fetch(
    new Request((portal === 'staff' ? STAFF : MEMBERS) + '/opengym/pumpit/handoff', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-pumpit-portal': portal
      },
      body: 'token=' + encodeURIComponent(token)
    }),
    e,
    ctx
  )
const cookieOf = r => (r.headers.get('set-cookie') || '').split(';')[0]
const reasonOf = r => new URL(r.headers.get('location'), MEMBERS).searchParams.get('reason')
const call = (e, host, method, path, cookie, body, extra = {}) =>
  worker.fetch(
    new Request(host + '/opengym' + path, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
        'sec-fetch-site': 'same-origin',
        ...extra
      },
      body: body ? JSON.stringify(body) : undefined
    }),
    e,
    ctx
  )

const ROUTINES = [
  {
    id: 'rA',
    name: 'Push',
    emoji: 'x',
    ex: [
      { id: 'cx1', sets: 3 },
      { id: 'bench', sets: 3 }
    ]
  },
  { id: 'rB', name: 'Pull', emoji: 'y', ex: [{ id: 'row', sets: 3 }] }
]
const CUSTOM = [
  { id: 'cx1', n: 'Sled push', bp: 'legs' },
  { id: 'cx2', n: 'Unused', bp: 'arms' }
]

async function openLibrary(e) {
  const r = await handoff(e, libTok())
  assert.equal(r.status, 303)
  assert.equal(r.headers.get('location'), '/opengym/')
  return cookieOf(r)
}
async function seedLibrary(e, lib) {
  const put = await call(e, STAFF, 'PUT', '/api/data', lib, {
    state: { routines: ROUTINES, customEx: CUSTOM }
  })
  assert.equal(put.status, 200)
}

test('library token: accepted only as sub LIBRARY + portal staff + profile library', async () => {
  const e = env()
  const ok = await verifyHandoffToken(libTok(), SECRET, 'staff')
  assert.equal(ok.ok, true)
  assert.equal(ok.claims.profile, 'library')
  const bad = async (t, portal = 'staff') =>
    assert.deepEqual(await verifyHandoffToken(t, SECRET, portal), { ok: false, reason: 'invalid' })
  await bad(libTok({ sub: 'M-OTHER' })) // profile library, wrong sub
  await bad(libTok({ profile: undefined })) // sub LIBRARY without the profile
  await bad(libTok({ profile: 'member' }))
  await bad(libTok({ portal: 'member', staff: undefined }), 'member') // portal must be staff
  await bad(mint({ sub: 'LIBRARY' }), 'member') // member token for LIBRARY
  await bad(mint({ profile: 'library' }), 'member') // member token claiming library
  // a library token on the member host is refused by the portal check, not accepted
  assert.equal((await verifyHandoffToken(libTok(), SECRET, 'member')).reason, 'wrong-portal')
  // through the handoff route
  assert.equal(reasonOf(await handoff(e, libTok({ sub: 'M-X' }))), 'invalid')
  assert.equal(reasonOf(await handoff(e, libTok({ profile: undefined }))), 'invalid')
  assert.equal(reasonOf(await handoff(e, libTok(), 'member')), 'wrong-portal')
})

test('library session: opens the one LIBRARY user, reports its profile', async () => {
  const e = env()
  const lib = await openLibrary(e)
  const me = await (await call(e, STAFF, 'GET', '/api/me', lib)).json()
  assert.equal(me.profile, 'library')
  assert.equal(me.memberId, undefined)
  assert.equal(me.user.name, 'Template library')
  assert.equal(me.actor.kind, 'staff')
  await openLibrary(e)
  assert.equal(
    e.DB.raw.prepare("SELECT COUNT(*) n FROM users WHERE pumpit_member_id = 'LIBRARY'").get().n,
    1
  )
  const m = await handoff(e, mint({ sub: 'M-ONE' }), 'member')
  const mm = await (await call(e, MEMBERS, 'GET', '/api/me', cookieOf(m))).json()
  assert.equal(mm.profile, 'member')
  assert.equal(mm.memberId, 'M-ONE')
})

test('templates GET: staff sessions read; member sessions and anonymous are refused', async () => {
  const e = env()
  const lib = await openLibrary(e)
  assert.deepEqual(await (await call(e, STAFF, 'GET', '/api/pumpit/templates', lib)).json(), {
    routines: [],
    customEx: [],
    plans: []
  })
  await seedLibrary(e, lib)
  const t = await (await call(e, STAFF, 'GET', '/api/pumpit/templates', lib)).json()
  assert.deepEqual(
    t.routines.map(r => [r.id, r.name, r.emoji, r.exercises]),
    [
      ['rA', 'Push', 'x', 2],
      ['rB', 'Pull', 'y', 1]
    ]
  )
  assert.deepEqual(t.routines[0].routine, ROUTINES[0])
  assert.deepEqual(t.customEx, [CUSTOM[0]]) // only what the routines reference

  // a staff session on a Member reads the same library
  const sm = await handoff(e, mint({ portal: 'staff', staff: { id: 'S-2', name: 'Sue' } }))
  const asMember = await call(e, STAFF, 'GET', '/api/pumpit/templates', cookieOf(sm))
  assert.equal(asMember.status, 200)
  assert.equal((await asMember.json()).routines.length, 2)

  const mem = cookieOf(await handoff(e, mint({ sub: 'M-PLAIN' }), 'member'))
  assert.equal((await call(e, MEMBERS, 'GET', '/api/pumpit/templates', mem)).status, 403)
  assert.equal((await call(e, STAFF, 'GET', '/api/pumpit/templates', null)).status, 401)
})

test('plan writes: only in the library session; week ids validated; CRUD; audited', async () => {
  const e = env()
  const lib = await openLibrary(e)
  await seedLibrary(e, lib)
  const post = (b, ck = lib) => call(e, STAFF, 'POST', '/api/pumpit/templates/plans', ck, b)

  // not allowed outside the library
  const sm = cookieOf(
    await handoff(e, mint({ portal: 'staff', staff: { id: 'S-2', name: 'Sue' } }))
  )
  const mem = cookieOf(await handoff(e, mint({ sub: 'M-PLAIN' }), 'member'))
  assert.equal((await post({ name: 'X', week: {} }, sm)).status, 403)
  assert.equal(
    (await call(e, MEMBERS, 'POST', '/api/pumpit/templates/plans', mem, { name: 'X', week: {} }))
      .status,
    403
  )
  assert.equal((await post({ name: 'X', week: {} }, null)).status, 401)

  // validation
  assert.equal((await post({ name: '', week: {} })).status, 400)
  assert.equal((await post({ name: 'X', week: { 1: 'nope' } })).status, 400)
  assert.equal((await post({ name: 'X', week: { 7: 'rA' } })).status, 400)
  assert.equal((await post({ name: 'X', week: { a: 'rA' } })).status, 400)
  assert.equal((await post({ name: 'X', week: ['rA'] })).status, 400)
  assert.equal((await post({ name: 'X' })).status, 400)

  // create
  const c = await post({ name: ' PPL ', note: 'three days', week: { 1: 'rA', 3: 'rB', 0: 'rA' } })
  assert.equal(c.status, 200)
  const { plan } = await c.json()
  assert.match(plan.id, /^P-[A-Za-z0-9_-]+$/)
  assert.deepEqual(plan, {
    id: plan.id,
    name: 'PPL',
    note: 'three days',
    week: { 0: 'rA', 1: 'rA', 3: 'rB' }
  })
  const url = '/api/pumpit/templates/plans/' + plan.id
  const put = b => call(e, STAFF, 'PUT', url, lib, b)

  // partial update keeps the rest; unknown routine refused
  assert.equal((await put({ name: 'Renamed' })).status, 200)
  assert.equal((await put({ week: { 2: 'ghost' } })).status, 400)
  const u = await (await put({ week: { 2: 'rB' } })).json()
  assert.deepEqual(u.plan, { id: plan.id, name: 'Renamed', note: 'three days', week: { 2: 'rB' } })
  assert.equal((await call(e, STAFF, 'PUT', url, sm, { name: 'Z' })).status, 403)
  assert.equal(
    (await call(e, STAFF, 'PUT', '/api/pumpit/templates/plans/P-missing', lib, { name: 'Z' }))
      .status,
    404
  )

  // a plan whose routine is later deleted from the library reads without that day
  const list = async () =>
    (await (await call(e, STAFF, 'GET', '/api/pumpit/templates', lib)).json()).plans
  assert.deepEqual(
    (await list()).map(p => p.week),
    [{ 2: 'rB' }]
  )
  await call(e, STAFF, 'PUT', '/api/data', lib, { state: { routines: [ROUTINES[0]] } })
  assert.deepEqual((await list())[0].week, {})

  // delete
  assert.equal((await call(e, STAFF, 'DELETE', url, sm)).status, 403)
  assert.equal((await call(e, STAFF, 'DELETE', url, lib)).status, 200)
  assert.equal((await call(e, STAFF, 'DELETE', url, lib)).status, 404)
  assert.deepEqual(await list(), [])

  // audited with the actor, against the library profile
  const rows = e.DB.raw
    .prepare("SELECT * FROM staff_audit WHERE area = 'Weekly plan templates' ORDER BY id")
    .all()
  assert.deepEqual(
    rows.map(r => r.method),
    ['POST', 'PUT', 'PUT', 'DELETE']
  )
  assert.ok(rows.every(r => r.staff_id === 'S-1' && r.staff_name === 'Sam Staff'))

  // same CSRF rule as every other write
  const cross = await call(
    e,
    STAFF,
    'POST',
    '/api/pumpit/templates/plans',
    lib,
    { name: 'x' },
    {
      'sec-fetch-site': 'cross-site'
    }
  )
  assert.equal(cross.status, 403)
})

test('plan helpers', () => {
  const ids = new Set(['a'])
  assert.equal(validatePlan({ name: 'n', week: { 6: 'a' } }, ids).ok, true)
  assert.equal(validatePlan({ name: 'n'.repeat(81), week: {} }, ids).ok, false)
  assert.equal(validatePlan({ name: 'n', note: 5, week: {} }, ids).ok, false)
  assert.equal(validatePlan(null, ids).ok, false)
  assert.deepEqual(buildTemplates(null, []), { routines: [], customEx: [], plans: [] })
})
