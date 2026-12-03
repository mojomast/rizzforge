# T09: production-image cold backup and quarantined restore

**Result:** Pass for the same-image recovery portion of A12 and the one-time setup/same-volume restart portion of A01 (R-OPS-01). Source base: `d0b6b52867130338d8223a692ec6396d1ac42f10`, `lane/restore`. This extends the [F0 fixture drill](f0.md) with the real production entry point, database schema, and HTTP journey.

## Reproduce

From the repository root, with a local Docker daemon (named volumes), Bash, GNU coreutils, Node, OpenSSL, and GnuPG installed:

```bash
bash -n test/recovery/product.sh
node --check test/recovery/product.mjs
TMPDIR=/tmp/opencode test/recovery/product.sh
# To use an already-local release image by immutable image ID or repository digest:
TMPDIR=/tmp/opencode RIZZFORGE_TEST_IMAGE="$release_image_ref" test/recovery/product.sh
```

By default the test builds the Dockerfile's `production` target. It checks the production API command and resolves the image to a local ID once for the source, helpers, and restored service. The probe uses `docker exec` and container loopback; **both** services and the backup/restore helpers use `--network none`. No ports, host-directory mounts, provider credentials, or outside repositories are used. The test owns its two temporary named volumes, containers, and private scratch directory and cleans them up on exit. Use a protected writable `TMPDIR`. Only synthetic fixture data is handled here: the test uses an ephemeral AES-256 symmetric passphrase and a temporary verified plaintext archive. For operator-managed backup keys and actual deployments use the [cold backup procedure](../../infra/README.md#cold-backup-and-quarantined-restore).

## Observed results

2026-12-02 UTC; Debian 13.8, Linux/amd64 kernel `6.12.113+deb13-cloud-amd64`, Docker client/daemon `26.1.5+dfsg1`, host Node `20.19.6`, GnuPG `2.4.7`, OpenSSL `3.5.9`. Runtime: Node `22.23.5`, PostgreSQL `17.12` (`17.12-1.pgdg12+1`). The build used the [same upstream image pins recorded in F0](f0.md#environment-and-pins). Tested local production image ID: `sha256:b2ffca62406fe3038357b04c59eb9c57194596628ae24b545776c73036b592cf`. Both the default build path and the supplied-local-ID path passed. Giving the harness `rizzforge:f0-recovery` failed at the production command check as expected.

| Check | Observed | Default build | Supplied ID rerun |
| --- | --- | ---: | ---: |
| Cold boot | Fresh source volume to Docker HTTP readiness | 5,442 ms | 5,612 ms |
| Create committed baseline | Two concurrent redemptions returned exactly one 201 and one 409 (`setup_already_completed`); sample, note, accepted proposal, approved snapshot, and first wave committed | 1,464 ms | 1,641 ms |
| Same-volume restart | Exactly one owner, original installation fingerprint, owner/device/workspace/project and authenticated session persisted; spent setup file absent; snapshot/cards/events matched pre-restart | 7,735 ms | 7,715 ms |
| Cold backup prerequisite | Backup while live refused by volume lock; source stopped with exit 0 before backup | 490 ms (stop) | 471 ms (stop) |
| Encrypted backup | F0 `backup` accepted the stopped volume; encrypted stream written with GnuPG | 3,262 ms / 7,862,868 bytes | 2,827 ms / 7,862,095 bytes |
| Quarantined restore | Decrypted and verified archive before extraction to a fresh volume, then booted and checked the restored service | 7,560 ms | 7,864 ms |

The fixture is one workspace/project and one owner. For both restart and restore the probe recomputed the approved content digest and compared the canonical snapshot (including artifacts, edges, approver and approval time), two released ready cards, and all seven SSE event payloads (in contiguous sequence through the project watermark). The same owner cookie authenticated from inside the quarantine; the identity comparison also checked the persisted owner count and cleared setup hash through the database socket without selecting credential material. Runtime logs were checked privately for the setup URL, clean PostgreSQL shutdown, and absence of the fixture setup secret, cookie token, and CSRF token. No credential values or plaintext state are printed. Durations are small-fixture wall-clock observations including Docker polling and CLI overhead, not production RTO/RPO or load measurements.

## Limits and release handoff

- **Upgrades not run.** No cross-image, application-schema, cross-platform, or PostgreSQL-major upgrade or rollback was demonstrated. This is a physical snapshot for the matching image/platform; a major-version change requires an explicit database migration. Rehearse any approved upgrade against a quarantined restore before touching the source deployment.
- **A01 remains partial.** No second-host reachability/denial or authorized forwarding was tested. Engine 26 does not meet the documented Docker 28+ prerequisite for loopback isolation on shared L2 networks.
- **A12 remains partial.** No published release image, external keys/stores, post-restore session revocation or safe reconnection, interrupted worker replay, live provider/PR acceptance, load/accessibility, or signing/SBOM validation was exercised in this drill. Session persistence is an integrity observation inside quarantine, not authorization to reconnect a cloned installation. The integrator should review and rerun against the exact release image before claiming release evidence.
# Integrated upgrade rerun

`19fccc7` → `88210e7` passed for the development profile with PostgreSQL 17.12 on both sides. Built the old target with `git archive 19fccc7 | docker build -q -t rizzforge:upgrade-source-19fccc7 -`, then ran `RIZZFORGE_UPGRADE_FROM=rizzforge:upgrade-source-19fccc7 RIZZFORGE_TEST_IMAGE=rizzforge:rc-88210e7 bash test/recovery/product.sh`. The first comparison failed because the newer internal session added a display-name field. The corrected comparison verifies stable actor, device, workspace, project, role and scopes in addition to the public identity response. Approval digest, snapshot bytes, both cards and all seven event envelopes matched. Encrypted cold backup took 3.10 s, fresh-volume restore to verified state 7.75 s. This is a narrow same-major application upgrade, not a general migration or production recovery-time guarantee.
