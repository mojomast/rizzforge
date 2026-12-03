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

On source base `b8bb8418660c8f1ae00c94b08ec79a6c8a3117d9`, Node 22.19.0, Docker server 26.1.5+dfsg1, Linux x86-64 6.12.113+deb13-cloud-amd64, the production image built from that base (`sha256:488a66b91d3809b7b9908c5e7c2b986c1aea8455367ce4a3dd866859308cdcd6`) passed the test's synthetic chat and canvas stages but returned HTTP 422 for the plan action: this base does not include the new plan seam. The test **failed** and did not reach plan apply, approval or compile. The synthetic SSE unit test passed. The integrated planner candidate/image has not been supplied or tested in this worktree. Run this test against the exact integrated release image before claiming that the complete loop passes; no live-provider operation is established by any synthetic result.
