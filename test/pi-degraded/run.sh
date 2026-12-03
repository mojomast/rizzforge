#!/usr/bin/env bash
# Launch only a fresh, disposable installation; never accept a name or URL.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?Local shipped image ID or tag}"
: "${PI_BROWSER_PLAYWRIGHT:?Absolute Playwright module path}"
: "${PI_BROWSER_CHROMIUM:?Chromium executable path}"
image=$(docker image inspect -f '{{.Id}}' "$RIZZFORGE_TEST_IMAGE")
name="pi-d-$(cat /proc/sys/kernel/random/uuid)"
port=$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
cleanup() {
  local resource result=0
  for resource in "$name" "$name-worker"; do
    if [[ $(docker container inspect -f '{{index .Config.Labels "org.rizzforge.pi.installation"}}' "$resource" 2>/dev/null) == "$name" ]]; then
      docker rm -fv "$resource" >/dev/null || result=1
    fi
  done
  for resource in "$name-data" "$name-key" "$name-socket"; do
    if [[ $(docker volume inspect -f '{{index .Labels "org.rizzforge.pi.installation"}}' "$resource" 2>/dev/null) == "$name" ]]; then
      docker volume rm "$resource" >/dev/null || result=1
    fi
  done
  return "$result"
}
trap cleanup EXIT
export RIZZFORGE_PI_TEST_TURN_DELAY_MS=0 RIZZFORGE_PI_TEST_CLAIM_DELAY_MS=0
echo "Testing image $image"
bash infra/pi-test/run.sh start "$name" "$port" "$image"
PI_DEGRADED_NAME="$name" PI_DEGRADED_ORIGIN="http://127.0.0.1:$port" \
  node --test test/pi-degraded/browser.test.mjs
cleanup
trap - EXIT
