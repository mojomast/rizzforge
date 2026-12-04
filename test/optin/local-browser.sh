#!/usr/bin/env bash
# Run the shipped first-owner flow on a fresh local-only installation.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?Build the production target first}"
name="rf-keyless-$(cat /proc/sys/kernel/random/uuid)"
marker=org.rizzforge.go.installation
port=$(node -e "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
cleanup() {
  local cid vol
  for cid in $(docker ps -aq --no-trunc --filter "label=$marker=$name"); do docker rm -fv "$cid" >/dev/null; done
  for vol in $(docker volume ls -q --filter "label=$marker=$name"); do docker volume rm "$vol" >/dev/null; done
  for net in $(docker network ls -q --no-trunc --filter "label=$marker=$name"); do docker network rm "$net" >/dev/null; done
}
trap cleanup EXIT
bash infra/opencode-go/run.sh start "$name" "$port" "$RIZZFORGE_TEST_IMAGE"
RF_LOCAL_TEST_NAME="$name" RF_LOCAL_TEST_ORIGIN="http://127.0.0.1:$port" node --test test/optin/local-browser.test.mjs
