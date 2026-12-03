#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_WORKER_BACKEND_IMAGE:?use the backend target in infra/worker-isolated/Dockerfile}"
: "${RIZZFORGE_WORKER_IMAGE:?use the worker target in infra/worker-isolated/Dockerfile}"
dir=$(mktemp -d "${TMPDIR:-/tmp}/rf-offline.XXXXXXXX")
name="rizzforge-${dir##*.}"
export RIZZFORGE_WORKER_IMAGE RIZZFORGE_WORKER_SOCKET_VOLUME="$name-worker-pg"
cleanup(){
  docker rm -fv "$name" >/dev/null 2>&1 || true
  docker volume rm "$name-data" "$RIZZFORGE_WORKER_SOCKET_VOLUME" >/dev/null 2>&1 || true
  rm -rf -- "$dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

docker volume create "$name-data" >/dev/null
docker volume create "$RIZZFORGE_WORKER_SOCKET_VOLUME" >/dev/null
docker run -d --pull never --name "$name" --network none --cap-drop ALL --security-opt no-new-privileges \
  -e PORT=8080 \
  --mount "type=volume,source=$name-data,target=/data" \
  --mount "type=volume,source=$RIZZFORGE_WORKER_SOCKET_VOLUME,target=/run/rizzforge-worker-pg" \
  "$RIZZFORGE_WORKER_BACKEND_IMAGE" >/dev/null
ready(){ docker exec "$name" node /opt/rizzforge/health.mjs; }
for ((i=0;i<45;i++)); do
  if ready; then break; fi
  sleep 1
done
ready || { echo 'production HTTP readiness deadline exceeded' >&2; exit 1; }
printf 'production startup and HTTP readiness passed\n'
socket=/run/rizzforge-worker-pg
operator=(docker exec -i --user 65531:65531 "$name" psql -X -v ON_ERROR_STOP=1 -h "$socket" -U postgres -d rizzforge)
"${operator[@]}" -q -f /opt/rizzforge/offline-worker.sql
"${operator[@]}" -q < test/worker-isolated/seed.sql

expect(){
  local expected_code=$1 expected_out=$2 code=0 out; shift 2
  out=$("$@") || code=$?
  if [[ $code != "$expected_code" || $out != "$expected_out" ]]; then
    printf 'unexpected status/output (status %s, expected %s)\n' "$code" "$expected_code" >&2
    return 1
  fi
}
worker=(bash infra/worker-isolated/run.sh)
expect 0 rf_offline_worker docker exec --user 65532:65532 "$name" psql -XAtqc 'SELECT session_user' -h "$socket" -U rf_offline_worker -d rizzforge
# Local authentication and API role still function; separate OS identities
# are not interchangeable. Don't print PostgreSQL diagnostics for denials.
expect 0 rizzforge docker exec "$name" psql -XAtqc 'SELECT session_user' -h /run/rizzforge-pg -U rizzforge -d rizzforge
expect 2 '' docker exec --user 65532:65532 "$name" psql -XAtqc 'SELECT session_user' -h "$socket" -U rizzforge_admin -d rizzforge 2>/dev/null
expect 2 '' docker exec --user 65532:65532 "$name" psql -XAtqc 'SELECT session_user' -h "$socket" -U postgres -d rizzforge 2>/dev/null
expect 2 '' docker exec "$name" psql -XAtqc 'SELECT session_user' -h "$socket" -U rf_offline_worker -d rizzforge 2>/dev/null
expect 0 $'t\n0\n1\nother/p' docker exec --user 65532:65532 "$name" psql -XAtq -v ON_ERROR_STOP=1 \
  -h "$socket" -U rf_offline_worker -d rizzforge \
  -c "SET rf.workspace='other'; SET rf.project='p';
      SELECT rf_offline.fence('other','p','fencing',2) IS NULL;
      SELECT count(*) FROM rf_offline.recovery_candidates('other','p');
      SELECT count(*) FROM rf_offline.recovery_candidates('w','p') WHERE id='stale';
      SELECT current_setting('rf.workspace') || '/' || current_setting('rf.project');"

expect 2 '' "${worker[@]}" dispatch w p 2>/dev/null
expect 4 '' "${worker[@]}" fence w p fencing 2
expect 4 '' "${worker[@]}" fence w other fencing 2
expect 0 '[]' "${worker[@]}" recover other p
expect 0 invalidated "${worker[@]}" fence w p fencing 1
expect 4 '' "${worker[@]}" fence w p fencing 2
expect 0 reconciling "${worker[@]}" fence w p marked 2
expect 4 '' "${worker[@]}" fence w p marked 3
expect 0 '[{"id":"stale","revision":3,"state":"invalidated"},{"id":"stale-marked","revision":3,"state":"reconciling"}]' "${worker[@]}" recover w p
expect 0 '[]' "${worker[@]}" recover w p
expect 1 '' "${worker[@]}" fence w rollback fencing 1 2>/dev/null

# Concurrent invocations of the production executable for the same revision.
run_race(){ local code=0; "${worker[@]}" fence w p race 1 >"$dir/race-$1.out" || code=$?; printf '%s\n' "$code" >"$dir/race-$1.code"; }
run_race 1 & one=$!
run_race 2 & two=$!
wait "$one" "$two"
[[ $(sort "$dir"/*.code) == $'0\n4' ]]
[[ $(cat "$dir"/race-?.out) == invalidated ]]

"${worker[@]}" recover w batch >"$dir/batch.json"
docker exec -i "$name" node --input-type=module -e '
  import {readFileSync} from "node:fs";
  const rows=JSON.parse(readFileSync(0));
  if(rows.length!==32 || rows.some((r,i)=>r.id!==`batch-${i+1}` || r.revision!==3 || r.state!=="invalidated")) process.exit(1);
' <"$dir/batch.json"

# Assignment removal applies to fresh work; there is still no grant of table access.
"${operator[@]}" -q -c "DELETE FROM rf_offline.assignment WHERE (w,p)=('w','batch')"
expect 0 '[]' "${worker[@]}" recover w batch
expect 4 '' "${worker[@]}" fence w batch batch-33 2
"${operator[@]}" -q < test/worker-isolated/check.sql
"${operator[@]}" -Atqc "SELECT value FROM rf_event WHERE (w,p) IN (('w','p'),('w','batch'))" |
  docker exec -i "$name" node --input-type=module -e '
    import {schemas} from "/app/packages/contracts/index.mjs";
    import {readFileSync} from "node:fs";
    const events=readFileSync(0,"utf8").trim().split("\n").map(line=>JSON.parse(line));
    if(events.length!==37 || !events.every(e=>schemas.ProjectEvent(e))) process.exit(1);
  '
ready
printf 'peer, privilege, assignment, stale/replay, concurrent fence, recovery bound, rollback and 37 event checks passed\n'
