#!/usr/bin/env bash
# Build/use a production image, run disposable API + browser hydration acceptance, clean up.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$ROOT"
IMAGE="${HYDRATION_ACCEPTANCE_IMAGE:-rizzforge:hydration-acceptance}"
if [[ "${HYDRATION_ACCEPTANCE_SKIP_BUILD:-0}" != "1" ]]; then
  docker build --target production -t "$IMAGE" "$ROOT"
fi
export HYDRATION_ACCEPTANCE_IMAGE="$IMAGE"
export HYDRATION_ACCEPTANCE_OUTPUT="${HYDRATION_ACCEPTANCE_OUTPUT:-/tmp/hydration-acceptance-results.json}"
node test/operations/hydration-acceptance/run.mjs "$IMAGE"
