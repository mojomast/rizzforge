#!/usr/bin/env bash
# Exercise the real launcher and local production image with disposable names.
set +x
set -Eeuo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?supply a built local production image}"
launcher=$PWD/infra/opencode-go/run.sh
export REAL_DOCKER REAL_PYTHON FIXTURE OWNER ALLOC SCRATCH
REAL_DOCKER=$(command -v docker) REAL_PYTHON=$(command -v python3)
FIXTURE="rfopt-$(cat /proc/sys/kernel/random/uuid)"
OWNER=org.rizzforge.go.installation ALLOC=org.rizzforge.go.allocation
temp_root=${TMPDIR:-/tmp/opencode}
[[ -d $temp_root ]] || temp_root=/tmp
SCRATCH=$(mktemp -d "$temp_root/optin.XXXXXXXX")
new=$FIXTURE-new first=$FIXTURE-old managed=$FIXTURE-go unknown=$FIXTURE-none
unset DOCKER_CONTEXT
export DOCKER_HOST=unix:///var/run/docker.sock
cid() { docker container inspect -f '{{.Id}}' "$1"; }
cleanup() {
  local n alloc c v labels id status=$?
  trap - EXIT
  for n in "$new" "$first" "$managed" "$unknown"; do
    alloc=$(cat "$SCRATCH/$n.alloc" 2>/dev/null) || alloc=
    for c in "$n" "$n-worker" "$n-go-worker" "$n-go-broker"; do
      id=$(cid "$c" 2>/dev/null) || continue
      labels=$(docker container inspect -f "{{index .Config.Labels \"$OWNER\"}}:{{index .Config.Labels \"$ALLOC\"}}:{{index .Config.Labels \"optin.fixture\"}}" "$id") || continue
      if [[ $labels == "::$FIXTURE" || ( -n $alloc && $labels == "$n:$alloc:" ) ]]; then docker rm -fv "$id" >/dev/null || status=1; fi
    done
    for v in data socket key go-socket go-broker-socket go-receipts go-selector go-generations; do
      labels=$(docker volume inspect -f "{{index .Labels \"$OWNER\"}}:{{index .Labels \"$ALLOC\"}}:{{index .Labels \"optin.fixture\"}}" "$n-$v" 2>/dev/null) || continue
      if [[ $labels == "::$FIXTURE" || ( -n $alloc && $labels == "$n:$alloc:" ) ]]; then docker volume rm "$n-$v" >/dev/null || status=1; fi
    done
    id=$(docker network inspect -f '{{.Id}}' "$n-go-egress" 2>/dev/null) || continue
    labels=$(docker network inspect -f "{{index .Labels \"$OWNER\"}}:{{index .Labels \"$ALLOC\"}}" "$id") || continue
    if [[ -n $alloc && $labels == "$n:$alloc" ]]; then docker network rm "$id" >/dev/null || status=1; fi
  done
  rm -rf -- "$SCRATCH"
  exit "$status"
}
trap cleanup EXIT
trap 'echo "lifecycle fixture failed at line $LINENO" >&2' ERR
mkdir -p "$SCRATCH/bin" "$SCRATCH/first"
# Instrument the Docker CLI, not the launcher. All allowed operations go to the
# real daemon. Block Go builds in the new keyless start; make even the unused
# legacy/managed test broker networks internal. Never log Docker arguments.
cat >"$SCRATCH/bin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
args=("$@")
if [[ $1 == --host ]]; then shift 2; fi
if [[ ${READ_ONLY:-} == 1 ]]; then
  case "$1:${2:-}" in
    info:*|container:ls|container:inspect|network:ls|network:inspect|volume:ls|volume:inspect|image:inspect) ;;
    *) touch "$SCRATCH/unexpected"; exit 99 ;;
  esac
