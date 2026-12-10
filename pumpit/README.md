# Pump It Training

Pump It Training is [openGym](https://github.com/DuarteSantos8/openGym) v1.4.6 (by Duarte Santos, AGPL-3.0)
running on one Cloudflare Worker with D1, opened only by the Pump It portals' handoff. It is **dev only**:
`pumpit-training-dev` serves `members-dev.pumpit.ca/opengym/` and `staff-dev.pumpit.ca/opengym/`; the
production Worker `pumpit-training` is configured (`wrangler.jsonc`) but not deployed. Rules: R209 to R212
and §14 "Training (openGym), dev only" of `docs/SYSTEM_OVERVIEW.md`.

Where things are (everything the Worker needs lives under `apps/training`, so the folder can be mirrored
to the public source repository the app's "Source code" link points at):

| Path | What |
| --- | --- |
| `../upstream/` | openGym v1.4.6 (`97f0c91925`), copied unchanged; Pump It's patches are separate commits, listed in `../UPSTREAM.md` |
| `src/worker/` | the Worker: front door `app.ts`, handoff `handoff.ts`, sessions `session.ts`, API `api.ts`, D1 `store.ts`, sync `sync.ts`, templates `templates.ts`, push scheduler `scheduler.ts` (rest timers `rest-timers.ts`, reminders `reminders.ts`) |
| `src/app/` | Pump It's frontend modules (postMessage bridge, staff banner), compiled into the upstream app |
| `migrations/` | D1 schema; new tables and columns go in new numbered files |
| `scripts/stage-media.sh` | puts the exercise media into the build and enforces the asset limits |
| `test/` | `worker/` unit tests, `app/` frontend tests, `smoke.ts` (below) |

This package is **not** a root npm workspace: it has its own `package-lock.json` (run `npm ci` here), and so
does `../upstream/frontend`.

## How a session starts

There is no sign-in screen. pumpit-api (dev only, with `TRAINING_HANDOFF_SECRET` set) mints a 60-second
HS256 token; the portal page POSTs it as the form field `token` to `/opengym/pumpit/handoff` inside the
Training iframe, with pumpit-master's Worker adding `x-pumpit-portal: member|staff`.

`POST /opengym/pumpit/handoff` checks the signature (HS256 only), `iss` `pumpit-api`, `aud` `opengym`, `exp`
(30 s skew), `iat`, that `portal` equals the header (a staff token never opens a session on the member host),
and burns the `jti` (single use). Then it finds or creates the Member's Training profile, sets the cookie
(`__Secure-gymsid`, plain `gymsid` on http localhost; `Path=/opengym; HttpOnly; SameSite=Lax`) and answers
`303 /opengym/`. Any failure is `303 /opengym/pumpit/signed-out?reason=expired|invalid|wrong-portal|replayed`.

- A **member** session lasts `SESSION_DAYS` (90). A **staff** session lasts at most 4 hours (R211) and
  carries the staff member as its *actor*; every write made in it is audited in the same D1 batch, and the
  Member reads those in Settings, "Changes by Pump It staff" (`GET /opengym/api/pumpit/staff-changes`).
- The **Template library** is one shared profile, `sub: "LIBRARY"` with `profile: "library"` on the staff
  portal only. Its routines are the routine templates; weekly plans are rows in D1
  (`/opengym/api/pumpit/templates`, writes only in a library session).
- Importing a template into a Member is done by the app itself over `postMessage`
  (`pumpit:ready`, `pumpit:import`, `pumpit:imported`, `pumpit:library-changed`), through openGym's own store
  and sync, so its 409 merge protects concurrent edits by staff and the Member.
- `PUT /opengym/api/data` is openGym 1.4.6's sync: send `baseRev`; if the document moved the answer is
  `409 {error: "conflict", rev, state}` and the app merges and retries.

Everything else upstream has (passkeys, passwords, OIDC, guest and invite sign-up, account deletion, admin,
trainers and gyms, Coach, MCP, integrations, WebDAV, Hevy import, device pairing) answers 404.

## Vars and secrets

Vars are in `wrangler.dev.jsonc` (`wrangler.jsonc` for production):

| Var | Dev | Meaning |
| --- | --- | --- |
| `BASE_PATH` | `/opengym` | the Worker answers only under it |
| `MEDIA` | `on` | `on` serves the exercise stills and clips and shows them; `off` serves none and the app is text and muscle map only. Production config: `off` |
| `ORIGINS` | the two `-dev` portal origins | origins a write may come from when the browser sends no `Sec-Fetch-Site` |
| `SESSION_DAYS` | `90` | member session length |

Secrets (set by hand, never in a repo, doc, log or chat; same value of the handoff secret as on `pumpit-api-dev`):

```sh
npx wrangler secret put SESSION_SECRET -c wrangler.dev.jsonc
npx wrangler secret put TRAINING_HANDOFF_SECRET -c wrangler.dev.jsonc
# optional, for rest-timer alerts and reminders (web push); VAPID_SUBJECT defaults to mailto:support@pumpit.ca
npx wrangler secret put VAPID_PUBLIC_KEY -c wrangler.dev.jsonc
npx wrangler secret put VAPID_PRIVATE_KEY -c wrangler.dev.jsonc
```

Without `SESSION_SECRET` the Worker refuses every request; without `TRAINING_HANDOFF_SECRET` every handoff is
refused. For `npm run dev` put local values in `.dev.vars` (ignored by git). The Worker has no route,
no workers.dev URL and no preview URL: pumpit-master's dev Worker reaches it through its `TRAINING` service
binding only.

## Media

The exercise stills and animations are **Gym visual's, not covered by the AGPL** (`../NOTICE.md`). Only the
180 px set openGym ships is used, never larger sizes, under openGym's notice, and the owner has said they will
license it. They are never committed (`dist/` is ignored) and nobody, human or tool, should open, describe or
feed them to an AI system: they are only counted and copied.

`scripts/stage-media.sh` copies `catalogue/media/still/*.webp` and `clip/*.mp4` and the media `NOTICE.md`
from a local openGym v1.4.6 checkout into `../upstream/frontend/dist/exercise-media/{still,clip}/`, then
fails if the build holds more than 20,000 files or any file over 25 MiB (Workers static assets limits).

```sh
OPENGYM_SRC=/path/to/openGym bash scripts/stage-media.sh   # or pass the path as the argument
```

It refuses a checkout that is not v1.4.6 (the version in `frontend/package.json`, and a `NOTICE.md`
identical to the vendored one). Today: 6,554 stills + 6,554 clips + `NOTICE.md` = 13,109 files, about 215 MiB,
13,356 files in the whole build, largest file about 2 MB. `npm run build` runs it before writing `_headers`, so set
`OPENGYM_SRC` first. With `MEDIA=on` (dev) the media are static files the Worker never sees; with
`MEDIA=off` (production config) `wrangler.jsonc` routes `/opengym/exercise-media/*` to the Worker, which
answers 404. Either way the Worker injects `<meta name="pumpit-media" content="on|off">` into the app's
`index.html`, which the app reads.

## Pushes: rest timers and reminders

No cron and no object per user: one Durable Object, `PushScheduler` (`idFromName("push-scheduler")`), keeps
every pending rest timer and every Member's reminders in its SQLite and sets one alarm at the earliest due time.

- Rest timer: the app schedules it when a rest starts and cancels it when the rest ends on screen; the alarm
  sends it only to a device that never came back to cancel.
- Reminders, as upstream's tick sends them: the day's planned workout (at the reminder time, owed 15 minutes),
  the missed-workout nudge (20:00 or 2 h after the reminder, until 21:30; held back while the profile was
  saved in the last 10 minutes, the sign of a workout under way), the check-in reminder, and "Your year" on
  1 December from 18:00 (the Member's reminder zone; upstream uses the server's clock). Each goes out at most
  once per local date (per year for the last).
- A save tells the scheduler only when the reminder settings changed (`users.remind`); when a reminder comes
  due, the scheduler reads that Member's push subscriptions and, if there are any, their profile once, and
  applies upstream's own rules (`upstream/api/{queue,nudge,checkin-reminder,wrapped}.js`).

Without `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` nothing is sent and the app's push switch stays off.

## Static files and the Worker

The build is served under `/opengym/` by the assets layer (`assets.base_path`). `run_worker_first` sends
everything to the Worker except the app's own files (`assets/`, the icons, `sw.js`, `manifest.json` and, with
`MEDIA=on`, `exercise-media/`), so those cost no Worker request. They get the same security headers from
`dist/_headers`, which `npm run build` writes last (`src/site/headers.ts`). The Worker still answers the
API, the handoff, the signed-out page, the app document and every path that is not a file.

## Run and check

```sh
npm ci                  # here, and in ../upstream/frontend (npm --prefix ../upstream/frontend ci)
OPENGYM_SRC=... npm run build        # frontend build, stage-media.sh, then dist/_headers
npm run typecheck
npm test                # worker unit tests, then the frontend tests
npm run check:deploy    # wrangler deploy --dry-run for the dev config
npm run smoke           # local end-to-end, below
npm run migrate:local   # once: the local D1 for npm run dev
npm run dev             # the dev Worker on 127.0.0.1:8787 (needs .dev.vars; PORT to change)
```

From the repository root `npm run lint:full` and `npm run typecheck` must stay at 0 errors (R194); the
vendored `upstream/` is excluded from the lint.

### Smoke

`npm run smoke` (`node test/smoke.ts`, Node 22.18+) needs the build in `../upstream/frontend/dist` and no
Cloudflare login. It generates random secrets, applies the migrations to a fresh local D1 in a temporary folder
(`SMOKE_TMP` picks where, default the system temp dir), starts the dev Worker in local mode on a free port,
runs the steps, stops the Worker and exits non-zero if any step failed. The Worker's log lines are printed as
it runs.

`npm run dev` and the smoke start the Worker through wrangler's API (`unstable_startWorker`) with file
watching off, not with `wrangler dev`: the CLI always watches the assets directory, and with the ~13,000
staged media files in it, everything it spawns afterwards fails with `spawn EBADF` on macOS.

Steps: health and signed-out config; signed-out `/api/me` 401 and a path outside `/opengym` 404; member
handoff 303 + cookie; `/api/me`; replayed `jti` (`reason=replayed`); `wrong-portal`, `expired`, `invalid`
refusals; `PUT /api/data` from rev 0, a second PUT from the stale `baseRev` giving `409 {error:"conflict", rev,
state}`, the merged retry; member refused by the templates API; cross-origin write refused; library handoff,
a routine put into the library, `POST /api/pumpit/templates/plans` with its id, `GET /api/pumpit/templates`,
plan PUT and DELETE; a staff session on a Member (read-only templates, its write audited and listed in
`staff-changes`); sign out; the app document's media meta and, if media is staged, one still served (status,
type and security headers only); a static build file and a Worker 404 both carrying the security headers.

## Deploy (dev only)

Not run by agents or CI; the owner or coordinator does it, after the secrets above are set:

```sh
wrangler d1 create pumpit-training-dev        # once; put its id in wrangler.dev.jsonc
npm run deploy:dev                            # applies the migrations to the remote D1, then deploys
```

pumpit-master's `apps/worker/wrangler.dev.jsonc` repoints its `TRAINING` service binding from `opengym-dev`
to `pumpit-training-dev`. Production (`pumpit-training`) has no binding and is not deployed.

## Upgrading openGym

Follow `../UPSTREAM.md`: vendor the new release unchanged in its own commit
(`bash ../scripts/vendor-upstream.sh /path/to/openGym`), re-apply the patches it lists, compare upstream's
`api/server.js` routes and `/api/config` keys with `src/worker/api.ts`, update the table, then run the checks
above, restage the media from the same release (`stage-media.sh` checks the version, so bump `WANT_VERSION`
in it with the release) and re-run the smoke.
