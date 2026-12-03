# Sourced by run.sh. All operations use this one local Unix endpoint, never
# the active Docker context, an SSH tunnel, or a TCP DOCKER_HOST.
docker_socket=/var/run/docker.sock
docker() { command docker --host "unix://$docker_socket" "$@"; }

check_local_engine() {
  [[ $(uname -s) == Linux && ( -z ${DOCKER_HOST:-} || $DOCKER_HOST == "unix://$docker_socket" || $DOCKER_HOST == unix:///run/docker.sock ) &&
     ( -z ${DOCKER_CONTEXT:-} || $DOCKER_CONTEXT == default ) ]] || fail 'Use the default local rootful Linux Docker socket, without context or host overrides.'
  unset DOCKER_HOST DOCKER_CONTEXT
  # Authenticate the listening Unix peer before sending any Docker commands.
  python3 - "$docker_socket" <<'PY' || fail 'Cannot connect to the root-owned Docker listener. Check local Docker group access.'
import socket, struct, sys
try:
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(3)
        sock.connect(sys.argv[1])
        _, uid, _ = struct.unpack('3i', sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))
        sys.exit(uid != 0)
except OSError:
    sys.exit(1)
PY
  local engine
  engine=$(docker info --format '{{.OSType}} {{json .SecurityOptions}}') || fail 'Cannot inspect the local Docker engine.'
  [[ $engine == 'linux '* && $engine != *name=rootless* && $engine != *name=userns* ]] ||
    fail 'Docker must be Linux, rootful and without UID remapping.'
}

cleanup_operator() {
  local status=$?
  if [[ -n ${secret_volume:-} ]] && ! docker volume rm "$secret_volume" >/dev/null 2>&1; then
    printf 'rizzforge Go: Could not remove temporary import volume %s; follow offline recovery instructions.\n' "$secret_volume" >&2
    ((status != 0)) || status=1
  fi
  if [[ -n ${source_tag:-} ]]; then docker image rm "$source_tag" >/dev/null 2>&1 || :; fi
  if [[ -n ${lock_id:-} ]] && ! docker rm -v "$lock_id" >/dev/null 2>&1; then
    printf 'rizzforge Go: Could not release launcher lock %s; follow offline recovery instructions.\n' "$lock_id" >&2
    ((status != 0)) || status=1
  fi
  exit "$status"
}

acquire_operator_lock() {
  local lock_image lock_name="rizzforge.go.lock.$name"
  # Inspecting before acquisition is read-only. The image is never executed
  # (even if someone starts this object, the entrypoint is deliberately invalid).
  if [[ $action == start ]]; then
    lock_image=$(docker image inspect -f '{{.Id}}' -- "$1" 2>/dev/null) || fail 'The local production image is missing.'
  else
    lock_image=$(docker container inspect -f '{{.Image}}' "$api" 2>/dev/null) || fail 'Unknown Go installation.'
  fi
  [[ $lock_image =~ ^sha256:[a-f0-9]{64}$ ]] || fail 'Unexpected Docker image ID.'
  trap cleanup_operator EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  # Docker's atomic container-name reservation is shared by all clients of
  # this daemon, regardless of UID or client mount namespace. Never adopt or
  # remove an existing reservation. Removal uses our returned immutable ID.
  lock_id=$(docker create "${safe[@]}" "${no_proxy[@]}" --read-only --network none \
    --log-driver none --no-healthcheck --user 65534:65534 --entrypoint /dev/null \
    --mount type=tmpfs,dst=/data --name "$lock_name" \
    --label org.rizzforge.go.operator-lock="$name" "$lock_image" 2>/dev/null) ||
    fail "Cannot reserve launcher lock $lock_name (another operator, stale lock or Docker error)."
  [[ $lock_id =~ ^[a-f0-9]{64}$ ]] || { unset lock_id; fail 'Unexpected reservation ID; inspect the launcher lock offline.'; }
}
