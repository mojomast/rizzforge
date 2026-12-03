#!/usr/bin/env bash
set -euo pipefail
# Pass a local production runtime image containing the pinned planner deps.
image=${1:?usage: bash test/pi-settings/ipc-run.sh IMAGE}
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
docker run --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges \
  --user 999:999 --tmpfs /run/rizzforge-pi:rw,noexec,nosuid,nodev,uid=999,gid=999,mode=0700 \
  --tmpfs /data:ro,noexec,nosuid,nodev \
  --mount "type=bind,source=$root/apps/planner/test-worker,target=/app/apps/planner/test-worker,readonly" \
  --mount "type=bind,source=$root/apps/api/pi/test-client.mjs,target=/app/apps/api/pi/test-client.mjs,readonly" \
  --mount "type=bind,source=$root/test/pi-settings/ipc.test.mjs,target=/app/test/pi-settings/ipc.test.mjs,readonly" \
  --mount "type=bind,source=$root/contracts/examples/pi-settings.json,target=/app/contracts/examples/pi-settings.json,readonly" \
  --entrypoint node "$image" --test test/pi-settings/ipc.test.mjs
