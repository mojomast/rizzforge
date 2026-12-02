# Independent workflow acceptance review — `391950d`

Reviewed immutable base **`391950d64291a085c39480287c23abfc5cf5e7a9`**, Linux x86-64 kernel `6.12.113+deb13-cloud-amd64`, Node 22.23.5, Docker Engine 26.1.5, PostgreSQL 17 pinned by `test/sync/run.sh`, Bubblewrap 0.12.0 and prlimit 2.41.5. Synthetic data only, no real provider or external scan. This is an independent bounded review, not a release owner's scope decision or full launch sign-off. `docs/acceptance.md` calls for a disposable deployment, two tenants, two browser sessions, external harness and designated real GitHub repository; evidence below has different environments and cannot be combined as if it all occurred in that release environment.

## Gate decisions

| Gate | Verdict | Why |
| --- | --- | --- |
| A03 | **Pending** | HTTP graph rejection and durable approved snapshot, and previously documented draft convergence each have bounded evidence; actual dependency drag rejection plus keyboard and screen-reader paths and the complete combined workshop were not demonstrated at this base. |
| A06 | **Pending, strong local subset passes** | See clause-by-clause below. Do **not** require a provider merge for this gate. Full local sign-off is withheld for direct shipped-entry-point evidence of expired-lease submission denial and explicit observation of no provider inference during the waiting interval, not because GitHub is unavailable. If the owner accepts a narrower behavior-by-code/fixture scope, record that scope decision rather than calling the tracked full gate passed. |
| A09 | **Pending** | HTTP/PG, scope and revocation have substantial partial checks; transport, token issuance, worker/OS trust, backup and diagnostic-secret coverage are not all exercised across two release-deployed tenants. |
| A11 | **Pending** | Local window preview, cap, pause, expiry and local handover pass, but full provider/in-flight reconciliation and handover verification against provider history are not established. Empty external-action arrays are not evidence of reconciled in-flight provider work. |

## A03 — each clause

- **Two users, simultaneous edits, one offline; convergence:** earlier `draft-browser.md` reports two actual browser contexts against an image, offline edits, dropped ACK and restart. It is a prior base/image, not rerun in this pass. Here `test/sync/run.sh` passed 6 sync tests against local PostgreSQL. Distinguish model/server replay from browser ordering.
- **Reorder/duplicate, durable ACK and restart:** sync/model and earlier browser proofs cover portions; browser deliberate POST reversal and abrupt-crash durability were not demonstrated. No claim that every permutation was exercised end-to-end.
- **Sources/objections and cross-project updates:** HTTP promotion retained a `derived_from` source and approved snapshot; the earlier browser proof covers draft isolation. Survival of objections in the complete two-user workshop and cross-project write denial on that exact browser path remain unverified here.
- **Decorative arrow and rejected dependency:** `test/workflow/promotion.test.mjs` passed against real server HTTP and PostgreSQL: reverse `depends_on` rejected, original view/watermark unchanged, decorative edge did not change waves, and historical snapshot survived restart. It uses API calls, not a canvas drag gesture.
- **Keyboard and screen-reader:** earlier draft proof checked focus and Chromium accessibility tree, not the tracked dependency manipulation with a screen reader. Full clause remains not run.

## A06 — each clause and local boundaries

