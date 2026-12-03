# Planner advisory assessment — R-OPS-01 / A12

**Disposition: present in the production image; no shipped call path found to the affected verifier. Not fixed or waived.** Assessed source `bdd33952def2908a040b446cecad971de649b9e4`, Linux/amd64 image `sha256:b249410b6560525080d0e78c31133e5d0864841b7f5b3ac75c5846cbf129b023`, on 2026-12-03 UTC. No exploit, vulnerability reproduction, live provider, or remote writes. No manifest or image changes in this assessment.

## npm inventory and reachability

[GHSA-x3ff-w252-2g7j](https://github.com/advisories/GHSA-x3ff-w252-2g7j) identifies a signature-verification issue in `@stablelib/ed25519` (moderate; GitHub API range `<= 2.0.2`, `first_patched_version: null` in the retrieved record). The offline npm scan of the three committed locks found one advisory match: `apps/planner/package-lock.json`, `@stablelib/ed25519@1.0.3`. This is a package match, not call analysis.

The planner directly pins Pi Agent Core and Pi AI to `1.7.0`; Pi Agent Core also depends on that exact Pi AI. The relevant production dependency chain is:

```text
@earendil-works/pi-ai@1.7.0
  -> @anthropic-ai/sdk@0.129.0 (exact)
     -> standardwebhooks@1.4.1 (declared ^1.0.0)
        -> @stablelib/ed25519@1.0.3 (declared ^1.0.3)
```

The Docker build installs the whole production planner tree with `npm ci --omit=dev` and copies it into the image. All four packages were present in the inspected tree. The optional standalone restricted-process bundle likewise installs production dependencies; removing `.bin` at staging does not remove these libraries. The production Dockerfile does not stage that standalone launcher bundle. The browser draft bundle is built from a separate package and lock; the finding is not attributed to a browser dependency.

| Path reviewed | Import and call evidence |
| --- | --- |
| Production API / Studio | `apps/api/server.mjs` starts the shipped API. Studio calls `buildFixtureProposal` in `apps/api/draft-sync.mjs`, which dynamically imports `apps/planner/adapters.mjs` and calls only the deterministic `createFixtureAdapter().run()`. That module imports Pi Agent Core, which imports Pi AI; the fixture itself does not instantiate `Agent` or stream to a provider. No shipped API registration for durable Pi or Anthropic webhooks was found. |
| Trusted boot / synthetic planner | `createDurablePi` is disabled by default and is not wired into the shipped server. The non-restricted opt-in path requires a trusted injected `streamFn`; invocation data cannot pick it. The standalone `restricted-process/worker.mjs` constructs a faux provider and passes `faux.provider.streamSimple` into `createPiAdapter`. The adapter supplies its own wrapper to Pi `Agent` and exposes only the `project_context` tool, so the normal synthetic turns do not dispatch through Anthropic. |
| Installed upstream provider code | Pi's `api/anthropic-messages.lazy.js` loads `api/anthropic-messages.js` on dispatch. That implementation imports the Anthropic SDK and calls Messages, not `beta.webhooks.unwrap`. In the installed SDK, `resources/beta/beta.mjs` imports and instantiates `Webhooks` and `resources/beta/webhooks.mjs` imports the symmetric `Webhook` from `standardwebhooks`. `unwrap()` calls that HMAC verifier. In `standardwebhooks/dist/index.js`, `@stablelib/ed25519` is required lazily by the asymmetric implementation; `WebhookAsymmetric` is the verifier that calls it. Loading the SDK can load `standardwebhooks`, but is not itself a call to the affected verifier. |

In the exact candidate image (Node `22.23.5`, Docker `26.1.5`), a network-disabled direct run of the shipped fixture adapter succeeded. A `NODE_DEBUG=esm,module` trace showed no resolved paths from the Anthropic SDK, `standardwebhooks`, or `@stablelib/ed25519`. The in-process synthetic planner tests on Node `22.19.0` likewise had no such trace entries. These are observations of those runs, not a guarantee about future transports, a deployment's custom boot code, or tools manually invoked from the installed packages. Review this finding again if an Anthropic path, webhook receiver, or alternate entrypoint is introduced. Do not infer that other Ed25519 implementations or the image-signing utility use this npm package.

### Remediation options

- **Direct Ed25519 update:** the retrieved npm registry lists `2.1.1`; the integrity-checked tarball’s `verify` checks signature canonicality, and that version is outside the advisory's stated range. It is ESM and is outside `standardwebhooks@1.4.1`'s `^1.0.3` declaration. There is no newer `1.x` in the registry snapshot. Do not force the major-version override; compatibility is not verified by these facts or by a clean version-only scan.
- **Remove the edge:** `standardwebhooks@1.3.0` is inside Anthropic’s `^1.0.0` range and the integrity-checked tarball has no Ed25519 dependency. It still exports the HMAC `Webhook` class used by Anthropic, but predates the asymmetric interface and is a downgrade from `1.4.1`. It changes code loaded by the Anthropic SDK if that provider path is enabled. Metadata and static matching of the imported symbol are not runtime qualification. No override was applied. Coordinate before changing this dependency, or Pi/Anthropic pins. Prefer an upstream `standardwebhooks` release with a compatible fixed backend or a supported upstream package split; once an option is approved, requalify the locked install and relevant SDK paths, then rebuild, reconcile the shipped dependency inventory, and rerun the offline scan. Omitting optional or dev dependencies would not remove this required edge; deleting installed files would leave an inconsistent package tree.

## Debian bookworm: available fixes versus unresolved findings

Re-ran `infra/supply-chain/audit.py`'s `debian_report` offline against the bookworm image's actual `dpkg-query` inventory and the Debian Security Tracker JSON. Of 155 installed binaries, five PGDG binaries are excluded (`libpq5`, `postgresql-17`, `postgresql-client-17`, `postgresql-client-common`, `postgresql-common`). Across the remaining 96 Debian source/version pairs there were **203 findings: 198 open and five fixed in newer bookworm versions**, plus **two undetermined** (`CVE-2025-8941` for PAM and `CVE-2026-119586` for SQLite). These are source-version matches. A finding does not establish that the affected code is present in a given binary or reachable; `no-dsa`/postponed and undetermined statuses are not fixes.

| Debian source | Installed source version → available bookworm-security version | Advisory IDs with fixes | Installed binaries to update together |
| --- | --- | --- | --- |
| `libzstd` | `1.5.4+dfsg2-5` → `1.5.4+dfsg2-5+deb12u1` | CVE-2026-124851 | `libzstd1`, `zstd` |
| `pam` | `1.5.2-6+deb12u2` → `1.5.2-6+deb12u3` | CVE-2024-22365, CVE-2025-6020 | `libpam0g`, `libpam-modules`, `libpam-modules-bin`, `libpam-runtime` |
| `zlib` | `1:1.2.13.dfsg-1` → `1:1.2.13.dfsg-1+deb12u1` | CVE-2026-27171, CVE-2026-85091 | `zlib1g` |

Using the image's copied `dpkg` status and official signed bookworm, bookworm-updates and bookworm-security metadata, APT `3.0.4` selected the versions above. `apt-get -s --no-install-recommends install --only-upgrade libzstd1 zstd libpam0g libpam-modules libpam-modules-bin libpam-runtime zlib1g` simulated **seven upgrades, no installs or removals**; no packages were installed. This is a candidate for the image owner to pin and test, not evidence of an updated image. Include both zstd binaries and all four PAM binaries; updating only the shared libraries would not cover the listed source-version pairs. Alternatively, inspect a prospective newer `postgres:17-bookworm` digest for these exact versions before adopting it; a tag refresh is not evidence of a fix. Re-scan the rebuilt image and rerun startup, local database, and recovery gates before release. A different Debian suite requires separate compatibility and advisory evidence. The open/undetermined bookworm findings, PGDG packages and bundled dependencies of the copied Node binary are not covered by these APT upgrades.

## Verification and inputs

- Offline: `osv-scanner scan source --offline --offline-vulnerabilities --no-call-analysis --no-resolve --all-packages --all-vulns --format=json --lockfile=package-lock.json --lockfile=apps/planner/package-lock.json --lockfile=apps/draft-client/package-lock.json` using `OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY` with `osv-scalibr/npm/all.zip`; scanned 20, 99 and 30 package occurrences respectively and exited 1 for the single advisory above. Scanner release asset `v2.7.1` verified against its release checksum file. This was a source-lock re-scan and a separate Debian replay, not a fresh full SBOM/signing run.
- Debian replay: obtain the binary and source versions from `docker run --pull=never --rm --network none --entrypoint dpkg-query IMAGE -W -f='${binary:Package}\t${Version}\t${source:Package}\t${source:Version}\n'`. Convert each row to `kind: deb`, `location: <binary package>`, `source: <source package>` and `sourceVersion: <source version>`, set inventory metadata `distro: debian` and `suite: bookworm`, and pass it and the tracker JSON to `debian_report`. APT simulation was separate, using a private APT state directory and the image's copied status (not host package state).
- Passed: `python3 -B -m unittest discover -s test/supply-chain -v` (7), `node --test test/planner/planner.test.mjs test/planner/drafts.test.mjs` (8), `bash test/pi-process/run.sh` (5), and `bash test/pi-process/run-wallet.sh` (5 restricted-mode and 7 in-process tests/subtests with isolated local PostgreSQL). The staged runs installed locked packages from the public registry; the model traffic was faux and the restricted worker was sandboxed. Traces did not involve credentials or a real provider.

Public snapshots and scanner hashes (SHA-256) for this run:

| Input | SHA-256 |
| --- | --- |
| OSV npm `all.zip` | `c5b2539165d0620ea19167cf14a85c023b598591f4a74a4081ba9d194cc97a40` |
| `osv-scanner_linux_amd64` | `fb7dab19a8bd9bbe5c3189f09d4b7ee1820c9553a23bac202648a56efd2f6ee8` |
| GitHub advisory JSON | `4a9bdb66968a86353f18be65bae8dcab4be531e5420b97ce2f27cced55c65513` |
| Debian Security Tracker JSON | `15627695dd22d7e74713b8707047f7f6a5306cbf8a4497f181df1b5b83a6eeae` |
| Debian bookworm-security `InRelease` | `024f023cb2aafd6ed4dd2d93b1db40e527112f4f2ff6bb01ab6c7b0922329e53` |

The release owner still needs a disposition for these findings on the integrated image. This assessment does not close A12.
