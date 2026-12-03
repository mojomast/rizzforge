# Q1 — same-volume contributor preview upgrade

This is the PR #4 compatibility check in [V3](../contributor-preview-delivery-plan.md#planned-acceptance-through-the-shipped-app), covering the same-volume portion of R-OPS-01 and the first shared-thread post in R-STU-02. It does not prove interview behavior, contributor enrollment, live provider access, or backup/restore.

## Reproduce

Run from the repository root with Node 20+ and a disposable local Docker environment with trusted images already loaded. The runner defaults to `rizzforge:pi-final` and refuses it if the resolved image ID differs from the recorded PR #4 image below. `RIZZFORGE_OLD_IMAGE` can name the same image under another local tag or ID. Supply the integrated production candidate as a local tag or ID.

```sh
node --check test/contributor-upgrade/run.mjs
node test/contributor-upgrade/run.mjs --source-only
RIZZFORGE_NEW_IMAGE="$candidate" node test/contributor-upgrade/run.mjs
```

The runner adapts [the Pi upgrade probe](../../test/pi-upgrade/run.mjs). It allocates new, randomly named Docker data and worker socket volumes and removes them on exit. It accepts **no existing volume, URL or container**. The source and candidate use the production entrypoint, the same data volume at `/data` and container-local HTTP. No published ports, host mounts, external network, pulls, or direct SQL fixture writes. The source worker is bundled with the source image and uses a private Unix socket and a keyless synthetic test provider. The candidate has no worker: reading the preserved Pi data and posting a plain team message must not require inference. Setup/session/CSRF material travels only through private subprocess I/O and is not printed; the runner checks container logs for those fixture credentials.

1. Use the source HTTP API to set up a synthetic owner, load the sample, approve the specification and verify its snapshot by recomputing the digest. Open a deterministic legacy fixture proposal, leaving it unapplied. Save, check and select `atlas-test` / `atlas-small-v1`, invoke a configured job on sample artifact revisions, and wait for it to settle. Capture the pinned job, its separately staged proposal, invocation history, and active settings. Verify the job did not change the approval or the fixture proposal. Stop the source with exit 0 and use read-only `pg_controldata` to verify PostgreSQL is shut down before starting the candidate.
2. Reuse the original session without setup or login. Compare the actor, full settings including revision and active model, project view, approved snapshot at the original digest, both proposals and the old job's detail and invocation history.
3. Post the first ordinary team message to the shared thread and reread it. Verify the original owner is the server-attributed author and there is no Pi turn or interview. Recheck the pre-upgrade settings, proposals, job, history and approved snapshot; no proposal is applied. Check clean candidate exit and audit its logs for fixture credentials.

## Observed result

2026-12-03 UTC — **full same-volume upgrade passed (exit 0).** The original owner reused their session and posted the first shared-thread message after upgrade. The prior approval, both proposals, selected Pi profile/model, settings revision, and settled job with its history were unchanged. No fixture credentials were found in the inspected logs. No probe containers or volumes remained.

| Phase | Local production image | Source revision | Docker image ID (Linux/amd64) |
| --- | --- | --- | --- |
| PR #4 source | `rizzforge:pi-final` (also `rizzforge:verify-fc732b6`) | `fc732b6bd823fd5def5d3580fc78a3b4ee35d214` | `sha256:f0e8d15a55432bb2ea4cbf0a4909b7525d9dfe2818910c4c6e201febf2b9f814` |
| Contributor candidate | `rizzforge:contrib-r1` | `54621265f26ce3a37d1e5e77ce18f2a61dbf2598` (integrator-supplied) | `sha256:52cd2f88583973b728f7076d07a3c009355e0156e74006adb678a51252168555` |

Neither image had a revision label; these results identify the image IDs exercised, not an independent attestation of build provenance. Source runtime: Node `22.23.5`, PostgreSQL `17.12` (`17.12-1.pgdg12+1`). Host: Debian 13, Linux `6.12.113+deb13-cloud-amd64`, Docker `26.1.5+dfsg1`, Node `20.19.6`.

Redacted result of `RIZZFORGE_NEW_IMAGE=rizzforge:contrib-r1 node test/contributor-upgrade/run.mjs`:

```text
PASS: PR #4 owner, approved snapshot, open fixture proposal, selected test profile/model and settled job/proposal/history; clean PostgreSQL stop
PASS: no fixture credentials in PR #4 runtime or worker logs
PASS: original session, settings revision/model, approved digest/snapshot and both proposals plus job/history survived the same-volume upgrade
PASS: owner started and reread the shared thread; no Pi turn or change to the pre-upgrade baseline
PASS: candidate stopped cleanly; no fixture credentials in runtime logs
```

The earlier `--source-only` run also exited 0, with no candidate assertions:

```text
PASS: PR #4 owner, approved snapshot, open fixture proposal, selected test profile/model and settled job/proposal/history; clean PostgreSQL stop
PASS: no fixture credentials in PR #4 runtime or worker logs
SOURCE ONLY: candidate checks were not run
```
