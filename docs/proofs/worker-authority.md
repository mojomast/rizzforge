# PostgreSQL worker authority proof

**Pass for the database and worker fixture; live GitHub and release acceptance remain blocked.** T06/F2 follow-up, with fixture evidence for portions of A07 (R-GH-02, R-MC-01–02), A09 (R-SEC-01) and A12 (R-OPS-01). Base: `2bbb8abb125bf0218fd77fd2bb0d16ac01d12d8a`. No remote calls, credentials, or repository configuration were used.

## Environment and reproduction

Run `npm ci`, `npm --prefix apps/planner ci`, then `bash test/sync/run.sh` with the integrator's `node test/worker/authority.mjs` invocation after `test/worker/intent.mjs`. On the bounded worktree, the same harness was run with the invocation injected in memory from the repository root:

```sh
sed '/^cd /d; /^node test\/worker\/intent.mjs$/a node test/worker/authority.mjs' test/sync/run.sh | bash
```

Observed on Debian 13 x86-64, Node v22.23.5, Docker 26.1.5, `pg` 8.23.1, and PostgreSQL 17.12 from `postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7`. All authority cases and the intent proof passed; identity (5), sync (6) and decisions (5) passed in the same run. The test requires `SYNC_TEST_DATABASE_URL` and a disposable non-superuser/non-`BYPASSRLS` database owner; it creates and removes a test-only schema.

The [authority script](../../test/worker/authority.mjs) uses production `createWorker`, `workerHooks`, migrations, store, broker and GitHub adapter (REST version `2026-03-10`). It applies the tracked identity schema and builds the card with Board compile/release/claim/submit/review handlers. Identity membership and active devices, a review assignment, the review's `deviceId`, and private approval/policy attestations are synthetic. The fixture explicitly sets `deviceId` to the private `reviewer_device`; the base Board handler does not persist it. The writer fixture uses the complete projection received by the adapter callback (including `revision`, `purpose`, `repositoryId` and `attribution`). GitHub traffic is entirely in-process fixture HTTP; the fixture supplies rule booleans rather than inferring them from PR display, successful CI, or the Board's `merge_eligible` label.

## Observed results

| Case | Observation |
| --- | --- |
| Exact-head dispatch and scope | Wrong workspace/project cannot claim. Concurrent claims permit one send and one attributed direct result; the fixture receives exactly one PUT with the approved SHA and method. Terminal approval stamp cannot be reused. |
| Independent revocation before send | After the broker's observation gate, revoke only the private approval, approver device, reviewer device, director role, reviewer membership or assignment; alter only the frozen artifact, disable only the target policy row, or change only the private writer mapping revision. Each change denies in the marker transaction (`dispatch_denied`) without setting the marker or issuing a PUT. |
| Send wins against revocation | Pause before marker UPDATE, after authorization acquired row locks. `pg_blocking_pids` confirms the revoker's approval UPDATE is blocked by that transaction. Marker commits first; revocation then commits and the gate closes, but an already armed request cannot be withdrawn. |
| Outbox and rollback | A deferred PostgreSQL constraint trigger raises at commit after event insertion. No intent, event or watermark survives; retry succeeds. The committed transitions have exactly one schema-valid scoped `merge.changed` per revision, consecutive project sequences, and distinct event IDs. The one-shot marker does not change state/revision or emit an event. |
| Reservation, restart and late response | A separate project cannot reserve the same repo/PR while dispatch is marked or reconciling. A new worker on a fresh DB pool rejects a stale fence, fences the marked attempt, then rejects dispatch. The original late success is ignored. Even a matching fixture head and bot ID only creates an unattributed observation; identical polls emit no additional event and the reservation remains held. This is worker/pool replacement, not process kill, container reboot, or restore. |

## Findings and release blockers

- **Review-device provenance is incomplete at the base.** `review()` persists the reviewer actor, not the authenticated device; `lockedGate()` checks that the `reviewer_device` named in private approval belongs to that reviewer and is currently active, but does not compare it with the device that produced the review. Revoking the named device is proven; binding an authentic review to its original device is not. Persist trusted authenticated `deviceId`, fail closed on missing/mismatched provenance, and add an independent negative test before operational use.
- **Local serialization stops at the marker.** The winner may still issue its request after an approval revokes. The test validates the private mapping revision against the adapter's writer object, not atomic synchronization with an external installation, rule, or provider-mapping change. Do not treat revocation as a network cancellation guarantee.
- **No live writer or causal reconciliation was verified.** The production-origin adapter blocks merge; the executable provides manual fencing, not a live send loop. Effective strict checks, no bypass, independent review, target pinning and actual bot attribution require separate live evidence on a registered disposable repository. Neither a fixture PUT nor same-bot PR display proves those protections or supplies a causal receipt. The fixture does not verify product-side provisioning, a real authenticated approval flow, shipped entry-point isolation, or end-to-end recovery. See [F2](f2.md) for the live gate.
