#!/usr/bin/env bash
# Fresh disposable production-runtime container and networkless synthetic sidecar.
set -euo pipefail
set +x
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?supply the built local production image}"
image=$(docker image inspect -f '{{.Id}}' "$RIZZFORGE_TEST_IMAGE")
case "$#/${1:-}" in
  0/) probe=test/loop-browser/browser.test.mjs ;;
  1/findings) probe=test/findings-shipped/browser.test.mjs ;;
  1/graph-authoring) probe=test/graph-authoring/shipped.test.mjs ;;
  1/plan-scale) probe=test/plan-scale/shipped.test.mjs ;;
  *) echo 'Usage: run.sh [findings|graph-authoring|plan-scale]' >&2; exit 2 ;;
esac
docker image inspect "$image" >/dev/null
id=$(cat /proc/sys/kernel/random/uuid)
name="rizzforge-go-test-$id"
label=org.rizzforge.go.fixture
vols=(); for suffix in data worker broker ledger broker-secrets pi-secrets control; do vols+=("$name-$suffix"); done
proxy_pid=
cleanup() {
  if [[ -n $proxy_pid ]]; then kill "$proxy_pid" 2>/dev/null || :; wait "$proxy_pid" 2>/dev/null || :; fi
  for c in "$name" "$name-sidecar" "$name-worker"; do
    if [[ $(docker inspect -f "{{index .Config.Labels \"$label\"}}" "$c" 2>/dev/null || :) == "$name" ]]; then docker rm -fv "$c" >/dev/null; fi
  done
  for v in "${vols[@]}"; do
    if [[ $(docker volume inspect -f "{{index .Labels \"$label\"}}" "$v" 2>/dev/null || :) == "$name" ]]; then docker volume rm "$v" >/dev/null; fi
  done
  if [[ $(docker network inspect -f "{{index .Labels \"$label\"}}" "$name-net" 2>/dev/null || :) == "$name" ]]; then docker network rm "$name-net" >/dev/null; fi
}
trap cleanup EXIT
docker network create --internal --label "$label=$name" "$name-net" >/dev/null
for v in "${vols[@]}"; do docker volume create --label "$label=$name" "$v" >/dev/null; done
safe=(--pull never --cap-drop ALL --security-opt no-new-privileges)
docker run --rm "${safe[@]}" --cap-add CHOWN --cap-add FOWNER --network none --user 0:0 --entrypoint sh \
  -v "$name-data:/data" -v "$name-worker:/worker" -v "$name-broker:/broker" -v "$name-ledger:/ledger" \
  -v "$name-broker-secrets:/broker-secrets" -v "$name-pi-secrets:/pi-secrets" -v "$name-control:/control" "$image" -ceu \
  'chmod 700 /data /worker /broker /ledger /broker-secrets /pi-secrets /control; umask 077; head -c 32 /dev/urandom >/pi-secrets/rizzforge-pi-key; chmod 400 /pi-secrets/rizzforge-pi-key; chown 999:999 /pi-secrets/rizzforge-pi-key; chown 999:999 /data /worker /broker /ledger /broker-secrets /pi-secrets /control'
mounts=(--mount "type=bind,src=$PWD/test/loop-browser,dst=/opt/go-test,readonly")
scenario=()
if [[ ${1:-} == graph-authoring ]]; then
  mounts+=(--mount "type=bind,src=$PWD/test/graph-authoring,dst=/opt/graph-test,readonly")
  scenario=(graph-authoring)
fi
if [[ ${1:-} == plan-scale ]]; then
  mounts+=(--mount "type=bind,src=$PWD/test/plan-scale,dst=/opt/scale-test,readonly")
  scenario=(plan-scale)
fi
docker run -d "${safe[@]}" --network none --read-only --user 999:999 --name "$name-sidecar" --label "$label=$name" \
  "${mounts[@]}" -v "$name-broker:/run/rizzforge-go-broker" \
  -v "$name-ledger:/var/lib/rizzforge-go" -v "$name-broker-secrets:/run/secrets" -v "$name-control:/test-control" \
  --entrypoint node "$image" /opt/go-test/bootstrap.mjs broker "${scenario[@]}" >/dev/null
docker run -d "${safe[@]}" --network none --read-only --user 999:999 --name "$name-worker" --label "$label=$name" \
  -v "$name-worker:/run/rizzforge-go" -v "$name-broker:/run/rizzforge-go-broker:ro" \
  --entrypoint node "$image" /app/apps/planner/opencode-go/worker.mjs >/dev/null
port=$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
docker run -d "${safe[@]}" --network "$name-net" --name "$name" --label "$label=$name" \
  -e "RIZZFORGE_ORIGIN=http://127.0.0.1:$port" -e RIZZFORGE_GO_GRANT_ID=synthetic-grant \
  -e RIZZFORGE_PI_WORKER=socket -v "$name-data:/data" \
  -v "$name-worker:/run/rizzforge-go:ro" -v "$name-pi-secrets:/run/secrets:ro" "$image" >/dev/null
ip=$(docker inspect -f "{{with index .NetworkSettings.Networks \"$name-net\"}}{{.IPAddress}}{{end}}" "$name")
node test/loop-e2e/proxy.mjs "$ip" "$port" &
proxy_pid=$!
for ((i=0;i<160;i++)); do
  kill -0 "$proxy_pid" 2>/dev/null || { echo "Loopback relay failed" >&2; exit 1; }
  if curl --noproxy '*' -fsS --max-time 1 "http://127.0.0.1:$port/readyz" >/dev/null 2>&1 && \
     docker exec "$name-worker" test -S /run/rizzforge-go/worker.sock && \
     docker exec "$name-sidecar" test -S /run/rizzforge-go-broker/broker.sock; then break; fi
  if [[ $i == 159 ]]; then echo 'Disposable stack not ready' >&2; exit 1; fi
  sleep .25
done
RF_GO_NAME="$name" RF_GO_ORIGIN="http://127.0.0.1:$port" node --test "$probe"
