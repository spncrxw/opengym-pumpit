# Pump It Training (fork of openGym)

This is **`spncrxw/opengym-pumpit`**, Pump It's public fork of [openGym](https://github.com/rcnsh/opengym)
(itself a Cloudflare port of [openGym](https://gitlab.com/DuarteSantos8/opengym) by Duarte Santos),
branded **Pump It Training**. It is **AGPL-3.0-or-later** and the complete source of what runs is
this repository (also linked from the app's Settings, "Source code"). Pump It's own code lives
elsewhere and holds none of this; this repo holds none of Pump It's.

**What it is.** One Cloudflare Worker + D1, serving the app and its API only under **`/opengym/`**
(everything else is 404). Each Pump It Member gets a Training profile (plan, routines, workouts,
body weight). Members open it from the member portal, and staff can open and edit a Member's
profile from the staff portal. It is framed same-origin by the portals (`frame-ancestors 'self'`).

**The only way in is the handoff.** Passkey, password, guest, invite and pairing sign-up/sign-in,
account deletion and the admin dashboard are all switched off (the routes answer 404 and the UI is
gone). A portal page POSTs a short-lived token to `POST /opengym/pumpit/handoff`:

- a compact JWS, **HS256** over `TRAINING_HANDOFF_SECRET`, minted by `pumpit-api`; claims `iss`
  `pumpit-api`, `aud` `opengym`, `sub` (Member ID), `name`, `portal` (`member` | `staff`), `staff`
  `{id,name}` (staff only), `iat`, `exp` (60 s), `jti`;
- checked with WebCrypto (constant-time MAC compare): `alg` pinned to HS256, `iss`, `aud`, `exp`
  (30 s skew), `iat` not in the future, and `portal` equal to the `x-pumpit-portal` header that
  pumpit-master sets (a staff token never opens a session on the member host, nor the reverse);
- `jti` is burned in D1 (`handoff_jti`, single use, swept after expiry): a replay is refused;
- the user is found or created by `pumpit_member_id` (name refreshed each time) and a session
  starts, recording the **actor** (`member`, or `staff` with id and name). Member sessions follow
  `SESSION_DAYS` (90); **staff sessions last at most 4 hours**;
- answer `303 /opengym/`. Any failure: `303 /opengym/pumpit/signed-out?reason=expired|invalid|wrong-portal|replayed`,
  a page that only says "Open Training again from the portal".

A staff session shows a fixed banner (*Staff: NAME is editing MEMBER's Training*), is refused the
member's push/presence routes, and **every write is audited** (`staff_audit`, written before the
change is applied) with the staff member. Members see them under Settings, *Changes by Pump It
staff* (`GET /opengym/api/pumpit/staff-changes`). The session cookie is
`Path=/opengym; Secure; HttpOnly; SameSite=Lax`, and every response carries a
`Content-Security-Policy` (with `frame-ancestors 'self'`) and `X-Robots-Tag: noindex`.

**Template library (Training v2).** A handoff with `profile: "library"` (only with `sub: "LIBRARY"`
and `portal: "staff"`; either alone is `invalid`) opens the one shared library profile
(`pumpit_member_id = 'LIBRARY'`); its routines are the routine templates, and the banner reads
*Staff: NAME is editing the Template library*. Weekly plan templates live in D1 (`training_plans`).
JSON API, staff sessions only (member sessions 403): `GET /opengym/api/pumpit/templates`, and in a
library session `POST /opengym/api/pumpit/templates/plans`, `PUT|DELETE .../plans/{id}`.
The framing portal talks to the app with `postMessage` (same origin, parent window only):
`pumpit:import` in (staff session on a Member only), `pumpit:imported` / `pumpit:ready` /
`pumpit:library-changed` out.

**Exercise media** is off in Pump It's deployment (`MEDIA=off`, built with `MEDIA_FETCH=0`): its licence is unsettled (NOTICE.md). It is never hotlinked. When licensed, `npm run build:pumpit` copies the 180 px stills and
animations from the pinned `hasaneyldrm/exercises-dataset` commit into the build
(`scripts/fetch-pumpit-media.sh`; **not committed**: see [NOTICE.md](NOTICE.md), the media is
third-party and not AGPL) and the Worker serves them as static assets at `/opengym/img/*` and
`/opengym/gif/*` (1,324 stills ~11 MB and 1,324 animations ~125 MB; largest file 227 KB, far inside
the 20,000-file / 25 MiB limits). `MEDIA=off` stops serving them and the app shows its text /
muscle-map view with no media requests at all.

**How it is deployed (dev).** Worker `opengym-dev`, D1 database `opengym-dev`
([`wrangler.dev.jsonc`](wrangler.dev.jsonc)): no route, `workers_dev: false`,
`preview_urls: false`. The **only** way to reach it is the `TRAINING` service binding on
`pumpit-master-dev`, which forwards `/opengym` and `/opengym/*` from `members-dev.pumpit.ca` and
`staff-dev.pumpit.ca` unchanged, adding `x-pumpit-portal` and `x-pumpit-environment`.

```bash
npm ci
npm run build:pumpit                         # frontend + media -> frontend/dist
npx wrangler d1 create opengym-dev           # paste the id into wrangler.dev.jsonc
npm run deploy:dev                           # migrations, then wrangler deploy -c wrangler.dev.jsonc
```

| Vars (`wrangler.dev.jsonc`) | Value |
| --- | --- |
| `BASE_PATH` | `/opengym` |
| `MEDIA` | `off` (default for Pump It, until the media is licensed; `on` serves it) |
| `ORIGIN` / `ORIGINS` | `https://members-dev.pumpit.ca` / that and `https://staff-dev.pumpit.ca` (cookie `Secure` flag and the CSRF fallback) |
| `RP_ID`, `RP_NAME`, `VAPID_SUBJECT` | kept for the port's config; passkeys are unused |

| Secrets (`wrangler secret put NAME -c wrangler.dev.jsonc`) | Notes |
| --- | --- |
| `TRAINING_HANDOFF_SECRET` | same value as on `pumpit-api-dev`; required (without it every handoff is refused) |
| `SESSION_SECRET` | `openssl rand -hex 32`; required (the Worker refuses to answer without it) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | optional; only for rest-timer / reminder push |

Local: `cp .dev.vars.example .dev.vars` (throwaway values), `npx wrangler d1 migrations apply DB --local -c wrangler.dev.jsonc`,
`npx wrangler dev -c wrangler.dev.jsonc`, then `npm run test:handoff` (signs its own tokens).
`npm test` runs the Worker unit tests (every handoff refusal and replay); `cd frontend && npm test` the frontend's.

The rest of this file is the openGym port's own README. Where it mentions passkeys, invites, the
admin dashboard, `instance.jsonc` or the Deploy button, read it as upstream history: they do not
apply to this fork.

---

# openGym on Cloudflare

A Cloudflare port of [openGym](https://gitlab.com/DuarteSantos8/opengym) by Duarte Santos, a
self-hosted gym and body-weight tracker. This fork runs the same app as one Cloudflare Worker with
D1, instead of upstream's Node server and Docker Compose stack.

- Upstream: <https://gitlab.com/DuarteSantos8/opengym> (the original project, its issues, its
  demo site and its Android APK)
- Licence: [AGPL-3.0-or-later](LICENSE), same as upstream. Third-party notices, including the
  exercise media, are in [NOTICE.md](NOTICE.md).
- Full feature list and the previous README: [docs/UPSTREAM_README.md](docs/UPSTREAM_README.md)

<!-- TODO: add screenshot/GIF at docs/screenshot.png -->
<!-- <img src="docs/screenshot.png" alt="openGym running on Cloudflare" width="720"> -->

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/rcnsh/opengym)

## What differs from upstream

| Upstream | This fork |
| --- | --- |
| Node `http` server (`api/server.js`) | Worker in `worker/src/`, same route table behind a `(req, res)` shim |
| nginx serving the built frontend | Workers static assets from `frontend/dist/` |
| JSON files in `./data` | D1 database (`DB` binding) |
| Secrets generated into `./data` on first boot | Worker secrets, set by you |
| `setTimeout` rest timer | `RestTimer` Durable Object alarm |
| 10 s reminder loop | Cron Trigger, every minute (reminders up to ~60 s late) |
| Exercise media in a local `media/` volume | jsDelivr, pinned to a commit at build time |
| Docker Compose | Removed. Cloudflare is the only deployment target |

`api/server.js` is kept only to diff against upstream releases. It is not deployed or runnable;
see [api/README.md](api/README.md). Details of the port: [ARCHITECTURE.md](ARCHITECTURE.md) and
[worker/README.md](worker/README.md#how-it-works).

## Requirements

- Node.js 22 (what CI uses) and npm
- For deployment: a Cloudflare account and a domain on it. Passkeys are bound to the hostname, and
  `*.workers.dev` cannot be moved off later ([why](worker/README.md#why-you-need-a-domain)).

## Quickstart

Runs the Worker locally with a local D1 database. Nothing is created on Cloudflare.

```bash
git clone https://github.com/rcnsh/opengym && cd opengym
npm install
cp .dev.vars.example .dev.vars        # then set SESSION_SECRET, e.g. `openssl rand -hex 32`
npm run build                         # builds frontend/dist, which the Worker serves
npx wrangler d1 migrations apply DB --local
npm run dev                           # http://localhost:8787
```

The API refuses every request until `SESSION_SECRET` is set. The defaults in `wrangler.jsonc`
(`RP_ID=localhost`, `ORIGIN=http://localhost:8787`) already match local dev; passkeys work over
plain HTTP on `localhost` only.

On npm 11, if install stops on unapproved install scripts for `workerd` or `esbuild`:

```bash
npm install-scripts approve workerd && npm install-scripts approve esbuild && npm install
```

## Configuration

Full reference: [docs/CONFIG.md](docs/CONFIG.md). Three places:

| | Where | In git |
| --- | --- | --- |
| Generic config: bindings, cron, compatibility date | `wrangler.jsonc` | yes |
| One deployment: route, D1 id, `RP_ID`/`ORIGIN`, policy vars | `instance.jsonc` | yes |
| Secrets | `wrangler secret put`, or `.dev.vars` locally | no |

`instance.jsonc` holds the values for this repo's own instance. If you fork, replace them.

### Bindings

| Binding | Type | Used for |
| --- | --- | --- |
| `DB` | D1 | users, passkeys, push subscriptions, invites, per-user state, audit log |
| `REST_TIMER` | Durable Object (`RestTimer`, SQLite-backed) | rest-timer push alerts, one object per user |
| `ASSETS` | Static assets (`frontend/dist/`) | the built frontend; `/api/*` runs the Worker first |
| Cron `* * * * *` | Trigger | workout-day reminders; sweeps expired presence, challenges and pairing codes; hourly audit-log compaction |

### Variables

Set in `vars`. Defaults are in [`worker/src/runtime.js`](worker/src/runtime.js).

| Variable | Default | Notes |
| --- | --- | --- |
| `RP_ID` | `localhost` | Bare hostname for passkeys. Changing it invalidates every passkey |
| `ORIGIN` | `http://localhost:8787` | Full URL, no trailing slash. Must match `RP_ID` |
| `RP_NAME` | `openGym` | Shown in the passkey prompt |
| `SESSION_DAYS` | `90` | Sign-in lifetime |
| `INVITE_ONLY` | off | `1` to require an invite code |
| `ALLOW_GUEST` | on | `0` to hide "Continue without account" |
| `AUDIT_LOG` | on | `0` to disable the activity log |
| `AUDIT_MAX` | `5000` | Events kept; `0` for no limit |
| `AUDIT_DAYS` | `0` | Days kept; `0` for no age limit |
| `AUDIT_IP` | `net` | `off`, `net` or `full` |
| `VAPID_SUBJECT` | `ORIGIN` if HTTPS, else `mailto:admin@localhost` | Contact sent with push |

### Secrets

| Secret | Required | Notes |
| --- | --- | --- |
| `SESSION_SECRET` | yes | Signs session cookies. Losing it signs everyone out |
| `VAPID_PUBLIC_KEY` | no | Web Push key pair (`npx web-push generate-vapid-keys`). Leave both unset to run without push |
| `VAPID_PRIVATE_KEY` | no | Losing the pair breaks every push subscription |
| `ADMIN_UIDS` | no | Comma-separated user ids with the admin dashboard. Read per request |

Cloudflare cannot show a secret again after it is set. Keep a copy.

### Build-time values

Baked into the frontend bundle by Vite, so setting them in `vars` does nothing.

| Variable | Set by | Notes |
| --- | --- | --- |
| `VITE_IMG_BASE`, `VITE_GIF_BASE` | `npm run build` (`build:cloudflare` in `frontend/`) | Exercise media URLs, pinned jsDelivr commit |
| `VITE_MOBILE` | `build:mobile` | Capacitor build, see [docs/MOBILE.md](docs/MOBILE.md) |
| `VITE_DEMO` | not set by any script here | Upstream's public demo build |
| `VITE_UMAMI_SRC`, `VITE_UMAMI_ID` | not set by any script here | Optional analytics, injected only if both are set |

The Vite dev server also reads `API_TARGET`, `API_ORIGIN` and `MEDIA_TARGET` (see
[CONTRIBUTING.md](CONTRIBUTING.md)). The optional MCP server reads `OPENGYM_URL`, `OPENGYM_TOKEN`,
`OPENGYM_UID` and `OPENGYM_DATA` ([mcp/README.md](mcp/README.md)).

## Deployment

Deployment uses Wrangler through the npm scripts. `cf deploy` does not read this project's
`wrangler.jsonc` (it detects a static site and drops the D1, Durable Object and cron bindings),
and the `instance.jsonc` merge is Wrangler-specific, so keep to the commands below.

```bash
npm install
npx wrangler d1 create opengym              # copy the printed database_id into instance.jsonc
$EDITOR instance.jsonc                      # name, routes, database_id, RP_ID, ORIGIN, policy vars
npx wrangler secret put SESSION_SECRET
npx wrangler secret put VAPID_PUBLIC_KEY    # optional
npx wrangler secret put VAPID_PRIVATE_KEY   # optional
npm run build
npm run deploy:instance                     # merge, apply D1 migrations, deploy
```

| Script | Does |
| --- | --- |
| `npm run deploy` | Migrates and deploys `wrangler.jsonc` alone. Used by the Deploy to Cloudflare button |
| `npm run config` | Writes `wrangler.instance.json` (`instance.jsonc` merged over `wrangler.jsonc`) |
| `npm run deploy:instance` | `config`, then remote migrations, then deploy with the merged config |
| `npm run upload:instance` | `config`, then `wrangler versions upload` (no deploy, no migrations) |
| `npm run size` | Dry-run bundle into `.build/` |

Then create the first account and make it admin: [worker/README.md](worker/README.md#create-the-first-account).
Continuous deployment with Workers Builds, and the free-tier limits to watch, are also in
[worker/README.md](worker/README.md).

Back up the database:

```bash
npx wrangler d1 export DB --remote --output opengym.sql
```

## Tests

```bash
npm test                     # Worker units and the config merge (node:test)
npm run test:smoke           # integration test against `npm run dev`; setup in worker/README.md
cd frontend && npm test      # training logic (vitest)
cd mcp && npm test           # MCP server (vitest)
```

## Contributing

Changes to the app itself belong upstream on GitLab. Changes to the Cloudflare port belong here.
See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

openGym is Copyright (C) 2026 Duarte Santos and licensed AGPL-3.0-or-later ([LICENSE](LICENSE)); this fork's
changes are under the same licence. The exercise metadata and instructions are MIT via
[hasaneyldrm/exercises-dataset](https://github.com/hasaneyldrm/exercises-dataset). The exercise
images and animations are third-party content under neither licence and are not redistributed
here. See [NOTICE.md](NOTICE.md).
