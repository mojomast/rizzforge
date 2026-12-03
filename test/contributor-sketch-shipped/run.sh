#!/usr/bin/env bash
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?Set an already-built production image}"
unset DEBUG NODE_DEBUG PWDEBUG
export SKETCH_CONTAINER="rizzforge-sketch-$(node -p 'require("node:crypto").randomUUID()')"
port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
export RIZZFORGE_ORIGIN="http://127.0.0.1:$port"
cleanup() {
  if [[ -n ${cid:-} ]]; then
    docker rm -fv "$cid" >/dev/null 2>&1 || :
    docker volume rm "$SKETCH_CONTAINER" >/dev/null 2>&1 || :
  fi
}
trap cleanup EXIT
cid=$(docker create --name "$SKETCH_CONTAINER" --mount "type=volume,src=$SKETCH_CONTAINER,dst=/data" \
  --stop-timeout 60 --cap-drop ALL --security-opt no-new-privileges \
  --label "org.rizzforge.sketch.fixture=$SKETCH_CONTAINER" -e RIZZFORGE_ORIGIN -p "127.0.0.1:$port:7410" "$RIZZFORGE_TEST_IMAGE")
docker start "$cid" >/dev/null
for ((i=0;i<160;i++)); do
  curl --noproxy '*' --max-time 2 -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null 2>&1 && break
  sleep .25
done
curl --noproxy '*' --max-time 2 -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null
docker exec "$cid" test -s /data/setup-token
node --test test/contributor-sketch-shipped/browser.test.mjs
