# Cold backup and upgrade of the self-hosted preview

Scope: R-OPS-01, the backup/restore and upgrade portions of A12, and the parked recovery and scoped human unblock portions of A06. This extends the [same-image recovery drill](product-restore.md). The source is a real, previously documented preview binary (`26667f2`), not a candidate seeded with old-looking rows. The **data is synthetic**: the old production image creates all durable state through the shipped HTTP and enrollment APIs before the candidate is run.

## Reproduce

From the repository root, with the old commit available locally and Docker, Bash, Node, OpenSSL and GnuPG installed:

```sh
bash -n test/recovery/product.sh
node --check test/recovery/preview.mjs
TMPDIR=/tmp/opencode bash test/recovery/product.sh preview
```

By default the harness builds the candidate from `git archive HEAD`, ignoring local changes. To test a different, already-local candidate by immutable image ID or repository digest, set `RIZZFORGE_TEST_IMAGE`:

```sh
candidate=368ab1b2ed2cdf237b703fef68a76f166442bb30
image=$(git archive "$candidate" | docker build --target production \
  --label "org.opencontainers.image.revision=$candidate" -q -)
TMPDIR=/tmp/opencode RIZZFORGE_TEST_IMAGE="$image" bash test/recovery/product.sh preview
```

The harness builds its own pinned preview image, resolves both images once and prints their immutable IDs, platform, revision labels (if present) and repository digests. An externally supplied revision label is descriptive, not a provenance attestation. With no `preview` argument the earlier smoke drill still runs.

The source image backs up its own cleanly stopped named volume. GnuPG encrypts the stream; the harness decrypts and verifies it before extraction by the candidate into a separate volume. All runtime and helper containers have no network, published ports or host-directory mounts. The only HTTP access is loopback inside the containers. Credential material and temporary plaintext remain in a private scratch directory; a trap removes that directory, both containers, both named volumes, and harness-created image tags. Do not use a deployment volume or real credentials with this probe. For actual operations and keeping a restored copy isolated, see the [operator runbook](../../infra/README.md#cold-backup-and-quarantined-restore).

## Assertions

- Old preview: one setup redemption wins; approve a snapshot and release work; enroll two distinct agents and persist two reservations with checkpoints and owner decisions. A restart must preserve all of it and reject setup replay. A live backup must fail on the volume lock.
- Candidate before mutation: match the original installation fingerprint, owner actor/device/scopes, approved snapshot and note digests, both parked cards, decisions, checkpoint contents, and complete ordered SSE envelopes through the watermark. Checkpoint inspection uses a read-only, tenant-scoped SQL query because checkpoints are not public artifact reads.
- Candidate after restore: redeem a local owner-recovery grant, replace the owner device without replacing the actor or project, and deny the old owner session and grant replay. Participants are deliberately unaffected. Replay an old worker park receipt without publishing another event. Check grouped blockers and the exact projected attempt-scoped answer, one committed answer and one card change; the separate blocker still prevents resume. Only the original claimant can resume with the same attempt ID and a newer fence. The pre-park fence cannot renew or submit; evidence from the restored checkpoint can be submitted at the current fence.
- Supersession: the current-plan reservation cannot be retired. After approving and compiling the revised plan, the old reservation blocks release. An agent cannot retire it; an owner retirement cancels the card and clears the live reservation without settling the old work. The retirement receipt replays without a second event, the old lease is denied, and replacement cards can be released. Both old checkpoint digests and the old approved snapshot remain unchanged. Boot the untouched source again and compare it with the same original baseline. Audit both runtime logs without emitting raw output.

## Observed result

**Pass**, 2026-12-02 UTC. Local images built from the exact Git archives with the Dockerfile's [pinned bases](f0.md#environment-and-pins). Neither image had a registry digest.

| Side | Source revision | Local image ID |
| --- | --- | --- |
| Old preview | `26667f2b50da5b3baee81363c5136dd3ef0f6918` | `sha256:bacb9a39d55bf562ff03afe53eb7784ca5d8d512b66c08ad45a274bc9353a136` |
| Candidate | `368ab1b2ed2cdf237b703fef68a76f166442bb30` | `sha256:3dddd25340f9be9fb5f36482c953d94b4afa928648715da95f86a42055742f95` |

Both ran on Linux/amd64 with Node 22.23.5 and PostgreSQL 17.12 (`17.12-1.pgdg12+1`). Host: Debian 13, Linux `6.12.113+deb13-cloud-amd64`, Docker 26.1.5+dfsg1, Node 20.19.6, GnuPG 2.4.7 and OpenSSL 3.5.9. Same-image smoke also passed using the candidate ID. The preview run compared 17 ordered event envelopes at each baseline check; clean shutdowns were observed and the runtime log audit found no fixture credentials.

| Phase | Wall time |
| --- | ---: |
| Old preview cold start to Docker readiness | 5.585 s |
| Seed and capture old-image baseline | 0.911 s |
| Same-volume restart and comparison | 6.975 s |
| Clean source stop before backup | 0.573 s |
| Encrypted cold backup (7,937,201 bytes) | 2.796 s |
| Decrypt, restore, start candidate and compare | 7.063 s |
| Recover owner, replay worker intent, unblock and reconcile reservations | 1.545 s |
| Boot, verify and stop the unchanged old source | 6.926 s |

These measurements include Docker readiness polling and CLI overhead. They are observations for this small fixture only.

## Limits

This is a local, same-PostgreSQL-major physical restore rehearsal, not proof of a major-version migration, a published or signed release, production RTO/RPO, external-effect reconciliation, credential rotation for all collaborators, safe reconnection, or real provider/PR acceptance. A12 as a whole remains blocked; A06 contention and lease expiry are separately covered by the [container journey](journey.md), not timed by this drill.
