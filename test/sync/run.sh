#!/usr/bin/env bash
# Provision a disposable PostgreSQL container with a loopback-only port.
set -euo pipefail
cd "$(dirname "$0")/../.."
image=postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7
export POSTGRES_PASSWORD
POSTGRES_PASSWORD=$(node -p "require('node:crypto').randomBytes(24).toString('hex')")
cid=$(docker run -d --rm -p 127.0.0.1::5432 -e POSTGRES_PASSWORD "$image")
trap 'docker rm -f "$cid" >/dev/null' EXIT
for ((i=0;i<80;i++)); do
  docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break
  sleep .2
done
docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null
docker exec -i "$cid" psql -U postgres -v ON_ERROR_STOP=1 >/dev/null <<SQL
CREATE ROLE app LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '$POSTGRES_PASSWORD';
CREATE DATABASE forge OWNER app;
CREATE ROLE pi_test_runtime LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '$POSTGRES_PASSWORD';
CREATE DATABASE pi_fixture;
SQL
export SYNC_TEST_DATABASE_URL="postgresql://app:$POSTGRES_PASSWORD@$(docker port "$cid" 5432/tcp)/forge"
export IDENTITY_TEST_DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@$(docker port "$cid" 5432/tcp)/postgres"
unset POSTGRES_PASSWORD
PI_TEST_CONTAINER_ADMIN="${IDENTITY_TEST_DATABASE_URL%/postgres}/pi_fixture" node --test test/planner/pi-db.test.mjs
IDENTITY_TEST_SPLIT_ROLE=1 node --test test/identity/*.test.mjs
node --test test/sync/*.test.mjs
node test/worker/intent.mjs
node test/worker/authority.mjs
RF_DECISIONS_TEST_DB="$SYNC_TEST_DATABASE_URL" node --test test/decisions/*.test.mjs
RF_WORKFLOW_TEST_DB="$SYNC_TEST_DATABASE_URL" node --test test/workflow/*.test.mjs
