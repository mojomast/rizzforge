#!/usr/bin/env bash
# Real helper entrypoint, immutable secret inputs, production UID and no network.
set -euo pipefail
cd "$(dirname "$0")/../.."
image='node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb'
name="rf-grants-$(cat /proc/sys/kernel/random/uuid)"
root=$(mktemp -d)
volumes=("$name-select" "$name-generations" "$name-input")
cleanup() {
  for v in "${volumes[@]}"; do docker volume rm "$v" >/dev/null 2>&1 || :; done
  rm -rf "$root"
}
trap cleanup EXIT
cp apps/planner/opencode-go/{broker-security,broker-ledger,models}.mjs infra/opencode-go/manage-generations.mjs "$root"
chmod 0755 "$root"
for v in "${volumes[@]}"; do docker volume create "$v" >/dev/null; done
fixed=(--rm --pull never --network none --cap-drop ALL --security-opt no-new-privileges --read-only)
paths=(-v "$name-select:/run/rizzforge-go-selector" -v "$name-generations:/run/rizzforge-go-generations" -v "$name-input:/run/secrets")
root_run() { docker run "${fixed[@]}" --cap-add CHOWN --cap-add DAC_OVERRIDE "${paths[@]}" -v "$root:/fixture:ro" "$image" "$@"; }
manage() { root_run node /fixture/manage-generations.mjs "$@"; }
reader() {
  docker run "${fixed[@]}" --user 999:999 -e RIZZFORGE_GO_SELECTOR=managed \
    -v "$name-select:/run/rizzforge-go-selector:ro" -v "$name-generations:/run/rizzforge-go-generations:ro" \
    -v "$root:/fixture:ro" "$image" node --input-type=module -e '
      import { loadSecrets } from "/fixture/broker-security.mjs";
      const { key, grant, selected } = await loadSecrets();
      if (key !== `synthetic-${selected}-only` || grant.grantId !== selected) process.exit(1);
      console.log(selected);'
}
input() {
  root_run sh -ceu '
    cd /run/secrets
    rm -f opencode-go-key opencode-go-grant
    umask 077
    printf "synthetic-%s-only\n" "$1" >opencode-go-key
    printf "{\"grantId\":\"%s\"}\n" "$1" >opencode-go-grant
    chmod 400 opencode-go-key opencode-go-grant
    chown 999:999 opencode-go-key opencode-go-grant' input "$1"
}
reject() { if "$@"; then printf 'Expected refusal\n' >&2; exit 1; fi; }

root_run sh -ceu 'chmod 755 /run/rizzforge-go-selector; chmod 710 /run/rizzforge-go-generations; chown 0:999 /run/rizzforge-go-generations'
manage init first-grant
input first-grant
manage stage first-grant
[[ $(reader) == first-grant ]]
input second-grant
manage stage second-grant
[[ $(reader) == first-grant ]] # staged credentials are not yet selected
reject manage publish second-grant stale-previous
[[ $(reader) == first-grant ]]
manage publish second-grant first-grant
[[ $(reader) == second-grant ]]
manage check second-grant
reject manage publish first-grant second-grant # cannot roll back
input interrupted-grant
reject manage stage second-grant # an earlier generation cannot be overwritten
manage stage interrupted-grant
root_run sh -ceu 'umask 077; touch /run/rizzforge-go-selector/.issued-interrupted-grant'
reject manage publish interrupted-grant second-grant
[[ $(reader) == second-grant ]] # interruption before rename leaves prior pair intact
root_run sh -ceu 'rm /run/secrets/opencode-go-key'
reject manage stage missing-grant
reject manage publish missing-grant second-grant
[[ $(reader) == second-grant ]]
printf 'Protected generations: atomic switch, stale and interrupted publication, and no rollback verified without network.\n'
