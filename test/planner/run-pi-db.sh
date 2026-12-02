#!/usr/bin/env bash
# Private disposable PostgreSQL; no use of product DATABASE_URL or ambient provider env.
set -euo pipefail
cd "$(dirname "$0")/../.."
pgbin=$(pg_config --bindir)
mkdir -p .tmp
tmp=$(mktemp -d "$PWD/.tmp/pi-db.XXXXXX")
pg=()
cleanup() {
  "${pg[@]}" "$pgbin/pg_ctl" -D "$tmp/data" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
if [[ $(id -u) == 0 ]]; then
  chown nobody "$tmp"
  pg=(/usr/sbin/runuser -u nobody --)
fi
"${pg[@]}" "$pgbin/initdb" -D "$tmp/data" --username=pi_test_admin --auth=trust --no-locale --encoding=UTF8 >/dev/null
"${pg[@]}" "$pgbin/pg_ctl" -D "$tmp/data" -l "$tmp/pg.log" -o "-c listen_addresses='' -p 5432 -k '$tmp'" -w start >/dev/null
env -i PATH="$PATH" PI_TEST_SOCKET="$tmp" node --test test/planner/pi-db.test.mjs
