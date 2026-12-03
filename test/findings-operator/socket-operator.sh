#!/usr/bin/env bash
set -Eeuo pipefail
trap 'printf "Operator fixture failed at line %s\n" "$LINENO" >&2' ERR
name=$1 image=$2
op=infra/opencode-go/run.sh
uid=23456
socket_gid=$(stat -c %g /var/run/docker.sock)
[[ $(stat -c '%u:%a' /var/run/docker.sock) == 0:660 ]]
as_operator() { setpriv --reuid "$uid" --regid "$uid" --groups "$socket_gid" "$@"; }
expect_failure() {
  local message=$1 output
  shift
  if output=$("$@" 2>&1); then printf 'Expected failure: %s\n' "$message" >&2; exit 1; fi
  [[ $output == *"$message"* ]] || { printf 'Did not get expected refusal: %s\n' "$message" >&2; exit 1; }
}
[[ $(as_operator id -u) == "$uid" && $(as_operator id -g) == "$uid" ]]
[[ $(as_operator id -G) == "$uid $socket_gid" ]]
[[ $(as_operator docker info --format '{{.OSType}}') == linux ]]
printf 'Real Linux socket, Docker %s, operator uid %s via supplementary gid %s\n' \
  "$(docker version --format '{{.Server.Version}}')" "$uid" "$socket_gid"
expect_failure 'Check local Docker group access' setpriv --reuid "$uid" --regid "$uid" --clear-groups "$op" stop "$name"
expect_failure 'without context or host overrides' as_operator env DOCKER_HOST=tcp://127.0.0.1:2375 "$op" stop "$name"
expect_failure 'without context or host overrides' as_operator env DOCKER_CONTEXT=rootless "$op" stop "$name"

port=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
as_operator "$op" start "$name" "$port" "$image" first-synthetic
as_operator "$op" stop "$name" &
first_operator=$!
for ((i=0;i<100;i++)); do
  if docker container inspect -f '{{.State.Status}}' "rizzforge.go.lock.$name" > /tmp/lock.status 2>/dev/null; then break; fi
  sleep .05
done
[[ $(cat /tmp/lock.status) == created ]]
expect_failure 'Cannot reserve launcher lock' "$op" resume "$name"
wait "$first_operator"
as_operator "$op" resume "$name"
"$op" stop "$name" &
second_operator=$!
for ((i=0;i<100;i++)); do
  if docker container inspect -f '{{.State.Status}}' "rizzforge.go.lock.$name" > /tmp/lock.status 2>/dev/null; then break; fi
  sleep .05
done
[[ $(cat /tmp/lock.status) == created ]]
expect_failure 'Cannot reserve launcher lock' as_operator "$op" resume "$name"
wait "$second_operator"
printf 'Both root↔nonroot contention directions passed\n'

secret_dir=$(as_operator mktemp -d)
as_operator python3 - "$secret_dir" <<'PY'
import datetime, hashlib, json, pathlib, secrets, sys
d = pathlib.Path(sys.argv[1])
now = datetime.datetime.now(datetime.timezone.utc)
def stamp(seconds):
    return (now + datetime.timedelta(seconds=seconds)).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
for grant_id in ('first-synthetic', 'second-synthetic'):
    sub = d / grant_id
    sub.mkdir(mode=0o700)
    key = secrets.token_hex(32)
    digest = lambda v: hashlib.sha256(v.encode()).hexdigest()
    grant = dict(grantId=grant_id, workspaceId='ws-1', projectId='pr-1', actorId='actor-1', profileId='profile-1',
        profileRevision=1, configRevision=1, modelId='kimi-k3', promptSha256=digest('synthetic'), expiresAt=stamp(900),
        policy=dict(dedicatedAccount=True, extraUsageDisabled=True, creditSpendingDisabled=True, autoRefillDisabled=True,
            balanceUSD=0, verifiedAt=stamp(-1), keySha256=digest(key), maxAllowanceUSD=0.014,
            worstInputUSDPerMTok=3, worstOutputUSDPerMTok=15, maxRequests=1, maxInputTokens=2048,
            maxOutputTokens=512, maxDurationMs=30000))
    for p, data in [('key', key), ('grant', json.dumps(grant))]:
        dest = sub / p
        dest.write_text(data)
        dest.chmod(0o400)
PY
first=$secret_dir/first-synthetic
second=$secret_dir/second-synthetic
as_operator ln -s "$first/key" "$secret_dir/link"
expect_failure 'Protected input import failed' as_operator "$op" preflight "$name" "$secret_dir/link" "$first/grant"
as_operator ln "$first/key" "$secret_dir/hardlink"
expect_failure 'Protected input import failed' as_operator "$op" preflight "$name" "$first/key" "$first/grant"
as_operator rm "$secret_dir/hardlink"
as_operator chmod 0440 "$first/key"
expect_failure 'Protected input import failed' as_operator "$op" preflight "$name" "$first/key" "$first/grant"
as_operator chmod 0400 "$first/key"
mkdir -m 0700 /tmp/legacy
install -o 999 -g 999 -m 0400 "$first/key" /tmp/legacy/key
install -o 999 -g 999 -m 0400 "$first/grant" /tmp/legacy/grant
"$op" preflight "$name" /tmp/legacy/key /tmp/legacy/grant
as_operator "$op" preflight "$name" "$first/key" "$first/grant" > /tmp/launch-output
as_operator "$op" attach "$name" "$first/key" "$first/grant" >> /tmp/launch-output
as_operator "$op" renew "$name" second-synthetic "$second/key" "$second/grant" >> /tmp/launch-output
as_operator "$op" resume "$name"
as_operator "$op" stop "$name"
grep -q 'Offline preflight passed' /tmp/launch-output
grep -q 'New grant selected' /tmp/launch-output
docker inspect "$name" "$name-worker" "$name-go-worker" "$name-go-broker" >> /tmp/launch-output
if grep -Fqf "$first/key" /tmp/launch-output || grep -Fqf "$second/key" /tmp/launch-output || grep -Fq "$secret_dir" /tmp/launch-output; then
  printf 'Secret bytes or source path visible\n' >&2; exit 1
fi
broker_image=$(docker inspect -f '{{.Image}}' "$name-go-broker")
docker run --rm --pull never --network none --entrypoint sh \
  --mount "type=volume,source=$name-go-generations,target=/generations,readonly" "$broker_image" -ceu '
  for id in first-synthetic second-synthetic; do
    for file in key grant; do
      test "$(stat -c "%u:%g:%a:%h" "/generations/$id/$file")" = 999:999:400:1
    done
  done'
[[ -z $(docker ps -aq --filter "label=org.rizzforge.go.operator-lock=$name") ]]
[[ -z $(docker volume ls -q --filter "label=org.rizzforge.go.operator-import-installation=$name") ]]
printf 'Nonroot start, stop, resume, preflight, attach and renew passed. Invalid sources refused; legacy root import, generation files, metadata and import cleanup checked.\n'
