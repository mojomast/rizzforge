#!/usr/bin/env bash
set -euo pipefail
# The current launcher pins the local socket; historical launchers do not
# pass global options. Preserve the endpoint while matching the subcommand.
host=()
if [[ ${1:-} == --host && ${2:-} == unix:///var/run/docker.sock ]]; then
  host=("$1" "$2")
  shift 2
fi
# The historical launchers otherwise run unmodified. Isolate broker egress.
if [[ ${1:-} == network && ${2:-} == create ]]; then
  exec "$REAL_DOCKER" "${host[@]}" network create --internal "${@:3}"
fi
if [[ ${1:-} == stop && -n ${STOP_TRACE:-} ]]; then
  printf '%s\n' "${@:2}" >>"$STOP_TRACE"
fi
exec "$REAL_DOCKER" "${host[@]}" "$@"
