# T09 — Docker journey: release, parked recovery, exact-head fixture review

Base: `adf86e414f69b2e815aa274138111cb8986e58b5` (`lane/journey`). The journey uses the shipped Dockerfile entry point, HTTP on a loopback port, and the image's PostgreSQL runtime. It does not seed rows, edit database state, change the server clock, or import server modules into the client. All workspace, device, evidence, and repository identifiers are synthetic. No GitHub credentials, configured repository, or real GitHub traffic are involved.

## Reproduction

2026-12-02, Linux x86_64, Docker client/server `26.1.5+dfsg1`, host Node `22.19.0`, npm `10.8.2`. The locally built `linux/amd64` image used for this run was `sha256:fc361e03b649a63a153202041ae8c4a4269d1cd77adc73c239e687d1ec2dd58b` (container Node `22.23.5`, PostgreSQL `17.12`). Use Node >=22.19 and a disposable test deployment:

```sh
docker build -q -t rizzforge:t09-journey-adf86e4 .
export RIZZFORGE_TEST_IMAGE=rizzforge:t09-journey-adf86e4
npm ci && npm run test:e2e
```

Result: exit 0, six review harness tests and one Docker journey passed; zero failures or skips. The journey test took 121.24 seconds, including real lease expiry. `git diff --check` and `node --check` on both journey modules also passed.

The existing runner allocates a unique container/volume and cleans up its own resources on exit. The journey checks the runner's container name, `/data` volume and loopback binding before restarting the inspected container ID. It retains device keys and credentials in memory, besides the runner's private temporary setup-token copy. Docker logs are captured privately and checked against fixture credentials in `finally`; neither raw logs nor credential-bearing replies are printed in TAP failures. Cryptographic enrollment follows [T01](t01.md) with distinct Ed25519 keys and independent browser-cookie/API-bearer sessions. The local-process harness models the separate approval handoff; this is not a two-host or Tailcat proof.

## Coverage and remaining gates

| Acceptance / requirement | Expected and asserted in the journey | Remaining gate (integrator) |
| --- | --- | --- |
| A01 / R-OPS-01, R-ONB-01 | One of two concurrent redemptions succeeds; later replay is denied. The original owner session, workspace and approved snapshot survive `docker restart` on the same volume. The runner checks fixture logs for known secrets. | Published-image and second-host isolation/authorized forwarding not run. |
| A05 / R-PLAN-01 | Actual Studio approval and compile create two waves. Simultaneous wave-one releases with distinct request keys return the same two cards; wave two remains blocked by unfinished prerequisites. | Canonical permutations and malformed dependency/gate fixtures are outside this Docker journey. |
| A06 / R-BOARD-01, R-MC-01 | Two enrolled agents contend for the same revision; only one claims. Only the live claimant can checkpoint. Park frees the claimant's slot for independent work, persists the reservation/checkpoint and owner decision across restart, and replays the same committed SSE events. An authorized attempt-scoped answer emits one decision event, including on retry; broader implicit scope is denied. The independent lease expires on the server clock (the claim event and lease deadline are 120 seconds apart); stale renew/submit fail, and resume advances the original attempt's fence. | Duplicate grouping, snooze/escalation, explicit reusable policy, and provider-inference behavior while waiting are not proven here. |
| A07 / R-GH-02, R-MC-01 | A separately enrolled and assigned human reviews a synthetic repository/PR submission. Unassigned review, submitter review, mismatched head and mismatched digest are denied. Matching review makes the card `merge_eligible`. A well-formed tuple presented by an owner with `merge:authorize` gets `501 capability_unavailable`; card state and project event watermark do not change. | The integrated dispatcher lacks a wired provider merge handler at this base. The 501 is fallback evidence only; provider CI identity, head/base comparison at dispatch, repository rules, approval revocation, actual merge and ambiguous outcome reconciliation are not proven. R-MC-02 unattended workflows not run. |
| A12 / R-OPS-01, R-BOARD-01, R-GH-02 | Empty data volume through setup, plan, work, parked restart recovery, and exact-head fixture review using the shipped entry point. | No accepted real PR. Upgrade, interrupted worker and intent recovery, quarantined backup restore/timings, load, accessibility and release artifacts/signatures need separate evidence. |