- **Two valid claimants, one winner:** the HTTP workflow used separately enrolled agents and observed 201/409. The production-image journey separately races two enrolled agents. Both use synthetic work.
- **Lease expiry, stale fence renew/submit:** the image journey waits the real 120-second server lease and denies the expired independent lease heartbeat; after resuming the parked attempt it denies heartbeat **and submit** with its pre-park fence. The PostgreSQL HTTP workflow ages the independent lease by a SQL fixture update and denies its heartbeat; stale submit is for the pre-park fence, not that expired independent attempt. `test/board/board.test.mjs` directly rejects expired submit in a domain fixture, not HTTP. To close the direct gap, submit valid-shaped evidence from the actual expired independent lease through the image and assert `stale_lease`, no state/event change, then rerun.
- **Park/checkpoint, slot reuse, restart, answer/replay, same attempt/newer fence:** the image journey exercises these via real container restart, durable PostgreSQL, authenticated HTTP and SSE. Workflow HTTP independently checks the same sequence and ownership of the reservation, with SQL ageing only for its independent lease. Exact outcome of the image run is recorded in the verification section below.
- **Duplicate grouping and snooze:** the workflow groups two distinct decisions on one card without collapsing blockers; actual DB-clock snooze expiry exposes due state without a write, then explicit reopen and answer are replay-idempotent. Restart occurs while parked and snoozed.
- **Distinct scope promotion:** HTTP denies a project-wide answer on the blocking decision. A *separate* artifact-scoped answer in `promotion.test.mjs` becomes an explicitly proposed and separately authorized project reference-knowledge item; unauthorized approval fails and supersession is durable. The promoted text is guidance, not executable policy or permission, and this is not promotion of the same blocking decision. `board/index.mjs` rejects direct project/workspace answer scope. These are the observed semantics, not a claim that an approval automatically changes policy.
- **No provider inference while waiting:** no provider is configured in the local window (`repositoryIds: []`, `mergeMode: none`); its preview preserves both unanswered blockers and its handover reports empty external actions. The decision handlers do not call a provider, and image fallback refuses merge without mutating the project. These are useful bounded observations, but no instrumented provider/network call counter was asserted specifically during the waiting interval. Add a local fail-on-call or monitored egress assertion around park, restart, snooze and unanswered waiting; do not require an actual provider merge.

## A09 — each clause

- **REST/artifacts with tenant switching/reused pool:** `test/workflow/tenancy.test.mjs` passes overlapping artifact IDs, receipts and foreign targets through real HTTP, observing a reused DB backend and scoped RLS. The second tenant is fixture-provisioned via production credential writer rather than a shipped multi-tenant provisioning flow. The test role owns its schema and is not the production split-runtime role.
- **SSE:** the same test checks replay envelopes for each tenant. Earlier participant image proof measured revocation of a live stream; this is not a new cross-tenant live-stream revocation test.
- **WebSocket, worker and token issuance:** sync uses HTTP/SSE; a cross-tenant WebSocket gateway is not established. Worker tests use real DB with synthetic authority and in-process provider, and identity enrollment exercises local credentials, but these do not prove all cross-tenant token-issuance and provider-worker boundaries in a release deployment. Missing or unsupported paths must not be counted by analogy.
- **CSRF, rebind-like Host, forged provenance:** tenancy HTTP tests reject absent CSRF and wrong Host/Origin; authority DB fixture rejects mismatched reviewer-device and signed-consent provenance. They are distinct environments, not a comprehensive forged-provenance attack matrix.
- **Revocation during use:** identity fixture checks lock ordering and workflow rejects replay after device revocation. The earlier shipped participant test checked active SSE closure; no universal timing or every ingress is proved here.
- **Diagnostics/audit/backup secret material and independent boundary review:** workflow checks its captured server output for fixture secrets; this is not a complete diagnostics, audit and backup log review. See `terra-4675.md`: HTTP and administrative SQL roles share a mapped OS user; SQL grants are not process isolation. Full release gate remains open.

## A11 — each clause

