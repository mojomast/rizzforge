#!/usr/bin/env bash
# Exercise the actual in-container reporting code. No Go key file exists.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?supply the local production image}"
id=$(docker run -d --pull never --network none --cap-drop ALL --cap-add CHOWN --security-opt no-new-privileges \
  --tmpfs /run/rizzforge-go-selector:mode=0755 --tmpfs /run/rizzforge-go-generations:mode=0755 "$RIZZFORGE_TEST_IMAGE")
trap 'docker rm -fv "$id" >/dev/null' EXIT
sql() { docker exec -i --user 999:999 "$id" psql -qXAtw -h /run/rizzforge-pg -U rizzforge -d rizzforge -v ON_ERROR_STOP=1 "$@"; }
for ((i=0;i<120;i++)); do
  sql -c 'SELECT 1 FROM rf_pi_settings' >/dev/null 2>&1 && break
  sleep .25
done
sql <<'SQL'
BEGIN;
SET LOCAL rf.workspace='work'; SET LOCAL rf.project='project';
INSERT INTO identity_workspaces(id,name) VALUES('work','Synthetic');
INSERT INTO identity_projects(id,workspace_id,name) VALUES('project','work','Synthetic');
INSERT INTO identity_actors(id,workspace_id,project_id,display_name,actor_type,role) VALUES('human','work','project','Synthetic','human','contributor');
INSERT INTO rf_pi_settings(w,mode,revision,active_profile_id) VALUES('work','go',5,'profile');
INSERT INTO rf_pi_profile(w,id,revision,provider_id,model_id,credential_version,expects_credential) VALUES('work','profile',2,'opencode-go','kimi-k3',0,false);
COMMIT;
SQL
docker exec -i --user 0:0 "$id" sh -ceu '
  echo synthetic-grant >/run/rizzforge-go-selector/current
  chmod 0444 /run/rizzforge-go-selector/current
  d=/run/rizzforge-go-generations/synthetic-grant; mkdir "$d"; cat >"$d/grant"; chmod 0400 "$d/grant"; chown 999:999 "$d/grant"' <<'JSON'
{"grantId":"synthetic-grant","workspaceId":"work","projectId":"project","actorId":"human","profileId":"profile","modelId":"kimi-k3","configRevision":4,"profileRevision":2,"promptSha256":"NOT_FOR_OUTPUT","policy":{"keySha256":"NOT_FOR_OUTPUT"}}
JSON
show() { docker exec -i --user 999:999 -w /app "$id" node --input-type=module - "$@" <infra/opencode-go/show.mjs; }
issued=$(show grant)
[[ $issued != *NOT_FOR_OUTPUT* && $issued != *Sha256* ]]
show selection "$issued" | node -e 'const x=JSON.parse(require("fs").readFileSync(0)); if(x.bindingMatches!==false||x.current.configRevision!==5||x.issued.configRevision!==4||x.current.profileRevision!==2)process.exit(1)'
show selection null work project human | node -e 'const x=JSON.parse(require("fs").readFileSync(0)); if(x.issued!==null||x.bindingMatches!==null||x.current.actorId!=="human")process.exit(1)'
if show selection null work other human >/dev/null 2>&1 || show selection null >/dev/null 2>&1; then exit 1; fi
echo 'PASS: scoped current and issued bindings, mismatch detected, no key required or prompt hash disclosed'
