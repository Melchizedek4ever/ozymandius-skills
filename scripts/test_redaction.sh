#!/bin/bash
# Runs every test, several at a time. Prints failures in full, then a summary.
export PYTHONPATH=${PM:-}; cd "$(dirname "$0")/../tests"; out=$(mktemp -d); j=$(nproc); [ "$j" -gt 4 ] && j=4
python3 -W ignore - <<'P' | xargs -P "$j" -I{} sh -c 'python3 -W ignore test_redaction.py {} >"$0/{}" 2>&1 && echo "ok   {}" || { echo "FAIL {}"; tail -c 1500 "$0/{}"; }' "$out" | tee "$out/all"
import unittest, test_redaction as t
for s in unittest.defaultTestLoader.loadTestsFromModule(t):
    for c in s: print(c.id().replace("test_redaction.", ""))
P
echo "passed $(grep -c '^ok ' "$out/all"), failed $(grep -c '^FAIL ' "$out/all")"; ! grep -q '^FAIL ' "$out/all"
