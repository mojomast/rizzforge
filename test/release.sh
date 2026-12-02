#!/usr/bin/env bash
# Repeatable local evidence profile; external release decisions are recorded separately.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# != 2 || $1 != --profile || $2 != self-hosted ]]; then echo 'Expected --profile self-hosted' >&2;exit 2;fi
npm run check
npm run test:contracts
go test ./...
node --check apps/web/app.js
node test/docs.mjs
image="rizzforge:verify-$(git rev-parse --short HEAD)"
docker build -q -t "$image" .
RIZZFORGE_TEST_IMAGE="$image" bash test/e2e/run.sh
RIZZFORGE_TEST_CASE=participants RIZZFORGE_TEST_IMAGE="$image" bash test/e2e/run.sh
docker build -q --target recovery-fixture -t rizzforge:f0-recovery .
bash test/recovery/run.sh
echo 'Local self-hosted checks passed. External release gates: see docs/status.md.'
