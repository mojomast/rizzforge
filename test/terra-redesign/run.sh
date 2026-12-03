#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${CHROMIUM_BIN:?}" "${PLAYWRIGHT_MODULE:?}" "${AXE_JS:?}" "${RIZZFORGE_TEST_IMAGE:?}"
name="rizzforge-terra-r4-$(cat /proc/sys/kernel/random/uuid)"
port=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
export RIZZFORGE_ORIGIN="http://127.0.0.1:$port" RIZZFORGE_TEST_CONTAINER="$name"
cleanup(){ docker rm -fv "$name" >/dev/null 2>&1 || :; docker volume rm "$name" >/dev/null 2>&1 || :; }
trap cleanup EXIT
docker run -d --name "$name" --mount "type=volume,src=$name,dst=/data" --cap-drop ALL --security-opt no-new-privileges -e RIZZFORGE_ORIGIN -p "127.0.0.1:$port:7410" "$RIZZFORGE_TEST_IMAGE" >/dev/null
for ((i=0;i<160;i++)); do curl --noproxy '*' --max-time 2 -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null 2>&1 && break; sleep .25; done
curl --noproxy '*' -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null
node --test test/terra-redesign/browser.test.mjs
