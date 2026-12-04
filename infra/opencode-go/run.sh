#!/usr/bin/env bash
# Trusted operator on the Docker host. Never source protected deployment input.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
usage() {
  cat >&2 <<'USAGE'
Usage: run.sh start NAME PORT LOCAL_PRODUCTION_IMAGE [GRANT_ID]
       run.sh preflight NAME /absolute/protected/opencode-go-key /absolute/protected/opencode-go-grant
       run.sh attach NAME /absolute/protected/opencode-go-key /absolute/protected/opencode-go-grant
       run.sh renew NAME NEW_GRANT_ID /absolute/protected/opencode-go-key /absolute/protected/opencode-go-grant
       run.sh show NAME [WORKSPACE_ID PROJECT_ID ACTOR_ID]  # scope applies only to Go
       run.sh stop NAME | resume NAME
Without GRANT_ID the install runs the local planner only. To use OpenCode Go,
start a separate installation with a grant ID before preflight and attach.
First-generation PR18 keyless installs are recognized only when their exact
launcher layout is intact. Their unused Go resources are retained, not adopted
by a new install or repaired automatically.
USAGE
  exit 2
}
fail(){ printf 'rizzforge Go: %s\n' "$1" >&2; exit 1; }
[[ $# -ge 2 ]] || usage
action=$1 name=$2
[[ $name =~ ^[a-z][a-z0-9-]{2,48}$ ]] || usage
case "$action" in
  start)
    [[ ( $# == 4 || $# == 5 ) && $3 =~ ^[1-9][0-9]{0,4}$ && $3 -le 65535 ]] || usage
    mode=local-only
    if [[ $# == 5 ]]; then
      [[ $5 =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$ ]] || usage
      mode=managed
    fi
    ;;
  attach) [[ $# == 4 ]] || usage ;;
  preflight) [[ $# == 4 ]] || usage ;;
  renew) [[ $# == 5 && $3 =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$ ]] || usage ;;
  show) [[ $# == 2 || $# == 5 ]] || usage ;;
  stop|resume) [[ $# == 2 ]] || usage ;;
  *) usage ;;
esac
source infra/opencode-go/lock.sh
label=org.rizzforge.go.installation
alloc_label=org.rizzforge.go.allocation
role_label=org.rizzforge.go.role
mode_label=org.rizzforge.go.mode
selector_label=org.rizzforge.go.selector
grant_label=org.rizzforge.go.grant-id
worker_image_label=org.rizzforge.go.worker-image
broker_image_label=org.rizzforge.go.broker-image
api=$name pi="$name-worker" worker="$name-go-worker" broker="$name-go-broker"
data="$name-data" pi_sock="$name-socket" pi_key="$name-key"
go_sock="$name-go-socket" broker_sock="$name-go-broker-socket" receipt="$name-go-receipts" egress="$name-go-egress"
selector="$name-go-selector" generations="$name-go-generations"
api_path=/run/rizzforge-go
broker_path=/run/rizzforge-go-broker
state_path=/var/lib/rizzforge-go
selector_path=/run/rizzforge-go-selector
generations_path=/run/rizzforge-go-generations
legacy_pg_path=/var/lib/postgresql/data
safe=(--pull never --cap-drop ALL --security-opt no-new-privileges)
sidecar=("${safe[@]}" --read-only --user 999:999 --memory 384m --cpus 1 --pids-limit 64)
# Docker CLI can populate proxy env from ~/.docker/config.json. The broker must
# connect directly (no proxy), and only to destinations fixed in its code.
no_proxy=()
for key in HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY FTP_PROXY http_proxy https_proxy all_proxy no_proxy ftp_proxy; do
  no_proxy+=(--env "$key=")
done
exists(){ docker "$1" inspect "$2" >/dev/null 2>&1; }
clabel(){ docker container inspect -f "{{ index .Config.Labels \"$2\" }}" "$1"; }
# Preserve the distinction between an absent key and an explicitly empty value.
label_json(){ docker container inspect -f "{{range \$k, \$v := .Config.Labels}}{{if eq \$k \"$2\"}}{{json \$v}}{{end}}{{end}}" "$1"; }
vlabel(){ docker volume inspect -f "{{ index .Labels \"$2\" }}" "$1"; }
nlabel(){ docker network inspect -f "{{ index .Labels \"$2\" }}" "$1"; }
owned() {
  local actual
  # In particular, stopping an AutoRemove container would delete it.
  actual=$(docker container inspect -f "{{json .Name}} {{json (index .Config.Labels \"$label\")}} {{json (index .Config.Labels \"$alloc_label\")}} {{json (index .Config.Labels \"$role_label\")}} {{.HostConfig.AutoRemove}}" "$1") || return 1
  [[ $actual == "\"/$3\" \"$name\" \"$allocation\" \"$2\" false" ]]
}
check_volume() {
  [[ $(vlabel "$1" "$label") == "$name" && $(vlabel "$1" "$alloc_label") == "$allocation" ]] || fail "Refusing unrelated volume: $1."
}
check_network() {
  [[ $(nlabel "$egress" "$label") == "$name" && $(nlabel "$egress" "$alloc_label") == "$allocation" ]] || fail 'Refusing unrelated broker network.'
}
create_volume() {
  docker volume create --label "$label=$name" --label "$alloc_label=$allocation" "$1" >/dev/null
  check_volume "$1"
}
vol(){ printf 'type=volume,src=%s,dst=%s,volume-nocopy%s' "$1" "$2" "${3:-}"; }
init_volume() {
  docker run --rm "${safe[@]}" --cap-add CHOWN --network none --read-only --user 0:0 --entrypoint sh \
    --mount "$(vol "$1" /init)" "$2" -ceu '
      test -z "$(ls -A /init)"
      umask 077
      if [ "$1" = key ]; then
        head -c 32 /dev/urandom >/init/rizzforge-pi-key
        chmod 0400 /init/rizzforge-pi-key
        chown 999:999 /init/rizzforge-pi-key
      fi
      case "$1" in
        selector) chmod 0755 /init; chown 0:0 /init ;;
        generations) chmod 0710 /init; chown 0:999 /init ;;
        *) chmod 0700 /init; chown 999:999 /init ;;
      esac
    ' init "${3:-dir}"
}
manage() {
  local op=$1
  shift
  local inputs=()
  if [[ $op == stage ]]; then inputs=("${secret_mounts[@]}"); fi
  docker run --rm "${safe[@]}" --cap-add CHOWN --cap-add DAC_OVERRIDE --network none --read-only --user 0:0 \
    "${no_proxy[@]}" "${inputs[@]}" --mount "$(vol "$selector" "$selector_path")" \
    --mount "$(vol "$generations" "$generations_path")" --entrypoint node "$broker_image" \
    /app/apps/planner/opencode-go/manage-generations.mjs "$op" "$@"
}
offline_preflight() {
  local candidate=$1 source=$2
  local inputs=()
  if [[ $source == input ]]; then inputs=("${secret_mounts[@]}"); fi
  docker run --rm "${sidecar[@]}" --network none "${no_proxy[@]}" "${inputs[@]}" \
    --mount "$(vol "$generations" "$generations_path" ,readonly)" --mount "$(vol "$receipt" "$state_path")" \
    --entrypoint node "$broker_image" /app/apps/planner/opencode-go/offline-preflight.mjs "$candidate" "$source"
}
# Build from the exact installed image, not whatever a mutable input tag now
# resolves to. Classic local builder avoids BuildKit registry resolution of
# FROM tags. No RUN instruction has a network; the pinned base must be cached.
build() {
  local df=$1 target=${2:-} result build_args=()
  [[ -z $target ]] || build_args+=(--target "$target")
  result=$(DOCKER_BUILDKIT=0 docker build --pull=false --network none --force-rm --quiet --build-arg "RIZZFORGE_IMAGE=$source_tag" \
    "${build_args[@]}" -f "$df/Dockerfile" "$df") || return 1
  docker image inspect -f '{{.Id}}' "${result##*$'\n'}"
}
local_source() {
  docker image inspect 'node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb' >/dev/null ||
    fail 'Pinned Node base missing locally. Load/pull it explicitly before running this launcher.'
  source_tag="rizzforge:go-source-$(cat /proc/sys/kernel/random/uuid)"
  docker tag "$image" "$source_tag"
}
mark(){ role=(--label "$label=$name" --label "$alloc_label=$allocation" --label "$role_label=$1"); }
running(){ [[ $(docker container inspect -f '{{.State.Running}}' "$1") == true ]]; }
start_one(){ if ! running "$1"; then docker start "$1" >/dev/null; fi; }
start_broker() {
  if running "$broker"; then return 0; fi
  # A crash (or SIGKILL) may leave an inode. Only touch the labelled runtime
  # volume, never the receipt volume. A non-socket or active listener is fatal.
  local broker_image
  broker_image=$(docker container inspect -f '{{.Image}}' "$broker")
  docker run --rm "${sidecar[@]}" --network none --entrypoint node \
    --mount "$(vol "$broker_sock" "$broker_path")" "$broker_image" /app/apps/planner/opencode-go/clear-socket.mjs
  start_one "$broker"
}
socket_up() {
  # Connect, but send no protocol frame; this path cannot submit a turn.
  docker exec "$1" node -e '
const s = require("node:net").connect(process.argv[1]);
s.once("connect", () => s.destroy());
s.on("error", () => { process.exitCode = 1 });
s.setTimeout(300, () => { process.exitCode = 1; s.destroy() });' "$2" >/dev/null 2>&1
}
wait_socket() {
  for ((i=0;i<40;i++)); do
    running "$1" || break
    if socket_up "$1" "$2"; then return 0; fi
    sleep .25
  done
  fail "Socket not ready in $1. Resources retained."
}
wait_api() {
  for ((i=0;i<120;i++)); do
    running "${api_id:-$api}" || break
    if curl --noproxy '*' -fsS --max-time 2 "http://127.0.0.1:$port/readyz" >/dev/null 2>&1; then return 0; fi
    sleep .25
  done
  fail 'API did not reach readiness. Resources retained.'
}
new_names() {
  local c v
  for c in "$api" "$pi" "$worker" "$broker"; do
    if exists container "$c"; then fail "Container exists: $c. Use a fresh name or resume the original deployment."; fi
  done
  for v in "$data" "$pi_sock" "$pi_key" "$go_sock" "$broker_sock" "$receipt" "$selector" "$generations"; do
    if exists volume "$v"; then fail "Volume exists: $v. No existing volume is adopted."; fi
  done
  if exists network "$egress"; then fail "Network exists: $egress. Use a fresh name."; fi
}
# Listing by exact name distinguishes an absent optional sidecar from an
# inspection/daemon failure. Verify ownership and operate on the resolved IDs.
installation_container_id() {
  local id
  id=$(docker container ls -aq --no-trunc --filter "name=^/$1$") || return 1
  [[ -z $id || $id =~ ^[a-f0-9]{64}$ ]] || return 1
  printf '%s' "$id"
}
check_legacy_mounts() {
  local id=$1 actual expected
  shift
  # Do not read mount contents or disclose protected bind source paths.
  actual=$(docker container inspect -f '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name .Destination .RW}}{{else}}{{println .Type .Destination .RW}}{{end}}{{end}}' "$id") || fail 'Cannot inspect pre-selector mounts.'
  for expected; do
    grep -Fxq -- "$expected" <<<"$actual" || fail 'Unexpected pre-selector mount layout. Resources retained.'
  done
}
exact_mounts() {
  local id=$1 allow_legacy_pg=$2 actual
  shift 2
  # Compare all mounts, including any unexpected bind/tmpfs, without ever
  # inspecting their contents or printing protected source paths.
  actual=$(docker container inspect -f '{{range .Mounts}}{{println .Type .Name .Destination .RW}}{{end}}' "$id") || return 1
  # Upstream PostgreSQL declared an unused anonymous mount. Older API
  # launches inherited it; the real database has always lived under /data.
  if [[ $allow_legacy_pg == yes ]]; then
    actual=$(sed -E "\|^volume [0-9a-f]{64} $legacy_pg_path true$|d" <<<"$actual")
  fi
  actual=$(LC_ALL=C sort <<<"$actual")
  [[ $actual == "$(printf '%s\n' "$@" | LC_ALL=C sort)" ]]
}
require_absent_volumes() {
  local found
  found=$(docker volume ls -q --filter "name=^($1)$") || fail 'Cannot inspect reserved volume names.'
  [[ -z $found ]] || fail "$2. Resources retained."
}
require_local_layout() {
  local allow_legacy_pg=$1
  shift
  exact_mounts "$api_id" "$allow_legacy_pg" "${local_mounts[@]}" "$@" || fail 'Unexpected local-only API mounts. Resources retained.'
  exact_mounts "$pi_id" no "volume $pi_sock /run/rizzforge-pi true" || fail 'Unexpected local-only Pi mounts. Resources retained.'
  [[ -z $go_env && -z $legacy_grant_json && $pi_env_socket == '"RIZZFORGE_PI_WORKER=socket"' ]] || fail 'Unexpected local-only API configuration. Resources retained.'
  [[ $(docker container inspect -f '{{.HostConfig.NetworkMode}}' "$pi_id") == none ]] || fail 'Unexpected local-only Pi network. Resources retained.'
  [[ -z $worker_id && -z $broker_id ]] || fail 'Unexpected Go containers at local-only installation names. Resources retained.'
}
load_installation() {
  local v legacy_grant legacy_grant_json api_env go_env pi_env_socket declared_mode reserved_network worker_label_json broker_label_json
  local -a volumes=("$data" "$pi_sock" "$pi_key")
  local -a go_volumes=("$go_sock" "$broker_sock" "$receipt")
  local -a local_mounts=("volume $data /data true" "volume $pi_sock /run/rizzforge-pi false" "volume $pi_key /run/secrets false")
  api_id=$(installation_container_id "$api") && [[ -n $api_id ]] || fail 'Unknown Go installation.'
  pi_id=$(installation_container_id "$pi") && [[ -n $pi_id ]] || fail 'Missing launcher Pi container.'
  allocation=$(clabel "$api_id" "$alloc_label")
  [[ $allocation =~ ^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$ ]] && owned "$api_id" api "$api" && owned "$pi_id" pi "$pi" || fail 'Not a matching launcher-owned installation. Existing pi-test installations are not adopted.'
  port=$(docker container inspect -f '{{range (index .HostConfig.PortBindings "7410/tcp")}}{{.HostIp}}:{{.HostPort}};{{end}}' "$api_id")
  [[ $port =~ ^127\.0\.0\.1:([0-9]{1,5})\;$ ]] || fail 'Unexpected API port mapping.'
  port=${BASH_REMATCH[1]}
  declared_mode=$(label_json "$api_id" "$mode_label")
  selector_version=$(label_json "$api_id" "$selector_label")
  legacy_grant_json=$(label_json "$api_id" "$grant_label")
  worker_image=$(clabel "$api_id" "$worker_image_label")
  broker_image=$(clabel "$api_id" "$broker_image_label")
  api_env=$(docker container inspect -f '{{range .Config.Env}}{{println (json .)}}{{end}}' "$api_id")
  go_env=$(sed -n '/^"RIZZFORGE_GO_/p' <<<"$api_env")
  pi_env_socket=$(sed -n '/^"RIZZFORGE_PI_WORKER=/p' <<<"$api_env")
  worker_id=$(installation_container_id "$worker") || fail 'Cannot inspect worker container name.'
  broker_id=$(installation_container_id "$broker") || fail 'Cannot inspect broker container name.'
  image=$(docker container inspect -f '{{.Image}}' "$api_id")
  have_worker=0 have_broker=0
  case "$declared_mode:$selector_version" in
    '"local-only":')
      mode=local-only
      worker_label_json=$(label_json "$api_id" "$worker_image_label")
      broker_label_json=$(label_json "$api_id" "$broker_image_label")
      [[ -z $worker_label_json && -z $broker_label_json ]] || fail 'Unexpected Go sidecar labels on a local-only installation.'
      require_local_layout no "tmpfs  $legacy_pg_path true"
      require_absent_volumes "$go_sock|$broker_sock|$receipt|$selector|$generations" 'Unexpected Go volumes at local-only installation names'
      reserved_network=$(docker network ls -q --filter "name=^$egress$") || fail 'Cannot inspect the reserved network name.'
      [[ -z $reserved_network ]] || fail 'Unexpected Go network at local-only installation name. Resources retained.'
      ;;
    ':"managed-v1"'|':"managed-v2"'|'"managed":"managed-v1"'|'"managed":"managed-v2"')
      selector_version=${selector_version:1:-1}
      volumes+=("${go_volumes[@]}")
      [[ $worker_image =~ ^sha256:[a-f0-9]{64}$ && $broker_image =~ ^sha256:[a-f0-9]{64}$ ]] || fail 'Missing or invalid managed sidecar image labels.'
      if [[ -z $declared_mode && $selector_version == managed-v2 && -z $go_env ]]; then
        # The first PR18 keyless launcher (82c904e) used the managed-v2
        # label, but never configured or mounted a selector. Its immutable
        # API layout must match exactly, along with the owned Go reservations.
        # Absence of the selector volume alone is not evidence of this layout.
        require_local_layout yes "volume $go_sock $api_path false"
        require_absent_volumes "$selector|$generations" 'Unexpected managed volumes at first-generation local-only installation names'
        mode=local-only
      else
        mode=managed
        [[ $go_env == '"RIZZFORGE_GO_SELECTOR=managed"' && -z $legacy_grant_json ]] || fail 'Unexpected managed API configuration. Resources retained.'
        exact_mounts "$api_id" yes "${local_mounts[@]}" "volume $go_sock $api_path false" \
          "volume $selector $selector_path false" || fail 'Unexpected managed API mounts. Resources retained.'
        volumes+=("$selector" "$generations")
      fi
      ;;
    ':')
      [[ $action == stop ]] || fail 'Pre-selector installation: only stop is supported here. Retain its data and receipts.'
      mode=historical
      volumes+=("${go_volumes[@]}")
      # Historical launcher 2accfde stored the fixed grant on the API and
      # passed protected files directly to the optional broker.
      legacy_grant=$(clabel "$api_id" "$grant_label")
      [[ $legacy_grant =~ ^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$ ]] || fail 'Missing or invalid pre-selector grant label.'
      [[ $go_env == "\"RIZZFORGE_GO_GRANT_ID=$legacy_grant\"" ]] || fail 'Unexpected pre-selector API configuration.'
      require_absent_volumes "$selector|$generations" 'Unexpected managed volumes at pre-selector installation names'
      ;;
    *) fail 'Unsupported Go selector version or installation mode. Resources retained.' ;;
  esac
  for v in "${volumes[@]}"; do check_volume "$v"; done
  if [[ $mode != local-only || $selector_version == managed-v2 ]]; then check_network; fi
  if [[ $mode == local-only ]]; then
    case "$action" in
      preflight|attach|renew) fail "Installation $name was started without OpenCode Go. Start a separate installation with a grant ID, or keep using the local planner." ;;
    esac
    return 0
  fi
  if [[ -n $worker_id ]]; then
    owned "$worker_id" worker "$worker" || fail 'Refusing unrelated worker container.'
    have_worker=1
  fi
  if [[ -n $broker_id ]]; then
    owned "$broker_id" broker "$broker" || fail 'Refusing unrelated broker container.'
    have_broker=1
  fi
  if [[ $mode == historical ]]; then
    [[ $worker_image =~ ^sha256:[a-f0-9]{64}$ && $broker_image =~ ^sha256:[a-f0-9]{64}$ ]] || fail 'Missing or invalid pre-selector sidecar image labels.'
    check_legacy_mounts "$api_id" "$data /data true" "$pi_sock /run/rizzforge-pi false" "$pi_key /run/secrets false" "$go_sock $api_path false"
    check_legacy_mounts "$pi_id" "$pi_sock /run/rizzforge-pi true"
    if ((have_worker)); then
      [[ $(docker container inspect -f '{{.Image}}' "$worker_id") == "$worker_image" ]] || fail 'Unexpected pre-selector worker image.'
      check_legacy_mounts "$worker_id" "$go_sock $api_path true" "$broker_sock $broker_path false"
    fi
    if ((have_broker)); then
      [[ $(docker container inspect -f '{{.Image}}' "$broker_id") == "$broker_image" ]] || fail 'Unexpected pre-selector broker image.'
      check_legacy_mounts "$broker_id" "$broker_sock $broker_path true" "$receipt $state_path true" 'bind /run/secrets/opencode-go-key false' 'bind /run/secrets/opencode-go-grant false'
    fi
  fi
}
prepare_secrets() {
  local import_volume="rizzforge.go.import.$lock_id"
  docker volume create --driver local --label "org.rizzforge.go.operator-import=$lock_id" \
    --label "org.rizzforge.go.operator-import-installation=$name" "$import_volume" >/dev/null ||
    fail 'Cannot create the temporary protected import volume.'
  [[ $(vlabel "$import_volume" org.rizzforge.go.operator-import) == "$lock_id" ]] || fail 'Refusing unrelated import volume.'
  secret_volume=$import_volume
  # Do not expose original paths or bytes as mount sources, CLI arguments,
  # environment values, or in Docker's log store.
  python3 infra/opencode-go/import-input.py "$1" "$2" |
    docker run --rm -i "${safe[@]}" "${no_proxy[@]}" --cap-add CHOWN --network none --read-only --user 0:0 \
      --log-driver none --no-healthcheck --mount "$(vol "$secret_volume" /import)" --entrypoint node "$broker_image" \
      -e "$(cat infra/opencode-go/import-volume.cjs)" >/dev/null 2>&1 || fail 'Protected input import failed.'
  secret_mounts=(--mount "$(vol "$secret_volume" /run/secrets ,readonly)")
}

check_local_engine
if [[ $action == start ]]; then
  image=$(docker image inspect -f '{{.Id}}' -- "$4" 2>/dev/null) || fail 'The local production image is missing.'
  acquire_operator_lock "$image"
else
  # Validate before creating the lock (and particularly before importing
  # protected input). Revalidate under the lock before performing any work.
  load_installation
  if [[ $action == show && $mode == local-only ]]; then
    # No live binding to snapshot. This is installation capability, not a
    # report on a workspace's currently selected planner or running state.
    printf '%s\n' '{"mode":"local-only","goEnabled":false,"capability":"Deterministic demo","selectedGrantId":null}'
    exit 0
  fi
  initial_api=$api_id initial_pi=$pi_id
  acquire_operator_lock "$image"
  load_installation
  [[ $api_id == "$initial_api" && $pi_id == "$initial_pi" ]] || fail 'Installation changed while taking the launcher lock. Resources retained.'
fi

case "$action" in
show)
  running "$api_id" || fail 'Show requires the running API; no container was started.'
  issued=null
  if ((have_broker)); then
    running "$broker_id" || fail 'Broker is stopped; no container was started.'
    # Serialize only allowlisted nonsecret IDs and revisions inside the broker.
    issued=$(docker exec -i --user 999:999 --workdir /app "$broker_id" node --input-type=module - grant < infra/opencode-go/show.mjs)
  fi
  docker exec -i --user 999:999 --workdir /app "$api_id" node --input-type=module - selection "$issued" "${@:3}" < infra/opencode-go/show.mjs
  ;;
start)
  port=$3 grant_id=${5:-}
  new_names
  local_source
  # Build only the deterministic worker for local installs. Opted-in installs
  # still fail before allocating volumes if the image has no Go implementation.
  pi_image=$(build infra/pi-test) || fail 'Pi worker image build failed.'
  if [[ $mode == managed ]]; then
    worker_image=$(build infra/opencode-go go-worker) || fail 'Go worker image build failed.'
    broker_image=$(build infra/opencode-go broker) || fail 'Go broker image build failed.'
  fi
  allocation=$(cat /proc/sys/kernel/random/uuid)
  for v in "$data" "$pi_sock" "$pi_key"; do create_volume "$v"; done
  init_volume "$pi_sock" "$pi_image"
  init_volume "$pi_key" "$pi_image" key
  go_args=()
  local_args=()
  if [[ $mode == managed ]]; then
    for v in "$go_sock" "$broker_sock" "$receipt" "$selector" "$generations"; do create_volume "$v"; done
    for v in "$go_sock" "$broker_sock" "$receipt"; do init_volume "$v" "$pi_image"; done
    init_volume "$selector" "$pi_image" selector
    init_volume "$generations" "$pi_image" generations
    manage init "$grant_id"
    go_args=(--label "$selector_label=managed-v2" --label "$worker_image_label=$worker_image" --label "$broker_image_label=$broker_image"
      -e RIZZFORGE_GO_SELECTOR=managed --mount "$(vol "$selector" "$selector_path" ,readonly)" --mount "$(vol "$go_sock" "$api_path" ,readonly)")
    docker network create --driver bridge --label "$label=$name" --label "$alloc_label=$allocation" "$egress" >/dev/null
    check_network
  else
    # The production image inherits PG's unused VOLUME declaration. Suppress
    # creation of an anonymous durable volume; PGDATA is on /data instead.
    local_args=(--mount "type=tmpfs,dst=$legacy_pg_path,tmpfs-size=1048576")
  fi
  mark pi
  docker create "${sidecar[@]}" "${role[@]}" --network none --name "$pi" \
    --mount "$(vol "$pi_sock" /run/rizzforge-pi)" "$pi_image" >/dev/null
  mark api
  docker create "${safe[@]}" "${role[@]}" --name "$api" --stop-timeout 60 \
    --label "$mode_label=$mode" \
    -p "127.0.0.1:$port:7410" -e "RIZZFORGE_ORIGIN=http://127.0.0.1:$port" \
    -e RIZZFORGE_PI_WORKER=socket "${go_args[@]}" "${local_args[@]}" \
    --mount "type=volume,src=$data,dst=/data" --mount "$(vol "$pi_sock" /run/rizzforge-pi ,readonly)" \
    --mount "$(vol "$pi_key" /run/secrets ,readonly)" \
    "$image" >/dev/null
  load_installation
  start_one "$pi_id"
  wait_socket "$pi_id" /run/rizzforge-pi/worker.sock
  start_one "$api_id"
  wait_api
  if [[ $mode == managed ]]; then
    printf 'Ready with no Go worker or broker: http://127.0.0.1:%s/setup (installation %s; OpenCode Go enabled)\n' "$port" "$name"
  else
    printf 'Ready on the local planner: http://127.0.0.1:%s/setup (installation %s; OpenCode Go not enabled)\n' "$port" "$name"
  fi
  ;;
