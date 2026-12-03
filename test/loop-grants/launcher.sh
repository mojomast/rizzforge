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

export RF_ROTATE_REAL_DOCKER="$docker_real"
mkdir "$root/bin"
cat >"$root/bin/docker" <<'SH'
#!/usr/bin/env bash
set -eu
if [[ ${RF_RENEW_ONLY:-0} == 1 ]]; then
  case "$1 ${2:-}" in
    'container inspect'|'volume inspect'|'network inspect'|'image inspect') ;;
    'run --rm')
      net=0
      for ((i=1; i<$#; i++)); do
        if [[ ${!i} == --network ]]; then j=$((i+1)); [[ ${!j} == none ]]; net=$((net+1)); fi
      done
      [[ $net == 1 ]] ;;
    *) echo 'Renewal made a Docker call outside the offline boundary.' >&2; exit 99 ;;
  esac
fi
if [[ "$1 ${2:-}" == 'network create' ]]; then shift 2; set -- network create --internal "$@"; fi
exec "$RF_ROTATE_REAL_DOCKER" "$@"
SH
chmod 0755 "$root/bin/docker"
export PATH="$root/bin:$PATH"

launch() { bash infra/opencode-go/run.sh "$@"; }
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
events() { docker exec "$broker" sh -c 'cat /var/lib/rizzforge-go/.fixture-events 2>/dev/null || :'; }
snapshot() {
  # Docker presents mounts in map iteration order; compare sorted records.
  docker container inspect -f '{{.Id}} {{.State.StartedAt}}{{$c := .}}{{range .Mounts}}{{println}}{{$c.Id}} {{.Type}} {{.Name}} {{.Source}} {{.Destination}} {{.RW}}{{end}}' \
    "$api" "$pi" "$worker" "$broker" | sort
}
port=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()});')
node test/loop-grants/launcher-fixture.mjs write grant-a 1 "$root/a"
node test/loop-grants/launcher-fixture.mjs write grant-b 2 "$root/b"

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
  node -e 'const x=JSON.parse(require("fs").readFileSync(0)); if(x.selectedGrantId!==process.argv[1]||String(x.bindingMatches)!==process.argv[2]||x.current.configRevision!==2)process.exit(1)' "$@"
}
launch show "$name" fixture-workspace fixture-project fixture-actor | check_show grant-a null
launch preflight "$name" "$root/a/key" "$root/a/grant"
launch attach "$name" "$root/a/key" "$root/a/grant"
launch show "$name" | check_show grant-a false
[[ $(docker network inspect -f '{{.Internal}}' "$name-go-egress") == true ]]
[[ $(selected) == grant-a && -z $(events) ]]
before=$(snapshot)

# A permitted old POST is held in the synthetic transport. Renewal must fail
# non-destructively without starting, stopping, or contacting anything.
docker exec "$broker" touch /var/lib/rizzforge-go/.fixture-hold
turn abandon grant-a 1 first-turn >"$root/first-result" & first=$!
for ((i=0;i<80;i++)); do [[ $(events) == $'GET\nPOST' ]] && break; sleep .15; done
[[ $(events) == $'GET\nPOST' ]]
rc=0
RF_RENEW_ONLY=1 launch renew "$name" grant-b "$root/b/key" "$root/b/grant" || rc=$?
[[ $rc == 75 && $(selected) == grant-a && $(receipts) == grant-a/first-turn ]]
[[ $(snapshot) == "$before" && $(events) == $'GET\nPOST' ]]
docker exec "$broker" touch /var/lib/rizzforge-go/.fixture-drop
wait "$first"
[[ $(cat "$root/first-result") == client_abandoned ]]
docker exec "$broker" rm /var/lib/rizzforge-go/.fixture-hold /var/lib/rizzforge-go/.fixture-drop

RF_RENEW_ONLY=1 launch renew "$name" grant-b "$root/b/key" "$root/b/grant"
launch show "$name" | check_show grant-b true
[[ $(selected) == grant-b && $(snapshot) == "$before" ]]
[[ $(ask grant-a 2 rejected-old-id) == go_grant_binding_stale ]]
[[ $(ask grant-b 1 rejected-old-revision) == go_grant_binding_stale ]]
[[ $(events) == $'GET\nPOST' && $(receipts) == grant-a/first-turn ]]
[[ $(ask grant-b 2 second-turn) == ok ]]
[[ $(events) == $'GET\nPOST\nGET\nPOST' && $(receipts) == 'grant-a/first-turn grant-b/second-turn' ]]

launch stop "$name"
launch resume "$name"
[[ $(selected) == grant-b && $(ask grant-b 2 restarted-turn) == go_grant_consumed ]]
[[ $(events) == $'GET\nPOST\nGET\nPOST' && $(receipts) == 'grant-a/first-turn grant-b/second-turn' ]]
echo 'Managed launcher synthetic proof: offline in-use refusal and live handoff, unchanged containers and mounts, stale refusal, uncertain POST remains spent after resume.'
