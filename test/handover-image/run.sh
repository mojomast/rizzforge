#!/usr/bin/env bash
# Run against fresh production containers, with the image's own PostgreSQL.
set -euo pipefail
cd "$(dirname "$0")/../.."

id=""
remove_fixture() {
  if [[ -n "$id" ]]; then
    docker rm -fv "$id" >/dev/null 2>&1 || :
    docker volume rm "$id" >/dev/null 2>&1 || :
    id=""
  fi
}
trap remove_fixture EXIT

image=${RIZZFORGE_TEST_IMAGE:-rizzforge:handover-image}
if [[ -z ${RIZZFORGE_TEST_IMAGE:-} ]]; then
  docker build --target production -t "$image" .
fi
image=$(docker image inspect --format '{{.Id}}' "$image")
printf 'Testing production image %s\n' "$image"

for scenario in pause expiry; do
  id="rizzforge-handover-$(node -e 'console.log(require("node:crypto").randomUUID())')"
  # The image requires a canonical origin at startup. Only the runner's
  # loopback is exposed, and there is no provider configuration or host mount.
  port=$(node -e 'const s = require("node:net").createServer(); s.listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); });')
  origin="http://127.0.0.1:$port"
  docker run -d --name "$id" --mount "type=volume,src=$id,dst=/data" --stop-timeout 60 \
    --cap-drop ALL --security-opt no-new-privileges -e "RIZZFORGE_ORIGIN=$origin" \
    -p "127.0.0.1:$port:7410" "$image" >/dev/null
  for ((i=0; i<120; i++)); do
    curl -fsS --max-time 1 "$origin/readyz" >/dev/null 2>&1 && break
    sleep .25
  done
  curl -fsS --max-time 2 "$origin/readyz" >/dev/null
  RF_HANDOVER_CONTAINER="$id" RF_HANDOVER_ORIGIN="$origin" RF_HANDOVER_CASE="$scenario" \
    node --test test/handover-image/handover.test.mjs
  remove_fixture
done
