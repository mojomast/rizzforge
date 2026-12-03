#!/usr/bin/env bash
# Build/verify only. Release signing and distribution are not enabled here.
set +x
set -euo pipefail
umask 077
export LC_ALL=C
unset TAR_OPTIONS GZIP

fail() { printf '%s\n' "$*" >&2; exit 1; }
case "${1-}:$#" in
  build:3|verify:4) ;;
  *) fail 'usage: candidate.sh build COMMIT NEW_DIR | verify COMMIT DIR PINNED_ED25519_PUBLIC_KEY' ;;
esac
action=$1 commit=$2 dir=$3
[[ $commit =~ ^[0-9a-f]{40}$ ]] || fail 'expected a full lowercase source commit SHA'
artifact=rizzforge-client.tar.gz
manifest=manifest.txt
namespace=rizzforge-client-v1
scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM

describe() {
  local digest
  digest=$(sha256sum < "$1/$artifact") || return 1
  printf 'format %s\ncommit %s\nartifact %s\nsha256 %s\nnode >=22.19.0\n' \
    "$namespace" "$commit" "$artifact" "${digest%% *}"
}

if [[ $action == build ]]; then
  export GIT_NO_LAZY_FETCH=1 GIT_NO_REPLACE_OBJECTS=1
  root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
  [[ $(git -C "$root" cat-file -t "$commit") == commit ]] || fail 'exact commit unavailable'
  # Sorted, literal paths: no worktree files, dependency installs, archive
  # attributes, wildcard matches, links, submodules, or directory recursion.
  files=(
    agent-skill/rizzforge/SKILL.md
    agent-skill/rizzforge/references/collaboration.md
    packages/client/events.mjs
    packages/client/io.mjs
    packages/client/rizzforge.mjs
    packages/contracts/operations.mjs
    packages/enroll/agent.mjs
  )
  stage="$scratch/stage"
  for path in "${files[@]}"; do
    entry=$(git -C "$root" ls-tree "$commit" -- "$path")
    [[ $entry =~ ^100(644|755)\ blob\ ([a-f0-9]{40})$'\t'"$path"$ ]] || fail "missing or non-regular source: $path"
    blob=${BASH_REMATCH[2]}
    mkdir -p -- "$stage/${path%/*}"
    git -C "$root" cat-file blob "$blob" > "$stage/$path"
    case "$path" in
      packages/client/rizzforge.mjs|packages/enroll/agent.mjs) chmod 0755 -- "$stage/$path" ;;
      *) chmod 0644 -- "$stage/$path" ;;
    esac
  done
  tar --format=ustar --mtime=@0 --owner=0 --group=0 --numeric-owner --no-recursion \
    -C "$stage" -cf - -- "${files[@]}" | gzip -n -9 > "$scratch/$artifact"
  describe "$scratch" > "$scratch/$manifest"
  mkdir -- "$dir" # Require a new private output directory; do not overwrite.
  install -m 0644 -- "$scratch/$artifact" "$scratch/$manifest" "$dir/"
  exit 0
fi

describe "$dir" > "$scratch/$manifest"
cmp -s -- "$scratch/$manifest" "$dir/$manifest" || fail 'manifest does not match the expected source commit and archive SHA-256'
# The caller must supply an independently obtained key, never trust a key
# offered with the download. Only the Ed25519 type and key bytes enter policy.
awk -v namespace="$namespace" '
  NR != 1 || $1 != "ssh-ed25519" || $2 !~ /^[A-Za-z0-9+\/]+=*$/ { exit 1 }
  { printf "rizzforge-client namespaces=\"%s\" %s %s\n", namespace, $1, $2 }
  END { if (NR != 1) exit 1 }
' < "$4" > "$scratch/allowed_signers" || fail 'expected one pinned Ed25519 public key'
signature="$dir/$manifest.sig"
[[ -f $signature ]] || fail 'detached manifest signature missing'
SSH_AUTH_SOCK= SSH_AGENT_PID= ssh-keygen -Y verify -f "$scratch/allowed_signers" \
  -I rizzforge-client -n "$namespace" -s "$signature" < "$scratch/$manifest"
