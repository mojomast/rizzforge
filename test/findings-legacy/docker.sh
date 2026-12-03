#!/usr/bin/env bash
set -euo pipefail
# The historical launchers otherwise run unmodified. Isolate broker egress.
if [[ ${1:-} == network && ${2:-} == create ]]; then
  exec "$REAL_DOCKER" network create --internal "${@:3}"
fi
if [[ ${1:-} == stop && -n ${STOP_TRACE:-} ]]; then
  printf '%s\n' "${@:2}" >>"$STOP_TRACE"
fi
exec "$REAL_DOCKER" "$@"
