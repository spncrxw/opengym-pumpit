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

None yet.

## Upgrading

1. Clone openGym and check out the new release tag.
2. `bash scripts/vendor-upstream.sh /path/to/openGym` (from `apps/training`) and commit the result
   alone, as "vendor openGym vX.Y.Z unchanged".
3. Re-apply each patch listed above (`git diff 4299d9a -- upstream/` shows them all), then compare
   upstream's `api/server.js` routes and `/api/config` keys with `pumpit/src/worker/api.ts`.
4. Update the table at the top, run the checks in `pumpit/README.md`.
