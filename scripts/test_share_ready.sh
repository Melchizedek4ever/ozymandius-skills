#!/bin/bash
# Runs every share-ready test, four at a time. Prints failures in full, then a summary.
cd "$(dirname "$0")/../tests"; out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
python3 -W ignore - <<'P' | xargs -P 4 -I{} sh -c 'python3 -W ignore test_share_ready.py {} >"$0/{}" 2>&1 && echo "ok   {}" || { echo "FAIL {}"; tail -c 1500 "$0/{}"; }' "$out" | tee "$out/all"
import unittest, test_share_ready as t
for s in unittest.defaultTestLoader.loadTestsFromModule(t):
    for c in s: print(c.id().replace("test_share_ready.", ""))
P
echo "passed $(grep -c '^ok ' "$out/all"), failed $(grep -c '^FAIL ' "$out/all")"; ! grep -q '^FAIL ' "$out/all"
