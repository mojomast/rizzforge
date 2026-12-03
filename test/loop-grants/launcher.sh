#!/usr/bin/env bash
# Disposable real launcher and production entrypoints. Replace ONLY the broker
# transport with a networkless recorder and use an internal Docker bridge.
set +x
set -Eeuo pipefail
trap 'printf "Managed launcher fixture failed at line %s\n" "$LINENO" >&2' ERR
cd "$(dirname "$0")/../.."
[[ $EUID == 0 ]] || { echo 'Run the managed launcher test as root.' >&2; exit 2; }
: "${RIZZFORGE_TEST_IMAGE:?supply the local production image built from the integrated revision}"
docker_real=$(command -v docker)
image=$($docker_real image inspect -f '{{.Id}}' "$RIZZFORGE_TEST_IMAGE")
uuid=$(cat /proc/sys/kernel/random/uuid)
name="rfrot-$uuid"
base="rizzforge:rf-grants-source-$uuid"
synthetic="rizzforge:rf-grants-fixture-$uuid"
api=$name
pi="$name-worker"
worker="$name-go-worker"
broker="$name-go-broker"
root=$(mktemp -d)
cleanup() {
  for c in "$api" "$pi" "$worker" "$broker"; do
    if [[ $($docker_real container inspect -f '{{index .Config.Labels "org.rizzforge.go.installation"}}' "$c" 2>/dev/null || :) == "$name" ]]; then
      "$docker_real" rm -fv "$c" >/dev/null
    fi
  done
  local lock_id import_volume
  lock_id=$("$docker_real" container inspect -f '{{if eq (index .Config.Labels "org.rizzforge.go.operator-lock") "'"$name"'"}}{{.Id}}{{end}}' "rizzforge.go.lock.$name" 2>/dev/null) || :
  while IFS= read -r import_volume; do
    [[ -z $import_volume ]] || "$docker_real" volume rm "$import_volume" >/dev/null 2>&1 || :
  done < <("$docker_real" volume ls -q --filter "label=org.rizzforge.go.operator-import-installation=$name")
  [[ -z $lock_id ]] || "$docker_real" rm -v "$lock_id" >/dev/null 2>&1 || :
  "$docker_real" network rm "$name-go-egress" >/dev/null 2>&1 || :
  for suffix in data socket key go-socket go-broker-socket go-receipts go-selector go-generations; do
    "$docker_real" volume rm "$name-$suffix" >/dev/null 2>&1 || :
  done
  "$docker_real" image rm "$synthetic" "$base" >/dev/null 2>&1 || :
  rm -rf "$root"
}
trap cleanup EXIT

cp test/loop-grants/launcher-transport.mjs "$root/"
cat >"$root/Dockerfile" <<'DOCKERFILE'
ARG SOURCE
FROM ${SOURCE}
COPY launcher-transport.mjs /app/apps/planner/opencode-go/broker-transport.mjs
DOCKERFILE
"$docker_real" tag "$image" "$base"
DOCKER_BUILDKIT=0 "$docker_real" build --pull=false --network none --quiet --build-arg "SOURCE=$base" -t "$synthetic" "$root" >/dev/null

