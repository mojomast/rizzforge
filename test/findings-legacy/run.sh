#!/usr/bin/env bash
# Disposable Docker integration only; all Go inputs and receipts are synthetic.
set +x
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
[[ $# == 2 && $EUID == 0 ]] || { echo 'Usage (as root): bash test/findings-legacy/run.sh LOCAL_2ACCFDE_IMAGE LOCAL_MANAGED_IMAGE' >&2; exit 2; }
legacy_image=$(docker image inspect -f '{{.Id}}' "$1")
managed_image=$(docker image inspect -f '{{.Id}}' "$2")
legacy_ref=2accfdeb38d3bd75609876b6b1d5b316220867dc
v1_ref=e95bd700d9ec949b56a2dd74920906a62b64bc66
v2_ref=18a22c95c9878befe3b8a274497abea703313009
launcher="$PWD/infra/opencode-go/run.sh"
export REAL_DOCKER
REAL_DOCKER=$(command -v docker)
tmp=$(mktemp -d "${TMPDIR:-/tmp/opencode}/rizzforge-legacy.XXXXXXXX")
tag="n4-${tmp##*.}"
tag=${tag,,}
names=()
owner=org.rizzforge.go.installation
alloc=org.rizzforge.go.allocation
fixture=org.rizzforge.go.lifecycle-fixture
cleanup() {
  local n c v labels
  for n in "${names[@]}"; do
    for c in "$n" "$n-worker" "$n-go-worker" "$n-go-broker" "$n-save-api"; do
      labels=$(docker container inspect -f "{{index .Config.Labels \"$owner\"}}:{{index .Config.Labels \"$fixture\"}}" "$c" 2>/dev/null) || continue
      if [[ $labels == "$n:" || $labels == *":$tag" ]]; then
        docker rm -fv "$c" >/dev/null || :
      fi
    done
    for v in data socket key go-socket go-broker-socket go-receipts go-selector go-generations; do
      labels=$(docker volume inspect -f "{{index .Labels \"$owner\"}}:{{index .Labels \"$fixture\"}}" "$n-$v" 2>/dev/null) || continue
      if [[ $labels == "$n:" || $labels == ":$tag" ]]; then
        docker volume rm "$n-$v" >/dev/null || :
      fi
    done
    if [[ $(docker network inspect -f "{{index .Labels \"$owner\"}}" "$n-go-egress" 2>/dev/null) == "$n" ]]; then docker network rm "$n-go-egress" >/dev/null || :; fi
  done
  rm -rf -- "$tmp"
}
trap cleanup EXIT
trap 'echo "fixture failed at line $LINENO" >&2' ERR
mkdir "$tmp/bin"
install -m 0755 test/findings-legacy/docker.sh "$tmp/bin/docker"
export PATH="$tmp/bin:$PATH" STOP_TRACE="$tmp/stops"
for ref in "$legacy_ref" "$v1_ref" "$v2_ref"; do
  mkdir "$tmp/$ref"
  git archive "$ref" infra/opencode-go infra/pi-test | tar -x -C "$tmp/$ref"
done
fixture_create() {
  n="$tag-$1"
  names+=("$n")
  bootstrap="$tmp/$2/infra/opencode-go/run.sh"
  port=$(free_port)
  "$bootstrap" start "$n" "$port" "$3" synthetic-grant >/dev/null
  [[ $(docker network inspect -f '{{.Internal}}' "$n-go-egress") == true ]]
}
free_port() { node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})"; }
cid() { docker container inspect -f '{{.Id}}' "$1"; }
state() { [[ $(docker container inspect -f '{{.State.Running}}' "$1") == "$2" ]]; }
container_ids() {
  for role in "$n" "$n-go-worker" "$n-go-broker" "$n-worker"; do
    local id
    if id=$(cid "$role" 2>/dev/null); then printf '%s\n' "$id"; fi
  done
}
assert_stop_twice() {
  local ids=$1 id
  : >"$STOP_TRACE"
  "$launcher" stop "$n"
  [[ $(<"$STOP_TRACE") == "$ids" ]]
  while read -r id; do state "$id" false; done <<<"$ids"
  "$launcher" stop "$n"
  [[ $(<"$STOP_TRACE") == "$ids"$'\n'"$ids" ]]
  [[ $(container_ids) == "$ids" ]]
  while read -r id; do state "$id" false; done <<<"$ids"
}
reject() {
  local expected=$1
  shift
  : >"$STOP_TRACE"
  if "$launcher" "$@" >"$tmp/result" 2>&1; then echo "Unexpected success: $1" >&2; return 1; fi
  grep -Fq -- "$expected" "$tmp/result" || { printf 'Missing rejection for %s: %s\n' "$1" "$expected" >&2; return 1; }
  [[ ! -s $STOP_TRACE ]]
}

fixture_create legacy "$legacy_ref" "$legacy_image"
api_id=$(cid "$n")
pi_id=$(cid "$n-worker")
primary_key() {
  docker exec "$n" psql -XAt -v ON_ERROR_STOP=1 -h /run/rizzforge-pg -U rizzforge_admin -d rizzforge \
    -c "SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'rf_pi_go_allowance'::regclass AND contype = 'p'"
}
[[ $(primary_key) == 'PRIMARY KEY (w, grant_id)' ]]
reject 'Pre-selector installation: only stop' resume "$n"
reject 'Pre-selector installation: only stop' attach "$n" /unused/key /unused/grant
reject 'Pre-selector installation: only stop' preflight "$n" /unused/key /unused/grant
reject 'Pre-selector installation: only stop' renew "$n" new-grant /unused/key /unused/grant
state "$api_id" true; state "$pi_id" true

# An unrelated sidecar in the last stop slot prevents even the first stop.
docker run -d --pull never --network none --name "$n-go-broker" --label "$fixture=$tag" node:22-bookworm-slim sleep 120 >/dev/null
reject 'Refusing unrelated broker container' stop "$n"
state "$api_id" true; state "$pi_id" true; state "$n-go-broker" true
docker rm -f "$n-go-broker" >/dev/null
allocation=$(docker container inspect -f "{{index .Config.Labels \"$alloc\"}}" "$api_id")
docker run -d --rm --pull never --network none --name "$n-go-broker" --label "$fixture=$tag" \
  --label "$owner=$n" --label "$alloc=$allocation" --label org.rizzforge.go.role=broker node:22-bookworm-slim sleep 120 >/dev/null
reject 'Refusing unrelated broker container' stop "$n"
state "$api_id" true; state "$pi_id" true; state "$n-go-broker" true
docker rm -f "$n-go-broker" >/dev/null
docker volume create --label "$fixture=$tag" "$n-go-generations" >/dev/null
reject 'Unexpected managed volumes' stop "$n"
state "$api_id" true; state "$pi_id" true
docker volume rm "$n-go-generations" >/dev/null

# Use a valid installation/role/port, but an explicit empty or future selector.
# Keep the real historical API running under a temporary fixture-only name.
docker rename "$api_id" "$n-save-api"
for version in '' managed-v99 $'managed-v2\n'; do
  docker run -d --pull never --network none --name "$n" --label "$fixture=$tag" \
    --label "$owner=$n" --label "$alloc=$allocation" --label org.rizzforge.go.role=api \
    --label "org.rizzforge.go.selector=$version" -p "127.0.0.1:$(free_port):7410" node:22-bookworm-slim sleep 120 >/dev/null
  reject 'Unsupported Go selector version' stop "$n"
  state "$n" true; state "$api_id" true; state "$pi_id" true
  docker rm -f "$n" >/dev/null
done
docker rename "$api_id" "$n"
assert_stop_twice "$api_id"$'\n'"$pi_id"
"$bootstrap" resume "$n"
[[ $(primary_key) == 'PRIMARY KEY (w, grant_id)' ]]
echo 'PASS legacy keyless: guarded rejections, exact-ID idempotent stop, historical allowance key preserved'

# Generate a synthetic historical grant with the archived fixture, then attach
# using the unmodified historical launcher and actual built sidecar images.
mkdir "$tmp/inputs"
git show "$legacy_ref:test/opencode-go-integrated/grant.mjs" >"$tmp/grant.mjs"
printf '%s\n' '{"workspaceId":"synthetic-w","projectId":"synthetic-p","actorId":"synthetic-a","profileId":"synthetic-profile","profileRevision":1,"configRevision":1,"text":"synthetic"}' |
  docker run --rm -i --pull never --network none --user 0:0 \
    -v "$tmp/inputs:/run/secrets" -v "$tmp/grant.mjs:/grant.mjs:ro" node:22-bookworm-slim \
    sh -ceu 'node /grant.mjs; chown 999:999 /run/secrets/opencode-go-key /run/secrets/opencode-go-grant'
"$bootstrap" attach "$n" "$tmp/inputs/opencode-go-key" "$tmp/inputs/opencode-go-grant"
broker="$n-go-broker"
docker exec "$broker" node --input-type=module -e 'import { consumeGrant, LEDGER } from "/app/apps/planner/opencode-go/broker-security.mjs"; await consumeGrant(LEDGER, "synthetic-grant", "synthetic-turn");'
broker_image=$(docker container inspect -f '{{.Image}}' "$broker")
receipt_hash() {
  docker run --rm --pull never --network none --read-only --user 999:999 --entrypoint sha256sum \
    --mount "type=volume,src=$n-go-receipts,dst=/ledger,readonly" "$broker_image" /ledger/synthetic-grant
}
before=$(receipt_hash)
assert_stop_twice "$(container_ids)"
[[ $(receipt_hash) == "$before" ]]
# Reproduce an interrupted attachment that left only the broker. Deleting a
# verified disposable container here is a fixture action, not launcher behavior.
"$bootstrap" resume "$n"
docker rm -f "$n-go-worker" >/dev/null
state "$broker" true
assert_stop_twice "$(container_ids)"
[[ $(receipt_hash) == "$before" ]]
echo 'PASS legacy attached and broker-only: exact-ID idempotent stop and unchanged real historical receipt'

for version in v1 v2; do
  ref="${version}_ref"
  fixture_create "$version" "${!ref}" "$managed_image"
  [[ $(docker container inspect -f '{{index .Config.Labels "org.rizzforge.go.selector"}}' "$n") == "managed-$version" ]]
  ids=$(container_ids)
  assert_stop_twice "$ids"
  "$launcher" resume "$n"
  while read -r id; do state "$id" true; done <<<"$ids"
  "$bootstrap" attach "$n" "$tmp/inputs/opencode-go-key" "$tmp/inputs/opencode-go-grant"
  ids=$(container_ids)
  assert_stop_twice "$ids"
  "$launcher" resume "$n"
  while read -r id; do state "$id" true; done <<<"$ids"
  assert_stop_twice "$ids"
  docker volume inspect "$n-go-selector" "$n-go-generations" >/dev/null
  echo "PASS managed-$version: keyless and attached stop/resume, selector volumes retained"
done
