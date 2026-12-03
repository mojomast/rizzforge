#!/usr/bin/env bash
# Use a fresh volume and keep setup material out of command arguments and logs.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${CHROMIUM_BIN:?Provide a Chromium executable}"
: "${RIZZFORGE_TEST_IMAGE:?Build an image with the draft page and bundle routes}"
umask 077
root=$(mktemp -d "${TMPDIR:-/tmp}/rizzforge-draft-browser.XXXXXX")
id="rizzforge-draft-$(node -e 'console.log(require("crypto").randomUUID())')"
cleanup(){ docker rm -fv "$id" >/dev/null 2>&1 || :; docker volume rm "$id" >/dev/null 2>&1 || :; rm -rf "$root"; }
trap cleanup EXIT
export TMPDIR="$root"
port=$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
export RIZZFORGE_ORIGIN="http://127.0.0.1:$port" RIZZFORGE_SETUP_FILE="$root/setup-token" RIZZFORGE_TEST_CONTAINER="$id"
docker run -d --name "$id" --mount "type=volume,src=$id,dst=/data" --stop-timeout 60 --cap-drop ALL --security-opt no-new-privileges -e RIZZFORGE_ORIGIN -p "127.0.0.1:$port:7410" "$RIZZFORGE_TEST_IMAGE" >/dev/null
for ((i=0;i<120;i++)); do curl -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null 2>&1 && break; sleep .25; done
curl -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null
docker exec "$id" cat /data/setup-token >"$RIZZFORGE_SETUP_FILE"
node --test test/draft-browser/browser.test.mjs
