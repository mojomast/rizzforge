#!/usr/bin/env bash
# Disposable integration fixture. Needs trusted local Docker socket access and
# cached test bases. No registry, production containers, provider I/O or prune.
set -euo pipefail
cd "$(dirname "$0")/../.."
repo=$PWD
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT
sock=/var/run/docker.sock
node_base=node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
runner_base=python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b
docker image inspect "$node_base" "$runner_base" >/dev/null
name="optest-$(cat /proc/sys/kernel/random/uuid)"
image="rizzforge:$name"
temp_root=${TMPDIR:-/tmp/opencode}
[[ -d $temp_root ]] || temp_root=/tmp
scratch=$(mktemp -d "$temp_root/go-operator.XXXXXXXX")
cleanup() {
  local id c image_id
  local -a sidecar_images=()
  for c in "$name-worker" "$name-go-worker" "$name-go-broker"; do
    if image_id=$(docker container inspect -f '{{.Image}}' "$c" 2>/dev/null); then sidecar_images+=("$image_id"); fi
  done
  docker rm -fv "$name-runner" >/dev/null 2>&1 || :
  for c in "$name" "$name-worker" "$name-go-worker" "$name-go-broker" "rizzforge.go.lock.$name"; do
    id=$(docker container inspect -f '{{.Id}}' "$c" 2>/dev/null) || continue
    if [[ $c == rizzforge.go.lock.* ]]; then
      docker rm -v "$id" >/dev/null 2>&1 || :
      docker volume rm "rizzforge.go.import.$id" >/dev/null 2>&1 || :
    else
      docker rm -fv "$id" >/dev/null 2>&1 || :
    fi
  done
  while IFS= read -r orphan; do
    [[ -n $orphan ]] && docker volume rm "$orphan" >/dev/null 2>&1 || :
  done < <(docker volume ls -q --filter "label=org.rizzforge.go.operator-import-installation=$name")
  for image_id in "${sidecar_images[@]}"; do docker image rm "$image_id" >/dev/null 2>&1 || :; done
  docker network rm "$name-go-egress" >/dev/null 2>&1 || :
  for suffix in data socket key go-socket go-broker-socket go-receipts go-selector go-generations; do
    docker volume rm "$name-$suffix" >/dev/null 2>&1 || :
  done
  docker image rm "$image" >/dev/null 2>&1 || :
  rm -rf "$scratch"
}
trap cleanup EXIT
mkdir -p "$scratch/build/app/apps/planner" "$scratch/build/app/contracts/examples" "$scratch/bin"
chmod 0755 "$scratch"
cp --parents apps/planner/{domain.mjs,opencode-go/{broker-security,broker-ledger,models}.mjs,test-worker/chat-canvas.mjs} "$scratch/build/app"
cp contracts/examples/pi-settings.json "$scratch/build/app/contracts/examples/"
planner=$scratch/build/app/apps/planner
cp test/findings-operator/synthetic.mjs "$planner/opencode-go/broker-fixture.mjs"
printf 'import "../opencode-go/broker-fixture.mjs";\n' > "$planner/test-worker/server.mjs"
printf 'import "./broker-fixture.mjs";\n' > "$planner/opencode-go/worker.mjs"
cat > "$planner/opencode-go/broker.mjs" <<'EOF'
import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await import('./broker-fixture.mjs');
EOF
touch "$planner/opencode-go/worker-server.mjs"
cat > "$scratch/build/Dockerfile" <<EOF
FROM $node_base
WORKDIR /app
COPY app/ /app/
USER 999:999
ENTRYPOINT ["node", "/app/apps/planner/opencode-go/broker-fixture.mjs"]
EOF
# Python local HTTP probe in the cached slim runner (which lacks curl). It
# checks the actual fake readiness endpoint, without substituting Docker calls.
cat > "$scratch/bin/curl" <<'EOF'
#!/usr/local/bin/python3
import sys, urllib.request
assert sys.argv[-1].startswith('http://127.0.0.1:')
with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(sys.argv[-1], timeout=2): pass
EOF
chmod 0755 "$scratch/bin/curl"
DOCKER_BUILDKIT=0 docker build --quiet --pull=false --network none --tag "$image" "$scratch/build" >/dev/null
docker run --rm --pull never --name "$name-runner" --network host \
  --mount "type=bind,src=$sock,dst=$sock" \
  --mount "type=bind,src=$(command -v docker),dst=/usr/local/bin/docker,readonly" \
  --mount "type=bind,src=$repo,dst=/repo,readonly" \
  --mount "type=bind,src=$scratch/bin,dst=/fixture-bin,readonly" \
  --env "PATH=/fixture-bin:/usr/local/bin:/usr/bin:/bin" --workdir /repo --entrypoint bash \
  "$runner_base" test/findings-operator/socket-operator.sh "$name" "$image"
