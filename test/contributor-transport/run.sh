#!/usr/bin/env bash
# Disposable DB, shipped API's pinned transport seam, and compiled human companion.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 077
: "${TMPDIR:?Set TMPDIR to a private directory with sufficient space}"
: "${CONTRIBUTOR_PLAYWRIGHT:?Set CONTRIBUTOR_PLAYWRIGHT to the absolute Playwright index.mjs}"
: "${CONTRIBUTOR_CHROMIUM:?Set CONTRIBUTOR_CHROMIUM to the absolute Chromium executable}"
test -f "$CONTRIBUTOR_PLAYWRIGHT" && test -x "$CONTRIBUTOR_CHROMIUM"
test -f apps/web/studio-ui/files.json || { echo 'Build and stage the studio bundle first' >&2; exit 1; }
id="rizzforge-contributor-$(openssl rand -hex 8)"
scratch=$(mktemp -d "$TMPDIR/rizzforge-contributor.XXXXXX")
cleanup(){ timeout 15s docker rm -fv "$id" >/dev/null 2>&1 || :; rm -rf "$scratch"; }
trap cleanup EXIT
go build -trimpath -o "$scratch/rizzforge-net" ./cmd/rizzforge-net
export CONTRIBUTOR_TEST_BINARY="$scratch/rizzforge-net"
export POSTGRES_PASSWORD="$(openssl rand -hex 24)"
export POSTGRES_USER=rizzforge_migrate
export POSTGRES_DB=rizzforge
runtime_password="$(openssl rand -hex 24)"
image=postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7
timeout 60s docker run -d --name "$id" -e POSTGRES_PASSWORD -e POSTGRES_USER -e POSTGRES_DB -p 127.0.0.1::5432 "$image" >/dev/null
for ((i=0;i<80;++i)); do
  if timeout 3s docker exec "$id" pg_isready -h 127.0.0.1 -q; then break; fi
  sleep .25
done
printf "CREATE ROLE rizzforge LOGIN PASSWORD '%s';\n" "$runtime_password" | timeout 10s docker exec -i "$id" psql -Xq -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"
port=$(docker port "$id" 5432/tcp | cut -d: -f2)
export T02_TEST_MIGRATION_URL="postgres://$POSTGRES_USER:$POSTGRES_PASSWORD@127.0.0.1:$port/$POSTGRES_DB"
export T02_TEST_DATABASE_URL="postgres://rizzforge:$runtime_password@127.0.0.1:$port/$POSTGRES_DB"
# Each pass uses a fresh DB schema; each test process pins its expected path.
RIZZFORGE_F1_PATH=direct go test -v ./test/transport -run '^TestContributorProduct$' -count=1 -timeout=95s
TS_DEBUG_NEVER_DIRECT_UDP=true RIZZFORGE_F1_PATH=relay go test -v ./test/transport -run '^TestContributorProduct$' -count=1 -timeout=95s
