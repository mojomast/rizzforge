# PR13 shipped browser probe (synthetic, offline)

The fixture starts the production image, real HTTP app, worker, adapter and broker; only the broker's upstream transport is synthetic. The worker and sidecar have no network; the app is on an internal network behind a loopback relay. No live-provider result is claimed. The fixture emits a compact graph response with nine creates and eleven edges. The project and grant are disposable and synthetic. Foreign browser requests are blocked. No screenshot is produced.

Reproduce from the repository root, with Node 22, Docker, Playwright and Chromium installed:

```sh
docker build -t rizzforge:graph-authoring-candidate .
RIZZFORGE_TEST_IMAGE=rizzforge:graph-authoring-candidate \
CONTRIBUTOR_PLAYWRIGHT=/absolute/path/to/playwright/index.mjs \
CONTRIBUTOR_CHROMIUM=/absolute/path/to/chromium \
bash test/loop-browser/run.sh graph-authoring
```

## Baseline RED

2026-12-03, base `3c64e208e6dc45b17a229cd806ab67a3efd942b5`, image `sha256:fad21064a8c068ff73ca653fe2543c6c60cecf0c3b525589331d06c55d08976b`, Docker server 26.1.5, Node 22.23.5, Playwright 1.61.1, Chromium 153.0.8010.12, Linux x86-64: the test reached the foreground visible empty-project chat and failed waiting for the `Plan with Pi` radio. This is the expected pre-feature RED, not a successful plan turn. The compile/map checks were added after this RED and were not executed. Full TAP is local at `/tmp/opencode/graph-authoring-baseline.tap` (not a portable evidence artifact).

An incremental baseline rerun, using the same image and environment, first enrolled a real synthetic agent, reached the visible empty-project chat, and failed on the agreed `Plan with Pi` **button** (absent on baseline). Local TAP: `/tmp/opencode/graph-authoring-incremental-red.tap`. This is also a pre-feature RED; the extended path was not reached.

## Limitations / integration handoff

The post-RED path is unverified. It is designed to test an open proposal against an enrolled agent, capture the real browser apply body and idempotency key, replay the receipt, reject a fresh-key repeat, and inspect ordered events. It then separately approves, compiles and releases, stages a second selected-source proposal, makes a genuine intervening graph mutation, tests stale rejection, rejects the proposal with a reason, and previews repair without another provider request. The fixture allows at most two synthetic chat calls. It checks the selected source ID and title and one unselected title in the preview, but does not independently prove every selected source revision or a dispatched repair turn.

Integration assumptions to reconcile: compact `ops` schema and work defaults; `baseRevision` and event subject; the proposal-card rejection labels and `/reject` route; and preview input `{text, artifactIds, rejectedProposalId}` with `{text, sourceIds}` output. The plan does not specify all of those transport shapes. No integrated run, release evidence, provider evidence, or successful audit/provenance assertion is claimed. The event test asserts actor, proposal subject, and ordered artifact updates, not a full audit record. Do not mark PR13 acceptance complete on this test alone.
