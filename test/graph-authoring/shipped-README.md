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

## Integration results

Passed on Linux x86-64, Docker 26.1.5, Node 22.19.0, Playwright 1.57.0 and Chromium 143.0.7499.4. The production image built from `8f7fc60` had local image ID `sha256:ab16e5a0b85257db91dcc1972bb8fe07ec2a4dfe05e9f83c3034f12ee6bdf04a`.

| Spec tests | What passed |
| --- | --- |
| 1, 9 | In visible Chat, one **Plan with Pi** request staged one batch without changing the empty graph. One **Apply plan** click created 1 requirement, 4 criteria, 4 packages and 11 typed edges. No authoring dialog opened. Studio showed nine distinct positions; the Project map showed the artifacts. Separate approval, compilation into four dependent waves and release of the first card succeeded. |
| 2, 3, 7 | A real enrolled agent could not apply the open plan. Replaying the actual owner's HTTP body and key returned the first receipt. A fresh key was stale; a separate graph edit invalidated a second open bundle without changing any artifact or edge on failed apply. SSE identified the human actor, nine artifact updates and exactly one `graph.plan.applied` for the proposal. |
| 4, 5, 6, 8 | `node --test test/graph-authoring/{domain,wire}.test.mjs` covers cycles, same-wave owned-path collisions, endpoint types, unknown dependencies, capacity, unsafe text, closed operation fields, and refusal of a graph frame on a plain Ask or legacy planning turn. Those are domain and protocol tests. |
| 10 | Rejecting the second proposal and previewing repair made zero provider calls. A third **explicit** request included the exact selected ID, revision and rejection reason. The new proposal cited the rejected proposal; neither staging nor rejection changed the graph. |

`test/graph-authoring/manual.sh` separately verifies the required work-package fields, dialog transitions and deterministic sheet labels in the production browser. `test/findings-shipped/run.sh` and the original `test/loop-browser/run.sh` also passed with the integrated image.

**Limits.** Fixture text, usage and rates are synthetic. These results do not establish live plan quality, account entitlement, or the cause of the operator's earlier `go_invalid_usage`. Missing or contradictory usage remains a failure; a verified receipt and an invalid graph are separate outcomes. No production install, real key, or GitHub release/merge dispatch was used.
