#!/usr/bin/env bash
# Run only against disposable Docker resources and synthetic data.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077

work=$(mktemp -d "${TMPDIR:-/tmp}/rizzforge-product-restore.XXXXXXXX")
name=${work##*/}
source_volume=$name-source
restore_volume=$name-restore
tag=
cleanup() {
    docker rm -fv "$name-source" "$name-restored" >/dev/null 2>&1 || true
    docker volume rm "$source_volume" "$restore_volume" >/dev/null 2>&1 || true
    if [[ -n $tag ]]; then docker image rm "$tag" >/dev/null 2>&1 || true; fi
    if [[ -d $work/gpg ]]; then gpgconf --homedir "$work/gpg" --kill gpg-agent >/dev/null 2>&1 || true; fi
    rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
now() { date +%s%3N; }
phase() { printf 'PASS: %s (%s ms)\n' "$1" "$(( $(now) - started ))"; }
wait_for_health() {
    local status i
    for ((i=0; i<240; i++)); do
        status=$(docker inspect -f '{{.State.Status}}/{{.State.Health.Status}}' "$1")
        case "$status" in
            running/healthy) return ;;
            exited/*|dead/*) fail 'product exited before Docker readiness' ;;
        esac
        sleep .25
    done
    fail 'timed out waiting for Docker readiness'
}

ref=${RIZZFORGE_TEST_IMAGE:-}
if [[ -z $ref ]]; then
    tag="rizzforge:${name,,}"
    docker build --target production -q -t "$tag" . >/dev/null
    ref=$tag
fi
# An explicitly supplied image must already be local; resolve once for all invocations.
image=$(docker image inspect -f '{{.Id}}' "$ref")
[[ $(docker image inspect -f '{{json .Config.Cmd}}' "$image") == '["node","apps/api/server.mjs"]' ]] \
    || fail 'image does not start the production API'
docker image inspect -f 'Image {{.Id}} ({{.Os}}/{{.Architecture}})' "$image"

options=(--network none --cap-drop ALL --security-opt no-new-privileges)
helper=(docker run --rm "${options[@]}")
start() {
    local network
    docker run -d --name "$1" "${options[@]}" --stop-timeout 60 \
        --mount "type=volume,src=$2,dst=/data" -e RIZZFORGE_ORIGIN=http://127.0.0.1:7410 "${3:-$image}" >/dev/null
    network=$(docker inspect -f '{{.HostConfig.NetworkMode}}/{{json .HostConfig.PortBindings}}' "$1")
    [[ $network == none/null || $network == 'none/{}' ]] || fail 'product container is not quarantined'
    wait_for_health "$1"
}
stop() {
    docker stop "$1" >/dev/null
    [[ $(docker inspect -f '{{.State.ExitCode}}' "$1") == 0 ]] || fail 'product did not stop cleanly'
}
probe() {
    # Run from inside the container so even the source needs no published port or egress.
    docker exec -i "$1" node --input-type=module -e "$(<test/recovery/product.mjs)" "$2"
}

docker volume create "$source_volume" >/dev/null
started=$(now)
start "$name-source" "$source_volume" "${RIZZFORGE_UPGRADE_FROM:-$image}"
phase 'production cold start to Docker readiness'
docker exec "$name-source" node --version
docker exec "$name-source" postgres --version

started=$(now)
probe "$name-source" seed </dev/null >"$work/baseline.json"
phase 'concurrent one-time setup, approved snapshot, first wave, committed baseline'

started=$(now)
stop "$name-source"
docker start "$name-source" >/dev/null
wait_for_health "$name-source"
probe "$name-source" verify <"$work/baseline.json"
phase 'same-volume restart preserves committed state and removes spent setup file'

if "${helper[@]}" --mount "type=volume,src=$source_volume,dst=/data" "$image" backup > /dev/null 2>"$work/live.err"; then
    fail 'live backup unexpectedly succeeded'
fi
grep -Fq 'data volume is already in use' "$work/live.err" || fail 'live backup did not report the volume lock'
printf 'PASS: live backup refused by the volume lock\n'

started=$(now)
stop "$name-source"
phase 'clean shutdown before cold backup'

started=$(now)
export GNUPGHOME="$work/gpg"
mkdir -m 700 "$GNUPGHOME"
openssl rand -hex 32 >"$work/passphrase"
gpg=(gpg --no-options --batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-fd 3)
"${helper[@]}" --mount "type=volume,src=$source_volume,dst=/data" "$image" backup \
    | "${gpg[@]}" --symmetric --cipher-algo AES256 --output "$work/backup.gpg" 3<"$work/passphrase"
phase "encrypted cold backup ($(stat -c %s "$work/backup.gpg") bytes)"

started=$(now)
# Authenticate/decrypt completely before running the extractor. Plaintext is private and synthetic.
"${gpg[@]}" --decrypt --output "$work/restore.tar" "$work/backup.gpg" 3<"$work/passphrase"
docker volume create "$restore_volume" >/dev/null
"${helper[@]}" -i --mount "type=volume,src=$restore_volume,dst=/data" "$image" restore <"$work/restore.tar"
rm -f -- "$work/restore.tar"
start "$name-restored" "$restore_volume"
probe "$name-restored" verify <"$work/baseline.json"
phase 'fresh-volume restore to verified quarantined product state'
if [[ -n ${RIZZFORGE_UPGRADE_FROM:-} ]];then echo 'PASS: matching-PostgreSQL-major application upgrade on quarantined backup copy';fi

stop "$name-restored"
docker logs "$name-source" >"$work/source.log" 2>&1
docker logs "$name-restored" >"$work/restored.log" 2>&1
node test/recovery/product.mjs audit "$work"
