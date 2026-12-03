#!/usr/bin/env bash
# Fresh disposable app+DB only; never accept a caller-selected volume or container.
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
die(){ echo "contributor Docker profile: $1" >&2; exit 1; }
[[ $(uname -sm) == 'Linux x86_64' && $EUID == 0 && ${RIZZFORGE_CONTRIBUTOR_DOCKER:-} == 1 ]] || die 'explicit opt-in and rootful Linux amd64 are required'
docker_endpoint=${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}' "$(docker context show)")}
[[ $docker_endpoint == unix:///var/run/docker.sock || $docker_endpoint == unix:///run/docker.sock ]] || die 'use only the local rootful Docker daemon'
action=${1:-}
# The Docker daemon may run outside a root-mapped operator shell. Translate the
# shell's identity so the daemon can grant just that host user socket access.
host_uid=$(awk '$1 == 0 { print $2; exit }' /proc/self/uid_map)
host_gid=$(awk '$1 == 0 { print $2; exit }' /proc/self/gid_map)
[[ $host_uid =~ ^[0-9]+$ && $host_gid =~ ^[0-9]+$ ]] || die 'cannot determine local host identity'
admin(){
  docker run --rm --pull never --network none --user 0:0 --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE --cap-add FOWNER --cap-add FSETID \
    --security-opt no-new-privileges --label "org.rizzforge.contrib.run=$name" --tmpfs /data:mode=0700 \
    --mount "type=bind,src=$dir,dst=/run/rf-admin" --mount "type=bind,src=$here/volume-admin.sh,dst=/opt/rf-admin.sh,readonly" \
    --entrypoint bash "$image" /opt/rf-admin.sh "$@"
}
if [[ $action == init ]]; then
  [[ $# == 1 ]] || die 'init takes no arguments'
  image=${RIZZFORGE_CONTRIBUTOR_IMAGE:-}
  expected=${RIZZFORGE_CONTRIBUTOR_IMAGE_ID:-}
  [[ $expected =~ ^sha256:[a-f0-9]{64}$ && $(docker image inspect --format '{{.Id}} {{.Config.User}}' -- "$image") == "$expected 999:999" ]] || die 'local image ID or runtime UID does not match'
  dir=$(mktemp -d "${TMPDIR:?set private TMPDIR}/rfd.XXXXXXXX")
  [[ $dir == /* && ${#dir} -le 85 && $dir != *','* && $dir != *$'\n'* ]] || { rmdir -- "$dir"; die 'scratch path is unsupported for Unix mounts'; }
  name=rizzforge-${dir##*/}
  image=$expected
  trap 'admin scrub >/dev/null 2>&1 || :; rm -rf -- "$dir"' EXIT
  install -d -m 0700 "$dir/gateway"
  ! docker volume inspect "$name" >/dev/null 2>&1 || die 'disposable volume already exists'
  printf '%s\n' "$expected" >"$dir/image"
  admin init "$host_gid"
  docker volume create --label "org.rizzforge.contrib.run=$name" "$name" >/dev/null
  trap - EXIT
  printf '%s\n' "$dir"
  exit
fi
[[ $# -ge 2 ]] || die 'specify an initialized scratch directory'
dir=$2
[[ $dir == "${TMPDIR:?set private TMPDIR}"/rfd.* && ! -L $dir && $(stat -Lc '%u:%a' -- "$dir") == 0:700 && -f $dir/image ]] || die 'invalid scratch directory'
[[ ${dir##*/} =~ ^rfd\.[A-Za-z0-9]{8}$ && $(realpath -- "$dir") == "$dir" ]] || die 'invalid scratch path'
name=rizzforge-${dir##*/}; label=org.rizzforge.contrib.run
[[ $(docker volume inspect --format "{{index .Labels \"$label\"}}" "$name") == "$name" ]] || die 'disposable volume label mismatch'
image=$(<"$dir/image")
[[ $image =~ ^sha256:[a-f0-9]{64}$ ]] || die 'invalid pinned image'
exec 9>"$dir/lock"; flock -n 9 || die 'profile transition already in progress'
stop(){
  local found
  found=$(docker ps -aq --filter "name=^/${name}$") || die 'failed to query container'
  if [[ -n $found ]]; then
    [[ $(docker inspect --format "{{index .Config.Labels \"$label\"}}" "$found") == "$name" ]] || die 'container label mismatch'
    docker stop --time 45 "$found" >/dev/null
    # --rm removes a stopped container; do not touch another name/volume.
  fi
  if [[ -S $dir/owner/owner.sock || -S $dir/hop/api.sock ]]; then admin sockets; fi
}
port(){ [[ $1 =~ ^[1-9][0-9]{3,4}$ && $1 -ge 1024 && $1 -le 65535 ]] || die 'owner port must be numeric and between 1024 and 65535'; }
case $action in
  start-owner|start-contributor)
    [[ $# == 3 ]] || die 'provide the owner loopback port'
    port "$3"
    args=()
    if [[ $action == start-contributor ]]; then
      [[ -f $dir/gateway/server-pin ]] || die 'generate the private ingress configuration first'
      args=(--env RIZZFORGE_CONTRIBUTOR_LOCAL=1 --env RIZZFORGE_CONTRIBUTOR_CONFIG=/run/rf-config/ingress.json
            --mount "type=bind,src=$dir/config,dst=/run/rf-config,readonly"
            --mount "type=bind,src=$dir/hop,dst=/run/rf-hop")
    fi
    stop
    docker run -d --rm --pull never --name "$name" --label "$label=$name" --network none --cap-drop ALL --security-opt no-new-privileges \
      --mount "type=volume,src=$name,dst=/data" --mount "type=bind,src=$dir/owner,dst=/run/rf-owner" \
      --mount "type=bind,src=$here/bridge.mjs,dst=/opt/rf-owner-bridge.mjs,readonly" \
      --health-cmd 'node /opt/rf-owner-bridge.mjs health' \
      --env RIZZFORGE_BIND=127.0.0.1 --env "RIZZFORGE_ORIGIN=http://127.0.0.1:$3" "${args[@]}" "$image" >/dev/null
    for ((i=0;i<100;i++)); do
      if docker exec "$name" node /opt/rf-owner-bridge.mjs health >/dev/null 2>&1; then
        docker exec -d "$name" node /opt/rf-owner-bridge.mjs container
        for ((j=0;j<40;j++)); do
          if [[ -S $dir/owner/owner.sock ]]; then
            [[ $action != start-contributor || -S $dir/hop/api.sock ]] || die 'private ingress socket unavailable'
            exit 0
          fi
          sleep .1
        done
        die 'owner bridge socket unavailable'
      fi
      sleep .2
    done
    die 'container did not become ready'
    ;;
  prepare)
    [[ $# == 4 && $3 =~ ^[a-f0-9-]{36}$ ]] || die 'provide the workspace UUID and participant browser port'
    port "$4"
    [[ ! -e $dir/gateway/server-pin ]] || die 'already prepared; do not replace keys in place'
    admin prepare "$host_uid" "$host_gid" "$3" "$4"
    ;;
  owner-proxy)
    [[ $# == 3 ]] || die 'provide the owner loopback port'
    port "$3"; flock -u 9; exec 9>&-
    exec node "$here/bridge.mjs" host "$dir" "$3"
    ;;
  stop) [[ $# == 2 ]]; stop ;;
  destroy)
    [[ $# == 2 ]]; stop
    admin scrub
    docker volume rm "$name" >/dev/null
    rm -rf -- "$dir"
    ;;
  *) die 'use init, start-owner, start-contributor, prepare, owner-proxy, stop or destroy' ;;
esac
