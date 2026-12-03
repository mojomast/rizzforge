#!/usr/bin/env bash
# Run against fresh loopback-only production deployments. Never trace credentials.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
unset DEBUG NODE_DEBUG PWDEBUG
: "${RIZZFORGE_TEST_IMAGE:?Set the production image}"
: "${CHROMIUM_BIN:?Set the Chromium executable}"
export RIZZFORGE_TEST_IMAGE CHROMIUM_BIN
export RIZZFORGE_IMAGE_ID
RIZZFORGE_IMAGE_ID=$(docker image inspect --format '{{.Id}}' "$RIZZFORGE_TEST_IMAGE")
cleanup() {
  if [[ -n ${cid:-} ]]; then
    docker rm -fv "$cid" >/dev/null
    cid=''
  fi
  if [[ -n ${name:-} ]] && docker volume inspect "$name" >/dev/null 2>&1; then
    docker volume rm "$name" >/dev/null
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for size in 30 150; do
  export RIZZFORGE_SCALE_NODES="$size"
  name="rizzforge-scale-$size-$(node -p 'require("node:crypto").randomUUID()')"
  export RIZZFORGE_TEST_CONTAINER="$name"
  port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
  export RIZZFORGE_ORIGIN="http://127.0.0.1:$port"
  docker volume create "$name" >/dev/null
  cid=$(docker create --name "$name" --mount "type=volume,src=$name,dst=/data" \
    --stop-timeout 60 --cap-drop ALL --security-opt no-new-privileges \
    -e RIZZFORGE_ORIGIN -p "127.0.0.1:$port:7410" "$RIZZFORGE_IMAGE_ID")
  docker start "$cid" >/dev/null
  for ((i=0;i<160;i++)); do
    curl --noproxy '*' -fsS --max-time 2 "$RIZZFORGE_ORIGIN/readyz" >/dev/null 2>&1 && break
    sleep .25
  done
  curl --noproxy '*' -fsS --max-time 2 "$RIZZFORGE_ORIGIN/readyz" >/dev/null
  node test/contributor-scale/benchmark.mjs
  cleanup
done
printf '%s\n' 'Dedicated containers and volumes removed.'
