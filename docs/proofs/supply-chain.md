# T09 supply-chain evidence — A12 / R-OPS-01

**Status:** Local dependency manifest, notice collection and integrity checks passed for the production image built from `26667f2b50da5b3baee81363c5136dd3ef0f6918` (lane base and evidence source). Vulnerability and notice findings need disposition; signature verification is **blocked**. This covers the supply-chain portion of A12, not the release/recovery journey. The integrator should rerun on the exact release candidate and have a second reviewer assess findings and notice obligations.

## Observed on 2026-12-02 UTC

- Linux AMD64, Docker Engine 26.1.5, Python 3.13.5, Go 1.27.4, Node 22.23.5 in Debian 12/bookworm. Local image config ID: `sha256:dbe2ac824c75f979bfe3eead9d2d63f634db22a6fe8c98082425be307c29837a` (no registry manifest digest for this local image).
- **395 records** in each inventory: **20** root npm and **99** planner npm lock entries (all installed), **120** Go modules, **155** installed dpkg binary packages and **1** copied Node binary. Both image npm locks matched the committed lock bytes; every observed npm install matched its locked location, name and version. The Node binary matched the pinned stage's SHA-256 `2f822d544601dfff107f57d945b649d15c5bf6302595735a6bd9cdc7ee9669bd`.
- The Go inventory is the intersection of `go list -mod=readonly -m all` selections and committed source zip sums; 546 other graph nodes lacked a committed source zip sum and were not inventoried as source artifacts. `go mod verify` passed, and each included module's zip and `.mod` h1 checksums matched `go.sum`. Go components are source-side, outside this Node/PostgreSQL image.
- **382/395** records had collected legal files. The other 13 are explicitly indexed with empty file lists: `@aws-sdk/{credential-provider-http,credential-provider-login,nested-clients}`, `@earendil-works/{pi-agent-core,pi-ai,pi-schema,pi-telemetry}`, `data-uri-to-buffer`, `proxy-agent-negotiate`, `standardwebhooks`, `pg-types`, `pgpass`, and `github.com/go4org/plan9netshell`. Collect or confirm authoritative upstream notices for these before distribution. npm license declarations are recorded, not a legal conclusion. Go collection looks for top-level legal files; Debian collection uses installed copyrights and available referenced common licenses; the copied Node binary's bundled LICENSE comes from its byte-matched builder stage. No assertion is made about other vendored code, implicit notices or completeness of upstream declarations.
- No `apps/draft-client/package-lock.json` at the evidence source. Lock discovery enumerates all committed `package-lock.json` paths, including future independent nested locks; the synthetic nested-client test passed. Lock entries not installed in the image are marked as such. The collector fails on unsupported workspace/link/file/git/private-registry entries rather than silently skipping them; it does not infer dependencies bundled into browser output.

## Known issues from local advisory matching

