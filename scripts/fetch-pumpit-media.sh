#!/usr/bin/env bash
# Pump It build step: copy the exercise stills (JPG) and animations (GIF) into frontend/public/
# so Vite puts them in dist/ and the Worker serves them from its own static assets at
# /opengym/img/* and /opengym/gif/*. Nothing is ever hotlinked from a CDN, and nothing here is
# committed (frontend/public/img and gif are gitignored): the files exist only in the build.
#
# Source: hasaneyldrm/exercises-dataset, pinned to the commit openGym 1.2.14 used. The images and
# animations come from ExerciseDB v1 (AscendAPI) via that dataset; their licence is unsettled and
# they are NOT covered by the AGPL (see NOTICE.md). Pump It keeps MEDIA=off until it holds a licence. This script only
# counts and copies them; nothing reads their contents.
#
# Skipped when MEDIA_FETCH=0 (the Worker still builds; MEDIA=on will then 404 the files, and the
# app falls back to its text view for any image that fails to load).
set -euo pipefail
cd "$(dirname "$0")/.."
[ "${MEDIA_FETCH:-1}" = "0" ] && { echo "media: skipped (MEDIA_FETCH=0)"; exit 0; }
REV=7455efae41b330c265e7cd4b78dfa848e7ce5ebd
out=frontend/public
if [ -d "$out/img" ] && [ -d "$out/gif" ] && [ -n "$(ls -A "$out/img" 2>/dev/null)" ] && [ -z "${MEDIA_REFRESH:-}" ]; then
  echo "media: already present ($(ls "$out/img" | wc -l | tr -d ' ') images, $(ls "$out/gif" | wc -l | tr -d ' ') animations); MEDIA_REFRESH=1 to refetch"
  exit 0
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
git -C "$tmp" init -q
git -C "$tmp" fetch -q --depth 1 https://github.com/hasaneyldrm/exercises-dataset "$REV"
git -C "$tmp" checkout -q FETCH_HEAD
rm -rf "$out/img" "$out/gif"
mkdir -p "$out/img" "$out/gif"
cp "$tmp"/images/*.jpg "$out/img/"
cp "$tmp"/videos/*.gif "$out/gif/"
echo "media: $(ls "$out/img" | wc -l | tr -d ' ') images ($(du -sh "$out/img" | cut -f1)), $(ls "$out/gif" | wc -l | tr -d ' ') animations ($(du -sh "$out/gif" | cut -f1))"
