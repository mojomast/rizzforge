#!/usr/bin/env bash
# Isolated published loopback HTTP listener, real production image, no provider.
set -euo pipefail
set +x
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?supply the built local production image}"
image=$(docker image inspect -f '{{.Id}}' "$RIZZFORGE_TEST_IMAGE")
name="rizzforge-opt-agent-$(cat /proc/sys/kernel/random/uuid)"
label=org.rizzforge.opt-agent.fixture
proxy_pid=
cleanup() {
  if [[ -n $proxy_pid ]]; then kill "$proxy_pid" 2>/dev/null || :; wait "$proxy_pid" 2>/dev/null || :; fi
  if [[ $(docker inspect -f "{{index .Config.Labels \"$label\"}}" "$name" 2>/dev/null || :) == "$name" ]]; then docker rm -fv "$name" >/dev/null; fi
  if [[ $(docker volume inspect -f "{{index .Labels \"$label\"}}" "$name" 2>/dev/null || :) == "$name" ]]; then docker volume rm "$name" >/dev/null; fi
  if [[ $(docker network inspect -f "{{index .Labels \"$label\"}}" "$name" 2>/dev/null || :) == "$name" ]]; then docker network rm "$name" >/dev/null; fi
}
trap cleanup EXIT
docker network create --internal --label "$label=$name" "$name" >/dev/null
docker volume create --label "$label=$name" "$name" >/dev/null
port=$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
origin="http://127.0.0.1:$port"
docker run -d --pull never --cap-drop ALL --security-opt no-new-privileges --user 999:999 \
  --network "$name" --name "$name" --label "$label=$name" -e "RIZZFORGE_ORIGIN=$origin" -v "$name:/data" "$image" >/dev/null
ip=$(docker inspect -f "{{with index .NetworkSettings.Networks \"$name\"}}{{.IPAddress}}{{end}}" "$name")
node test/loop-e2e/proxy.mjs "$ip" "$port" &
proxy_pid=$!
for ((i=0;i<120;i++)); do
  kill -0 "$proxy_pid" 2>/dev/null || { echo 'Loopback relay failed' >&2; exit 1; }
  if curl --noproxy '*' -fsS --max-time 1 "$origin/readyz" >/dev/null 2>&1; then break; fi
  if [[ $i == 119 ]]; then echo 'Disposable stack not ready' >&2; exit 1; fi
  sleep .25
done
RF_AGENT_CONTAINER="$name" RF_AGENT_ORIGIN="$origin" node --test test/optin/agent-shipped.test.mjs
