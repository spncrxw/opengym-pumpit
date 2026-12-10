/* Integration smoke for the Pump It handoff, against a running `wrangler dev`.

   Signs its own handoff tokens with the TRAINING_HANDOFF_SECRET from .dev.vars (a throwaway
   local value; the real secret is never in a file), then drives the real Worker over HTTP:
   handoff, session cookie, the prefix, the refusals, replay, security headers.

     printf 'SESSION_SECRET=%s\nTRAINING_HANDOFF_SECRET=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .dev.vars
     npx wrangler d1 migrations apply DB --local -c wrangler.dev.jsonc
     npx wrangler dev -c wrangler.dev.jsonc --port 8787 &
     npm run test:handoff                                         */
import crypto from 'node:crypto'
import fs from 'node:fs'

const vars = Object.fromEntries(
  fs
    .readFileSync(process.argv[2] || '.dev.vars', 'utf8')
    .split('\n')
    .filter(l => l.includes('='))
    .map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
)
const SECRET = vars.TRAINING_HANDOFF_SECRET
if (!SECRET) {
  console.error('no TRAINING_HANDOFF_SECRET in .dev.vars')
  process.exit(2)
}
const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8787'
const b64u = x => Buffer.from(JSON.stringify(x)).toString('base64url')
const mint = (over = {}) => {
  const iat = Math.floor(Date.now() / 1000)
  const claims = {
    iss: 'pumpit-api',
    aud: 'opengym',
    sub: 'M-SMOKE' + crypto.randomBytes(3).toString('hex'),
    name: 'Smoke Member',
    portal: 'member',
    iat,
    exp: iat + 60,
    jti: crypto.randomBytes(16).toString('base64url'),
    ...over
  }
  const signing = b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u(claims)
  return signing + '.' + crypto.createHmac('sha256', SECRET).update(signing).digest('base64url')
}
const post = (token, portal = 'member') =>
  fetch(BASE + '/opengym/pumpit/handoff', {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(portal ? { 'x-pumpit-portal': portal } : {})
    },
    body: 'token=' + encodeURIComponent(token)
  })

let pass = 0,
  fail = 0
const ok = (cond, name) => {
  if (cond) pass++
  else {
    fail++
    console.log('FAIL', name)
  }
}

const sub = 'M-SMOKE' + crypto.randomBytes(3).toString('hex')
const tok = mint({ sub })
const r = await post(tok)
ok(r.status === 303 && r.headers.get('location') === '/opengym/', 'handoff 303 to /opengym/')
const cookie = (r.headers.get('set-cookie') || '').split(';')[0]
ok(/Path=\/opengym/.test(r.headers.get('set-cookie') || ''), 'cookie scoped to /opengym')
const me = await (await fetch(BASE + '/opengym/api/me', { headers: { cookie } })).json()
ok(me.user?.name === 'Smoke Member' && me.actor?.kind === 'member', 'session works')

const again = await post(tok)
ok(/reason=replayed/.test(again.headers.get('location') || ''), 'replay refused')
ok(
  /reason=wrong-portal/.test((await post(mint(), 'staff')).headers.get('location') || ''),
  'wrong portal refused'
)
ok(/reason=invalid/.test((await post('a.b.c')).headers.get('location') || ''), 'garbage refused')

