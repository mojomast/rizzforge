# A04 / R-PI-01: Pi live-test readiness rehearsal

**Result: offline rehearsal passed; live dispatch disabled and not run.** This change establishes a fixed synthetic profile, exact accounting and an operator gate for a future approved test. It does not enable provider traffic in the worker, HTTP, or Studio. It does not prove real billing, metering, or the full A04 workflow (including R-SPEC-01 and R-STU-02). No provider, endpoint, credential, or real spend was used.

## Run the rehearsal

From the repo root (Linux x86-64 kernel `6.12.113+deb13-cloud-amd64`, Node `20.19.6` for these dependency-free commands; the product's Node requirement is unchanged):

```sh
env -i PATH=/usr/bin:/bin node infra/live-tests/pi/rehearse.mjs offline
env -i PATH=/usr/bin:/bin node --test test/live-pi/envelope.test.mjs
env -i PATH=/usr/bin:/bin node infra/live-tests/pi/rehearse.mjs live  # exits 78, no dispatch
git diff --check
```

Base: `bdd33952def2908a040b446cecad971de649b9e4`. Eight tests passed. The offline command emits deterministic JSON with only fixture IDs and bounded numerical/event evidence (stdout SHA-256 `2b01f79b3c86244b11ef2188e8642193824586a2072fe2f6d5a2d7f4325224cb`). The profile SHA-256 (`83a239eef349618a6d53d0d7756b135afd4e610907c0f597237ae737442b05ba`) identifies its exact in-code terms, not approval or attestation. The `live` mode always returns `pi_live_dispatch_disabled`, even if given approval-shaped arguments. No runtime configuration or transport injection is accepted by the command. Independent review of the deployment boundary is an integration gate, not part of this evidence.

| Case | Handoffs | Meter evidence (uncached input / output / cache read / cache write tokens) | Reserved → charged (µUSD) |
| --- | ---: | --- | ---: |
| Completed | 2 | turn 1: `1000 / 20 / 0 / 256`; turn 2: `500 / 90 / 900 / 0` | `40960 → 5875` |
| Cancel before first handoff | 0 | No report, not four measured zeros | `40960 → 0` |
| Cancel after second handoff, before its response | 2 | Only turn 1 report accepted; turn 2 response and terminal update ignored | `40960 → 40960` (billing uncertain) |

Starting wallet: `46835` µUSD; remaining: `0`; actual spend: `0`. No repeat of either turn is permitted. After ambiguous cancellation, the rehearsal refuses even a new invocation pending reconciliation. Tests separately cover an actual budget denial, admission and concurrency limits, fractional price rounding, unknown versus zero usage, invalid/over-limit reports, timeout and lost responses. Meter values are read from **synthetic final report events**, not estimated from text; no live or SDK-supplied input/cache measurements are claimed.

### Accounting boundary

- The profile permits one active invocation, at most four admissions, and at most two handoffs per invocation, with no retries. All billable input, including cache reads/writes, shares a `4096` token cap per turn; output has a separate `768` token cap. Usage lots must be nonnegative integers in bounds, with all four fields present and disjoint. No unmetered fees or fifth price category are modeled.
- Rates are integer µUSD per million tokens. Price each turn as `ceil(sum(tokens × rate) / 1_000_000)` in integer arithmetic, then sum. Reserve both turns before any handoff, pricing every possible input token at the highest of the three input/cache rates, and all allowed output at the output rate. Here the worst turn costs `4096 × 3.125 + 768 × 10 = 20480` µUSD. The wallet never allocates more than its starting value. A fully completed invocation releases the difference from the validated charge. A pre-handoff cancel releases the full reservation. From the **start** of handoff (not ACK) onward, cancellation, timeout, loss, or unusable usage retain the full invocation reservation and latch a stop. Late events do not settle, refund, or authorize another turn.
- This is a single-process model. Timeout/loss are injected events, not OS deadline or crash tests. It cannot enforce actual token caps or limit a provider invoice. The hard local bound only means what it says if the production transport enforces the priced limits before sending, accounts for every billable category and does not retry. A usage overage detected after send is an incident, not enforcement.

### Reused worker evidence (not rerun by this rehearsal)

[Durable controls](pi-controls.md) cover PostgreSQL queue/admission, reservations across pools, fenced cancellation and late settlement, scope and revisions, and no replay of an abandoned claim. [Isolated worker proof](pi-process.md) covers real pinned Pi SDK turns using a faux transport, process teardown, denied egress, durable cancellation and expiry across pools. These remain the evidence for those behaviors. The durable wallet is **output-token-only**, not the monetary ledger above; the isolated worker is deliberately networkless. This rehearsal is not connected to either or to any shipped entry point.

## Owner approval and live-run gate (not implemented)

Keep dispatch disabled until the workspace owner, provider billing owner and release approver have approved **one exact deployment and profile** in an authorized private change record. Missing, expired, revoked or mismatched approval means do not run. A fixture ID, digest, environment flag, or this proof is not approval. Require all of the following in the record:

| Required binding | What the owner records |
| --- | --- |
| Authority and scope | Approval/change ID; workspace owner ID, provider billing owner ID, release approver ID; accountable operator/actor ID; workspace, project and room IDs; registered disposable test scope, synthetic-only allowlist and exact case IDs; start, expiry and cleanup deadline in UTC. |
| Immutable deployment | Release commit, application/image and provider adapter/broker digests, deployment/profile IDs and profile digest; provider account/project ID, provider and exact model revision, single HTTPS endpoint and region; dedicated credential **binding ID** and scope, never its value; approved data residency/retention policy. No alternate model, endpoint, routing, or ambient credential discovery. |
| Hard limits | Non-resetting workspace/run wallet in integer µUSD; dedicated provider account/project hard spend ceiling and current available allowance; fixed currency/rate-card version, validity window, rate/rounding for each exclusive meter and upper bounds for fees/taxes/minimums/any other charge. Specify worst per-turn and per-invocation reservation, total admissions/requests and concurrency, queue/turn/run/stream limits, body/context/response bytes, inclusive billable input and output token maxima, and **zero retries** at each layer. Sum of worst-case planned cases, including uncertainties, must fit the approved wallet and available upstream ceiling. The fixture's amounts and prices are not defaults. |

Before implementing the live entry point, independently review deny-by-default egress via a separately isolated, credential-bound broker; pin endpoint/TLS and deny redirects, proxy fallback, private/metadata destinations and unintended DNS paths. Prove actual would-send input counting, including system prompt, tool results, conversation history and any provider-side additions; enforce provider-side output and byte caps and verify cache semantics, all billing classes and authoritative final usage. A spend alert or delayed/soft quota is not a hard ceiling. If there is no enforceable dedicated upstream ceiling or no defensible worst-case bound, do not run. Disable SDK, broker, proxy and job retries/fallback, apply deadlines through every hop, and verify isolation with negative tests. Use a durable currency wallet with atomic reserve-before-send and a restart-safe handoff fence; ambiguous sends retain full charge, stop dispatch and require owner reconciliation. No reset/regrant or replay as part of this test.

### Command and evidence protocol after approval

Proposed operator command contract for the **future reviewed entry point**, not a working provider command on this commit:

```sh
# APPROVAL_RECORD: protected immutable record path, contains IDs and limits, no secret values.
# The reviewed deployment binds the credential separately; do not pass it as CLI/env output.
umask 077
node infra/live-tests/pi/rehearse.mjs live --approval-record "$APPROVAL_RECORD" > "$RUN_EVIDENCE"
```

Today that exact command exits 78. After the implementation is reviewed, the operator must run the offline tests and negative deployment preflight first, check the private record/expiry, pinned release, egress, balance, and log allowlist, then execute the approved case order once in the isolated deployment. Verify that a completed invocation records all four usage lots per turn and the actor/selected revisions; check typed source-linked preview, human apply, approval/export by digest and historical reopen. Probe stale apply, unsafe output, exhausted wallet, queueing and provider failure with approved cases. Check pre-handoff cancellation produces no request, and do the post-handoff cancellation or response-loss test last (or give it a separately approved allocation); confirm that no late response stages a proposal, releases charge or triggers a retry, even if the upstream request continues. Stop on any unknown meter, overage, transport/authority mismatch or uncertainty. Cancel/disable local dispatch and reconcile against dedicated-account provider evidence; local cancellation is not proof of upstream cancellation or zero billing. Unknown invoice totals remain unknown, not zero.

Capture allowlisted records only: UTC run window, release/profile/approval IDs or digests, case IDs and pseudonymous correlation IDs (provider request ID only in restricted reconciliation records), event order and relative timings, source revision numbers and reviewed/export digest, handoff and upstream request counts, retries, validated usage with its source per turn, wallet before/reserved/charged/after in integer µUSD, provider charge/ceiling or unknown status, cancellation boundary, late-event and fence outcome, and operator/reviewer decision. Use a private run evidence file and reconcile local counters independently of provider dashboard/invoice timing. Publish only reviewed redacted summaries and evidence digest; do not capture raw requests/responses, headers, credential material, full endpoint URLs, prompts, artifact content, stack dumps, or screenshots containing private data. Verify evidence is redacted before attaching it to any release report.

**Still blocked:** approved live IDs/limits, the live CLI, provider account/binding and broker, verified metering and spend enforcement, durable currency accounting, deployed live worker/Studio preview and reviewed apply on the same live path, and real-provider A04 evidence. Leave live dispatch disabled until those gates are met.
