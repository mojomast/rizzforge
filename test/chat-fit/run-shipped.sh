#!/usr/bin/env bash
# Fresh local production deployment only. Never echo setup material.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?Build the production Docker target}"
: "${CHAT_FIT_PLAYWRIGHT:?Provide Playwright index.mjs}"
: "${CHROMIUM_BIN:?Provide a Chromium executable}"
unset DEBUG NODE_DEBUG PWDEBUG
export RIZZFORGE_TEST_CONTAINER="rizzforge-chat-$(node -p 'require("node:crypto").randomUUID()')"
port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
export RIZZFORGE_ORIGIN="http://127.0.0.1:$port"
cleanup() {
  docker rm -fv "$RIZZFORGE_TEST_CONTAINER" >/dev/null 2>&1 || :
  docker volume rm "$RIZZFORGE_TEST_CONTAINER" >/dev/null 2>&1 || :
}
trap cleanup EXIT
docker run -d --name "$RIZZFORGE_TEST_CONTAINER" --mount "type=volume,src=$RIZZFORGE_TEST_CONTAINER,dst=/data" \
  --stop-timeout 60 --cap-drop ALL --security-opt no-new-privileges \
  -e RIZZFORGE_ORIGIN -p "127.0.0.1:$port:7410" "$RIZZFORGE_TEST_IMAGE" >/dev/null
for ((i=0;i<160;i++)); do
  curl --noproxy '*' --max-time 2 -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null 2>&1 && break
  sleep .25
done
curl --noproxy '*' --max-time 2 -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null
node --test test/chat-fit/shipped.test.mjs
