#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")/../.."
[[ ${RIZZFORGE_CONTRIBUTOR_DOCKER:-} == 1 && $EUID == 0 ]] || { echo 'See docs/contributor-docker-host.md for explicit opt-in.' >&2; exit 2; }
: "${TMPDIR:?set private TMPDIR}" "${CONTRIBUTOR_PLAYWRIGHT:?set the local Playwright module}" "${CONTRIBUTOR_CHROMIUM:?set the local Chromium executable}"
work=$(mktemp -d "$TMPDIR/rfd-build.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export CONTRIBUTOR_TEST_BINARY="$work/rizzforge-net"
export GOTOOLCHAIN=go1.27.4 GOPROXY=off
go build -trimpath -o "$CONTRIBUTOR_TEST_BINARY" ./cmd/rizzforge-net
sha256sum "$CONTRIBUTOR_TEST_BINARY" | cut -d' ' -f1
direct(){ env -u TS_DEBUG_NEVER_DIRECT_UDP RIZZFORGE_F1_PATH=direct go test -v ./test/transport -run '^TestContributorDocker$' -count=1 -timeout=150s; }
relay(){ TS_DEBUG_NEVER_DIRECT_UDP=true RIZZFORGE_F1_PATH=relay go test -v ./test/transport -run '^TestContributorDocker$' -count=1 -timeout="$1"; }
case ${RIZZFORGE_CONTRIBUTOR_DOCKER_PATH:-both} in
  direct) direct ;;
  relay) relay 150s ;;
  hosted) relay 200s ;;
  both) direct; relay 150s ;;
  *) echo 'Select direct, relay, hosted or both.' >&2; exit 2 ;;
esac
