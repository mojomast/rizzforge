#!/usr/bin/env bash
# Real production API and isolated test worker; each run allocates only fresh resources.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?Build and name the production image for this revision}"
case ${1:-} in
  browser) : "${PI_BROWSER_PLAYWRIGHT:?Absolute Playwright module path}" "${PI_BROWSER_CHROMIUM:?Chromium executable}";;
  lifecycle|runtime|queue) export RIZZFORGE_PI_TEST_TURN_DELAY_MS=1500 RIZZFORGE_PI_TEST_CLAIM_DELAY_MS=750;;
  *) echo 'Usage: run.sh browser|lifecycle|runtime|queue' >&2; exit 2;;
esac
name="rizzforge-pi-$(cat /proc/sys/kernel/random/uuid)"
port=$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
cleanup(){
  for c in "$name" "$name-worker"; do
    if [[ $(docker inspect -f '{{ index .Config.Labels "org.rizzforge.pi.installation" }}' "$c" 2>/dev/null) == "$name" ]]; then docker rm -fv "$c" >/dev/null; fi
  done
  for v in "$name-data" "$name-socket" "$name-key"; do
    if [[ $(docker volume inspect -f '{{index .Labels "org.rizzforge.pi.installation"}}' "$v" 2>/dev/null) == "$name" ]]; then docker volume rm "$v" >/dev/null; fi
  done
}
trap cleanup EXIT
bash infra/pi-test/run.sh start "$name" "$port" "$RIZZFORGE_TEST_IMAGE"
if [[ $1 == browser ]]; then
  PI_BROWSER_CONTAINER="$name" PI_BROWSER_ORIGIN="http://127.0.0.1:$port" node --test test/pi-browser/browser.test.mjs
else
  check=$1; if [[ $check == lifecycle ]]; then check=settings; fi
  RF_PI_NAME="$name" RF_PI_ORIGIN="http://127.0.0.1:$port" node --test "test/pi-lifecycle/$check.test.mjs"
fi