- **Known DAG, overlapping blockers, short window, bounded budget and forecast:** the local HTTP workflow builds a two-wave DAG, two overlapping cases, `maxClaims: 3`, known one-minute and unknown effort, and checks low confidence and unknown item rather than silently assigning a duration. The short independent window exercises actual DB-clock expiry; this is a simulated short run, not an overnight production measurement.
- **Preview, answer and release:** initial wave was released and preview showed blockers; individual answers clear those blockers. The test correctly denies wave two while upstream local work remains unsettled. It does not demonstrate a later downstream release after all gates settle, so do not claim that clause complete from initial release alone.
- **Cap, pause and expiry mid-session:** the HTTP test counts fresh claims/fences, denies a further claim at cap, pauses, rejects new work and admits an already-live submission; the separate short-window test denies new work after expiry and preserves an authorized lease.
- **In-flight reconciliation and provider/event handover:** committed SSE revisions and local handover watermark/evidence match. Local `inFlight` and `external.actions` are empty. The separate synthetic worker late-response test is not a window handover against a provider; A11 provider reconciliation remains unverified.

## Standalone synthetic Pi process — independent boundary review

`TMPDIR=/tmp/opencode bash test/pi-process/run.sh` passed **5/5**. The staged worker executes pinned Pi SDK 1.7.0 with deterministic in-memory faux transport, two host-permitted turns and a selected-data-only protocol. A test-only prefixed bundle exercised absent host files/environment/shell/daemon sockets, denied writes and denied TCP/Unix connections before running the same worker; the listeners accepted none. Real worker cancellation while a permit callback was pending, an uncooperative busy-loop deadline, bad seccomp and oversized stdout all failed closed in this environment. This supports the *tested standalone synthetic* boundary only. Root bundle, launcher, selected Node, host callbacks, Bubblewrap, prlimit and kernel are trusted; bundle must be deployment-controlled and read-only. No global cgroup/aggregate scheduler bound, remote cancellation or billing guarantee, kernel escape resistance, live model, or model prompt-injection resilience was demonstrated. The adapter is not wired to durable Pi dispatch, the product image, HTTP or Studio; separate PostgreSQL durable Pi tests use a different in-process synthetic transport. Neither proves the other integration. The local CI release profile does not invoke `test/pi-process/run.sh`; treat it as an explicit environment-dependent separate proof, not an automatic release gate.

## Reproduction and observed runs

```sh
# Node 22.19+; all containers/DBs/credentials below are disposable.
npm ci --no-audit --no-fund
npm ci --prefix apps/planner --no-audit --no-fund
npm ci --prefix apps/draft-client --no-audit --no-fund
bash test/sync/run.sh
node --test test/board/board.test.mjs test/windows/*.test.mjs
node --test test/draft-browser/model.test.mjs
TMPDIR=/tmp/opencode bash test/pi-process/run.sh
docker build -q --target production -t rizzforge:terra-391950d .
mkdir -p /tmp/opencode/terra-tmp
TMPDIR=/tmp/opencode/terra-tmp RIZZFORGE_TEST_IMAGE=rizzforge:terra-391950d bash test/e2e/run.sh
```

`test/sync/run.sh` passed: workflow **4/4**, decisions **5/5**, sync **6/6**, identity **5/5**, synthetic durable Pi **7/7**, plus PostgreSQL intent and authority fixture scripts. It launches real `apps/api/server.mjs` processes with a disposable Docker PostgreSQL, not the product container; second-tenant credential insertion and lease-age SQL are fixture operations. The separate board/window domain fixture run passed **18/18** including expired-lease submit rejection. The draft model tests passed **2/2** after installing the draft-client dependencies; an initial run failed because `yjs` was not installed. `test/pi-process/run.sh` stages a fresh bundle, downloads locked dependencies at build time with scripts disabled, then runs the five local sandbox cases; its probe bundle is test-only.

The production image was `sha256:7594d1eed722e9905fdeb16b21bd4912837e62f10c92df1e5781ac5ecdb4cd55`; the shipped-image journey passed **1/1** after about 121 seconds, and review checks passed **6/6** (two isolated fixtures and four anonymous HTTP denials). Host Node 20.19.6 was not used: Node 22.23.5 copied from a prior production image was prepended to PATH. Tests remove disposable credentials; no screenshots were captured. A full release profile and the complete release environment were not run.
