#!/usr/bin/env bash
# Use a fresh volume/container even when an already-built image is supplied.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
# Keep Node preloads and HTTP debugging out of credential-bearing processes.
unset NODE_OPTIONS NODE_DEBUG NODE_DEBUG_NATIVE
if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)'; then
  echo 'Node.js 22.19+ is required on the host.' >&2
  exit 1
fi
id="rizzforge-interop-$(node -e 'console.log(require("node:crypto").randomUUID())')"
root=$(mktemp -d)
image=${RIZZFORGE_TEST_IMAGE:-rizzforge:$id}
cleanup() {
  docker rm -fv "$id" >/dev/null 2>&1 || :
  docker volume rm "$id" >/dev/null 2>&1 || :
  if [[ -z ${RIZZFORGE_TEST_IMAGE:-} ]]; then docker image rm "$image" >/dev/null 2>&1 || :; fi
  rm -rf "$root"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [[ -z ${RIZZFORGE_TEST_IMAGE:-} ]]; then docker build -q --target production -t "$image" .; fi
port=$(node -e "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
export RIZZFORGE_ORIGIN="http://127.0.0.1:$port" RIZZFORGE_INTEROP_DIR="$root" RIZZFORGE_INTEROP_CONTAINER="$id"
docker run -d --name "$id" --mount "type=volume,src=$id,dst=/data" --stop-timeout 60 \
  --cap-drop ALL --security-opt no-new-privileges -e RIZZFORGE_ORIGIN \
  -p "127.0.0.1:$port:7410" "$image" >/dev/null
for ((i=0;i<120;i++)); do
  curl -q --noproxy '*' --max-time 1 -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null 2>&1 && break
  sleep .25
done
curl -q --noproxy '*' --max-time 1 -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null
if ! docker exec "$id" cat /data/setup-token >"$root/setup-token" 2>/dev/null; then
  echo 'Could not read the disposable setup credential.' >&2
  exit 1
fi
node --test test/interop/interop.test.mjs
