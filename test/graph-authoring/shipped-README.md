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

## Limitations / integration handoff

The post-RED path is unverified and assumes the public radio/button labels shown in the plan; reconcile selectors and compact operation schema with the integrated implementation before treating it as evidence. The test checks staged graph immutability, one turn and provider request, exact graph counts, distinct canvas positions, map titles, separate approval/compilation/release and expected sequential waves. It does **not** yet cover replay, stale-key behavior, unauthorized apply, rejection/follow-up, or audit attribution. Those remain untested; do not mark PR13 acceptance complete on this test alone.
