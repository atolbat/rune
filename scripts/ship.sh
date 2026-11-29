#!/bin/bash
# THE SHIPPING RITUAL (Task 227g): no push without the container gates.
# Usage: scripts/ship.sh "<commit message>"
set -uo pipefail
cd "$(dirname "$0")/.."
bun run build >/dev/null 2>&1 || { echo "SHIP ABORTED — build failed"; exit 1; }
bun scripts/scratch-227a.mjs 2>&1 | tee /tmp/ship-scratch.log || true
if grep -qE "GATE GL: FAIL|GATE WGSL: FAIL|PROBE-GATE: FAIL|WGSL-AUDIT: FAIL" /tmp/ship-scratch.log; then
  echo "SHIP ABORTED — the gates failed (see /tmp/ship-scratch.log)"
  exit 1
fi
git add -A
git -c user.name="Z User" -c user.email="z@z.ai" commit -m "${1:?commit message required}"
git -c credential.helper='!f() { echo username=oauth2; echo password=$(cat /home/z/my-project/upload/rune); }; f' push origin dev
echo "SHIPPED"
