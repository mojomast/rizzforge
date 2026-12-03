# Independent final bounded review — `4675ceb`

Reviewed immutable base **`4675ceb731bef242179514ddfbc559e4d49ae6de`** in `/tmp/opencode/rf2-terra`. Linux amd64, Docker Engine 26.1.5, Node 22.23.5, PostgreSQL 17 from the digest pinned in `test/sync/run.sh`. Production image built locally: `sha256:9099b7fedddf30d99ebe3164e02b52151fdb6a5984fefdc2e7d35c8a5f474f64`. Synthetic local identities, fixture provider and disposable data; no live provider, remote scanning or screenshots. This is not full release approval.

## Findings and effect on prior review

1. **Release blocker remains — consent is not a shipped end-to-end authorization workflow.** `lockedGate` now verifies a domain-separated Ed25519 signature from the active approver device over the scoped target, stamp, reviewer, worker and writer; Board now persists the authenticated review device and the gate requires it to match. The real PostgreSQL worker fixture demonstrated positive signed consent and rejection of missing signature, altered reviewer binding/provider ID, role, device and other changes. This addresses the specific missing review-device binding noted in `worker-authority.md`, and strengthens the prior `terra-worker.md` provenance finding. It does **not** establish a user-facing consent ceremony, trusted policy/provenance provisioning, real provider rules or real GitHub identity. The fixture itself creates keys, identity rows and private attestations and signs consent; the production executable still only fences, with no live sender. Moreover the initial setup and owner-recovery devices have no `application_key`, so those particular devices cannot satisfy `verifiedConsent`; do not promise that a setup/recovery browser can authorize merge until an enrolled signing-device flow exists and is tested. Existing unsigned approval rows fail closed. No new exploit is asserted.

2. **Local database roles still are not process isolation.** The previous shared-OS-account issue persists: the image's HTTP and privileged administration run under the same mapped OS identity; ordinary SQL grants do not defend against arbitrary same-account code. The new signature is a meaningful independent possession requirement if the private key is held outside that process, not proof that the whole provisioning/signer deployment is isolated. The image grant smoke test again passed: HTTP SQL role lacks the tested private-table privileges, three worker tables have forced RLS, and admin is not BYPASSRLS. This is not a comprehensive privilege or host-hardening audit.

3. **Post-marker semantics improved but do not become cancellation.** In the PostgreSQL fixture, independently revoking approval during the provider fixture's send led the unfenced late direct success to `reconciling` with `authority_changed_after_marker`, not `merged`; one fixture PUT had already occurred. In a separate interleaving, `pg_blocking_pids` established that the marker transaction held the approval lock ahead of the revocation; a replacement worker then fenced the marked intent, ignored the old late response and retained its reservation. Gate failure before marker denied the fixture write. These results refine, rather than eliminate, the previous uncertainty finding: there is no distributed transaction with GitHub, and a marker winner can send after revocation. The replacement is a new pool/worker object, not a killed/restarted process; provider enforcement, crash recovery scheduling and causal external receipt remain unproved. Lock/DB failures can require operational fencing.

4. **History change addresses the prior ordinary restart/restore continuity gap, within the single-process profile.** The API creates a fresh process history UUID, and the CLI binds staged receipt and cursor to it. The real-image test preserved the volume and principal, restarted the container, and rejected the old receipt and cursor at equal and then greater sequence before a fresh snapshot resumed. Fixture CLI tests also cover malformed/missing/changed headers and legacy cursors. This closes the earlier *restart-induced* equal/higher sequence ambiguity, not a live database replacement while the process stays up, multi-process/load-balanced semantics, or durable downstream application of the snapshot. Every restart intentionally requires resync. No actual backup rollback was induced.

## Commands and observed results

From the exact base, with Node 22.19+ and Docker; use only disposable data. The worker suite never contacts a provider: its adapter's HTTP is in-process fixture traffic and its assertions run against real local PostgreSQL, not a shipped provider entry point.

```sh
npm ci --no-audit --no-fund
npm ci --prefix apps/planner --no-audit --no-fund
bash test/sync/run.sh
docker build -q --target production -t rizzforge:terra-4675 .
mkdir -p /tmp/opencode/terra-tmp
TMPDIR=/tmp/opencode/terra-tmp RIZZFORGE_TEST_IMAGE=rizzforge:terra-4675 bash test/interop/run.sh
node --test test/client/cli.test.mjs
RIZZFORGE_TEST_IMAGE=rizzforge:terra-4675 bash test/terra-resume/grants.sh
```

All commands passed. `test/sync/run.sh` ran the PostgreSQL intent and integrated authority scripts, including the unprinted-when-successful unfenced-late-response assertion, plus Pi 7/7, identity 5/5, sync 6/6, decisions 5/5, and workflow 4/4. The worker script checks a non-superuser/non-BYPASSRLS DB role, rollback/event atomicity, unique reservation, scoped and concurrent claim, approval/device/role/review/evidence/policy mutations, lock ordering, fencing, and late response. These fixtures use constructed Board/identity/approval state; they do not exercise the consent ceremony through HTTP. The real-image CLI interop passed 1/1; synthetic CLI tests passed 12/12; the offline fence/grants smoke test passed. Host default Node was 20.19.6; Node 22.23.5 copied from the prior local production image was prepended to PATH for these runs. The temporary setup material is protected and removed by the runners.

## CI scope inspection

`.github/workflows/local.yml` pins checkout, Node and Go actions by SHA, installs dependencies, runs supply-chain Python unit tests and invokes `npm run test:release -- --profile self-hosted`. `test/release.sh` runs `test/sync/run.sh`, which explicitly invokes both `test/worker/intent.mjs` and `test/worker/authority.mjs`, as well as image e2e, participants, interop, owner recovery and product recovery. Thus the worker DB race suite and real-image resync test are in the configured self-hosted CI path, not merely documented optional commands. This review inspected the workflow and ran the subset above; it did **not** run the whole release profile or observe a hosted CI execution. The workflow cannot establish live provider guarantees or external release gates; those remain blocked/not run.
