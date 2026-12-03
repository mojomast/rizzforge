#!/usr/bin/env bash
# Disposable production-entrypoint fixture on a real local Docker socket.
set -euo pipefail
cd "$(dirname "$0")/../.."
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT
image=${RIZZFORGE_TEST_IMAGE:-rizzforge:findings-812a4d2}
docker image inspect "$image" >/dev/null
node_base=node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
python_base=python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b
docker image inspect "$node_base" "$python_base" >/dev/null
tag="operator-runner-$(cat /proc/sys/kernel/random/uuid)"
scratch=$(mktemp -d "${TMPDIR:-/tmp/opencode}/go-managed.XXXXXXXX")
cleanup() {
  docker rm -fv "$tag" >/dev/null 2>&1 || :
  docker image rm "$tag" >/dev/null 2>&1 || :
  rm -rf "$scratch"
}
trap cleanup EXIT
cat >"$scratch/Dockerfile" <<EOF
FROM $node_base AS node
FROM $python_base
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY curl /usr/local/bin/curl
EOF
# Probe the actual /readyz handler on the API's own loopback. The fixture
# explicitly disables API networking, and its runner has no network either.
cat >"$scratch/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ ${!#} =~ ^http://127\.0\.0\.1:([0-9]+)/readyz$ ]]
expected="127.0.0.1:${BASH_REMATCH[1]}"
actual=$(docker container inspect -f '{{with (index .HostConfig.PortBindings "7410/tcp")}}{{(index . 0).HostIp}}:{{(index . 0).HostPort}}{{end}}' "$RF_ROTATE_NAME")
[[ $expected == "$actual" ]]
docker exec "$RF_ROTATE_NAME" node -e 'require("node:http").get({host:"127.0.0.1", port:7410, path:"/readyz", headers:{Host:process.argv[1]}, signal:AbortSignal.timeout(2000)}, r => {r.resume(); if(r.statusCode!==200) process.exitCode=1}).on("error", () => {process.exitCode=1})' "$expected"
EOF
chmod 0755 "$scratch/curl"
DOCKER_BUILDKIT=0 docker build --pull=false --network none --quiet -t "$tag" "$scratch" >/dev/null
docker run --rm --pull never --name "$tag" --network none \
  --mount type=bind,src=/var/run/docker.sock,dst=/var/run/docker.sock \
  --mount "type=bind,src=$(command -v docker),dst=/usr/local/bin/docker,readonly" \
  --mount "type=bind,src=$PWD,dst=/repo,readonly" \
  --env "RIZZFORGE_TEST_IMAGE=$image" --env RF_OPERATOR_UID=23456 --env RF_FIXTURE_API_LOOPBACK=1 \
  --workdir /repo --entrypoint bash "$tag" test/loop-grants/launcher.sh
