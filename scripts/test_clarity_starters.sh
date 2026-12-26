#!/bin/bash
# Creates a real project from the Clarity starters and runs every check on it.
# Needs Clarinet 4.3+, Node and network access. Fuzz jobs run in parallel.
set -euo pipefail
skill=$(cd "$(dirname "$0")/../plugins/clarity-framework/skills/clarity-framework" && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
python3 "$skill/scripts/new_project.py" "$tmp/app" >/dev/null
cd "$tmp/app"; npm install --no-audit --no-fund --silent
out=$(clarinet check 2>&1) || { echo "$out"; exit 1; }
if grep -qE '^(warning|error)' <<<"$out"; then echo "$out"; exit 1; fi
for f in contracts/*.clar; do clarinet fmt --check -f "$f" >/dev/null 2>&1 || { echo "not formatted: $f"; exit 1; }; done
echo "ok   clarinet check and format"
python3 "$skill/scripts/check_clarity.py" .
npx vitest run --silent
fuzz() {
  npx rv . "$1" "$2" --runs="${RUNS:-300}" >"$tmp/$1-$2.log" 2>&1 && grep -q 'passed after' "$tmp/$1-$2.log" \
    && echo "ok   fuzz $1 $2" || { echo "FAIL fuzz $1 $2"; tail -40 "$tmp/$1-$2.log"; return 1; }
}
pids=()
for job in "token invariant" "nft invariant" "vault invariant" "vault test" "signer-manager test"; do fuzz $job & pids+=($!); done
bad=0; for p in "${pids[@]}"; do wait "$p" || bad=1; done; exit $bad