const staff = await post(mint({ sub, portal: 'staff', staff: { id: 'S-1', name: 'Sam' } }), 'staff')
const sc = (staff.headers.get('set-cookie') || '').split(';')[0]
ok(staff.status === 303 && /Max-Age=14400/.test(staff.headers.get('set-cookie')), 'staff 4h')
const put = await fetch(BASE + '/opengym/api/data', {
  method: 'PUT',
  headers: { cookie: sc, 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
  body: JSON.stringify({ state: { routines: [{ id: 'r1', name: 'Pull' }] } })
})
ok(put.status === 200, 'staff write ok')
const changes = await (
  await fetch(BASE + '/opengym/api/pumpit/staff-changes', { headers: { cookie } })
).json()
ok(changes.changes?.[0]?.staff === 'Sam' && changes.changes[0].area === 'Routines', 'audit visible')

// ---- Training v2: Template library + templates API ----
const libClaims = {
  sub: 'LIBRARY',
  name: 'Template library',
  portal: 'staff',
  staff: { id: 'S-1', name: 'Sam' }
}
for (const [name, tk] of [
  ['library sub without profile', mint(libClaims)],
  ['profile library with a member sub', mint({ ...libClaims, sub: 'M-X', profile: 'library' })],
  ['profile library on a member portal token', mint({ sub: 'LIBRARY', profile: 'library' })]
]) {
  const portal = name.includes('member portal') ? 'member' : 'staff'
  ok(
    /reason=invalid/.test((await post(tk, portal)).headers.get('location') || ''),
    'library token rule: ' + name
  )
}
const lib = await post(mint({ ...libClaims, profile: 'library' }), 'staff')
ok(lib.status === 303 && lib.headers.get('location') === '/opengym/', 'library handoff 303')
const lc = (lib.headers.get('set-cookie') || '').split(';')[0]
const libMe = await (await fetch(BASE + '/opengym/api/me', { headers: { cookie: lc } })).json()
ok(libMe.profile === 'library' && libMe.actor?.kind === 'staff', 'library session profile')
const J = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }
const T = BASE + '/opengym/api/pumpit/templates'
const libPut = await fetch(BASE + '/opengym/api/data', {
  method: 'PUT',
  headers: { ...J, cookie: lc },
  body: JSON.stringify({
    state: {
      routines: [{ id: 'smk1', name: 'Smoke push', emoji: 'x', ex: [{ id: 'bench', sets: 3 }] }]
    }
  })
})
ok(libPut.status === 200, 'library state write')
const tpl = await (await fetch(T, { headers: { cookie: lc } })).json()
ok(
  tpl.routines?.some(r => r.id === 'smk1' && r.exercises === 1),
  'templates lists library routines'
)
ok((await fetch(T, { headers: { cookie } })).status === 403, 'templates: member session 403')
ok((await fetch(T)).status === 401, 'templates: anonymous 401')
const staffRead = await fetch(T, { headers: { cookie: sc } })
ok(staffRead.status === 200, 'templates: staff member session may read')
const planUrl = T + '/plans'
const mk = (ck, body) =>
  fetch(planUrl, { method: 'POST', headers: { ...J, cookie: ck }, body: JSON.stringify(body) })
ok(
  (await mk(sc, { name: 'P', week: { 1: 'smk1' } })).status === 403,
  'plan write: staff member session 403'
)
ok((await mk(cookie, { name: 'P', week: {} })).status === 403, 'plan write: member session 403')
ok(
  (await mk(lc, { name: 'P', week: { 1: 'nope' } })).status === 400,
  'plan write: unknown routine 400'
)
const made = await mk(lc, { name: 'Smoke plan', note: 'n', week: { 1: 'smk1', 4: 'smk1' } })
const plan = (await made.json()).plan
ok(made.status === 200 && plan?.id && plan.week[4] === 'smk1', 'plan create')
const upd = await fetch(planUrl + '/' + plan.id, {
  method: 'PUT',
  headers: { ...J, cookie: lc },
  body: JSON.stringify({ name: 'Renamed' })
})
ok(upd.status === 200 && (await upd.json()).plan.name === 'Renamed', 'plan rename')
const after = await (await fetch(T, { headers: { cookie: lc } })).json()
ok(
  after.plans.some(p => p.id === plan.id && p.name === 'Renamed'),
  'plan listed'
)
const del = await fetch(planUrl + '/' + plan.id, {
  method: 'DELETE',
  headers: { ...J, cookie: lc }
})
ok(del.status === 200, 'plan delete')
ok(
  (await fetch(planUrl + '/' + plan.id, { method: 'DELETE', headers: { ...J, cookie: lc } }))
    .status === 404,
  'plan delete again 404'
)

for (const p of ['/', '/api/me', '/index.html']) {
  ok((await fetch(BASE + p)).status === 404, 'outside prefix 404: ' + p)
}
const app = await fetch(BASE + '/opengym/')
ok(app.status === 200 && (await app.text()).includes('Pump It Training'), 'app served under prefix')
const csp = app.headers.get('content-security-policy') || ''
ok(csp.includes("frame-ancestors 'self'"), 'CSP frame-ancestors')
ok(app.headers.get('x-robots-tag') === 'noindex', 'noindex')
ok(!app.headers.get('x-frame-options'), 'no X-Frame-Options')
const cfg = await (await fetch(BASE + '/opengym/api/config')).json()
ok(cfg.media === true || cfg.media === false, 'config reports media')
if (cfg.media) {
  const img = await fetch(BASE + '/opengym/img/0001-2gPfomN.jpg')
  ok(img.status === 200, 'media served from the Worker')
}
ok((await fetch(BASE + '/opengym/pumpit/signed-out')).status === 200, 'signed-out page')

console.log(`${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
