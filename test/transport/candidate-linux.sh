#!/bin/sh
# From repo root: test/transport/candidate-linux.sh /absolute/path/to/rizzforge-net-linux-amd64
set -eu
if [ "${1-}" != inside ]; then
    [ "$#" -eq 1 ] && [ -x "$1" ] || { echo 'pass a built Linux candidate' >&2; exit 1; }
    bin=$(realpath -- "$1")
    scratch=$(mktemp -d)
    trap 'rm -rf -- "$scratch"' EXIT
    unshare -Urn sh "$0" inside "$bin" "$scratch/transport.test"
    exit
fi

ip link set lo up
ip link add rf-client type veth peer name rf-peer
ip addr add 192.0.2.2/32 dev rf-client
ip link set rf-client up
ip link set rf-peer up
unset http_proxy https_proxy all_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY
unset TS_DEBUG_ALWAYS_USE_DERP
GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off go test -c -mod=readonly -o "$3" ./test/transport
for profile in direct relay; do
    never=false
    [ "$profile" != relay ] || never=true
    TS_DEBUG_NEVER_DIRECT_UDP="$never" RIZZFORGE_CANDIDATE_PATH="$profile" RIZZFORGE_CANDIDATE_BINARY="$2" \
        "$3" -test.v -test.timeout=90s -test.run '^TestCandidateRecovery$'
done
