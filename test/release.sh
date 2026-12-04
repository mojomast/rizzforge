#!/usr/bin/env bash
# Repeatable local evidence profile; external release decisions are recorded separately.
set -euo pipefail
cd "$(dirname "$0")/.."
usage() { echo 'Usage: release.sh --profile self-hosted [-- COMMAND [ARG...]]' >&2; exit 2; }
[[ $# -ge 2 && $1 == --profile && $2 == self-hosted ]] || usage
shift 2
if (( $# )); then
    [[ $1 == -- && $# -ge 2 ]] || usage
    shift
fi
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
# A nonce in both the tag and the image config isolates concurrent runs and
# avoids deleting a preexisting (possibly untagged) identical image on cleanup.
run_id=$(openssl rand -hex 16)
marker=org.rizzforge.test.release-run
revision=$(git rev-parse --short HEAD)
owned_tags=()
build_fixture() {
    local ref=$1
    shift
    if docker image inspect -- "$ref" >/dev/null 2>&1; then
        printf 'Refusing to overwrite existing image %s\n' "$ref" >&2
        return 1
    fi
    owned_tags+=("$ref")
    printf 'Building release fixture %s\n' "$ref"
    docker build -q --label "$marker=$run_id" -t "$ref" "$@" .
}
cleanup_images() {
    local ref owner
    for ref in "${owned_tags[@]}"; do
        if owner=$(docker image inspect --format "{{with .Config.Labels}}{{index . \"$marker\"}}{{end}}" -- "$ref") && [[ $owner == "$run_id" ]]; then
            docker image rm --no-prune -- "$ref" || printf 'Could not remove release fixture %s\n' "$ref" >&2
        fi
    done
}
trap cleanup_images EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

image=${RIZZFORGE_TEST_IMAGE:-}
if [[ -n $image ]]; then
    # A caller-supplied reference must be local and is never registered for cleanup.
    printf 'Using supplied release image %s\n' "$image"
    docker image inspect --format '{{.Id}}' -- "$image"
else
    image="rizzforge:verify-$revision-$run_id"
    build_fixture "$image"
fi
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
recovery_image="rizzforge:verify-$revision-$run_id-recovery"
build_fixture "$recovery_image" --target recovery-fixture
bash test/recovery/run.sh "$recovery_image"
# CI can run additional consumers before the image's cleanup boundary.
if (( $# )); then RIZZFORGE_TEST_IMAGE="$image" "$@"; fi
echo 'Local self-hosted checks passed. External release gates: see docs/status.md.'
