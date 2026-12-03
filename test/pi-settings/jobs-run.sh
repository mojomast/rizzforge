#!/usr/bin/env bash
# Disposable, socket-only PostgreSQL; never reads the product connection string.
set -euo pipefail
cd "$(dirname "$0")/../.."
pgbin=$(pg_config --bindir)
tmp=$(mktemp -d "${TMPDIR:-/tmp/opencode}/rf-pi-jobs.XXXXXX")
pg=()
cleanup() {
  "${pg[@]}" "$pgbin/pg_ctl" -D "$tmp/db" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
chmod 755 "$tmp"
mkdir "$tmp/pg" "$tmp/identity"
chmod 700 "$tmp/identity"
if [[ $(id -u) == 0 ]]; then
  chown nobody "$tmp" "$tmp/pg"
  pg=(runuser -u nobody --)
fi
"${pg[@]}" "$pgbin/initdb" -D "$tmp/db" --username=pi_test_admin --auth=trust --no-locale --encoding=UTF8 >/dev/null
"${pg[@]}" "$pgbin/pg_ctl" -D "$tmp/db" -l "$tmp/pg.log" -o "-c listen_addresses='' -p 5432 -k '$tmp/pg'" -w start >/dev/null
env -i PATH="$PATH" RIZZFORGE_DATA="$tmp/identity" PI_JOBS_TEST_SOCKET="$tmp/pg" node --test test/pi-settings/jobs-db.test.mjs