stop|resume)
  if [[ $action == stop ]]; then
    # Docker stop is idempotent on a stopped container. Avoid a separate
    # state read that could turn an inspection error into a silent skip.
    docker stop "$api_id" >/dev/null
    if ((have_worker)); then docker stop "$worker_id" >/dev/null; fi
    if ((have_broker)); then docker stop "$broker_id" >/dev/null; fi
    docker stop "$pi_id" >/dev/null
  else
    [[ $have_worker == "$have_broker" ]] || fail 'Incomplete attachment. Inspect and remove only the partial Go containers before attaching again.'
    api=$api_id pi=$pi_id worker=$worker_id broker=$broker_id
    if [[ $mode == managed ]]; then grant_id=$(manage current); fi
    if ((have_broker)); then
      manage check "$grant_id"
      start_broker
      wait_socket "$broker" "$broker_path/broker.sock"
      start_one "$worker"
      wait_socket "$worker" "$api_path/worker.sock"
      wait_socket "$worker" "$broker_path/broker.sock"
    fi
    start_one "$pi"
    wait_socket "$pi" /run/rizzforge-pi/worker.sock
    start_one "$api"
    wait_api
    if ((have_worker)); then wait_socket "$api" "$api_path/worker.sock"; fi
  fi
  ;;
preflight|attach)
  ((have_worker == 0 && have_broker == 0)) || fail 'Go containers already exist. Use resume; attach never replaces a grant or removes receipts.'
  prepare_secrets "$3" "$4"
  docker image inspect "$worker_image" "$broker_image" >/dev/null
  grant_id=$(manage current)
  offline_preflight "$grant_id" input
  if [[ $action == preflight ]]; then exit 0; fi
  manage stage "$grant_id"
  offline_preflight "$grant_id" staged
  mark broker
  docker create "${sidecar[@]}" "${role[@]}" "${no_proxy[@]}" --network "$egress" --name "$broker" \
    -e RIZZFORGE_GO_SELECTOR=managed --mount "$(vol "$selector" "$selector_path" ,readonly)" \
    --mount "$(vol "$generations" "$generations_path" ,readonly)" \
    --mount "$(vol "$broker_sock" "$broker_path")" --mount "$(vol "$receipt" "$state_path")" "$broker_image" >/dev/null
  mark worker
  docker create "${sidecar[@]}" "${role[@]}" --network none --name "$worker" \
    --mount "$(vol "$go_sock" "$api_path")" --mount "$(vol "$broker_sock" "$broker_path" ,readonly)" "$worker_image" >/dev/null
  start_broker
  wait_socket "$broker" "$broker_path/broker.sock"
  start_one "$worker"
  wait_socket "$worker" "$api_path/worker.sock"
  wait_socket "$worker" "$broker_path/broker.sock"
  if running "$api"; then wait_socket "$api" "$api_path/worker.sock"; fi
  printf 'Go worker and broker attached to %s. No Ask was sent.\n' "$name"
  ;;
renew)
  candidate=$3
  [[ $have_worker == "$have_broker" ]] || fail 'Incomplete attachment; recover the pair before renewal.'
  if [[ $selector_version == managed-v1 ]]; then
    for c in "$api" "$pi"; do if running "$c"; then fail 'This older installation must be stopped before renewal.'; fi; done
    if ((have_broker)) && { running "$broker" || running "$worker"; }; then fail 'This older installation must be stopped before renewal.'; fi
  fi
  grant_id=$(manage current)
  [[ $candidate != "$grant_id" ]] || fail 'Renewal requires a new grant ID. This ID is already selected; inspect and resume, do not retry an Ask.'
  prepare_secrets "$4" "$5"
  offline_preflight "$candidate" input
  manage stage "$candidate"
  offline_preflight "$candidate" staged
  manage publish "$candidate" "$grant_id"
  printf 'New grant selected for %s. Container state was not changed. No provider request was sent by renewal.\n' "$name"
  ;;
*) usage ;;
esac
