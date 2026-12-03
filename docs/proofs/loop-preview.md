# Synthetic Go loop acceptance

`test/loop-e2e/loop.test.mjs` exercises one disposable workspace through the shipped HTTP API: a Go chat, a Go canvas suggestion and explicit owner canvas command, a staged Go plan selecting an unlinked synthetic acceptance artifact, separately inspected graph relation and explicit proposal application, then approval and compilation. It checks that suggestions and plan staging do not write the canvas or graph, that application adds only the selected edge, and that an earlier approved snapshot remains byte-identical. Canvas authorization is an HTTP simulation of the owner action, **not a browser test**. The test uses synthetic SSE through the real Go worker, pinned adapter and broker; it does not call a live provider.

## Reproduce

```sh
docker build --target production -t rizzforge:loop-candidate .
RIZZFORGE_TEST_IMAGE=rizzforge:loop-candidate bash test/loop-e2e/run.sh
node --test test/loop-e2e/synthetic-upstream.test.mjs
```

The runner uses the supplied image without source overmounts. The broker and worker run with `--network none`; the API runs on a Docker internal network, reached through a host loopback TCP relay, and the synthetic transport is test-only. The broker uses a scoped synthetic `any` grant and the transport refuses more than three requests. These controls are not an independent packet-capture or sandbox escape test. Setup material and synthetic keys stay in disposable volumes; cleanup is label-scoped. No screenshots are captured.

## Observed result

[Shipped Chromium walkthrough and screenshot](../../test/loop-browser/README.md): a human selected sources, requested the plan, reviewed its effects, applied, approved, compiled and released wave 1 in the same document without stacked dialogs. The latest screenshot is from production image `643d72c29f74`, built at `56af809`.

The original PR head `b8bb841` returned HTTP 422 at the plan action after passing chat and canvas. The integrated production image built from `e3acaaf` (local config ID `sha256:0d8a6cf7a1cc2c5e042b8d9d8f707afa4bfa4270af6b735ff8cac92d4d80a4a7`) passed all stages: three synthetic requests, exactly one authorized canvas addition, one staged proposal, explicit apply adding one `verifies` edge, a new approval, compilation and byte-identical earlier snapshot. The cancellation/restart suite (`test/loop-planning/shipped.sh`) also passed using that image without application code overmounts. `test/loop-ui/browser.test.mjs` separately passed in Chromium against synthetic HTTP fixtures. Live provider planning and any new deployment were not exercised.