export RF_ROTATE_REAL_DOCKER="$docker_real" RF_ROTATE_NAME="$name"
mkdir "$root/bin"
cat >"$root/bin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
host=()
if [[ $1 == --host ]]; then
  [[ ${2:-} == unix:///var/run/docker.sock ]] || exit 99
  host=($1 "$2")
  shift 2
fi
d() { "$RF_ROTATE_REAL_DOCKER" "${host[@]}" "$@"; }
has_arg() { local needle=$1 arg; shift; for arg; do [[ $arg != "$needle" ]] || return 0; done; return 1; }
deny() { echo 'Renewal made a Docker call outside the offline boundary.' >&2; exit 99; }
if [[ ${RF_RENEW_ONLY:-0} == 1 ]]; then
  lock="rizzforge.go.lock.$RF_ROTATE_NAME"
  lock_label="org.rizzforge.go.operator-lock=$RF_ROTATE_NAME"
  import_label="org.rizzforge.go.operator-import-installation=$RF_ROTATE_NAME"
  case "$1 ${2:-}" in
    'info --format'|'container inspect'|'container ls'|'volume inspect'|'volume ls'|'network inspect'|'image inspect') ;;
    'create --pull')
      has_arg "$lock" "$@" && has_arg "$lock_label" "$@" && has_arg /dev/null "$@" && has_arg never "$@" && has_arg --read-only "$@" || deny ;;
    'volume create'|'volume rm')
      lock_id=$(d container inspect -f '{{.Id}}' "$lock") || deny
      [[ ${!#} == "rizzforge.go.import.$lock_id" ]] || deny
      if [[ $2 == create ]]; then
        has_arg "$import_label" "$@" && has_arg "org.rizzforge.go.operator-import=$lock_id" "$@" || deny
      else
        [[ $# == 3 && $(d volume inspect -f '{{index .Labels "org.rizzforge.go.operator-import-installation"}}' "$3") == "$RF_ROTATE_NAME" ]] || deny
      fi ;;
    'rm -v')
      lock_id=$(d container inspect -f '{{.Id}}' "$lock") || deny
      [[ $# == 3 && $3 == "$lock_id" && $(d container inspect -f '{{.State.Status}}' "$3") == created ]] || deny ;;
    *) [[ $1 == run ]] || deny
      net=0
      for ((i=2; i<$#; i++)); do
        if [[ ${!i} == --network ]]; then j=$((i+1)); [[ ${!j} == none ]]; net=$((net+1)); fi
      done
      [[ $1 == run && $2 == --rm && $net == 1 ]] && has_arg never "$@" || deny ;;
  esac
fi
if [[ "$1 ${2:-}" == 'network create' ]]; then shift 2; set -- network create --internal "$@"; fi
if [[ ${RF_FIXTURE_API_LOOPBACK:-0} == 1 && $1 == create ]] && has_arg 'org.rizzforge.go.role=api' "$@"; then
  shift; set -- create --network none "$@"
fi
exec "$RF_ROTATE_REAL_DOCKER" "${host[@]}" "$@"
SH
chmod 0755 "$root/bin/docker"
export PATH="$root/bin:$PATH"

operator_exec() {
  if [[ -n ${RF_OPERATOR_UID:-} ]]; then
    setpriv --reuid "$RF_OPERATOR_UID" --regid "$RF_OPERATOR_UID" --groups "$(stat -c %g /var/run/docker.sock)" "$@"
  else
    "$@"
  fi
}
launch() { operator_exec bash infra/opencode-go/run.sh "$@"; }
turn() { docker exec -i "$broker" node --input-type=module - "$@" <test/loop-grants/launcher-fixture.mjs; }
ask() { turn ask "$@"; }
selected() {
  docker exec "$api" node --input-type=module -e 'import { goGrant } from "./apps/api/pi/go-allowance.mjs"; console.log(goGrant());'
}
receipts() {
  docker exec "$broker" node --no-warnings --input-type=module -e '
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync("/var/lib/rizzforge-go/.grant-ledger.sqlite3", {readOnly:true});
    console.log(db.prepare("SELECT grant_id||\x27/\x27||turn_id AS receipt FROM attempts ORDER BY grant_id,turn_id").all().map(x=>x.receipt).join(" "));
    db.close();'
}
ledger_snapshot() {
  docker exec "$broker" node --no-warnings --input-type=module -e '
    import { DatabaseSync } from "node:sqlite";
    import { statSync } from "node:fs";
    const path = "/var/lib/rizzforge-go/.grant-ledger.sqlite3";
    const db = new DatabaseSync(path, {readOnly:true});
    const {dev,ino,uid,gid,mode} = statSync(path);
    console.log(JSON.stringify({dev,ino,uid,gid,mode,rows:db.prepare("SELECT * FROM attempts ORDER BY grant_id,turn_id").all()}));
    db.close();'
}
events() { docker exec "$broker" sh -c 'cat /var/lib/rizzforge-go/.fixture-events 2>/dev/null || :'; }
snapshot() {
  # Docker presents mounts in map iteration order; compare sorted records.
  docker container inspect -f '{{.Id}} {{.State.StartedAt}}{{$c := .}}{{range .Mounts}}{{println}}{{$c.Id}} {{.Type}} {{.Name}} {{.Source}} {{.Destination}} {{.RW}}{{end}}' \
    "$api" "$pi" "$worker" "$broker" | sort
}
port=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()});')
node test/loop-grants/launcher-fixture.mjs write grant-a 1 "$root/a"
node test/loop-grants/launcher-fixture.mjs write grant-b 2 "$root/b"
if [[ -n ${RF_OPERATOR_UID:-} ]]; then
  chmod 0711 "$root"
  chown -R "$RF_OPERATOR_UID:$RF_OPERATOR_UID" "$root/a" "$root/b"
  [[ $(operator_exec id -u) == "$RF_OPERATOR_UID" && $RF_OPERATOR_UID != 0 ]]
fi
inputs() { stat -c '%i %u:%g:%a:%h %s %y %z' "$root/"{a,b}/{key,grant}; }
original_inputs=$(inputs)

launch start "$name" "$port" "$synthetic" grant-a
# Synthetic, scoped state for observing the rotation without reading back a key.
docker exec -i -u 999:999 "$api" psql -qXAtw -h /run/rizzforge-pg -U rizzforge -d rizzforge -v ON_ERROR_STOP=1 <<'SQL'
BEGIN;
SET LOCAL rf.workspace='fixture-workspace'; SET LOCAL rf.project='fixture-project';
INSERT INTO identity_workspaces(id,name) VALUES('fixture-workspace','Fixture');
INSERT INTO identity_projects(id,workspace_id,name) VALUES('fixture-project','fixture-workspace','Fixture');
INSERT INTO identity_actors(id,workspace_id,project_id,display_name,actor_type,role) VALUES('fixture-actor','fixture-workspace','fixture-project','Fixture','human','contributor');
INSERT INTO rf_pi_settings(w,mode,revision,active_profile_id) VALUES('fixture-workspace','go',2,'fixture-profile');
INSERT INTO rf_pi_profile(w,id,revision,provider_id,model_id,credential_version,expects_credential) VALUES('fixture-workspace','fixture-profile',1,'opencode-go','deepseek-v4.1-flash',0,false);
COMMIT;
SQL
check_show() {
  node -e '
    const assert = require("node:assert/strict"), x = JSON.parse(require("fs").readFileSync(0));
    const [id, match, issued] = process.argv.slice(1);
    const binding = {grantId:id, workspaceId:"fixture-workspace", projectId:"fixture-project", actorId:"fixture-actor",
      profileId:"fixture-profile", profileRevision:1, configRevision:2, modelId:"deepseek-v4.1-flash"};
    assert.deepEqual(x, {selectedGrantId:id, mode:"go", configRevision:2,
      issued:issued === "none" ? null : {...binding,configRevision:Number(issued)}, current:binding, bindingMatches:JSON.parse(match)});
  ' "$@"
}
launch show "$name" fixture-workspace fixture-project fixture-actor | check_show grant-a null none
if [[ -n ${RF_OPERATOR_UID:-} ]]; then
  if setpriv --reuid "$RF_OPERATOR_UID" --regid "$RF_OPERATOR_UID" --clear-groups bash infra/opencode-go/run.sh \
    show "$name" fixture-workspace fixture-project fixture-actor >"$root/denied" 2>&1; then exit 1; fi
  grep -q 'Check local Docker group access' "$root/denied"
fi
if launch show "$name" >"$root/unscoped" 2>&1; then exit 1; fi
grep -q 'required before attachment' "$root/unscoped"
[[ -z $(docker container ls -aq --filter "name=^/$broker$") ]]
launch preflight "$name" "$root/a/key" "$root/a/grant"
launch show "$name" fixture-workspace fixture-project fixture-actor | check_show grant-a null none
launch attach "$name" "$root/a/key" "$root/a/grant"
launch show "$name" | check_show grant-a false 1
[[ $(docker network inspect -f '{{.Internal}}' "$name-go-egress") == true ]]
if [[ ${RF_FIXTURE_API_LOOPBACK:-0} == 1 ]]; then
  [[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$api") == none ]]
fi
[[ $(selected) == grant-a && -z $(events) ]]
before=$(snapshot)

# A permitted old POST is held in the synthetic transport. Renewal must fail
# non-destructively without starting, stopping, or contacting anything.
docker exec "$broker" touch /var/lib/rizzforge-go/.fixture-hold
turn abandon grant-a 1 first-turn >"$root/first-result" & first=$!
for ((i=0;i<80;i++)); do [[ $(events) == $'GET\nPOST' ]] && break; sleep .15; done
[[ $(events) == $'GET\nPOST' ]]
old_ledger=$(ledger_snapshot)
rc=0
RF_RENEW_ONLY=1 launch renew "$name" grant-b "$root/b/key" "$root/b/grant" || rc=$?
[[ $rc == 75 && $(selected) == grant-a && $(receipts) == grant-a/first-turn ]]
[[ $(snapshot) == "$before" && $(events) == $'GET\nPOST' && $(ledger_snapshot) == "$old_ledger" ]]
docker exec "$broker" touch /var/lib/rizzforge-go/.fixture-drop
wait "$first"
[[ $(cat "$root/first-result") == client_abandoned ]]
# The client can exit before the broker completes its abort cleanup. Probe
# the existing selector lock without editing the selector or replaying a turn.
docker exec "$broker" flock -x -w 5 /run/rizzforge-go-selector true
docker exec "$broker" rm /var/lib/rizzforge-go/.fixture-hold /var/lib/rizzforge-go/.fixture-drop

RF_RENEW_ONLY=1 launch renew "$name" grant-b "$root/b/key" "$root/b/grant"
launch show "$name" | check_show grant-b true 2
[[ $(selected) == grant-b && $(snapshot) == "$before" && $(ledger_snapshot) == "$old_ledger" ]]
[[ $(ask grant-a 2 rejected-old-id) == go_grant_binding_stale ]]
[[ $(ask grant-b 1 rejected-old-revision) == go_grant_binding_stale ]]
[[ $(events) == $'GET\nPOST' && $(receipts) == grant-a/first-turn ]]
[[ $(ask grant-b 2 second-turn) == ok ]]
[[ $(events) == $'GET\nPOST\nGET\nPOST' && $(receipts) == 'grant-a/first-turn grant-b/second-turn' ]]
final_ledger=$(ledger_snapshot)

launch stop "$name"
if launch show "$name" >"$root/stopped" 2>&1; then exit 1; fi
grep -q 'Show requires the running API' "$root/stopped"
[[ $(docker inspect -f '{{.State.Running}}' "$api" "$pi" "$worker" "$broker" | sort -u) == false ]]
launch resume "$name"
[[ $(selected) == grant-b && $(ask grant-b 2 restarted-turn) == go_grant_consumed ]]
[[ $(events) == $'GET\nPOST\nGET\nPOST' && $(receipts) == 'grant-a/first-turn grant-b/second-turn' ]]
[[ $(ledger_snapshot) == "$final_ledger" ]]
[[ $(inputs) == "$original_inputs" ]]
[[ -z $(docker container ls -aq --filter "label=org.rizzforge.go.operator-lock=$name") ]]
[[ -z $(docker volume ls -q --filter "label=org.rizzforge.go.operator-import-installation=$name") ]]
echo 'Managed launcher proof: show before attach / stale / refreshed; offline in-use refusal and handoff without restart or mount changes; stale denial and retained receipts after resume; source permissions unchanged.'
