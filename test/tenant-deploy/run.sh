#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?set to the locally available production image from the candidate runtime}"
umask 077
work=$(mktemp -d "${TMPDIR:-/tmp}/rizzforge-tenant.XXXXXXXX")
nonce=$(tr -d '-' </proc/sys/kernel/random/uuid)
a="proof-a-${nonce}"
b="proof-b-${nonce}"
collision="proof-c-${nonce}"
stopped_port="proof-d-${nonce}"
operator=(python3 infra/tenant-deploy/tenant.py)
docker() { env -u DOCKER_CONTEXT -u DOCKER_HOST docker --host unix:///var/run/docker.sock "$@"; }
cleanup() {
  local slug name
  for slug in "$a" "$b" "$collision" "$stopped_port"; do
    name=rizzforge-tenant-$slug
    docker container rm -fv "$name" >/dev/null 2>&1 || true
    docker volume rm "$name-data" >/dev/null 2>&1 || true
    docker network rm "$name-net" >/dev/null 2>&1 || true
  done
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if ! image=$(docker image inspect --format '{{.Id}}' "$RIZZFORGE_TEST_IMAGE" 2>"$work/image.err"); then
  echo 'FAIL: local production image unavailable' >&2; exit 1
fi
printf 'Image: %s; Linux Docker Engine: %s\n' "$image" "$(docker version --format '{{.Server.Version}}')"
docker run --rm --network none --pull never --entrypoint node "$image" --version
docker run --rm --network none --pull never --entrypoint postgres "$image" --version
read -r pa pb pc < <(python3 - <<'PY'
import socket
sockets = [socket.socket() for _ in range(3)]
for sock in sockets:
    sock.bind(('127.0.0.1', 0))
print(*(sock.getsockname()[1] for sock in sockets))
PY
)

expect_refusal() {
  local diagnostic=$1
  shift
  if "${operator[@]}" "$@" > "$work/refused.out" 2> "$work/refused.err" \
      || [[ -s "$work/refused.out" ]] || ! grep -Fq "$diagnostic" "$work/refused.err"; then
    echo "FAIL: expected refusal: $diagnostic" >&2; exit 1
  fi
}
name=rizzforge-tenant-$collision
docker volume create --label io.rizzforge.tenant-test=untouched "$name-data" >/dev/null
mount="type=volume,src=$name-data,dst=/data"
docker run --rm --pull never --network none --mount "$mount" --entrypoint sh "$image" -c ': > /data/untouched'
expect_refusal 'volume name already exists' provision "$collision" "$pc" "$image"
docker run --rm --pull never --network none --mount "$mount" --entrypoint sh "$image" -c 'test -f /data/untouched && test ! -e /data/postgres'
[[ $(docker volume inspect --format '{{index .Labels "io.rizzforge.tenant-test"}}' "$name-data") == untouched ]]
if docker container inspect "$name" >/dev/null 2>&1 || docker network inspect "$name-net" >/dev/null 2>&1; then
  echo 'FAIL: volume collision allocated another resource' >&2; exit 1
fi
printf 'PASS: pre-existing nonempty volume left untouched\n'

"${operator[@]}" provision "$a" "$pa" "$image" > "$work/a.json"
"${operator[@]}" provision "$b" "$pb" "$image" > "$work/b.json"
expect_refusal 'container name already exists' provision "$a" "$pc" "$image"
for suffix in a b; do
  "${operator[@]}" verify "$work/$suffix.json" | cmp "$work/$suffix.json" -
done
python3 - "$work" <<'PY'
import json
import sys
from pathlib import Path
p = Path(sys.argv[1])
a, b = (json.loads((p / f'{s}.json').read_text()) for s in ('a','b'))
for key in ('containerId', 'allocation', 'networkId', 'fingerprint', 'pgSystemId', 'port'):
    (p / f'wrong-{key}.json').write_text(json.dumps({**a, key: b[key]}))
PY
for key in containerId allocation networkId fingerprint pgSystemId port; do
  expect_refusal 'rizzforge tenant:' verify "$work/wrong-$key.json"
done
printf 'PASS: two original receipts verified; duplicate slug and swapped receipt identity fields refused\n'
node test/tenant-deploy/probe.mjs "$work/a.json" "$work/b.json"

cid=$(python3 -c 'import sys,json; print(json.load(sys.stdin)["containerId"])' < "$work/a.json")
docker container stop "$cid" >/dev/null
expect_refusal 'port already reserved' provision "$stopped_port" "$pa" "$image"
"${operator[@]}" verify "$work/b.json" | cmp "$work/b.json" -
docker container start "$cid" >/dev/null
for ((i=0; i<30; i++)); do
  [[ $(docker inspect --format '{{.State.Health.Status}}' "$cid") != healthy ]] || break
  sleep 1
done
"${operator[@]}" verify "$work/a.json" | cmp "$work/a.json" -
docker exec "$cid" test ! -e /data/setup-token
printf 'PASS: stopped port remains reserved; sibling verifies while stopped; restart preserves PG and installation identity without setup material\n'
