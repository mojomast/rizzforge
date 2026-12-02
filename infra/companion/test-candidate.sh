#!/bin/sh
# Exercise build/sign/verify with disposable keys only; no release signature.
set -eu
umask 077
export SSH_AUTH_SOCK= SSH_AGENT_PID=
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
candidate="$here/candidate.sh"
commit=${1:-$(git --no-replace-objects -C "$here" rev-parse HEAD)}
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 1' HUP INT TERM
a="$scratch/a"
b="$scratch/b"
artifact=rizzforge-net-linux-amd64
manifest=manifest.txt
reject() {
    label=$1; shift
    if "$@" > /dev/null 2>&1; then
        printf 'unexpected success: %s\n' "$label" >&2
        exit 1
    fi
    printf 'rejected: %s\n' "$label"
}

"$candidate" build "$commit" "$a"
"$candidate" build "$commit" "$b"
cmp "$a/$artifact" "$b/$artifact"
cmp "$a/$manifest" "$b/$manifest"
ssh-keygen -q -t ed25519 -N '' -C disposable-test -f "$scratch/signer"
ssh-keygen -q -t ed25519 -N '' -C different-disposable-test -f "$scratch/other"
"$candidate" sign "$commit" "$a" "$scratch/signer" 2>/dev/null
"$candidate" verify "$commit" "$a" "$scratch/signer.pub" >/dev/null
printf 'offline disposable signing passed; %s\n' "$(grep '^sha256 ' "$a/$manifest")"
reject 'unsigned bundle' "$candidate" verify "$commit" "$b" "$scratch/signer.pub"
reject 'wrong independently pinned signer' "$candidate" verify "$commit" "$a" "$scratch/other.pub"
wrong=0000000000000000000000000000000000000000
reject 'wrong expected commit' "$candidate" verify "$wrong" "$a" "$scratch/signer.pub"
cp "$a/$manifest.sig" "$b/$manifest.sig"
sed "s/^commit .*/commit $wrong/" "$a/$manifest" > "$b/$manifest"
reject 'rewritten commit even when expected' "$candidate" verify "$wrong" "$b" "$scratch/signer.pub"
cp "$a/$manifest" "$b/$manifest"
printf 'tampered' >> "$b/$artifact"
reject 'artifact change' "$candidate" verify "$commit" "$b" "$scratch/signer.pub"
digest=$(sha256sum < "$b/$artifact")
sed "s/^sha256 .*/sha256 ${digest%% *}/" "$a/$manifest" > "$b/$manifest"
reject 'artifact change with rewritten manifest digest' "$candidate" verify "$commit" "$b" "$scratch/signer.pub"
cp "$a/$artifact" "$b/$artifact"
cp "$a/$manifest" "$b/$manifest"
ssh-keygen -Y sign -f "$scratch/signer" -n unrelated-namespace < "$b/$manifest" > "$b/$manifest.sig" 2>/dev/null
reject 'signature for another namespace' "$candidate" verify "$commit" "$b" "$scratch/signer.pub"