| Scope | Observed result | Follow-up |
| --- | --- | --- |
| All locked npm entries, OSV-Scanner 2.7.1 | Root: no matches. Planner: `@stablelib/ed25519@1.0.3`, [GHSA-x3ff-w252-2g7j](https://github.com/advisories/GHSA-x3ff-w252-2g7j) (moderate, signature malleability; advisory covers through `2.0.2`). | Assess reachability in provider flows; update the dependency chain and rerun. Presence alone does not establish reachability. |
| Image Debian packages, Debian Security Tracker bookworm | 150 binary packages mapped to 96 source/version pairs. 204 candidate advisory/source pairs: 199 open, 5 resolved upstream in newer bookworm packages. Urgency: 1 low, 61 unimportant, 142 not yet assigned; 2 additional undetermined. | Review outstanding rows by shipped functionality. Prioritize available Debian fixes: `libzstd` CVE-2026-124851; `pam` CVE-2024-22365 and CVE-2025-6020; `zlib` CVE-2026-27171 and CVE-2026-85091. Rebase and rerun. |
| Five PGDG binaries excluded from Debian version matching | Manual upstream check: PostgreSQL `17.12` is the newest fixed 17.x version listed on the downloaded [17.x page](https://www.postgresql.org/support/security/17/); the [19.x page](https://www.postgresql.org/support/security/19/) listed no advisories for libpq's source release line. `postgresql-common` packaging was not audited by either page. | Audit PGDG-specific packaging and confirm current 17/19 advisory coverage for the release. |
| Local linux/amd64 `rizzforge-net`, govulncheck 1.5.0 | Binary scan emitted zero findings against the local Go DB. Source-symbol scan was attempted and failed: this scanner's source processing supports Go 1.26, while the module and parts of its dependency tree require Go 1.27. | Use an updated source scanner; other OSes, build variants and lock-only Go modules were not cleared by the binary scan. |
| Copied Node runtime | Manual check: `v22.23.5` was the newest 22.x in the downloaded Node release index and marked as a security release. | This version check is not a dedicated Node or bundled-library advisory scan. |

Debian matching is by **source package version** with `dpkg --compare-versions`, keeping open/no-DSA and undetermined statuses visible. Candidate counts are not counts of confirmed exploitable vulnerabilities. No disposition or waiver was authorized.

## Reproduce from repository root

Use Bash, a local Docker daemon, Python ≥3.10, `dpkg`, and the exact Go toolchain. Build from the committed archive, with no local working files or credentials in the context. The pinned Node stage must be accessible locally by its digest (if not present, pull the digest in `Dockerfile`). Prime a clean Go cache with `GOWORK=off go mod download` at the evidence commit if needed; use the pinned toolchain rather than a downloader shim on the offline steps. `--fetch-npm` performs public tarball GETs by locked URL and checks SHA-512 before reading or caching. The replay reads only the verified local npm cache; it executes no npm lifecycle scripts. Select the integration SHA instead of `base` for the actual release check and use fresh output directory names for subsequent runs.

```sh
set -eu
set -o pipefail
base=26667f2b50da5b3baee81363c5136dd3ef0f6918
a=.tmp/supply-chain
mkdir -p "$a/feeds/osv-cache/osv-scalibr/npm"
git archive "$base" | docker build --platform=linux/amd64 --target production --iidfile "$a/image.id" -
export PATH="$(go env GOROOT)/bin:$PATH"
python3 -B infra/supply-chain/inventory.py --source "$base" --image "$(cat "$a/image.id")" --out a12 --fetch-npm
python3 -B infra/supply-chain/inventory.py --source "$base" --image "$(cat "$a/image.id")" --out a12-replay
python3 -B -m unittest discover -s test/supply-chain -v
node --check infra/supply-chain/image.cjs
(cd "$a/a12"; sha256sum -c --quiet SHA256SUMS)
diff -qr "$a/a12" "$a/a12-replay"
git check-ignore "$a/a12/inventory.json"
```

Download the feeds with GET only; keep the snapshot bytes for exact audit replay. Use OSV-Scanner `v2.7.1` and verify its `osv-scanner_linux_amd64` against the release's `osv-scanner_SHA256SUMS` before execution. For Go use `govulncheck` `v1.5.0` and a checkout whose Go source is at the chosen evidence commit.

```sh
f="$a/feeds"
curl -qfsSL https://osv-vulnerabilities.storage.googleapis.com/npm/all.zip -o "$f/osv-cache/osv-scalibr/npm/all.zip"
curl -qfsSL https://security-tracker.debian.org/tracker/data/json -o "$f/debian.json"
curl -qfsSL https://vuln.go.dev/vulndb.zip -o "$f/go.zip"
unzip -q "$f/go.zip" -d "$f/go-db"

python3 -B infra/supply-chain/audit.py "$a/a12/inventory.json" \
  --osv-scanner "$f/osv-scanner" --osv-cache "$f/osv-cache" --debian-feed "$f/debian.json"
export GOWORK=off GOTOOLCHAIN=local GOPROXY=off GOOS=linux GOARCH=amd64
go build -mod=readonly -trimpath -buildvcs=false -o "$a/rizzforge-net" ./cmd/rizzforge-net
govulncheck -db "file://$PWD/$f/go-db" -mode binary -format json "$a/rizzforge-net" > "$a/go-binary-audit.json"

# Optional schema validation requires Python jsonschema and referencing.
for file in bom-1.6.schema.json spdx.schema.json jsf-0.82.schema.json; do
  curl -qfsSL "https://raw.githubusercontent.com/CycloneDX/specification/1.6/schema/$file" -o "$f/$file"
done
curl -qfsSL https://raw.githubusercontent.com/spdx/spdx-spec/v2.3/schemas/spdx-schema.json -o "$f/spdx-2.3.schema.json"
python3 -B test/supply-chain/validate_sboms.py "$f" "$a/a12"
```

The two inventory runs matched byte-for-byte; both official JSON schemas validated, all manifest entries verified, and four fixture tests passed. Image inspection is local/network-disabled; audit matching is offline and no inventories were uploaded to a registry or advisory service. `SHA256SUMS` covers the flat CycloneDX 1.6 and SPDX 2.3 inventories, detailed `inventory.json`, the notice index, and each collected text. Reproducibility is for the same source, local image ID, Go version and verified inputs; it does not establish a reproducible container build or provenance signature. Keep audit snapshots separate: feed results change over time.

| Local evidence file | SHA-256 |
| --- | --- |
| `a12/inventory.cdx.json` | `e1c2b2182d37507b45468a530a21e24be75cdb0c0bbac11512b717548a41afbb` |
| `a12/inventory.spdx.json` | `0c1acefaef6721153310163731df05431d8c618cb092a04db06bd8fa89efd5e8` |
| `a12/inventory.json` (includes committed input hashes) | `dcea7da68722ac1a351b9559060fc75e6b1b3493f2f1717c3531a633be51a24a` |
| `a12/notices.json` | `c5e88fed56c3f84af4b0d5da7951aaec5bea0e671ddc9f07664fe5cc48052866` |
| `a12/SHA256SUMS` | `e03e5b132bd4e9cf470f83d411e1a92744114261744426fa9f95049020c123cc` |
| `a12-audit/npm.json` | `2677a6510cfd2a1833f4c4a82b742c591a93bac28aad27944a6f673c01c0f80f` |
| `a12-audit/debian.json` | `ee9bc18338e2cc86d330ce36568bee935eb830d58ebc24ffd1eb6f90047162d8` |
| `a12-audit/inputs.json` | `29f4ecbb5ba63c586d062d64ca88887e80fadba163a896a12ac180baeb25d978` |
| OSV npm `all.zip` | `ce59905a2cf7d39e5a0b8cadbb9c5850f2cb2a8df1c1640260c93a12d7941303` |
| Debian tracker `debian.json` | `b97f9c0df324ba5ed9639cb1f3327404e92a2d45a9dd7b57ef31e68ac9e09e21` |
| Go `go.zip` | `a71565a40a0bd2bf5b1b46bcc333df3c4645ea7543c559d87350889c35702674` |
| Go binary `rizzforge-net` | `d6acde15287f52b3b34340479db258fca709b227763033f72850172dc8bda67c` |
| `go-binary-audit.json` | `4056356624e952ec7527271325a63580a2e663ae9adea54bb4cb120d446e492f` |

**Signing gap:** No trusted release key or signer was provisioned for this lane. No user keys were accessed, no signatures or attestations were created/verified, and no public release was made. The release owner must bind the approved image manifest digest, exact Git SHA and reviewed evidence hashes to the approved signer, then record an independent verification against the expected identity and trust policy. A locally generated checksum or Docker config ID does not satisfy that gate.
