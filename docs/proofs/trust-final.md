# Independent final trust review

Reviewed base `88210e7cdf1e6607a5f0882bc68f23d8e4c9674a` in the separate `lane/trust-review` worktree; this document is the only review change. Scope: A02/A07/A09/A12, T02 same-host ingress, T01 owner recovery, and the new GitHub broker marker persistence. This is a bounded independent review, not a release approval, provider assessment, penetration test or scan. No real provider or credentials were used.

## Findings and decisions

1. **High / release blocker — broker authorization integration absent.** Expected: a real, transactionally locked approval, membership, role, review, policy and dedicated-writer mapping authorize registration and the final send, with durable transition publishing. Actual: `apps/workers/github/store.mjs` requires trusted `authorizeLocked` and `publishLocked` callbacks, but the only constructor caller is `test/worker/intent.mjs`; its synthetic callback checks one boolean by stamp. The broker itself similarly has fixture-only construction. The marker store is integrated into the synthetic PostgreSQL proof, not into a production GitHub worker or real authorization source. Therefore passing that proof does not establish A07/A09 provider authorization or a shipped merge path. Do not enable live merges until real hooks, wiring, principal checks, race tests and independently reviewed provider evidence exist.
2. **Medium / operational blocker — post-marker revocation is not a cancellation guarantee.** Expected: operators understand the precise boundary of a revoke/fence. Actual: `beginSend` commits its marker and releases authorization row locks before the provider request; a concurrent invalidate after that marker moves the intent to `reconciling`, but cannot prevent an already armed worker from issuing the request. A subsequent stale `finish` is fenced, and the reservation remains held. This is a distributed side-effect uncertainty window, not evidence of a duplicate send in the tested fixture. Require explicit policy and operational acceptance of this boundary, and integration race evidence before enabling live actions; do not claim immediate cancellation after marker commit.
3. **Medium / release blocker — T02 is local proof, not general transport authorization.** Expected: peer identity, app possession, bearer and durable tenant/device binding all gate reads; actual: the local implementation reconstructs headers from the admitted Tailcat peer and application proof, authenticates its private Unix hop using TLS 1.3 pinned certificates, and the sidecar validates T01 agent and durable binding. Its workspace client TLS key is a trusted attester: any process with that key and socket access can assert peer metadata. The local relay profile and same-host fixture do not establish host isolation, safe key provisioning/rotation, two-host behavior, or general internet deployment. Keep the profile opt-in and treat the workspace hop key and socket directory as privileged. Already-authorized batches may complete during revocation; observed stream closure is not instantaneous.
4. **A12 recovery / remaining evidence, not a demonstrated vulnerability.** Expected: host-authorized mint and single-use atomic recovery revoke prior owner sessions without affecting participants. The production-image container test passed on this base. The recovery grant remains a privileged bearer and its local administrative socket/service account boundary must be protected. This test does not establish backup/restore correctness, deployment hardening or all cross-ingress gates.

No additional confirmed exploit is asserted. A02, A07, A09 and A12 remain **not fully passed**; the above blockers and the wider acceptance matrix must be resolved independently. The worker's fenced restart test demonstrates conservative handling of an uncertain marker, not real-provider causal receipt or complete authorization.

## Reproduction and observations

Environment: Linux amd64, Node v22.19.0, npm 10.8.2, Go 1.27.4, Docker 26.1.5+dfsg1. Docker tests use disposable local databases and synthetic identities/data; no screenshots were taken. Commands from the reviewed worktree:

```sh
npm ci
npm ci --prefix apps/planner
bash test/sync/run.sh
timeout 220s test/transport/t02-docker.sh
docker build --target production -t rizzforge:trust-review .
RIZZFORGE_OWNER_RECOVERY_IMAGE=rizzforge:trust-review node --test test/owner-recovery/container.test.mjs
```

- Root install passed; planner install passed with npm reporting two moderate dependency advisories (not investigated here; no audit scan performed). An initial mistaken `npm ci --prefix packages/planner` failed because no lockfile exists there; consequently an early sync run failed missing the planner package. The correct `apps/planner` install preceded the successful final sync run.
- `test/sync/run.sh`: 6/6 Node tests passed, including disposable PostgreSQL sync; separate PostgreSQL marker fixture passed scoped claim CAS, one-shot marker, fencing and reconciliation. Authorization and attestations are synthetic.
- T02 shipped `rizzforge-net` executable is built by the script; direct and forced-relay local test passes. Observed direct and relay classification, and durable-binding and owner-device revocation each closed active streams after 703 ms in both runs. Database is disposable Docker PostgreSQL; gateway/API are local processes. This is not a live relay or two-host result.
- Production image build and owner recovery container test passed 1/1. It exercises real local container entry points against disposable data; it is not published-image or live-provider evidence.

No live GitHub provider, remote infrastructure, external scanning, restore/upgrade, or remote client tests were run. See `docs/proofs/t02.md` and `docs/proofs/owner-recovery.md` for architecture and previous, separately obtained evidence; their results are not substituted for the runs above.
