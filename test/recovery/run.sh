#!/usr/bin/env bash
set -euo pipefail
umask 077

image=${1:-rizzforge:f0-recovery}
work=$(mktemp -d "${TMPDIR:-/tmp}/rizzforge-f0.XXXXXXXX")
name=${work##*/}
source_volume=$name-source
restore_volume=$name-restore
options=(--cap-drop ALL --security-opt no-new-privileges)
helper=(docker run --rm "${options[@]}" --network none)
db=(psql -XAtq -v ON_ERROR_STOP=1 -h /run/rizzforge-pg -U rizzforge -d rizzforge)
container=$name

cleanup() {
    docker rm -fv "$name" "$name-restored" >/dev/null 2>&1 || true
    docker volume rm "$source_volume" "$restore_volume" >/dev/null 2>&1 || true
    rm -rf -- "$work"
}
trap cleanup EXIT
fail() { printf 'FAIL: %s\n' "$1" >&2; exit 1; }
phase() { printf 'PASS: %s (%s ms)\n' "$1" "$(( $(date +%s%3N) - started ))"; }
eq() { [[ $1 == "$2" ]] || fail "$3"; }
sql() { docker exec "$container" "${db[@]}" -c "$1"; }
wait_for() {
    local i
    for ((i=0; i<150; i++)); do
        if "$@"; then return; fi
        sleep 0.2
    done
    fail "timeout waiting for $1"
}
healthy() { [[ $(docker inspect -f '{{.State.Health.Status}}' "$container") == healthy ]]; }
has_waiter() {
    [[ $(sql "SELECT count(*) FROM pg_stat_activity WHERE application_name = '$1' AND $2;") == 1 ]]
}
events() { sql "SELECT seq || ':' || payload FROM fixture_events ORDER BY seq;"; }
fingerprints() {
    docker exec "$container" sha256sum /data/fixture-artifact.txt /data/fixture-identity.txt
}

docker volume create "$source_volume" >/dev/null
docker volume create "$restore_volume" >/dev/null
started=$(date +%s%3N)
docker run -d --name "$name" "${options[@]}" --stop-timeout 60 \
    --mount "type=volume,src=$source_volume,dst=/data" -p 127.0.0.1::7410 "$image" >/dev/null
wait_for healthy
phase 'empty named volume to Docker readiness'
port=$(docker port "$name" 7410/tcp)
[[ "$port" == 127.0.0.1:* ]] || fail 'host port is not loopback-published'
eq "$(docker exec "$name" id -u)" 999 'runtime UID'
eq "$(docker exec "$name" stat -c '%u:%a' /data)" 999:700 'data volume ownership/mode'
eq "$(curl -fsS --max-time 5 "http://$port/livez")" 'fixture live' 'liveness'
eq "$(curl -fsS --max-time 5 -X POST "http://$port/seed")" 1 'first acknowledged event'
expected_hashes=$(fingerprints)
if sql 'CREATE TABLE unauthorized_ddl (id int);' >/dev/null 2>&1; then fail 'runtime role can create schema objects'; fi
if docker exec "$name" psql -h 127.0.0.1 -U rizzforge -d rizzforge -c 'SELECT 1' >/dev/null 2>&1; then fail 'PostgreSQL accepts TCP'; fi
if "${helper[@]}" --mount "type=volume,src=$source_volume,dst=/data" "$image" backup > /dev/null 2>"$work/live-backup.err"; then
    fail 'backup accepted while server holds volume lock'
fi
grep -q 'data volume is already in use' "$work/live-backup.err" || fail 'backup refused for unexpected reason'
phase 'non-root, private PostgreSQL socket, non-owner app role, and volume exclusion'

started=$(date +%s%3N)
mkfifo "$work/first.sql"
exec {gate}<>"$work/first.sql"
docker exec -i -e PGAPPNAME=f0_first "$name" "${db[@]}" <&"$gate" >"$work/first.out" 2>"$work/first.err" &
first=$!
printf "BEGIN;\nSELECT fixture_publish('first');\n" >&"$gate"
wait_for has_waiter f0_first "state = 'idle in transaction'"
docker exec -e PGAPPNAME=f0_second "$name" "${db[@]}" -c "SELECT fixture_publish('second')" >"$work/second.out" &
second=$!
wait_for has_waiter f0_second "wait_event_type = 'Lock'"
eq "$(events)" '1:acknowledged' 'uncommitted events visible'
printf 'COMMIT;\n\\q\n' >&"$gate"
wait "$first"
wait "$second"
exec {gate}>&-
eq "$(cat "$work/first.out")" 2 'first concurrent sequence'
eq "$(cat "$work/second.out")" 3 'second concurrent sequence'
expected_events=$'1:acknowledged\n2:first\n3:second'
eq "$(events)" "$expected_events" 'event publication order'
phase 'contending event publisher waited for previous commit'

docker exec -e PGAPPNAME=f0_uncommitted "$name" "${db[@]}" -c \
    "BEGIN; SELECT fixture_publish('uncommitted'); SELECT pg_sleep(60); COMMIT;" > /dev/null 2>&1 &
uncommitted=$!
wait_for has_waiter f0_uncommitted "wait_event = 'PgSleep'"
started=$(date +%s%3N)
docker kill -s SIGKILL "$name" >/dev/null
eq "$(docker inspect -f '{{.State.ExitCode}}' "$name")" 137 'SIGKILL exit code'
wait "$uncommitted" || true
docker start "$name" >/dev/null
wait_for healthy
eq "$(events)" "$expected_events" 'crash retained acknowledged rows and rolled back pending event'
eq "$(sql "SELECT seq FROM fixture_counter WHERE project = 'synthetic'")" 3 'counter rollback after crash'
eq "$(fingerprints)" "$expected_hashes" 'artifact and identity after crash'
docker logs "$name" >"$work/crash.log" 2>&1
grep -q 'automatic recovery in progress' "$work/crash.log" || fail 'crash recovery log not observed'
phase 'SIGKILL, WAL replay, acknowledged data retained, uncommitted transaction rolled back'

started=$(date +%s%3N)
docker stop "$name" >/dev/null
eq "$(docker inspect -f '{{.State.ExitCode}}' "$name")" 0 'graceful exit code'
docker logs "$name" >"$work/stop.log" 2>&1
awk '/recovery fixture: drained/{app=NR} /database system is shut down/{db=NR} END{exit !(app && db > app)}' "$work/stop.log" \
    || fail 'app drain and clean database stop not observed in order'
phase 'SIGTERM drains app then shuts down Postgres'

started=$(date +%s%3N)
mkdir -m 700 "$work/gnupg"
export GNUPGHOME="$work/gnupg"
openssl rand -hex 32 >"$work/synthetic-passphrase"
"${helper[@]}" --mount "type=volume,src=$source_volume,dst=/data" "$image" backup \
  | gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --symmetric --cipher-algo AES256 \
      --output "$work/backup.gpg" 3<"$work/synthetic-passphrase"
phase "encrypted cold backup ($(stat -c %s "$work/backup.gpg") bytes)"

started=$(date +%s%3N)
# Verify decryption/integrity before extraction. This plaintext is disposable and synthetic.
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt \
    --output "$work/restore.tar" "$work/backup.gpg" 3<"$work/synthetic-passphrase"
"${helper[@]}" -i --mount "type=volume,src=$restore_volume,dst=/data" "$image" restore <"$work/restore.tar"
container=$name-restored
docker run -d --name "$container" "${options[@]}" --network none --stop-timeout 60 \
    --mount "type=volume,src=$restore_volume,dst=/data" "$image" >/dev/null
wait_for healthy
eq "$(events)" "$expected_events" 'events after restore'
eq "$(fingerprints)" "$expected_hashes" 'artifact and identity after restore'
eq "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$container")" none 'restore not network-quarantined'
phase 'restore to fresh isolated volume and verify DB rows, artifact and identity bytes'
