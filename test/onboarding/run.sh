#!/usr/bin/env bash
# Run the browser/agent journey against a disposable loopback container.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${ONBOARD_TEST_PLAYWRIGHT:?Set absolute Playwright module path}"
: "${ONBOARD_TEST_CHROMIUM:?Set absolute Chromium executable path}"
umask 077
root=$(mktemp -d "${TMPDIR:-/tmp}/rizzforge-onboard.XXXXXX")
id="rizzforge-onboard-$(node -p 'require("crypto").randomUUID()')"
image=${ONBOARD_TEST_IMAGE:-rizzforge:onboard-fixture}
cleanup() {
  docker rm -fv "$id" >/dev/null 2>&1 || :
  docker volume rm "$id" >/dev/null 2>&1 || :
  rm -rf "$root"
}
trap cleanup EXIT
if [[ -z ${ONBOARD_TEST_IMAGE:-} ]]; then docker build -q -t "$image" .; fi
port=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
export ONBOARD_TEST_ORIGIN="http://127.0.0.1:$port"
docker run -d --name "$id" --mount "type=volume,src=$id,dst=/data" --cap-drop ALL \
  --security-opt no-new-privileges -e "RIZZFORGE_ORIGIN=$ONBOARD_TEST_ORIGIN" -p "127.0.0.1:$port:7410" "$image" >/dev/null
for ((i=0;i<120;i++)); do curl -fsS "$ONBOARD_TEST_ORIGIN/readyz" >/dev/null 2>&1 && break; sleep .25; done
curl -fsS "$ONBOARD_TEST_ORIGIN/readyz" >/dev/null
export ONBOARD_TEST_SETUP_FILE="$root/setup-token"
docker exec "$id" cat /data/setup-token > "$ONBOARD_TEST_SETUP_FILE"
if [[ -z ${ONBOARD_TEST_CLI:-} && -f packages/client/rizzforge.mjs ]]; then
  export ONBOARD_TEST_CLI="$PWD/packages/client/rizzforge.mjs"
fi
node --test test/onboarding/*.test.mjs
