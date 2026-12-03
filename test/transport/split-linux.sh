#!/bin/sh
# Requires unshare user/network namespaces, nsenter and iproute2. Invoke from repo root.
set -eu
if [ "${1-}" != inside ]; then
    scratch=$(mktemp -d /tmp/opencode/rizzforge-f1-split.XXXXXX)
    trap 'rm -rf "$scratch"' EXIT
    go build -trimpath -o "$scratch/rizzforge-net" ./cmd/rizzforge-net
    go test -c -o "$scratch/transport.test" ./test/transport
    unshare -Urn sh "$0" inside "$scratch"
    exit
fi

scratch=$2
ip link set lo up
unshare -n sh -c 'touch "$1/ready"; exec sleep 120' sh "$scratch" &
gateway=$!
trap 'kill "$gateway" 2>/dev/null || true' EXIT
i=0
until [ -f "$scratch/ready" ]; do
    i=$((i + 1))
    if [ "$i" -ge 50 ]; then exit 1; fi
    sleep .1
done
ip link add f1-client type veth peer name f1-gw
ip link set f1-gw netns "$gateway"
ip addr add 192.0.2.2/30 dev f1-client
ip link set f1-client up
nsenter -t "$gateway" -n ip link set lo up
nsenter -t "$gateway" -n ip addr add 192.0.2.1/30 dev f1-gw
nsenter -t "$gateway" -n ip link set f1-gw up
RIZZFORGE_F1_BINARY="$scratch/rizzforge-net" RIZZFORGE_F1_RELAY_IP=192.0.2.2 \
    RIZZFORGE_F1_GATEWAY_NETNS_PID="$gateway" "$scratch/transport.test" -test.v -test.run '^TestBinary$'
