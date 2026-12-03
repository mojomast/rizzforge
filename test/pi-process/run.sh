#!/bin/bash
set -euo pipefail
repo=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
work=$(mktemp -d "${TMPDIR:-/tmp}/rf-pi.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
"$repo/infra/planner/stage-synthetic.sh" "$work/bundle"
# No real keys in the proof process; its only env sentinels will be synthetic.
env -i PATH="$PATH" TEST_PI_WORK="$work" node --test "$repo/test/pi-process/process.test.mjs"
