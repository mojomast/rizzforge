#!/bin/sh
# Offline build/sign/verify for the Linux amd64 companion candidate.
set -eu
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() {
    fail 'usage: candidate.sh build COMMIT NEW_DIR | sign COMMIT DIR PRIVATE_KEY | verify COMMIT DIR PINNED_PUBLIC_KEY'
}
[ "$#" -ge 1 ] || usage
action=$1
case "$action:$#" in build:3|sign:4|verify:4) ;; *) usage ;; esac
commit=$2
dir=$3
case "$commit" in ''|*[!0-9a-f]*) fail 'expected a full lowercase commit SHA' ;; esac
[ "${#commit}" -eq 40 ] || fail 'expected a full lowercase commit SHA'
# Prefix relative paths so filenames cannot be parsed as command options.
case "$dir" in /*) ;; *) dir="./$dir" ;; esac
artifact=rizzforge-net-linux-amd64
manifest=manifest.txt
namespace=rizzforge-companion-v1
principal=rizzforge-companion
scratch=$(mktemp -d)
scratch=$(CDPATH='' cd -- "$scratch" && pwd)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM

describe() {
    # Hash stdin so filename spelling never affects canonical manifest bytes.
    digest=$(sha256sum < "$1/$artifact") || return 1
    printf 'format %s\ncommit %s\nartifact %s\nsha256 %s\n' \
        "$namespace" "$commit" "$artifact" "${digest%% *}"
}

if [ "$action" = build ]; then
    export GIT_NO_LAZY_FETCH=1
    root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
    [ "$(git --no-replace-objects -C "$root" rev-parse --verify "$commit^{commit}")" = "$commit" ] || fail 'commit not available'
    [ ! -e "$dir" ] && [ ! -L "$dir" ] || fail 'output directory already exists'
    git --no-replace-objects -C "$root" archive --format=tar -o "$scratch/source.tar" "$commit"
    mkdir "$scratch/source"
    tar -xf "$scratch/source.tar" -C "$scratch/source"
    (
        cd "$scratch/source"
        export GOENV=off GOTOOLCHAIN=local GOWORK=off GOFLAGS= GOEXPERIMENT=
        export GOPROXY=off GOSUMDB=off CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOAMD64=v1
        [ "$(go env GOVERSION)" = "$(awk '$1 == "go" {print "go" $2}' go.mod)" ] || fail 'install the exact toolchain declared in go.mod'
        go build -mod=readonly -trimpath -buildvcs=false -o "$scratch/$artifact" ./cmd/rizzforge-net
    )
    describe "$scratch" > "$scratch/$manifest"
    mkdir -- "$dir"
    install -m 0755 -- "$scratch/$artifact" "$dir/$artifact"
    install -m 0644 -- "$scratch/$manifest" "$dir/$manifest"
    exit 0
fi

key=$4
case "$key" in /*) ;; *) key="./$key" ;; esac
describe "$dir" > "$scratch/$manifest"
cmp -s -- "$scratch/$manifest" "$dir/$manifest" || fail 'manifest does not match expected commit and artifact SHA-256'

case "$action" in
    sign)
        [ ! -e "$dir/$manifest.sig" ] && [ ! -L "$dir/$manifest.sig" ] || fail 'signature already exists'
        SSH_AUTH_SOCK= SSH_AGENT_PID= ssh-keygen -Y sign -f "$key" -n "$namespace" \
            < "$scratch/$manifest" > "$scratch/$manifest.sig"
        (set -C; cat "$scratch/$manifest.sig" > "$dir/$manifest.sig")
        ;;
    verify)
        # Accept one explicit Ed25519 .pub pin, never a policy from the bundle.
        awk -v principal="$principal" -v namespace="$namespace" '
            NR != 1 || $1 != "ssh-ed25519" || $2 !~ /^[A-Za-z0-9+\/]+=*$/ { exit 1 }
            { print principal, "namespaces=\"" namespace "\"", $1, $2 }
            END { if (NR != 1) exit 1 }
        ' "$key" > "$scratch/allowed_signers" || fail 'expected one pinned Ed25519 public key'
        ssh-keygen -Y verify -f "$scratch/allowed_signers" -I "$principal" -n "$namespace" \
            -s "$dir/$manifest.sig" < "$scratch/$manifest"
        ;;
esac
