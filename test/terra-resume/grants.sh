#!/usr/bin/env bash
set -euo pipefail
image=${RIZZFORGE_TEST_IMAGE:?set to the locally built production image}
id="terra-grants-$(node -e 'console.log(require("crypto").randomUUID())')"
cleanup() { docker rm -fv "$id" >/dev/null 2>&1 || :; docker volume rm "$id" >/dev/null 2>&1 || :; }
trap cleanup EXIT
docker run -d --name "$id" --mount "type=volume,src=$id,dst=/data" "$image" >/dev/null
for i in $(seq 1 120); do
  docker exec "$id" pg_isready -h /run/rizzforge-pg -U rizzforge_admin -d rizzforge >/dev/null 2>&1 && break
  sleep .25
done
docker exec "$id" pg_isready -h /run/rizzforge-pg -U rizzforge_admin -d rizzforge >/dev/null
set +e
docker exec "$id" node /app/apps/workers/github/worker.mjs fence synthetic_workspace synthetic_project synthetic_intent 1
status=$?
set -e
[[ "$status" == 4 ]] || { echo 'Expected absent intent fence exit 4' >&2; exit 1; }
result=$(docker exec "$id" psql -X -h /run/rizzforge-pg -U rizzforge_admin -d rizzforge -At -v ON_ERROR_STOP=1 -c "SELECT current_user, has_table_privilege('rizzforge','rf_merge_policy','SELECT'), has_table_privilege('rizzforge','rf_merge_policy','INSERT'), has_table_privilege('rizzforge','rf_merge_approval','UPDATE'), has_table_privilege('rizzforge','rf_merge_intent','INSERT'), has_column_privilege('rizzforge','identity_actors','role','UPDATE'), (SELECT rolbypassrls FROM pg_roles WHERE rolname=current_user), (SELECT bool_and(relrowsecurity AND relforcerowsecurity) FROM pg_class WHERE relname IN ('rf_merge_policy','rf_merge_approval','rf_merge_intent')); ")
[[ "$result" == 'rizzforge_admin|f|f|f|f|t|f|t' ]] || { echo 'Unexpected grants or RLS flags' >&2; exit 1; }
echo 'Offline fence/migration and restricted HTTP-role grant flags passed; runtime OS user remains privileged.'
