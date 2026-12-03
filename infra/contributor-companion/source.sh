#!/bin/sh
# Build from an independently pinned commit or compare with a fresh offline build.
set -eu
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$#" -eq 3 ] || fail 'usage: source.sh build|verify FULL_COMMIT ARTIFACT_DIR'
action=$1 commit=$2 dest=$3
case "$action" in build|verify) ;; *) fail 'expected build or verify' ;; esac
case "$commit" in ''|*[!0-9a-f]*) fail 'expected full lowercase commit SHA' ;; esac
[ "${#commit}" -eq 40 ] || fail 'expected full lowercase commit SHA'
case "$dest" in /*) ;; *) dest="./$dest" ;; esac
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
scratch=$(mktemp -d)
scratch=$(CDPATH='' cd -- "$scratch" && pwd)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
export GIT_NO_LAZY_FETCH=1
[ "$(git --no-replace-objects -C "$root" rev-parse --verify "$commit^{commit}")" = "$commit" ] || fail 'pinned commit not available'
git --no-replace-objects -C "$root" archive --format=tar -o "$scratch/source.tar" "$commit"
mkdir "$scratch/src"
tar -xf "$scratch/source.tar" -C "$scratch/src"
artifact=rizzforge-join-linux-amd64
(
    cd "$scratch/src"
    unset GOPACKAGESDRIVER
    export GOENV=off GOTOOLCHAIN=local GOWORK=off GOFLAGS= GOEXPERIMENT=
    export GOPROXY=off GOSUMDB=off CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOAMD64=v1
    [ "$(go env GOVERSION)" = "$(awk '$1 == "go" {print "go" $2}' go.mod)" ] || fail 'put the exact toolchain from go.mod on PATH'
    go mod verify
    go build -mod=readonly -trimpath -buildvcs=false -o "$scratch/$artifact" ./cmd/rizzforge-join
)
digest=$(sha256sum < "$scratch/$artifact")
printf 'format rizzforge-join-source-v1\ncommit %s\nartifact %s\nsha256 %s\n' "$commit" "$artifact" "${digest%% *}" > "$scratch/manifest.txt"
if [ "$action" = build ]; then
    mkdir -- "$dest" || fail 'use a new output directory'
    install -m 0700 -- "$scratch/$artifact" "$dest/$artifact"
    install -m 0600 -- "$scratch/manifest.txt" "$dest/manifest.txt"
else
    for file in "$artifact" manifest.txt; do
        [ -f "$dest/$file" ] && [ ! -L "$dest/$file" ] || fail 'missing regular artifact or manifest'
        cmp -s -- "$scratch/$file" "$dest/$file" || fail 'independent rebuild does not match the supplied artifact and manifest'
    done
    printf 'Verified offline rebuild for commit %s (Linux amd64).\n' "$commit"
fi
