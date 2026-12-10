#!/usr/bin/env bash
# Copies the parts of an openGym checkout that Pump It Training runs into upstream/, unchanged.
#
#   scripts/vendor-upstream.sh /path/to/openGym-checkout
#
# The checkout must be at the release named in UPSTREAM.md. Only the web app, the API modules it
# imports (and the server, kept to diff against) and the licence files are copied: the native
# apps (android/, ios/, garmin/), the API's own tests and the exercise media are left out. The
# media are never committed; scripts/stage-media.sh copies them into the build.
#
# What lands here is the pristine release. Pump It's patches are separate commits on top (see
# UPSTREAM.md), so `git diff <vendor commit> -- upstream/` is the whole of them.
set -euo pipefail
src="${1:?usage: vendor-upstream.sh /path/to/openGym-checkout}"
here="$(cd "$(dirname "$0")/.." && pwd)"
dest="$here/upstream"
[ -f "$src/api/server.js" ] && [ -f "$src/frontend/package.json" ] || { echo "not an openGym checkout: $src" >&2; exit 1; }

rm -rf "$dest"
mkdir -p "$dest/catalogue/media"
cp "$src/LICENSE" "$src/NOTICE.md" "$src/CHANGELOG.md" "$dest/"
cp "$src/catalogue/media/NOTICE.md" "$dest/catalogue/media/NOTICE.md"
rsync -a --exclude node_modules --exclude test/ --exclude Dockerfile "$src/api/" "$dest/api/"
rsync -a --exclude node_modules --exclude dist --exclude android/ --exclude ios/ --exclude garmin/ --exclude resources/ \
  "$src/frontend/" "$dest/frontend/"
echo "vendored $(git -C "$src" describe --tags 2>/dev/null || echo '?') ($(git -C "$src" rev-parse HEAD 2>/dev/null || echo '?')): $(find "$dest" -type f | wc -l | tr -d ' ') files"
