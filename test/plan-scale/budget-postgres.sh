#!/usr/bin/env bash
# Use only a disposable local database. Pass psql options, or --docker NAME
# for a test container with a local postgres superuser and no network.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ ${1:-} == --docker ]]; then
  psql=(docker exec -i "$2" psql -U postgres)
  shift 2
else
  psql=(psql)
fi
for cap in 512 64000; do
  printf 'Testing populated historical %s-token schema\n' "$cap"
  {
    cat <<'DDL'
CREATE SCHEMA rf_scale_budget;
SET search_path TO rf_scale_budget, public;
CREATE TABLE identity_workspaces(id text PRIMARY KEY);
CREATE TABLE rf_project(w text, p text, PRIMARY KEY (w,p));
INSERT INTO identity_workspaces VALUES('workspace');
INSERT INTO rf_project VALUES('workspace','project');
DDL
    # PR15 (9801042) changed only these 512 literals in this DDL. Reconstruct
    # that schema without depending on the unpublished branch in fresh clones.
    git show fbad7dcdc3ad1ed4262c1deeffdb3085078c1aee:apps/api/pi/go-allowance.sql | sed "s/512/$cap/g"
    awk '/^\\ir /{system("cat apps/api/pi/go-allowance.sql");next} {print}' test/plan-scale/budget-postgres.sql
  } | "${psql[@]}" -X -v ON_ERROR_STOP=1 -v "old_output=$cap" "$@"
done
