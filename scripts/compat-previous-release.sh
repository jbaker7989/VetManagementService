#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
repo="$(git rev-parse --show-toplevel)"

ref="${1:-${VET_COMPAT_PREVIOUS_REF:-}}"
if [[ -z "$ref" ]]; then
  if [[ "${GITHUB_EVENT_NAME:-}" == pull_request ]] || [[ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]]; then
    ref="$(git merge-base HEAD origin/main)"
  else
    ref="$(git describe --tags --abbrev=0 --match 'v[0-9]*' HEAD^1 2>/dev/null || git rev-parse HEAD^1)"
  fi
fi
ref="$(git rev-parse --verify --end-of-options "$ref^{commit}")"
temp="$(mktemp -d)"
previous="$temp/previous"
cleanup() {
  git -C "$repo" worktree remove --force "$previous" 2>/dev/null || true
  rm -rf -- "$temp"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

git worktree add --quiet --detach "$previous" "$ref"
migrations="${VET_COMPAT_MIGRATIONS_DIR:-$root/lib/storage/migrations/pg}"
previous_version="$(node -p 'require(process.argv[1]).version' "$previous/package.json")"
node "$root/scripts/check-migrations.js" "$migrations" "$previous/lib/storage/migrations/pg" "$previous_version"
if [[ "${VET_COMPAT_REUSE_NODE_MODULES:-}" == 1 ]]; then
  # Round 25 V2: the same installed package tree, not a byte-identical lockfile (the root manifest entry may differ).
  node "$root/scripts/lock-tree-match.js" "$previous/package-lock.json" "$root/package-lock.json"
  ln -s "$root/node_modules" "$previous/node_modules"
else
  npm ci --prefix "$previous" --no-audit --no-fund
fi
node "$root/scripts/compat-release-check.js" "$previous" "$migrations" "$temp"
