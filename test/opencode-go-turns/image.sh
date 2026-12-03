#!/usr/bin/env bash
# Use the built production modules plus the tests; no published ports or IP egress.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${RIZZFORGE_TEST_IMAGE:?supply the local production image ID}"
docker run --rm --pull never --network none --user 999:999 --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:uid=999,gid=999,mode=0700 --tmpfs /run/rizzforge-go:uid=999,gid=999,mode=0700 \
  --mount "type=bind,src=$PWD/test,dst=/app/test,readonly" \
  --entrypoint bash "$RIZZFORGE_TEST_IMAGE" -ceu '
    export TMPDIR=/tmp
    bash test/opencode-go-settings/db-run.sh
    pg=$(pg_config --bindir)
    "$pg/initdb" -D /tmp/db -U synthetic --auth=trust --no-locale -E UTF8 >/dev/null
    "$pg/pg_ctl" -D /tmp/db -l /tmp/server.log -o "-k /tmp -c listen_addresses=" -w start >/dev/null
    RF_GO_TURNS_TEST_DATABASE_URL="postgresql://synthetic@/postgres?host=/tmp" node --test test/opencode-go-turns/turns.test.mjs
  '
