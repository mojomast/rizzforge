# Independent A06 local sign-off — `3fe62b5`

Base **`3fe62b5ed6d74b3f891a726808eefb4d059a538d`**, reviewed in `/tmp/opencode/rf2-terra`; Linux x86-64 kernel `6.12.113+deb13-cloud-amd64`, Node 22.23.5, Docker Engine 26.1.5, Bubblewrap 0.12.0, PostgreSQL 17 pinned by the test scripts. Synthetic data and disposable local credentials only; no live provider, real repositories or screenshots. Independent review is this Terra lane, not the original test author.

## Verdict: A06 **pass for the self-hosted local profile**, not release topology

The two evidence gaps identified in `terra-workflow.md` are closed for the bounded profile by the new instrumented image journey:

1. **Actual expired-lease submit:** the original claimant parks with a checkpoint and uses its freed slot on independent work. The running image's real DB clock expires that lease, with no SQL ageing or reassignment; heartbeat and a complete synthetic evidence submission from that lease both return `409 stale_lease`. Card projection and event watermark remain unchanged. The same evidence later succeeds on the live resumed sibling, providing a positive validity control; the stale pre-park fence is also rejected. This is stronger than the prior expired-submit domain fixture.
2. **No inference during the unanswered local wait:** the read-only preload wraps the installed API process's pinned Pi SDK `Agent.prompt` and `continue`. On each of two boots it actually invokes the shipped `createPiAdapter` with an in-memory faux provider; the validated positive control must reach that transport once. The private fixed-label ledger admits exactly those two boot/prompt/completion sequences at park, restart and after the lease-length unanswered wait including snooze expiry/reopen. Resume remains `decision_pending` until a human answers. This observes SDK invocations, not merely an unused provider stub. It is an instrumented API process, not a packet capture or proof for an independently launched Pi worker or a different inference path; the default product image runs no such worker. No live model is asserted.

The same image journey races enrolled claimants, checks checkpoint/park and slot reuse, restarts while parked, replays the event, records exactly one human answer and replays its receipt, and resumes the same reservation with a newer fence. Duplicate grouping and independent scope promotion are covered separately by the real HTTP/PostgreSQL workflow rerun: two blockers retain distinct state and DB-clock snooze expiry; a distinct artifact answer requires an explicit knowledge proposal and authorized approval. This is reusable project guidance, **not** an automatic workspace policy, and it is a separate case from the blocking decision. The combination satisfies A06's local clauses; it does not require a provider merge. These tests are not a published image, two-host release-environment proof or acceptance of A03/A09/A11 or A07. Human-owner release decisions remain separate.

## Restricted Pi + durable wallet, commit `18c3645`

Inspected and reran the integrated opt-in `createDurablePi({restrictedRuntime: {bundleDir}, ...})` path from `18c36451b7bd458c3cfc19553040b424f37e3155`, which is included in this base. `test/pi-process/run-wallet.sh` passed **5/5** restricted-mode tests/subtests plus **7/7** separate existing in-process durable Pi tests/subtests. It uses a staged synthetic Pi worker, isolated local PostgreSQL on a private socket, a non-owner runtime SQL role without RLS bypass, and in-memory faux model traffic, not a live provider. The positive case exercises real sandbox + PostgreSQL reservation, actor/trace/base-revision provenance, valid proposal, refund and exhaustion; other cases cover host veto, stale selection, missing bundle, wallet profile separation, one-worker dispatch slot, cross-pool cancellation and deadline while the second host permit is held, child cleanup and no late settlement or refund. A test-only prefixed bundle additionally checks the DB socket is unavailable from the child. There is no modeled remote cancellation or billing guarantee.

This supersedes `terra-workflow.md`'s statement that the synthetic sandbox and durable wallet had not been integrated: they are integrated **in this opt-in internal fixture profile**. It does not make that profile part of the production HTTP/Studio path, prove a real model/provider or attest a trusted deployment bundle. The launcher, bundle, kernel and host authorization/validation callbacks remain trusted; the service needs an external aggregate concurrency bound. The sandbox has no automatic fallback. A04 remains blocked.

## Reproduction and limits

```sh
# Node >=22.19; Docker, local cached pinned PostgreSQL, bwrap/prlimit and C compiler.
docker build -q --target production -t rizzforge:terra-a06-3fe62b5 .
mkdir -p /tmp/opencode/terra-tmp
TMPDIR=/tmp/opencode/terra-tmp RIZZFORGE_TEST_IMAGE=rizzforge:terra-a06-3fe62b5 bash test/e2e/a06-run.sh
bash test/sync/run.sh
node --test test/board/board.test.mjs
TMPDIR=/tmp/opencode bash test/pi-process/run.sh
TMPDIR=/tmp/opencode bash test/pi-process/run-wallet.sh
```

The built production image was `sha256:456aa489d33b0f9b67e1b443d49a29ffd81658532bdd9cd773a72e985443da1c`; the instrumented journey passed **1/1** in about 121 seconds and printed both expected stale-write and Pi-control diagnostics. The DB workflow rerun passed **4/4**; its companion identity **5/5**, sync **6/6**, decision **5/5**, in-process Pi **7/7**, and PostgreSQL worker scripts also passed. The board domain fixture passed **7/7**, and the standalone Pi sandbox negative/positive suite passed **5/5**. The test runners use fresh disposable resources and remove their private temporary setup data. Host Node 20.19.6 was replaced on PATH by Node 22.23.5 copied from an earlier production image. The image journey uses the same production image entrypoint but injects the test-only read-only observer via `NODE_OPTIONS`; it is not unmodified runtime evidence. The prior `391950d` ordinary uninstrumented image journey passed separately in `terra-workflow.md`; no later ordinary image journey was rerun in this review. The workflow script launches real local API processes and PostgreSQL but its second tenant and lease ageing include fixture operations. `test/release.sh` includes the ordinary journey and DB workflow, but at this base does not invoke the instrumented A06 runner or restricted wallet runner; retain the above explicit checks until CI wiring or an equivalent gate is adopted. No full release profile was run here.
