#!/usr/bin/env bash
# Reuse the tracked interop assertions without executing checkout clients.
set +x
set -euo pipefail
umask 077
export LC_ALL=C GIT_NO_REPLACE_OBJECTS=1 GIT_NO_LAZY_FETCH=1
export SSH_AUTH_SOCK= SSH_AGENT_PID=
unset TAR_OPTIONS GZIP NODE_OPTIONS NODE_DEBUG NODE_DEBUG_NATIVE

fail() { printf '%s\n' "$*" >&2; exit 1; }
reject() {
  local label=$1; shift
  if "$@" >/dev/null 2>&1; then fail "unexpected success: $label"; fi
  printf 'rejected: %s\n' "$label"
}
case "$#:${2-}" in 1:|2:--offline) ;; *) fail 'usage: run.sh COMMIT [--offline]' ;; esac
commit=$1
[[ $commit =~ ^[0-9a-f]{40}$ ]] || fail 'expected a full lowercase source commit SHA'
cd "$(dirname -- "$0")/../.."
candidate=$PWD/infra/client-package/candidate.sh
root=$(mktemp -d)
root=$(CDPATH='' cd -- "$root" && pwd)
id= image=
cleanup() {
  if [[ -n $id ]]; then
    docker rm -fv "$id" >/dev/null 2>&1 || :
    docker volume rm "$id" >/dev/null 2>&1 || :
    docker image rm "$image" >/dev/null 2>&1 || :
  fi
  rm -rf -- "$root"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM

a="$root/a" b="$root/b" artifact=rizzforge-client.tar.gz manifest=manifest.txt
"$candidate" build "$commit" "$a"
"$candidate" build "$commit" "$b"
cmp -- "$a/$artifact" "$b/$artifact"
cmp -- "$a/$manifest" "$b/$manifest"
bytes=$(wc -c < "$a/$artifact")
(( bytes > 0 && bytes <= 32768 )) || fail 'client archive exceeded the 32 KiB budget'

# Only this test generates/uses private signing material. No hardware token,
# SSH agent, trust store, release key, network service, or publication step.
ssh-keygen -q -t ed25519 -N '' -C disposable-test -f "$root/signer"
ssh-keygen -q -t ed25519 -N '' -C unrelated-test -f "$root/other"
sign() {
  ssh-keygen -Y sign -f "$root/signer" -n "$2" < "$1/$manifest" > "$1/$manifest.sig" 2>/dev/null
}
sign "$a" rizzforge-client-v1
"$candidate" verify "$commit" "$a" "$root/signer.pub" >/dev/null
printf 'Reproducible archive: %s bytes; %s\n' "$bytes" "$(grep '^sha256 ' "$a/$manifest")"
reject 'unsigned candidate' "$candidate" verify "$commit" "$b" "$root/signer.pub"
reject 'wrong pinned signer' "$candidate" verify "$commit" "$a" "$root/other.pub"
wrong=0000000000000000000000000000000000000000
reject 'wrong expected commit' "$candidate" verify "$wrong" "$a" "$root/signer.pub"
cp -- "$a/$manifest.sig" "$b/$manifest.sig"
sed "s/^commit .*/commit $wrong/" "$a/$manifest" > "$b/$manifest"
reject 'rewritten source SHA with matching expected commit' "$candidate" verify "$wrong" "$b" "$root/signer.pub"
cp -- "$a/$manifest" "$b/$manifest"
printf 'tampered' >> "$b/$artifact"
reject 'changed archive' "$candidate" verify "$commit" "$b" "$root/signer.pub"
digest=$(sha256sum < "$b/$artifact")
sed "s/^sha256 .*/sha256 ${digest%% *}/" "$a/$manifest" > "$b/$manifest"
reject 'changed archive with rewritten digest' "$candidate" verify "$commit" "$b" "$root/signer.pub"
cp -- "$a/$artifact" "$a/$manifest" "$b/"
sign "$b" rizzforge-companion-v1
reject 'companion signature namespace' "$candidate" verify "$commit" "$b" "$root/signer.pub"

# Require exactly these archive members before extracting the verified bytes.
cat > "$root/expected" <<'EOF'
agent-skill/rizzforge/SKILL.md
agent-skill/rizzforge/references/collaboration.md
packages/client/events.mjs
packages/client/io.mjs
packages/client/rizzforge.mjs
packages/contracts/operations.mjs
packages/enroll/agent.mjs
EOF
tar -tzf "$a/$artifact" > "$root/members"
cmp -- "$root/expected" "$root/members"
installed="$root/installed"
mkdir -- "$installed"
tar --no-same-owner -xzf "$a/$artifact" -C "$installed"
while IFS= read -r path; do
  [[ -f $installed/$path && ! -L $installed/$path ]] || fail "not a regular archive member: $path"
  git cat-file blob "$commit:$path" | cmp -- - "$installed/$path"
done < "$root/expected"
[[ -x $installed/packages/client/rizzforge.mjs && -x $installed/packages/enroll/agent.mjs ]] || fail 'entry points are not executable'
printf 'Verified exact seven-file allowlist and commit blob bytes.\n'
[[ ${2-} != --offline ]] || exit 0

if ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)'; then
  fail 'Node.js 22.19+ is required on the host.'
fi
id="rizzforge-interop-$(node -e 'console.log(require("node:crypto").randomUUID())')"
image="rizzforge:$id"
git archive --format=tar "$commit" | docker build -q --target production \
  --label "org.opencontainers.image.revision=$commit" -t "$image" - > "$root/image-id"
image_id=$(<"$root/image-id")
[[ $image_id =~ ^sha256:[a-f0-9]{64}$ ]] || fail 'missing production image ID'
printf 'Production image: %s (%s)\n' "$image_id" "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image_id")"
printf 'Client Node.js %s; image Node.js %s\n' "$(node -v)" "$(docker run --rm --network none --entrypoint node "$image_id" -v)"

port=$(node -e "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")
export RIZZFORGE_ORIGIN="http://127.0.0.1:$port" RIZZFORGE_INTEROP_DIR="$root" RIZZFORGE_INTEROP_CONTAINER="$id"
docker run -d --name "$id" --mount "type=volume,src=$id,dst=/data" --stop-timeout 60 \
  --cap-drop ALL --security-opt no-new-privileges -e RIZZFORGE_ORIGIN \
  -p "127.0.0.1:$port:7410" "$image_id" >/dev/null
for ((i=0;i<120;i++)); do
  curl -q --noproxy '*' --max-time 1 -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null 2>&1 && break
  sleep .25
done
curl -q --noproxy '*' --max-time 1 -fsS "$RIZZFORGE_ORIGIN/readyz" >/dev/null
if ! docker exec "$id" cat /data/setup-token > "$root/setup-token" 2>/dev/null; then
  fail 'could not read the disposable setup credential'
fi

# The original test uses cwd-relative commands and C0 data. Add only its
# contract fixtures to cwd; keep the test program and its helper separate.
mkdir -- "$root/fixtures"
git archive "$commit" test/interop/interop.test.mjs test/e2e/device-helper.mjs |
  tar -xf - -C "$root/fixtures"
git archive "$commit" contracts/{openapi.json,compiler-input.schema.json,compiler-output.schema.json,event.schema.json} |
  tar -xf - -C "$installed"
cd "$installed"
printf 'Running exact-commit interop assertions with the unpacked client and enrollment helper as cwd.\n'
node --test "$root/fixtures/test/interop/interop.test.mjs"
