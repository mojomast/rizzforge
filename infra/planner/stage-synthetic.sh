#!/bin/bash
# Build a standalone bundle using only locked planner deps and the selected trusted Node runtime.
set -euo pipefail
umask 022
repo=$(cd -- "$(dirname -- "$0")/../.." && pwd -P)
if [[ $# != 1 || $1 != /* || $(uname -m) != x86_64 || $(uname -s) != Linux ]]; then
  echo 'usage (Linux x86_64): stage-synthetic.sh /absolute/new/bundle' >&2
  exit 2
fi
bundle=$1
node=$(realpath -- "$(command -v node)")
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major !== 22 || minor < 19) process.exit(1)'
# Stage into a new directory; never mount the worktree or reuse a potentially dirty root.
mkdir -- "$bundle"
trap 'rm -rf -- "$bundle"' EXIT
root=$bundle/root
mkdir -p -- "$root/app/restricted-process" "$root/bin" "$root/dev"
touch -- "$root/dev/null" "$root/dev/urandom"
install -m 0555 -- "$node" "$root/bin/node"
# Resolve and copy just the dynamic loader and shared libraries of the trusted Node binary.
ldd "$node" > "$bundle/ldd.txt"
if grep -q 'not found' "$bundle/ldd.txt"; then exit 1; fi
while IFS= read -r lib; do
  case $lib in /lib/*|/lib64/*|/usr/lib/*|/usr/lib64/*) ;; *) exit 1 ;; esac
  install -D -m 0555 -- "$lib" "$root$lib"
done < <(awk '/=> \// { print $3; next } $1 ~ /^\// { print $1 }' "$bundle/ldd.txt")
rm -- "$bundle/ldd.txt"
install -m 0444 -- "$repo/apps/planner/"{package.json,package-lock.json,adapters.mjs,domain.mjs} "$root/app/"
install -m 0444 -- "$repo/apps/planner/restricted-process/"{worker,protocol}.mjs "$root/app/restricted-process/"
# No author .npmrc, tokens, hooks, or ambient npm config. Download dependencies at build time only.
mkdir -m 0700 -- "$bundle/npm-home"
/usr/bin/env -i PATH="$PATH" HOME="$bundle/npm-home" npm ci --prefix "$root/app" --userconfig="$bundle/npm-home/user.npmrc" --globalconfig=/dev/null \
  --ignore-scripts --omit=dev --no-audit --no-fund
rm -rf -- "$bundle/npm-home" "$root/app/node_modules/.bin"
cc -D_GNU_SOURCE -std=c11 -Wall -Wextra -Werror -O2 "$repo/infra/planner/no-network.c" -o "$bundle/build-filter"
"$bundle/build-filter" > "$bundle/seccomp.bpf"
rm -- "$bundle/build-filter"
chmod 0444 -- "$bundle/seccomp.bpf"
trap - EXIT
