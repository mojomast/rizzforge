#!/usr/bin/env bash
# Boot a fresh, loopback-only production container; no browser tracing.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
export TMPDIR="${TMPDIR:-$HOME/.cache/rizzforge-contrib/tmp}"
mkdir -p "$TMPDIR"
unset DEBUG NODE_DEBUG PWDEBUG
: "${SEMANTIC_PLAYWRIGHT:?Set to the installed playwright-core path}"
: "${SEMANTIC_CHROMIUM:?Set to the installed Chromium executable}"
export RIZZFORGE_TEST_CONTAINER="rizzforge-semantic-$(node -p 'require("node:crypto").randomUUID()')"
port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
export RIZZFORGE_ORIGIN="http://127.0.0.1:$port"
image=$(docker image inspect --format '{{.Id}}' "${RIZZFORGE_TEST_IMAGE:-rizzforge:contrib-r4}")
echo "Production image $image"
cid=''
cleanup() {
  if [[ -n "$cid" ]]; then docker rm -fv "$cid" >/dev/null 2>&1 || :; fi
  docker volume rm "$RIZZFORGE_TEST_CONTAINER" >/dev/null 2>&1 || :
}
trap cleanup EXIT
cid=$(docker create --name "$RIZZFORGE_TEST_CONTAINER" --mount "type=volume,src=$RIZZFORGE_TEST_CONTAINER,dst=/data" \
  --cap-drop ALL --security-opt no-new-privileges -e RIZZFORGE_ORIGIN -p "127.0.0.1:$port:7410" "$image")
docker start "$cid" >/dev/null
for ((i=0;i<160;i++)); do
  curl --noproxy '*' --max-time 2 -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null 2>&1 && break
  sleep .25
done
curl --noproxy '*' --max-time 2 -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null
node --test test/contributor-semantic-tools/shipped.mjs
