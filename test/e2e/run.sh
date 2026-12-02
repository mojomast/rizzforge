#!/usr/bin/env bash
# Isolated PostgreSQL cluster. Never connects to an existing database.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
root=$(mktemp -d "${TMPDIR:-/tmp}/rizzforge-e2e.XXXXXXXX")
bin=$(pg_config --bindir)
pguser=(); if [[ $(id -u) == 0 ]]; then pguser=(runuser -u nobody --); chown nobody "$root"; fi
mkdir "$root/runtime"
port=$(node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
pid=''; cleanup(){ if [[ -n $pid ]]; then kill "$pid" 2>/dev/null || :; wait "$pid" 2>/dev/null || :; fi; "${pguser[@]}" "$bin/pg_ctl" -D "$root/db" -m immediate stop >/dev/null 2>&1 || :; rm -rf "$root"; };trap cleanup EXIT
"${pguser[@]}" "$bin/initdb" -D "$root/db" -U bootstrap --auth-local=trust --auth-host=reject >/dev/null
"${pguser[@]}" "$bin/pg_ctl" -D "$root/db" -o "-k '$root' -c listen_addresses=''" -l "$root/pg.log" start >/dev/null
"$bin/psql" -h "$root" -U bootstrap -d postgres -v ON_ERROR_STOP=1 -c 'CREATE ROLE app LOGIN NOSUPERUSER NOBYPASSRLS' -c 'CREATE DATABASE forge OWNER app' >/dev/null
export RIZZFORGE_DATA="$root/runtime" DATABASE_URL="postgresql://app@/forge?host=$root" PORT="$port" RIZZFORGE_ORIGIN="http://127.0.0.1:$port"
node apps/api/server.mjs >"$root/app.log" 2>&1 & pid=$!
for ((i=0;i<80;i++)); do curl -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null 2>&1 && break; if ! kill -0 "$pid" 2>/dev/null; then echo 'test service exited before ready' >&2; sed -n '1,8p' "$root/app.log"|grep -v -Ei 'token|secret|password|postgres(ql)?://' >&2 || :;exit 1;fi; sleep .15; done
curl -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null
node --test test/e2e/journey.test.mjs
