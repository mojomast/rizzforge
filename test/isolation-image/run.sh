#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?set to the local production image built from the candidate commit}"
umask 077
work=$(mktemp -d "$PWD/test/isolation-image/.run.XXXXXXXX")
name="rizzforge-a09-${work##*.}"
cleanup() {
  docker rm -fv "$name" >/dev/null 2>&1 || true
  docker volume rm "$name" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
image=$(docker image inspect --format '{{.Id}}' "$RIZZFORGE_TEST_IMAGE")
echo "Local image: $image; Docker server: $(docker version --format '{{.Server.Version}}')"
docker run --rm --pull never --network none --entrypoint node "$image" --version
docker run --rm --pull never --network none --entrypoint postgres "$image" --version
docker volume create "$name" >/dev/null
config=(--pull never --network none --cap-drop ALL --security-opt no-new-privileges --mount "type=volume,src=$name,dst=/data")
docker run -d --name "$name" "${config[@]}" \
  -e RIZZFORGE_ORIGIN=http://127.0.0.1:7410 -e PGAPPNAME=rizzforge-a09-http \
  --mount "type=bind,src=$PWD/test/isolation-image/probe.mjs,dst=/proof/isolation-image/probe.mjs,readonly" \
  --mount "type=bind,src=$PWD/test/isolation-image/scan.mjs,dst=/proof/isolation-image/scan.mjs,readonly" \
  --mount "type=bind,src=$PWD/test/e2e/device-helper.mjs,dst=/proof/e2e/device-helper.mjs,readonly" \
  "$image" >/dev/null

wait_healthy() {
  local i status
  for ((i=0;i<80;i++)); do
    status=$(docker inspect --format '{{.State.Health.Status}}' "$name")
    [[ $status != healthy ]] || return 0
    sleep 1
  done
  echo 'FAIL: image never became healthy' >&2; exit 1
}
wait_healthy

# Runner stderr is fixed step diagnostics; stdout contains hashes, never values.
probe=0
docker exec "$name" node /proof/isolation-image/probe.mjs > "$work/inventory" || probe=$?
active=0
docker run --rm "${config[@]}" "$image" backup 2> "$work/active.stderr" | wc -c > "$work/active.stdout" || active=$?
capture_backup() {
  local suffix=$1 cold=0
  docker stop -t 50 "$name" > "$work/stop-$suffix.stdout" 2> "$work/stop-$suffix.stderr"
  docker run --rm "${config[@]}" "$image" backup 2> "$work/cold-$suffix.stderr" | \
    tar -tf - > "$work/cold-$suffix.manifest" 2> "$work/tar-$suffix.stderr" || cold=$?
  if [[ $cold != 0 ]] || ! grep -qx './postgres/PG_VERSION' "$work/cold-$suffix.manifest"; then
    echo 'FAIL: cold backup did not produce the expected archive manifest' >&2; exit 1
  fi
}
capture_backup initial
if [[ $probe == 0 ]]; then
  if grep -qx './setup-token' "$work/cold-initial.manifest"; then
    echo 'NOTE: pre-restart cold backup includes spent setup-token file (content not printed or read)'
  fi
  docker start "$name" > "$work/start.stdout" 2> "$work/start.stderr"
  wait_healthy
  capture_backup restarted
fi
docker logs "$name" > "$work/service.stdout" 2> "$work/service.stderr"
node test/isolation-image/scan.mjs "$work/inventory" "$work"/*.{stdout,stderr,manifest}
[[ $probe == 0 ]] || exit "$probe"
if [[ $active != 1 || $(<"$work/active.stdout") != 0 ]] || ! grep -qx 'rizzforge: the data volume is already in use' "$work/active.stderr"; then
  echo 'FAIL: live backup did not refuse with the expected lock diagnostic' >&2; exit 1
fi
echo 'PASS: live backup refused on held data lock'
if grep -qx './setup-token' "$work/cold-restarted.manifest"; then
  echo 'FAIL: post-restart archive still contains the setup-token file' >&2; exit 1
fi
echo 'PASS: cold backup lists the production cluster; post-restart manifest excludes setup-token'
