#!/usr/bin/env bash
# Runs the built base runtime with just the candidate API mounted over it, and
# real Go worker/broker modules; the synthetic transport is network-isolated.
set -euo pipefail
set +x
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?supply a local b8bb841-compatible production image}"
image=$(docker image inspect -f '{{.Id}}' "$RIZZFORGE_TEST_IMAGE")
name="rizzforge-plan-fixture-$(cat /proc/sys/kernel/random/uuid)"
cleanup() {
  docker rm -fv "$name" "$name-worker" "$name-broker" >/dev/null 2>&1 || :
  for volume in data worker broker control; do docker volume rm "$name-$volume" >/dev/null 2>&1 || :; done
}
trap cleanup EXIT
safe=(--pull never --cap-drop ALL --security-opt no-new-privileges)
for volume in data worker broker control; do docker volume create "$name-$volume" >/dev/null; done
docker run --rm "${safe[@]}" --cap-add CHOWN --cap-add FOWNER --network none --user 0:0 --entrypoint sh \
  -v "$name-data:/data" -v "$name-worker:/worker" -v "$name-broker:/broker" -v "$name-control:/control" "$image" -ceu \
  'umask 077; mkdir /control/ledger; chown 999:999 /data /worker /broker /control/ledger /control; chmod 700 /data /worker /broker /control'
docker run -d "${safe[@]}" --network none --read-only --user 999:999 --name "$name-broker" \
  -v "$name-broker:/run/rizzforge-go-broker" -v "$name-control:/test-control" \
  -v "$PWD/test/loop-planning/broker-fixture.mjs:/opt/fixture.mjs:ro" --entrypoint node "$image" /opt/fixture.mjs >/dev/null
docker run -d "${safe[@]}" --network none --read-only --user 999:999 --name "$name-worker" \
  -v "$name-worker:/run/rizzforge-go" -v "$name-broker:/run/rizzforge-go-broker:ro" \
  --entrypoint node "$image" /app/apps/planner/opencode-go/worker.mjs >/dev/null
port=$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
docker run -d "${safe[@]}" --name "$name" -p "127.0.0.1:$port:7410" \
  -e "RIZZFORGE_ORIGIN=http://127.0.0.1:$port" -e RIZZFORGE_GO_GRANT_ID=synthetic-grant \
  -v "$name-data:/data" -v "$name-worker:/run/rizzforge-go:ro" -v "$PWD/apps/api:/app/apps/api:ro" "$image" >/dev/null
for ((i=0;i<160;i++)); do
  if curl --noproxy '*' -fsS --max-time 1 "http://127.0.0.1:$port/readyz" >/dev/null 2>&1 && \
     docker exec "$name-worker" test -S /run/rizzforge-go/worker.sock && \
     docker exec "$name-broker" test -S /run/rizzforge-go-broker/broker.sock; then break; fi
  if [[ $i == 159 ]]; then echo 'Disposable stack not ready' >&2; exit 1; fi
  sleep .25
done
RF_PLAN_NAME="$name" RF_PLAN_ORIGIN="http://127.0.0.1:$port" node --test test/loop-planning/shipped.test.mjs
