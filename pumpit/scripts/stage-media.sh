#!/usr/bin/env bash
# Puts the 180 px Gym visual exercise media into the built app and enforces the asset limits.
#
#   scripts/stage-media.sh [path/to/openGym-checkout]
#
# The checkout (or OPENGYM_SRC) must be openGym v1.4.6, the release named in ../UPSTREAM.md. Copies
# catalogue/media/still/*.webp and catalogue/media/clip/*.mp4 (the 180 px set the repository carries,
# never a larger size) and the media NOTICE.md into
# ../upstream/frontend/dist/exercise-media/{still,clip}/, then fails if the dist holds more than
# 20,000 files or any file over 25 MiB (Workers static assets limits).
#
# The media are licensed by Gym visual, not under the AGPL (apps/training/NOTICE.md). They are only
# counted and copied here, never opened, and never committed (dist/ is ignored). The Worker serves
# them only with MEDIA=on.
#
# With no argument the checkout is $OPENGYM_SRC (npm run build passes none), else a sibling `openGym`
# of the repository root. A dist that already carries media from an earlier run gets it replaced.
set -euo pipefail

here="$(cd "$(dirname "$0")/.." && pwd)"
training="$(cd "$here/.." && pwd)"
dist="$training/upstream/frontend/dist"
dest="$dist/exercise-media"

MAX_FILES=20000
MAX_BYTES=$((25 * 1024 * 1024))
# The release these media belong to; ../UPSTREAM.md and ../upstream/frontend/package.json agree.
WANT_VERSION="1.4.6"

src="${1:-${OPENGYM_SRC:-}}"
[ -n "$src" ] || { [ -d "$training/../../../openGym" ] && src="$training/../../../openGym"; }
if [ -z "$src" ]; then
  echo "usage: stage-media.sh /path/to/openGym-checkout (or set OPENGYM_SRC)" >&2
  exit 2
fi
src="$(cd "$src" && pwd)"
media="$src/catalogue/media"

[ -d "$media/still" ] && [ -d "$media/clip" ] && [ -f "$media/NOTICE.md" ] || { echo "no catalogue/media/{still,clip} and NOTICE.md in $src" >&2; exit 1; }
[ -f "$dist/index.html" ] || { echo "no built app at $dist: run the frontend build first (npm run build)" >&2; exit 1; }

# The checkout must be the vendored release: its version, and its media notice byte for byte.
have_version="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$src/frontend/package.json" | head -n 1)"
[ "$have_version" = "$WANT_VERSION" ] || { echo "$src is openGym ${have_version:-?}, not $WANT_VERSION" >&2; exit 1; }
cmp -s "$media/NOTICE.md" "$training/upstream/catalogue/media/NOTICE.md" || { echo "$media/NOTICE.md differs from the vendored one: wrong openGym release" >&2; exit 1; }

# Only the exact kinds, by name. Anything else in those folders is left behind.
rm -rf "$dest"
mkdir -p "$dest/still" "$dest/clip"
rsync -a --include='*.webp' --exclude='*' "$media/still/" "$dest/still/"
rsync -a --include='*.mp4' --exclude='*' "$media/clip/" "$dest/clip/"
cp -p "$media/NOTICE.md" "$dest/NOTICE.md"

stills="$(find "$dest/still" -type f | wc -l | tr -d ' ')"
clips="$(find "$dest/clip" -type f | wc -l | tr -d ' ')"
[ "$stills" -gt 0 ] && [ "$clips" -gt 0 ] || { echo "no media copied (stills $stills, clips $clips)" >&2; exit 1; }

total="$(find "$dist" -type f | wc -l | tr -d ' ')"
bytes="$(du -sk "$dest" | cut -f 1)"
echo "media: $stills stills (.webp) + $clips clips (.mp4) + NOTICE.md = $((stills + clips + 1)) files, $((bytes / 1024)) MiB"
echo "dist:  $total files (limit $MAX_FILES)"

[ "$total" -le "$MAX_FILES" ] || { echo "FAIL: dist has $total files, over the $MAX_FILES asset limit" >&2; exit 1; }

# -size rounds up to whole units of 1 byte here (c), so this is exact.
big="$(find "$dist" -type f -size +"${MAX_BYTES}c")"
if [ -n "$big" ]; then
  echo "FAIL: files over 25 MiB:" >&2
  printf '%s\n' "$big" | sed "s|^$dist/||" >&2
  exit 1
fi

largest="$(find "$dist" -type f -exec wc -c {} + | awk '$2 != "total" && $1 > m { m = $1 } END { print m + 0 }')"
echo "largest file: $largest bytes (limit $MAX_BYTES)"
echo "ok"
