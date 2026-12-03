# Release candidate supply-chain checks — R-OPS-01 / A12

This covers workflow runtime pins, artifact integrity, and dependency/notice and vulnerability evidence. It does not cover deployment, provider verification, recovery, or release approval. [T09 historical results](supply-chain.md) are not evidence for a newer candidate.

## Workflow pins

On 2026-12-02 UTC, GitHub's official repository commit endpoint resolved each listed release tag to the full SHA below and returned `commit.verification.verified: true`. At each exact SHA, upstream `action.yml` specified `runs.using: node24`.

| Action and release | Full commit and runtime metadata |
| --- | --- |
| [actions/checkout v7.0.1](https://github.com/actions/checkout/releases/tag/v7.0.1) | [`3d3c42e5aac5ba805825da76410c181273ba90b1`](https://github.com/actions/checkout/blob/3d3c42e5aac5ba805825da76410c181273ba90b1/action.yml) |
| [actions/setup-node v7.2.0](https://github.com/actions/setup-node/releases/tag/v7.2.0) | [`8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce`](https://github.com/actions/setup-node/blob/8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce/action.yml) |
| [actions/setup-go v7.1.0](https://github.com/actions/setup-go/releases/tag/v7.1.0) | [`d8cbb8045d7f43706b9177cceb36c1f91a6644d5`](https://github.com/actions/setup-go/blob/d8cbb8045d7f43706b9177cceb36c1f91a6644d5/action.yml) |

The workflow still uses `ubuntu-24.04`, only `contents: read`, and does not persist checkout credentials. Implicit dependency caching is disabled for both setup actions. The application's Node remains `22.23.5`; Node 24 is the **action** runtime only. Checked locally with `actionlint v1.7.12`; no hosted workflow execution was initiated from this worktree.

## Candidate inventory and scan

**Observed intermediate candidate:** at `891c96fb6fcbfee8dabdab6055af40e963d1b3fd`, the commands below produced 426 inventory records (150 npm lock entries, 120 Go modules, 155 Debian binaries, one copied Node runtime). Offline replay matched byte-for-byte, both SBOM schemas passed validation, and 387 records had collected notices. Missing legal files for 26 esbuild platform packages, 12 installed npm packages and one Go module remain open. The inventory is not a browser-bundle content analysis.

OSV matched planner `@stablelib/ed25519@1.0.3` to GHSA-x3ff-w252-2g7j. Debian source-version matching returned 203 candidate findings (198 open, five fixed in newer bookworm packages), plus two undetermined. Prioritize available libzstd, PAM and zlib updates. These counts do not establish exploitability or waive any finding. Five PGDG binaries are outside the Debian matcher; `postgresql-common` packaging and the copied Node runtime's bundled libraries still need assessment. Both Linux/amd64 `govulncheck` scans (source and binary) completed with zero findings against the 2026-11-24 feed. Other variants are untested.

The locally built image config ID was `sha256:456aa489d33b0f9b67e1b443d49a29ffd81658532bdd9cd773a72e985443da1c`. The inventory's `SHA256SUMS` digest was `a928dffac16629e4f88356e22a1938ead745f5bafa78064eb5713bd48a305c24`; the evidence index digest was `f6f8866312d13c6e60ef40eb17f68471f4dc81cf2c5406cdd41104106bf48973`. Ed25519 signing and verification of the exact Docker archive passed with a temporary fixture key; release-purpose verification rejected that signature. No release signer or registry artifact was used. For the integrated head see the SHA-specific evidence attached to [draft PR #1](https://github.com/mojomast/rizzforge/pull/1).

Environment: Linux amd64, Docker 26.1.5, Go 1.27.4, Python 3.13.5, OpenSSL 3.5.9, OSV-Scanner 2.7.1, govulncheck 1.10.0. Scanner/feed retrieval used public GETs only. The OSV binary matched its release checksum file.

Run from the exact candidate checkout (set `CANDIDATE` to the integrator's full commit SHA), with the Go toolchain on `PATH`. Use clean Docker config without credentials and a fresh evidence directory. Obtain advisory snapshots and schemas as in [T09](supply-chain.md#reproduce-from-repository-root), using `govulncheck v1.10.0` instead and keeping the OSV binary under its release asset name. The Go cache needs the full module graph's `.mod` metadata and the source zips the inventory checks against `go.sum`; a plain `go mod download` need not fetch both. Prime from the public Go proxy as needed. The inventory's offline repeat requires the npm tarball cache and locally available pinned Node stage. Record feed and tool hashes with the results; a refreshed snapshot is not the same audit input.

```sh
set -euo pipefail
test "$(git rev-parse HEAD)" = "$CANDIDATE"
test -z "$(git status --porcelain)"
a="$PWD/.tmp/supply-chain"
f="$a/feeds"
r="$a/rc-$CANDIDATE"
mkdir -p "$a"
mkdir "$r"
mkdir "$r/docker-config"
export DOCKER_CONFIG="$r/docker-config"
git archive "$CANDIDATE" | docker build --platform=linux/amd64 --target production --iidfile "$r/image.id" -
image=$(cat "$r/image.id")

export PATH="$(go env GOROOT)/bin:$PATH" GOWORK=off GOTOOLCHAIN=local GOOS=linux GOARCH=amd64
GOPROXY=https://proxy.golang.org go mod download
GOPROXY=https://proxy.golang.org go list -mod=readonly -m all > "$r/go-graph.txt"
awk 'NR==FNR { if ($2 !~ /\/go.mod$/) seen[$1 "@" $2]=1; next } seen[$1 "@" $2] { print $1 "@" $2 }' \
  go.sum "$r/go-graph.txt" | GOPROXY=https://proxy.golang.org xargs -r go mod download
export GOPROXY=off
n="inventory-$CANDIDATE"
python3 -B infra/supply-chain/inventory.py --source "$CANDIDATE" --image "$image" --out "$n" --fetch-npm --fetch-notices
python3 -B infra/supply-chain/inventory.py --source "$CANDIDATE" --image "$image" --out "$n-replay"
diff -qr "$a/$n" "$a/$n-replay"
(cd "$a/$n"; sha256sum -c --quiet SHA256SUMS)
python3 -B test/supply-chain/validate_sboms.py "$f" "$a/$n"
python3 -B infra/supply-chain/audit.py "$a/$n/inventory.json" \
  --osv-scanner "$f/osv-scanner_linux_amd64" --osv-cache "$f/osv-cache" --debian-feed "$f/debian.json"
go build -mod=readonly -trimpath -buildvcs=false -o "$r/rizzforge-net" ./cmd/rizzforge-net
"$f/bin/govulncheck" -db "file://$f/go-db" -mode binary -format json "$r/rizzforge-net" > "$r/go-binary.json"
"$f/bin/govulncheck" -db "file://$f/go-db" -mode source -format json ./... > "$r/go-source.json"
```

Review npm lock coverage, shipped versus build-only entries, Debian source/suite matching and exceptions, Go scan coverage, and missing notices. In particular, the Debian tracker does not cover PGDG packages and the copied Node runtime needs separate advisory assessment. Inventory and scanner results are not waivers. Review deferred or unassessed scope explicitly.

## Offline artifact signing and verification

`infra/supply-chain/sign-image.py` uses explicit Ed25519 PEM keys and OpenSSL 3.x. It signs a versioned statement binding the **exact uncompressed Docker archive bytes**, the supplied full source commit, the Docker config ID (checked against the single image's archived config), the SHA-256 of the reviewed `SHA256SUMS`, and the `fixture` or `release` purpose. It does not check that the archive was built from the Git commit or authenticate a registry manifest digest. Use the controlled build/export above and independently verify evidence files against `SHA256SUMS`. Do not repack the archive. Use private staging directories and keep files unchanged throughout signing and verification.

```sh
umask 077
docker save --output "$r/image.tar" "$image"
fixture=$(mktemp -d "$r/fixture.XXXXXX")
trap 'rm -f "$fixture/fixture-private.pem"' EXIT
OPENSSL_CONF=/dev/null openssl genpkey -algorithm ED25519 -out "$fixture/fixture-private.pem"
OPENSSL_CONF=/dev/null openssl pkey -in "$fixture/fixture-private.pem" -pubout -out "$fixture/fixture-public.pem"
common=(--source "$CANDIDATE" --image-id "$image" --archive "$r/image.tar" \
        --evidence-manifest "$a/$n/SHA256SUMS" --signature "$fixture/fixture.sig")
python3 -B infra/supply-chain/sign-image.py sign --purpose fixture "${common[@]}" \
  --private-key "$fixture/fixture-private.pem"
python3 -B infra/supply-chain/sign-image.py verify --purpose fixture "${common[@]}" \
  --trusted-public-key "$fixture/fixture-public.pem"
if python3 -B infra/supply-chain/sign-image.py verify --purpose release "${common[@]}" \
  --trusted-public-key "$fixture/fixture-public.pem"; then
  echo 'Fixture signature unexpectedly accepted for release' >&2; exit 1
fi
```

**Fixture not a trusted release signature.** The purpose marker is signed, not a key authorization mechanism. For release, the owner must separately provision and approve a signing identity and trust policy. An independent verifier must obtain the expected Git SHA, image ID, evidence manifest, and approved public key or pinned SPKI fingerprint through the approved channel, not trust a key shipped alongside the artifact. Use `--purpose release` only with that policy and explicitly provisioned key material. If a registry artifact is later published, separately verify the actual registry manifest and the approved signer under release policy. No release signer, deployment, upload, or publish step is part of this workflow. Unit tests cover signature round-trip and rejection of altered artifacts/inputs/signatures, wrong keys, and fixture-to-release substitution; run `python3 -B -m unittest discover -s test/supply-chain -v`.
