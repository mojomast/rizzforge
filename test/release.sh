#!/usr/bin/env bash
# Repeatable local evidence profile; external release decisions are recorded separately.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# != 2 || $1 != --profile || $2 != self-hosted ]]; then echo 'Expected --profile self-hosted' >&2;exit 2;fi
npm run check
npm run test:contracts
node --test test/graph/*.test.mjs test/draft-browser/model.test.mjs
node --test test/loop-relations/proposal.test.mjs
node --test test/graph-authoring/{domain,turn-context,wire}.test.mjs
node --test test/plan-scale/{relay,budget-broker,graph-domain}.test.mjs
node --test test/optin/agent-trace.test.mjs
node --test test/pi-settings/apply.test.mjs test/pi-settings/contract.test.mjs
node --test test/opencode-go-adapter/*.test.mjs test/opencode-go-broker/*.test.mjs test/opencode-go-worker/*.test.mjs test/opencode-go-integrated/synthetic-upstream.test.mjs
node --test test/loop-wire/*.test.mjs test/loop-planning/go-plan.test.mjs test/loop-grants/grants.test.mjs test/loop-e2e/synthetic-upstream.test.mjs test/loop-workflow/*.test.mjs test/loop-upgrade/broker.test.mjs
node --test test/contributor-domain/*.test.mjs test/contributor-notices/*.test.mjs test/contributor-map-unit/layout.test.mjs test/contributor-sketch-unit/sketch.test.mjs test/contributor-sketch-shipped/placement.test.mjs test/contributor-parity/parity.test.mjs
node --test test/live-github/*.test.mjs test/live-pi/*.test.mjs test/live-tailcat/*.test.mjs
go test ./...
bash test/sync/run.sh
node --check apps/web/app.js
node test/docs.mjs
image="rizzforge:verify-$(git rev-parse --short HEAD)"
docker build -q -t "$image" .
RIZZFORGE_TEST_IMAGE="$image" bash test/opencode-go-turns/image.sh
RIZZFORGE_TEST_IMAGE="$image" bash test/optin/agent-shipped.sh
RIZZFORGE_TEST_IMAGE="$image" bash test/opencode-go-integrated/run.sh tool
RIZZFORGE_TEST_IMAGE="$image" bash test/opencode-go-integrated/run.sh bad-billing
RIZZFORGE_TEST_IMAGE="$image" bash test/loop-e2e/run.sh
RIZZFORGE_TEST_IMAGE="$image" bash test/loop-planning/shipped.sh
RIZZFORGE_TEST_IMAGE="$image" python3 -B test/loop-ledger/test-ledger.py
RIZZFORGE_TEST_IMAGE="$image" bash test/findings-show/run.sh
RIZZFORGE_TEST_IMAGE="$image" bash test/e2e/run.sh
RIZZFORGE_TEST_CASE=participants RIZZFORGE_TEST_IMAGE="$image" bash test/e2e/run.sh
RIZZFORGE_TEST_CASE=retention RIZZFORGE_TEST_IMAGE="$image" bash test/e2e/run.sh
RIZZFORGE_TEST_IMAGE="$image" bash test/handover-image/run.sh
RIZZFORGE_TEST_IMAGE="$image" bash test/isolation-image/run.sh
RIZZFORGE_TEST_IMAGE="$image" bash test/interop/run.sh
RIZZFORGE_OWNER_RECOVERY_IMAGE="$image" node --test test/owner-recovery/container.test.mjs
RIZZFORGE_OWNERSHIP_IMAGE="$image" node --test test/ownership/container.test.mjs
RIZZFORGE_TEST_IMAGE="$image" bash test/recovery/product.sh
RIZZFORGE_TEST_IMAGE="$image" bash test/recovery/product.sh preview
docker build -q --target recovery-fixture -t rizzforge:f0-recovery .
bash test/recovery/run.sh
echo 'Local self-hosted checks passed. External release gates: see docs/status.md.'
