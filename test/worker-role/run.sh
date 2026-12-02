#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?set to a local rizzforge production image (runtime binaries only)}"
base=b4bdb5378a789f15132f55a86e6444f047573592
fixture_rev=$(git rev-parse --verify HEAD)
git cat-file -e "$base^{commit}" || { echo "Historical fixture requires commit $base locally" >&2; exit 1; }
umask 022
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

mkdir "$work/src" "$work/npm-home"
touch "$work/npm-user.conf" "$work/npm-global.conf"
printf 'Historical worker base: %s; tracked fixture revision: %s\n' "$base" "$fixture_rev"
git archive "$base" -- \
  apps/api/board/index.mjs apps/api/github apps/api/identity/schema.sql apps/api/store.mjs apps/workers/github \
  packages/contracts/index.mjs packages/planner/index.mjs packages/planner/schema.mjs \
  contracts/{openapi.json,compiler-input.schema.json,compiler-output.schema.json,event.schema.json} \
  test/github/fixture.mjs package.json package-lock.json | tar -xf - -C "$work/src"
git archive "$fixture_rev" -- infra/github-worker/{profile.sql,worker-sql.patch} \
  test/worker-role/{api.mjs,fixture.mjs,lock-check.sql,worker.mjs} | tar -xf - -C "$work/src"
# This patch is only for the archived b4bdb53 fixture, never for the current worker.
patch --batch --fuzz=0 -d "$work/src" -p1 < "$work/src/infra/github-worker/worker-sql.patch"
(
  cd "$work/src"
  # No inherited npm/token/proxy environment, .npmrc, home cache, or lifecycle scripts.
  env -i PATH="$PATH" HOME="$work/npm-home" npm ci --userconfig="$work/npm-user.conf" --globalconfig="$work/npm-global.conf" \
    --registry=https://registry.npmjs.org/ --cache="$work/npm-cache" --engine-strict \
    --omit=dev --ignore-scripts --no-audit --no-fund
)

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
"${provision[@]}" -f /proof/infra/github-worker/profile.sql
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
