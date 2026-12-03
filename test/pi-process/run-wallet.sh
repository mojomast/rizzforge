#!/bin/bash
# Disposable pinned PostgreSQL; no product connection string, data volume, or TCP port.
set -euo pipefail
repo=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
work=$(mktemp -d "${TMPDIR:-/tmp/opencode}/rf-pi-wallet.XXXXXXXX")
pg=''
cleanup() {
  if [[ -n $pg ]]; then docker rm -fv "$pg" >/dev/null 2>&1 || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
"$repo/infra/planner/stage-synthetic.sh" "$work/bundle"
# The parent directory remains private (0700). The non-root container may write
# only the socket inside this child directory; its database uses separate tmpfs.
mkdir -m 1777 "$work/socket"
pg=$(docker run --pull=never --network none --cap-drop ALL -d --user 999:999 \
  --tmpfs /fixture-data:rw,noexec,nosuid,nodev,uid=999,gid=999,mode=0700 \
  --mount "type=bind,src=$work/socket,dst=/fixture" --entrypoint /bin/sh \
  postgres@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7 \
  -ec 'initdb -D /fixture-data --username=pi_test_admin --auth-local=trust --auth-host=reject --no-locale --encoding=UTF8; exec postgres -D /fixture-data -c listen_addresses= -c unix_socket_directories=/fixture')
ready=false
for ((i=0; i<80; i++)); do
  if env -i PATH="$PATH" pg_isready -q -h "$work/socket" -p 5432 -d postgres -U pi_test_admin; then ready=true; break; fi
  sleep .2
done
if [[ $ready != true ]]; then echo 'isolated PostgreSQL fixture did not start' >&2; exit 1; fi
env -i PATH="$PATH" TEST_PI_WORK="$work" node --test "$repo/test/pi-process/wallet.test.mjs"
env -i PATH="$PATH" PI_TEST_SOCKET="$work/socket" node --test "$repo/test/planner/pi-db.test.mjs"
