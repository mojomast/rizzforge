#!/usr/bin/env bash
# Disposable local settings installations. Never adopt or erase an existing volume.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
usage(){ echo 'Usage: run.sh start NAME PORT LOCAL_IMAGE | stop NAME | resume NAME' >&2; exit 2; }
[[ $# -ge 2 ]] || usage
action=$1 name=$2
[[ $name =~ ^[a-z][a-z0-9-]{2,48}$ ]] || usage
label=org.rizzforge.pi.installation
check_container(){ [[ $(docker container inspect -f "{{ index .Config.Labels \"$label\" }}" "$1") == "$name" ]]; }
if [[ $action == stop || $action == resume ]]; then
  [[ $# == 2 ]] || usage
  check_container "$name" && check_container "$name-worker" || { echo 'Unknown installation.' >&2; exit 1; }
  if [[ $action == stop ]]; then docker stop "$name" "$name-worker"; else docker start "$name-worker" "$name"; fi
  exit
fi
[[ $action == start && $# == 4 && $3 =~ ^[1-9][0-9]{0,4}$ && $3 -le 65535 ]] || usage
port=$3 image=$(docker image inspect --format '{{.Id}}' -- "$4")
for c in "$name" "$name-worker"; do
  if docker container inspect "$c" >/dev/null 2>&1; then echo "Container already exists: $c. Use resume or choose a fresh name." >&2; exit 1; fi
done
allocation=$(cat /proc/sys/kernel/random/uuid)
for v in "$name-data" "$name-socket" "$name-key"; do
  if docker volume inspect "$v" >/dev/null 2>&1; then echo "Volume already exists: $v. Choose a fresh name." >&2; exit 1; fi
done
# Build from precisely the locally resolved production image. Separate image:
# no server, DB binaries, transaction credentials, or project data mounted.
worker_tag="rizzforge:pi-test-worker-${image:7:16}"
# BuildKit treats bare config IDs in FROM as registry image names. Resolve a
# unique local tag for this build and drop the temporary tag afterwards.
source_tag="rizzforge:pi-source-$allocation"
docker tag "$image" "$source_tag"
trap 'docker image rm "$source_tag" >/dev/null 2>&1 || :' EXIT
docker build -q --network none --build-arg "RIZZFORGE_IMAGE=$source_tag" -f infra/pi-test/Dockerfile -t "$worker_tag" infra/pi-test >/dev/null
worker=$(docker image inspect --format '{{.Id}}' "$worker_tag")
for v in "$name-data" "$name-socket" "$name-key"; do
  docker volume create --label "$label=$name" --label "org.rizzforge.pi.allocation=$allocation" "$v" >/dev/null
  [[ $(docker volume inspect -f '{{index .Labels "org.rizzforge.pi.allocation"}}' "$v") == "$allocation" ]] || { echo 'Volume allocation conflict' >&2; exit 1; }
done
safe=(--pull never --cap-drop ALL --security-opt no-new-privileges)
docker run --rm "${safe[@]}" --cap-add CHOWN --network none --read-only --user 0:0 --entrypoint sh \
  -v "$name-key:/key" -v "$name-socket:/sock" "$worker" -ceu \
  'test -z "$(ls -A /key)"; test -z "$(ls -A /sock)"; umask 077; head -c 32 /dev/urandom >/key/rizzforge-pi-key; chmod 0700 /sock; chmod 0400 /key/rizzforge-pi-key; chown 999:999 /key/rizzforge-pi-key /sock'
docker run -d "${safe[@]}" --network none --read-only --user 999:999 --memory 384m --cpus 1 --pids-limit 64 \
  --label "$label=$name" --name "$name-worker" -v "$name-socket:/run/rizzforge-pi" \
  -e "RIZZFORGE_PI_TEST_TURN_DELAY_MS=${RIZZFORGE_PI_TEST_TURN_DELAY_MS:-0}" "$worker" >/dev/null
docker run -d "${safe[@]}" --stop-timeout 60 --label "$label=$name" --name "$name" \
  -p "127.0.0.1:$port:7410" -e "RIZZFORGE_ORIGIN=http://127.0.0.1:$port" -e RIZZFORGE_PI_WORKER=socket \
  -e "RIZZFORGE_PI_TEST_CLAIM_DELAY_MS=${RIZZFORGE_PI_TEST_CLAIM_DELAY_MS:-0}" \
  -v "$name-data:/data" -v "$name-socket:/run/rizzforge-pi:ro" -v "$name-key:/run/secrets:ro" "$image" >/dev/null
for ((i=0;i<120;i++)); do
  if curl --noproxy '*' -fsS --max-time 2 "http://127.0.0.1:$port/readyz" >/dev/null 2>&1 && \
     docker exec "$name-worker" test -S /run/rizzforge-pi/worker.sock; then
    echo "Ready: http://127.0.0.1:$port/setup (installation $name)"; exit 0
  fi
  sleep .25
done
echo 'Startup did not reach readiness. Inspect the named containers. Resources were retained.' >&2; exit 1
