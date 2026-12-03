#!/usr/bin/env bash
# Fresh disposable production-runtime container and networkless synthetic sidecar.
set -euo pipefail
set +x
cd "$(dirname "$0")/../.."
export PATH="/home/mojo/.local/bin:$PATH"
export TMPDIR="${TMPDIR:-$HOME/.cache/rizzforge-go/tmp}"
image=${RIZZFORGE_TEST_IMAGE:-rizzforge:contributor-verified}
scenario=${1:-tool}
[[ $scenario == tool || $scenario == bad-billing ]] || { echo 'Usage: run.sh [tool|bad-billing]' >&2; exit 2; }
docker image inspect "$image" >/dev/null
id=$(cat /proc/sys/kernel/random/uuid)
name="rizzforge-go-test-$id"
label=org.rizzforge.go.fixture
vols=(); for suffix in data worker broker ledger broker-secrets pi-secrets control; do vols+=("$name-$suffix"); done
cleanup() {
  for c in "$name" "$name-sidecar" "$name-worker"; do
    if [[ $(docker inspect -f "{{index .Config.Labels \"$label\"}}" "$c" 2>/dev/null || :) == "$name" ]]; then docker rm -fv "$c" >/dev/null; fi
  done
  for v in "${vols[@]}"; do
    if [[ $(docker volume inspect -f "{{index .Labels \"$label\"}}" "$v" 2>/dev/null || :) == "$name" ]]; then docker volume rm "$v" >/dev/null; fi
  done
}
trap cleanup EXIT
for v in "${vols[@]}"; do docker volume create --label "$label=$name" "$v" >/dev/null; done
safe=(--pull never --cap-drop ALL --security-opt no-new-privileges)
docker run --rm "${safe[@]}" --cap-add CHOWN --cap-add FOWNER --network none --user 0:0 --entrypoint sh \
  -v "$name-data:/data" -v "$name-worker:/worker" -v "$name-broker:/broker" -v "$name-ledger:/ledger" \
  -v "$name-broker-secrets:/broker-secrets" -v "$name-pi-secrets:/pi-secrets" -v "$name-control:/control" "$image" -ceu \
  'chmod 700 /data /worker /broker /ledger /broker-secrets /pi-secrets /control; umask 077; head -c 32 /dev/urandom >/pi-secrets/rizzforge-pi-key; chmod 400 /pi-secrets/rizzforge-pi-key; chown 999:999 /pi-secrets/rizzforge-pi-key; chown 999:999 /data /worker /broker /ledger /broker-secrets /pi-secrets /control'
mounts=(--mount "type=bind,src=$PWD/apps/planner/opencode-go,dst=/app/apps/planner/opencode-go,readonly"
        --mount "type=bind,src=$PWD/test/opencode-go-integrated,dst=/opt/go-test,readonly")
docker run -d "${safe[@]}" --network none --read-only --user 999:999 --name "$name-sidecar" --label "$label=$name" \
  "${mounts[@]}" -v "$name-broker:/run/rizzforge-go-broker" \
  -v "$name-ledger:/var/lib/rizzforge-go" -v "$name-broker-secrets:/run/secrets" -v "$name-control:/test-control" \
  --entrypoint node "$image" /opt/go-test/bootstrap.mjs broker "$scenario" >/dev/null
docker run -d "${safe[@]}" --network none --read-only --user 999:999 --name "$name-worker" --label "$label=$name" \
  "${mounts[@]}" -v "$name-worker:/run/rizzforge-go" -v "$name-broker:/run/rizzforge-go-broker:ro" \
  --entrypoint node "$image" /opt/go-test/bootstrap.mjs worker >/dev/null
port=$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
docker run -d "${safe[@]}" --name "$name" --label "$label=$name" -p "127.0.0.1:$port:7410" \
  -e "RIZZFORGE_ORIGIN=http://127.0.0.1:$port" -e RIZZFORGE_GO_GRANT_ID=synthetic-grant \
  -e RIZZFORGE_PI_WORKER=socket "${mounts[@]}" --mount "type=bind,src=$PWD/apps/api,dst=/app/apps/api,readonly" -v "$name-data:/data" \
  -v "$name-worker:/run/rizzforge-go:ro" -v "$name-pi-secrets:/run/secrets:ro" "$image" >/dev/null
for ((i=0;i<160;i++)); do
  if curl --noproxy '*' -fsS --max-time 1 "http://127.0.0.1:$port/readyz" >/dev/null 2>&1 && \
     docker exec "$name-worker" test -S /run/rizzforge-go/worker.sock && \
     docker exec "$name-sidecar" test -S /run/rizzforge-go-broker/broker.sock; then break; fi
  if [[ $i == 159 ]]; then echo 'Disposable stack not ready' >&2; exit 1; fi
  sleep .25
done
RF_GO_NAME="$name" RF_GO_ORIGIN="http://127.0.0.1:$port" RF_GO_SCENARIO="$scenario" node --test test/opencode-go-integrated/integrated.test.mjs
