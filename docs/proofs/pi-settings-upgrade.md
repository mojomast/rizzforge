# V4 — same-volume Pi settings upgrade

Scope: the upgrade portion of A12 (R-OPS-01), plus the legacy specification and configured synthetic Pi portions of A04 (R-SPEC-01, R-PI-01). This is an in-place Docker upgrade rehearsal, not a backup/restore, real-provider, or end-to-end release claim.

## Reproduce

Run from the repository root with Node 20+ and a local Docker daemon. Supply trusted local production images by tag, ID or digest. The probe resolves both to immutable IDs before use and does not build or pull images. No existing volume name or external HTTP endpoint is accepted.

```sh
node --check test/pi-upgrade/run.mjs
RIZZFORGE_OLD_IMAGE=rizzforge:final-776174b \
RIZZFORGE_NEW_IMAGE="$candidate" \
  node test/pi-upgrade/run.mjs
```

If the candidate worker is packaged separately, set `RIZZFORGE_PI_WORKER_IMAGE` to that local image too. The probe launches `node apps/planner/test-worker/server.mjs` in a networkless sidecar on a fresh private volume at `/run/rizzforge-pi`; the API uses the shipped production entrypoint and `RIZZFORGE_PI_WORKER=socket`. The probe uses two keyless test profiles; no external master key or provider credentials are needed. This launcher is only for a disposable test, not deployment guidance.

To qualify the source while the candidate is unavailable:

```sh
RIZZFORGE_OLD_IMAGE=rizzforge:final-776174b node test/pi-upgrade/run.mjs --source-only
```

The probe creates its own random-named Docker volume. All containers have no external network, no published ports, and no host directory mounts. HTTP runs over loopback inside each app container. The old-image setup token, owner cookie and CSRF material stay in process memory and travel only in private subprocess I/O; the test checks Docker logs without displaying them. The candidate gets the **same** test data volume, not a copy or a SQL-seeded replacement. Cleanup removes probe containers and volumes, including on assertion failure. No existing deployment data or real credentials are used.

## Assertions

1. Start the existing `776174b` preview. Use shipped HTTP to redeem initial setup, load the sample, approve its specification and read the snapshot by digest. Recompute that digest from the returned snapshot content. Open a legacy deterministic-fixture proposal and leave it unapplied; verify the proposal is persisted and the approved specification is unchanged. Stop the old entrypoint with exit 0 and verify PostgreSQL reports `shut down` via read-only `pg_controldata` before candidate boot.
2. Start the candidate without repeating setup. Reuse the original authenticated session and compare the full actor. Before any Pi write, require the default demo settings, a demo Studio projection, no configured jobs, and the same specification, artifacts, edges, historical snapshot and open proposal. Apply the original proposal using its exact revision and base revisions. Check accepted state, the newly derived requirement and source edge, the new draft digest and the unchanged approved snapshot.
3. Save, locally check, and explicitly select two keyless synthetic profile/model pairs in sequence. Invoke each on real sample artifact revisions. Require `202` with its pinned config, profile, credential version, model and selections, followed by a settled open `set_requirement` proposal with matching test provenance. Verify both jobs remain distinct in history after the second selection, the legacy fixture never became a configured invocation, and neither generation edited the draft or historical snapshot. Stop and audit the candidate and worker logs for fixture credentials.

## Observed result

**Full same-volume probe passed** with the shipped `776174b` image below and integrated backend `201ddb1` (Docker config `sha256:5720ac8e9e5ed28e2f4c0c5959a83c55dcb8c39b38f5deb65956193c1e506582`). The original owner session, approved snapshot and open fixture proposal survived and legacy apply succeeded. Both new jobs used their selected test models and staged proposals without mutating the old approval. No credential was found in the inspected fixture logs. The earlier source-only run follows for provenance.

2026-12-03 UTC — **source phase passed; full V4 not run (integrated candidate image pending).** The pre-existing local preview `rizzforge:final-776174b` resolved to `sha256:0bff91d9150533f0b25b7480e225250ea2f8cf8a7da4b7865f136218e48ff08f` (Linux/amd64). Its tag identifies `776174bbbc2c5d12bbbb20ec9ddde6e71bc4b4b6`; it has no revision label and this drill does not independently attest build provenance. Source runtime: Node `22.23.5`, PostgreSQL `17.12` (`17.12-1.pgdg12+1`). Host: Debian 13, Linux `6.12.113+deb13-cloud-amd64`, Docker `26.1.5+dfsg1`, Node `20.19.6`.

Redacted source result: setup, sample, approval, open fixture proposal and clean PostgreSQL stop passed; no fixture credentials in runtime logs; no probe containers or volumes left behind. Candidate assertions above are test expectations, not observed results. A04 real-provider and full A12 remain outside this proof.
