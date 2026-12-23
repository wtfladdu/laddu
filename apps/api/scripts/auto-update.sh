#!/usr/bin/env bash
# Pulls origin/main when this checkout is cleanly on main, installs any updated deps, and restarts
# active laddu@*.service user units so runtime image / CLI bumps roll out automatically.
set -euo pipefail

repo="$(cd "$(dirname "$0")/../../.." && pwd)"
cd "$repo"

branch="$(git rev-parse --abbrev-ref HEAD)"
if [ "$branch" != "main" ]; then
  echo "[auto-update] skipping: on branch $branch (not main)"
  exit 0
fi

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "[auto-update] skipping: working tree has uncommitted changes"
  exit 0
fi

git fetch --quiet origin main
local_sha="$(git rev-parse HEAD)"
remote_sha="$(git rev-parse origin/main)"
if [ "$local_sha" = "$remote_sha" ]; then
  exit 0
fi

echo "[auto-update] updating $local_sha -> $remote_sha"
git pull --ff-only origin main
bun install --frozen-lockfile

mapfile -t units < <(systemctl --user list-units --type=service --state=active --plain --no-legend 'laddu@*.service' | awk '{print $1}')
if [ "${#units[@]}" -gt 0 ]; then
  echo "[auto-update] restarting: ${units[*]}"
  systemctl --user restart "${units[@]}"
fi
