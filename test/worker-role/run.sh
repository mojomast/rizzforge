#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?set to a local rizzforge production image (runtime binaries only)}"
work=$(mktemp -d "${TMPDIR:-/tmp/opencode}/rf-worker.XXXXXXXX")
db="rizzforge-worker-${work##*.}"
cleanup(){
  docker rm -fv "$db-sidecar" "$db-api-check" "$db" >/dev/null 2>&1 || true
  docker volume rm "$db-api" "$db-worker" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir "$work/src"
cp -a apps packages contracts package.json node_modules "$work/src/"
mkdir -p "$work/src/test"
cp -a test/{worker-role,github} "$work/src/test/"
cp infra/github-worker/profile.sql "$work/src/"
# Apply the integration handoff to the disposable source copy only.
patch --batch --fuzz=0 -d "$work/src" -p1 < infra/github-worker/worker-sql.patch
chmod -R a+rX "$work/src"

cat > "$work/pg_hba.conf" <<'EOF'
local all postgres peer
local worker_proof rf_provisioner,rizzforge,rf_worker peer map=proof
local all all reject
EOF
cat > "$work/pg_ident.conf" <<'EOF'
proof postgres rf_provisioner
proof daemon rizzforge
proof nobody rf_worker
EOF

runtime=(--pull never --network none --cap-drop ALL --security-opt no-new-privileges --read-only)
docker volume create "$db-api" >/dev/null
docker volume create "$db-worker" >/dev/null
docker run --rm "${runtime[@]}" --cap-add CHOWN --user 0:0 \
  -v "$db-api:/proof-api" -v "$db-worker:/proof-worker" --entrypoint chown "$RIZZFORGE_TEST_IMAGE" 999:999 /proof-api /proof-worker
docker run -d --name "$db" "${runtime[@]}" --user 999:999 \
  --tmpfs /proof-data:uid=999,gid=999,mode=0700 --tmpfs /proof-admin:uid=999,gid=999,mode=0700 \
  -v "$db-api:/proof-api" -v "$db-worker:/proof-worker" \
  -v "$work/pg_hba.conf:/proof-hba:ro" -v "$work/pg_ident.conf:/proof-ident:ro" -v "$work/src:/proof:ro" \
  --entrypoint bash "$RIZZFORGE_TEST_IMAGE" -ec '
    initdb --no-sync --auth=peer -D /proof-data
    exec postgres -D /proof-data -c listen_addresses= -c unix_socket_directories=/proof-admin,/proof-api,/proof-worker \
      -c hba_file=/proof-hba -c ident_file=/proof-ident' >/dev/null
for ((i=0;i<100;i++)); do
  docker exec "$db" pg_isready -h /proof-admin -U postgres >/dev/null 2>&1 && break
  sleep .1
done
docker exec "$db" pg_isready -h /proof-admin -U postgres || { docker logs "$db"; exit 1; }
admin=(docker exec -i "$db" psql -X -v ON_ERROR_STOP=1 -h /proof-admin)
"${admin[@]}" -U postgres <<'SQL'
CREATE ROLE rf_provisioner LOGIN NOINHERIT;
CREATE ROLE rizzforge LOGIN NOINHERIT;
CREATE ROLE rf_worker LOGIN NOINHERIT;
CREATE DATABASE worker_proof OWNER rf_provisioner;
REVOKE ALL ON DATABASE worker_proof FROM PUBLIC;
GRANT CONNECT ON DATABASE worker_proof TO rizzforge,rf_worker;
SQL
docker exec "$db" node /proof/test/worker-role/fixture.mjs
provision=("${admin[@]}" -U rf_provisioner -d worker_proof)
"${provision[@]}" -f /proof/profile.sql
"${provision[@]}" -c "INSERT INTO rf_worker_sql.assignment VALUES ('rf_worker','ws','project')"

sidecar(){
  local io=()
  [[ ${1:-} != hold-gate ]] || io=(-i)
  docker run --rm --name "$db-sidecar" "${io[@]}" "${runtime[@]}" --user 65534:65534 -v "$work/src:/proof:ro" -v "$db-worker:/proof-worker:ro" \
    --entrypoint node "$RIZZFORGE_TEST_IMAGE" /proof/test/worker-role/worker.mjs "$@"
}
coproc LOCKER { sidecar hold-gate; }
lock_pid=$LOCKER_PID
read -r -t 15 -u "${LOCKER[0]}" lock_status
[[ $lock_status == gate-locked ]]
"${provision[@]}" -f /proof/test/worker-role/lock-check.sql
printf 'release\n' >&"${LOCKER[1]}"
wait "$lock_pid"
intent=$(sidecar register-revoke)
[[ $intent =~ ^[0-9a-f-]{36}$ ]]
"${provision[@]}" <<'SQL'
BEGIN;
SET LOCAL rf.workspace='ws'; SET LOCAL rf.project='project';
UPDATE rf_merge_approval SET revoked_at=clock_timestamp() WHERE w='ws' AND p='project' AND stamp='stamp-4';
COMMIT;
SQL
sidecar dispatch-revoked "$intent"
sidecar
docker run --rm --name "$db-api-check" "${runtime[@]}" --user 1:1 -v "$work/src:/proof:ro" -v "$db-api:/proof-api:ro" \
  --entrypoint node "$RIZZFORGE_TEST_IMAGE" /proof/test/worker-role/api.mjs
