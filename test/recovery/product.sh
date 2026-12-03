#!/usr/bin/env bash
# Run only against disposable Docker resources and synthetic data.
set +x
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077

mode=${1:-smoke}
[[ $# -le 1 && ( $mode == smoke || $mode == preview ) ]] || { echo 'Usage: product.sh [smoke|preview]' >&2; exit 2; }

work=$(mktemp -d "${TMPDIR:-/tmp}/rizzforge-product-restore.XXXXXXXX")
name=${work##*/}
source_volume=$name-source
restore_volume=$name-restore
tag=
source_tag=
cleanup() {
    docker rm -fv "$name-source" "$name-restored" >/dev/null 2>&1 || true
    docker volume rm "$source_volume" "$restore_volume" >/dev/null 2>&1 || true
    if [[ -n $tag ]]; then docker image rm "$tag" >/dev/null 2>&1 || true; fi
    if [[ -n $source_tag ]]; then docker image rm "$source_tag" >/dev/null 2>&1 || true; fi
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
    if [[ $mode == preview ]]; then
        revision=$(git rev-parse HEAD)
        git archive "$revision" | docker build --target production --label "org.opencontainers.image.revision=$revision" -q -t "$tag" - >/dev/null
    else
        docker build --target production -q -t "$tag" . >/dev/null
    fi
    ref=$tag
fi
# An explicitly supplied image must already be local; resolve once for all invocations.
resolve() {
    local id
    id=$(docker image inspect -f '{{.Id}}' "$1") || return
    [[ $(docker image inspect -f '{{json .Config.Cmd}}' "$id") == '["node","apps/api/server.mjs"]' ]] \
        || fail 'image does not start the production API'
    printf '%s\n' "$id"
}
image=$(resolve "$ref")
source_ref=${RIZZFORGE_UPGRADE_FROM:-$image}
if [[ $mode == preview ]]; then
    [[ -z ${RIZZFORGE_UPGRADE_FROM:-} ]] || fail 'preview builds its own pinned source image'
    preview=26667f2b50da5b3baee81363c5136dd3ef0f6918
    source_tag="rizzforge:${name,,}-old"
    git archive "$preview" | docker build --target production --label "org.opencontainers.image.revision=$preview" -q -t "$source_tag" - >/dev/null
    source_ref=$source_tag
fi
source_image=$(resolve "$source_ref")
for side in source candidate; do
    id=$image
    [[ $side != source ]] || id=$source_image
    printf '%s ' "$side"
    docker image inspect -f '{{.Id}} ({{.Os}}/{{.Architecture}}), OCI revision={{with .Config.Labels}}{{index . "org.opencontainers.image.revision"}}{{else}}unlabelled{{end}}, repo digests={{json .RepoDigests}}' "$id"
done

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
    local script
    if [[ $mode == preview ]]; then
        script=$(cat test/e2e/device-helper.mjs; printf '\n'; cat test/recovery/preview.mjs)
    else
        script=$(<test/recovery/product.mjs)
    fi
    docker exec -i "$1" node --input-type=module -e "$script" "$2"
}

docker volume create "$source_volume" >/dev/null
started=$(now)
start "$name-source" "$source_volume" "$source_image"
phase 'production cold start to Docker readiness'
docker exec "$name-source" node --version
docker exec "$name-source" postgres --version

started=$(now)
probe "$name-source" seed </dev/null >"$work/baseline.json"
phase 'source-image HTTP journey and committed baseline'

started=$(now)
stop "$name-source"
docker start "$name-source" >/dev/null
wait_for_health "$name-source"
probe "$name-source" verify <"$work/baseline.json"
phase 'same-volume restart preserves committed state and removes spent setup file'

if "${helper[@]}" --mount "type=volume,src=$source_volume,dst=/data" "$source_image" backup > /dev/null 2>"$work/live.err"; then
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
"${helper[@]}" --mount "type=volume,src=$source_volume,dst=/data" "$source_image" backup \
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
if [[ $mode == preview ]]; then
    docker exec "$name-restored" node --version
    docker exec "$name-restored" postgres --version
    started=$(now)
    # The mint CLI requires a TTY. Keep both its output and the probe's credential audit data private.
    docker exec -t "$name-restored" node /app/apps/api/identity/recovery.mjs mint >"$work/recovery" 2>"$work/mint.err" \
        || fail 'candidate owner recovery mint failed'
    { cat "$work/baseline.json"; printf '\n'; cat "$work/recovery"; } \
        | probe "$name-restored" advance >"$work/advanced.json"
    phase 'restored owner recovery, worker replay, human unblock, fenced resume and superseded work retirement'
elif [[ -n ${RIZZFORGE_UPGRADE_FROM:-} ]]; then
    echo 'PASS: matching-PostgreSQL-major application upgrade on quarantined backup copy'
fi

stop "$name-restored"
if [[ $mode == preview ]]; then
    started=$(now)
    docker start "$name-source" >/dev/null
    wait_for_health "$name-source"
    probe "$name-source" verify <"$work/baseline.json"
    stop "$name-source"
    phase 'unchanged old source after advancing the restored copy'
fi
docker logs "$name-source" >"$work/source.log" 2>&1
docker logs "$name-restored" >"$work/restored.log" 2>&1
if [[ $mode == preview ]]; then
    node test/recovery/preview.mjs audit "$work"
else
    node test/recovery/product.mjs audit "$work"
fi
