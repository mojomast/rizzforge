#!/usr/bin/env bash
# Baseline only: these are separate installations, not an end-to-end loop.
set -euo pipefail
set +x
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?supply the built local production image}"
: "${CONTRIBUTOR_PLAYWRIGHT:?supply the Playwright module path}"
: "${CONTRIBUTOR_CHROMIUM:?supply the Chromium executable path}"
image=$(docker image inspect -f '{{.Id}}' "$RIZZFORGE_TEST_IMAGE")
export RIZZFORGE_TEST_IMAGE="$image"
echo "Baseline scenarios use production image $image; separate disposable installations."
bash test/opencode-go-integrated/run.sh tool
node test/opencode-go-browser/run.mjs
echo 'Baseline scenarios passed; integrated planning/canvas loop remains unverified.'
