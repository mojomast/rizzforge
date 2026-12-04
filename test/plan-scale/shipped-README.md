# PR16 shipped scale acceptance (synthetic, offline)

This is generated test traffic, **not the original provider capture and not evidence of a live provider**. The fixture emits 1,173 synthetic SSE frames (164,445 bytes including DONE), most of them reasoning, with a >2,048-byte visible JSON plan, 2,713 synthetic completion tokens and 43 operations. It creates seven each of requirements, acceptance criteria and work packages, with 22 edges and four dependency waves of 1/2/2/2. The test uses a fresh production-image API, real worker, adapter and broker, and a foreground visible Chromium session. Only the upstream transport and local grant are fixtures. Both worker and broker containers have no network; browser foreign requests are blocked. No screenshot is taken. Synthetic grant output cap is 8,192, with request and cumulative allowances covering the full worst-case reservation.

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

On 2026-12-04, two independent disposable runs against the locally available `rizzforge:graph-pr14-final` image (`sha256:06c3d8b4efac6e8fffe112888bb1d7c26cb5942fcad1857c0354b819b2b184dd`), Docker server 26.1.5, Node 20.19.6, Playwright 1.56.1, Chromium 138.0.7204.0 and Xvfb, both failed before dispatch: the Plan button stayed disabled after filling the composer. Thus these are **setup/UI failures, not a demonstrated scale-specific RED**; neither 43-operation apply nor later assertions ran. An earlier attempt with Chromium 153 crashed the page. The image was locally available and is not established as a build of this ticket's base. Node 20 is below the documented Node 22 environment. A proper base-image RED and two clean final-image passes remain outstanding. No live API, provider, real capture, or release claim is made.
