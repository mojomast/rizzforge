#!/usr/bin/env bash
# Disposable socket-only PostgreSQL; never reads the product connection string.
set -euo pipefail
cd "$(dirname "$0")/../.."
pgbin=$(pg_config --bindir)
temp=$(mktemp -d "${TMPDIR:-$HOME/.cache/rizzforge-go/tmp}/rf-go-settings.XXXXXX")
pg=()
cleanup() {
  "${pg[@]}" "$pgbin/pg_ctl" -D "$temp/db" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$temp"
}
trap cleanup EXIT
chmod 755 "$temp"
mkdir "$temp/pg" "$temp/identity"
chmod 700 "$temp/identity"
if [[ $(id -u) == 0 ]]; then
  chown nobody "$temp" "$temp/pg"
  pg=(runuser -u nobody --)
fi
"${pg[@]}" "$pgbin/initdb" -D "$temp/db" --username=pi_test_admin --auth=trust --no-locale --encoding=UTF8 >/dev/null
"${pg[@]}" "$pgbin/pg_ctl" -D "$temp/db" -l "$temp/pg.log" -o "-c listen_addresses='' -p 5432 -k '$temp/pg'" -w start >/dev/null
env -i PATH="$PATH" RIZZFORGE_DATA="$temp/identity" PI_GO_SETTINGS_TEST_SOCKET="$temp/pg" node --test test/opencode-go-settings/settings.test.mjs