fi
if [[ $1 == build && ${NO_GO_BUILDS:-} == 1 ]]; then
  if [[ ${!#} != infra/pi-test ]]; then touch "$SCRATCH/unexpected"; exit 99; fi
  echo pi >>"$SCRATCH/builds"
fi
if [[ $1:${2:-} == volume:create && ${!#} == "$FIXTURE"-*-data ]]; then
  name=${!#}
  for a; do
    if [[ $a == "$ALLOC="* ]]; then printf '%s\n' "${a#*=}" >"$SCRATCH/${name%-data}.alloc"; break; fi
  done
fi
if [[ $1:${2:-} == network:create && ${!#} == "$FIXTURE"-*-go-egress ]]; then
  exec "$REAL_DOCKER" "${args[@]:0:${#args[@]}-1}" --internal "${!#}"
fi
if [[ ${RIZZFORGE_OPTIN_LOOPBACK:-} == 1 && $1 == create && -n ${RF_OPTIN_TARGET:-} ]]; then
  for ((i=0;i<${#args[@]}-1;i++)); do
    if [[ ${args[i]} == --name && ${args[i+1]} == "$RF_OPTIN_TARGET" && $RF_OPTIN_TARGET == "$FIXTURE"-* ]]; then
      args=("${args[@]:0:i}" --network none "${args[@]:i}")
      break
    fi
  done
fi
exec "$REAL_DOCKER" "${args[@]}"
SH
cat >"$SCRATCH/bin/python3" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
if [[ ${READ_ONLY:-} == 1 && $1 != - ]]; then touch "$SCRATCH/unexpected"; exit 99; fi
exec "$REAL_PYTHON" "$@"
SH
if [[ ${RIZZFORGE_OPTIN_LOOPBACK:-} == 1 ]]; then
  # For a networkless runner beside the real daemon: probe the actual API's
  # own loopback, matching the intended fixture and exact declared Host port.
  cat >"$SCRATCH/bin/curl" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
[[ ${!#} =~ ^http://127\.0\.0\.1:([0-9]+)/readyz$ && $RF_OPTIN_TARGET == "$FIXTURE"-* ]]
host="127.0.0.1:${BASH_REMATCH[1]}"
[[ $(docker inspect -f '{{with (index .HostConfig.PortBindings "7410/tcp")}}{{(index . 0).HostIp}}:{{(index . 0).HostPort}}{{end}}' "$RF_OPTIN_TARGET") == "$host" ]]
docker exec "$RF_OPTIN_TARGET" node -e 'require("node:http").get({host:"127.0.0.1",port:7410,path:"/readyz",headers:{Host:process.argv[1]},signal:AbortSignal.timeout(2000)},r=>{r.resume();if(r.statusCode!==200)process.exitCode=1}).on("error",()=>{process.exitCode=1})' "$host"
SH
fi
chmod 0755 "$SCRATCH/bin/"*
export PATH="$SCRATCH/bin:$PATH"
image=$(docker image inspect -f '{{.Id}}' -- "$RIZZFORGE_TEST_IMAGE")
if [[ -n ${RIZZFORGE_OPTIN_FIRST_ARCHIVE:-} ]]; then
  tar -xf "$RIZZFORGE_OPTIN_FIRST_ARCHIVE" -C "$SCRATCH/first"
else
  git archive 82c904e95f57396caac0f17c3ea33087c5d5de47 infra/opencode-go infra/pi-test | tar -x -C "$SCRATCH/first"
fi
free_port() { python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'; }
reject() {
  local expected=$1
  shift
  if READ_ONLY=1 "$launcher" "$@" >"$SCRATCH/result" 2>&1; then echo "Unexpected success: $1" >&2; return 1; fi
  [[ ! -e $SCRATCH/unexpected ]]
  grep -Fq -- "$expected" "$SCRATCH/result"
}
assert_local() {
  local n=$1 api pi shown
  api=$(cid "$n") pi=$(cid "$n-worker")
  shown=$(READ_ONLY=1 "$launcher" show "$n")
  python3 -c 'import json,sys; x=json.load(sys.stdin); assert x==dict(mode="local-only",goEnabled=False,capability="Deterministic demo",selectedGrantId=None)' <<<"$shown"
  for action in preflight attach renew; do
    args=("$action" "$n")
    if [[ $action == renew ]]; then args+=(synthetic-new); fi
    reject 'was started without OpenCode Go' "${args[@]}" /must-not-open/key /must-not-open/grant
  done
  for i in 1 2; do "$launcher" stop "$n"; done
  [[ $(docker container inspect -f '{{.State.Running}}' "$api" "$pi") == $'false\nfalse' ]]
  [[ $(READ_ONLY=1 "$launcher" show "$n") == "$shown" ]]
  for i in 1 2; do RF_OPTIN_TARGET=$n "$launcher" resume "$n"; done
  [[ $(cid "$n") == "$api" && $(cid "$n-worker") == "$pi" ]]
  [[ $(docker container inspect -f '{{.State.Running}}' "$api" "$pi") == $'true\ntrue' ]]
}
RF_OPTIN_TARGET=$new NO_GO_BUILDS=1 "$launcher" start "$new" "$(free_port)" "$image" >/dev/null
[[ $(cat "$SCRATCH/builds") == pi && ! -e $SCRATCH/unexpected ]]
[[ $(docker volume ls -q --filter "label=$OWNER=$new" | sort) == "$new-data"$'\n'"$new-key"$'\n'"$new-socket" ]]
[[ $(docker container inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}' "$new" | sed '/^$/d' | sort) == "$new-data"$'\n'"$new-key"$'\n'"$new-socket" ]]
[[ -z $(docker network ls -q --filter "label=$OWNER=$new") ]]
[[ $(docker container ls -a --format '{{.Names}}' --filter "label=$OWNER=$new" | sort) == "$new"$'\n'"$new-worker" ]]
assert_local "$new"
# Name collisions must fail before mutating either of the valid containers.
docker volume create --label "optin.fixture=$FIXTURE" "$new-go-selector" >/dev/null
reject 'Unexpected Go volumes' stop "$new"
docker volume rm "$new-go-selector" >/dev/null
docker create --pull never --network none --name "$new-go-worker" --label "optin.fixture=$FIXTURE" "$image" >/dev/null
reject 'Unexpected Go containers' stop "$new"
echo 'PASS new keyless installation: one Pi build, two containers, three volumes, local capability, idempotent lifecycle, protected input and collisions refused'

RF_OPTIN_TARGET=$first "$SCRATCH/first/infra/opencode-go/run.sh" start "$first" "$(free_port)" "$image" >/dev/null
assert_local "$first"
echo 'PASS first-generation PR18 local-only installation: exact archived layout recognized without conversion'

RF_OPTIN_TARGET=$managed "$launcher" start "$managed" "$(free_port)" "$image" synthetic-grant >/dev/null
"$launcher" stop "$managed"
RF_OPTIN_TARGET=$managed "$launcher" resume "$managed"
# Generations are not yet mounted before attach, so this is a real loss of
# managed state, not a mocked Docker response. No protected file is read.
docker volume rm "$managed-go-generations" >/dev/null
reject "Refusing unrelated volume: $managed-go-generations" attach "$managed" /must-not-open/key /must-not-open/grant
reject "Refusing unrelated volume: $managed-go-generations" resume "$managed"
reject 'Unknown Go installation' preflight "$unknown" /must-not-open/key /must-not-open/grant
echo 'PASS explicit managed installation: stop/resume preserved, damaged and unknown installs never classified as local'
