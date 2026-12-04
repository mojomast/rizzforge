# PR16 shipped scale acceptance (synthetic, offline)

This is generated test traffic, **not the original provider capture and not evidence of a live provider**. The fixture emits 1,173 synthetic SSE frames (165,313 bytes including DONE), most of them reasoning, with a >2,048-byte visible JSON plan, 2,713 synthetic completion tokens and 43 operations. It creates seven each of requirements, acceptance criteria and work packages, with 22 edges and four dependency waves of 1/2/2/2. The test uses a fresh production-image API, real worker, adapter and broker, and a foreground visible Chromium session. Only the upstream transport and local grant are fixtures. Both worker and broker containers have no network; browser foreign requests are blocked. No screenshot is taken. Synthetic grant output cap is 8,192, with request and cumulative allowances covering the full worst-case reservation.

Run twice independently, from the repository root, using Node 22, Docker, Playwright, Chromium and a display (or Xvfb):

```sh
docker build -t rizzforge:plan-scale-candidate .
for pass in 1 2; do
  RIZZFORGE_TEST_IMAGE=rizzforge:plan-scale-candidate \
  CONTRIBUTOR_PLAYWRIGHT=/absolute/path/to/playwright/index.mjs \
  CONTRIBUTOR_CHROMIUM=/absolute/path/to/chromium \
  xvfb-run -a bash test/loop-browser/run.sh plan-scale || break
done
```

Every invocation creates and deletes its own labelled containers, volumes and internal network. Test checks staged isolation, one plan call and one browser apply, typed creation receipt, UUIDs, replay and stale behavior, endpoint integrity, canvas, map and compiler waves. Manual creation and hidden-tab regressions remain in their existing suites; this runner does not replace them.

## Observations and limitations

Two preliminary attempts on Node 20 and Chromium 138 failed before dispatch because the plan button remained disabled. On a clean build of `75e1dc4` and the supported Node 22 runtime, the explicit turn reached the broker and failed `go_grant_denied`: the old policy would not accept the fixture's 8,192-token grant. The [offline prefix replay](relay-evidence.md) then isolated the separate visible-text failure after a budget-only override.

**Integrated GREEN, 2026-12-04:** Two independent disposable runs with the product tree in `b377e8e`, local production image ID `sha256:89974b0a3eba05963bee38cd08683f965bdf972c02dc69c255aa2db883fe008d`, Node 22.19.0, Docker 26.1.5, Playwright 1.57.0 and Chromium 143.0.7499.4. Both used `Page.bringToFront` and verified `document.hidden === false`. Each staged the entire 43-operation batch with one explicit synthetic turn and applied it with one owner click; the agent's write was refused and same-key replay returned the identical typed receipt. The draft had 21 distinct UUID nodes, 22 typed edges and no missing links. After separate approval the compiler returned four waves: 1/2/2/2. No repair, automatic retry or post-apply wiring was needed. The manual dialog, hidden-state and original graph-authoring browser regressions also passed on this image. These runs do not measure live reasoning latency, model quality or spend.
