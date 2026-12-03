#!/usr/bin/env bash
# Test the real image; clean up only the uniquely named fixture resources.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
id="rizzforge-e2e-$(node -e 'console.log(require("crypto").randomUUID())')"
root=$(mktemp -d); image=${RIZZFORGE_TEST_IMAGE:-rizzforge:e2e}
cleanup(){ docker rm -fv "$id" >/dev/null 2>&1 || :;docker volume rm "$id" >/dev/null 2>&1 || :;rm -rf "$root"; };trap cleanup EXIT
if [[ -z ${RIZZFORGE_TEST_IMAGE:-} ]];then docker build -q -t "$image" .;fi
port=$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
export RIZZFORGE_DATA="$root" RIZZFORGE_ORIGIN="http://127.0.0.1:$port"
docker run -d --name "$id" --mount "type=volume,src=$id,dst=/data" --stop-timeout 60 --cap-drop ALL --security-opt no-new-privileges -e RIZZFORGE_ORIGIN -p "127.0.0.1:$port:7410" "$image" >/dev/null
for ((i=0;i<120;i++));do curl -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null 2>&1 && break; sleep .25;done
curl -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null
docker exec "$id" cat /data/setup-token >"$root/setup-token"
REVIEW_BASE_URL="$RIZZFORGE_ORIGIN" node --test test/review/*.test.mjs
case "${RIZZFORGE_TEST_CASE:-journey}" in
  participants) RIZZFORGE_SETUP_FILE="$root/setup-token" node test/e2e/participants.mjs ;;
  retention) node --test test/terra-round3/retention.test.mjs ;;
  journey) RIZZFORGE_TEST_CONTAINER="$id" node --test test/e2e/journey.test.mjs ;;
  *) echo 'Unknown e2e test case' >&2; exit 2 ;;
esac
