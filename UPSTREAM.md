# Upstream: openGym

Pump It Training is openGym, by Duarte Santos, run on one Cloudflare Worker with D1.

| | |
| --- | --- |
| Repository | https://github.com/DuarteSantos8/openGym |
| Release | v1.4.6 |
| Commit | `97f0c91925106f505838e22e7cdc9ce49a323deb` |
| Licence | AGPL-3.0 (`LICENSE`); exercise media: `upstream/catalogue/media/NOTICE.md` |

## Layout

- `upstream/`: the parts of that commit the app runs (`api/`, `frontend/`, the licence files),
  copied unchanged by `scripts/vendor-upstream.sh` in commit 4299d9a. Pump It's changes to
  them are later, separate commits, each marked `Pump It:` in the code and listed below.
- `pumpit/`: Pump It's own code. The Worker (`src/worker`) replaces upstream's Node server
  (`upstream/api/server.js` is not run) and imports only pure upstream modules
  (`api/sync-stamps.js`, `api/push-messages.js`) through `src/worker/upstream.ts`.

## Patches to upstream files

Every patch is small and marked `Pump It:` (HTML files: `<!-- Pump It -->`). Behaviour that is Pump It's alone
lives in `pumpit/src/app/` and is imported from the frontend as `@pumpit/…` (an alias in `vite.config.js`).
Features are left out by switches that stay off until `startPumpit()` turns them on, which only `main.jsx`
does: upstream's own tests, which never start it, still run upstream's code as shipped.

All under `upstream/frontend/`:

| File | Patch |
| --- | --- |
| `index.html` | Title, description and the iOS app title say "Pump It Training". |
| `public/manifest.json` | Name, short name and description. |
| `public/sw.js` | Cache name `pumpit-training-rt-<build>` (renamed in `src/lib/sw*.test.js` too); notification defaults; never caches a path with `/api/` or `/pumpit/`. |
| `vite.config.js` | `@pumpit` alias to `pumpit/src/app`, `resolve.dedupe` for react, react-dom and zustand (that folder has no `node_modules`), `server.fs.allow` one level wider. |
| `src/main.jsx` | `startPumpit()` before the first render: portal bridge, staff banner, modules this build lacks. |
| `src/store/useStore.js` | `boot()` hands the `/api/me` answer (actor, profile, memberId) to `@pumpit/session.js` before the user is set; `clearLocalSession()` and the 401 path clear it; `doPush()` calls `notifyPushed()` after a push the server accepted (the portal's `pumpit:library-changed`); a `?link=` (device link) or `?oidc=` address is ignored. |
| `src/App.jsx` | The sign-in screen is `@pumpit/SignedOut.jsx` (sends a visitor to `pumpit/signed-out?reason=expired`); the `/connect`, `/assistants`, `/trainer` and `/admin` routes are off; the Zepp watch relay is not started (its routes would 404 on every start). |
| `src/views/Modules.jsx` | The Modules page does not ask the Zepp relay for linked watches. |
| `src/lib/exercises.js` | The catalogue loses `img`, `gif` and the twin drawings when `<meta name="pumpit-media" content="off">` (`@pumpit/media.js`). |
| `src/views/settings-pages.js` | `pageVisible()` hides the Integrations, API tokens, Trainer, Coach and Zepp pages (route, root and search). |
| `src/views/Settings.jsx` | Account: passkey, OIDC, password, device-link, pairing, sign-out-everywhere, Admin, Trainer and Community rows and "Delete account" give way to `@pumpit/AccountRows.jsx` and "Changes by Pump It staff"; no passkey list is loaded; no WebDAV backup row, no Hevy import, no "Use your subscription" row; About gets the Pump It / modified-fork / Source code line (`@pumpit/AboutPumpit.jsx`). About also loses the "Get the Android app" row, "Report a problem" and the "Support openGym" section, and the Updates footer no longer mentions the Android app. |
| `src/lib/modules-copy.js` | The first-run "Everything" preset no longer promises the Coach. |
| `src/lib/sw.test.js`, `sw-media.test.js`, `sw-lazy.test.js` | The cache name only. |

The Pump It tests are in `pumpit/test/app/`; `pumpit/vitest.config.ts` runs them with upstream's suite and leaves
out only the upstream tests that read files this repository does not vendor (listed there).

## Upgrading

1. Clone openGym and check out the new release tag.
2. `bash scripts/vendor-upstream.sh /path/to/openGym` (from `apps/training`) and commit the result
   alone, as "vendor openGym vX.Y.Z unchanged".
3. Re-apply each patch listed above (`git diff 4299d9a -- upstream/` shows them all), then compare
   upstream's `api/server.js` routes and `/api/config` keys with `pumpit/src/worker/api.ts`.
4. Update the table at the top, run the checks in `pumpit/README.md`.
