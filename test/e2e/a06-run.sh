#!/usr/bin/env bash
# Run the normal HTTP journey with an API-process Pi observer. Do not change
# the production image, its entry point or command, or mount any host secrets.
set -euo pipefail
cd "$(dirname "$0")/../.."
observer="$PWD/test/e2e/a06-pi-observer.mjs"
umask 077
id="rizzforge-e2e-$(node -e 'console.log(require("crypto").randomUUID())')"
root=$(mktemp -d); image=${RIZZFORGE_TEST_IMAGE:-rizzforge:a06-e2e}
cleanup(){ docker rm -fv "$id" >/dev/null 2>&1 || :; docker volume rm "$id" >/dev/null 2>&1 || :; rm -rf "$root"; }; trap cleanup EXIT
if [[ -z ${RIZZFORGE_TEST_IMAGE:-} ]]; then docker build -q --target production -t "$image" .; fi
port=$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
export RIZZFORGE_DATA="$root" RIZZFORGE_ORIGIN="http://127.0.0.1:$port"
docker run -d --name "$id" --mount "type=volume,src=$id,dst=/data" \
  --mount "type=bind,src=$observer,dst=/a06-pi-observer.mjs,readonly" \
  --stop-timeout 60 --cap-drop ALL --security-opt no-new-privileges -e RIZZFORGE_ORIGIN \
  -e NODE_OPTIONS=--import=/a06-pi-observer.mjs -p "127.0.0.1:$port:7410" "$image" >/dev/null
for ((i=0;i<120;i++)); do curl -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null 2>&1 && break; sleep .25; done
curl -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null
docker exec "$id" cat /data/setup-token >"$root/setup-token"
RIZZFORGE_TEST_CONTAINER="$id" RIZZFORGE_A06_PI=1 node --test test/e2e/journey.test.mjs
