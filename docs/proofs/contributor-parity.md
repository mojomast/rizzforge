# G3 — deterministic canvas command assistant

Component base: `f2ddcb3cfcf6f40ba42f78d4f72ccd011248431f`. Shipped proof base: `54621265f26ce3a37d1e5e77ce18f2a61dbf2598`. Scope: [Canvas/Islands](../../contracts/contributor.md), [G3 / S2 and S4](../graph-canvas-plan.md), R-STU-01/02 and R-PI-01.

| Canvas action | Deterministic chat surface |
| --- | --- |
| Inspect, focus, export | Local source inspector and keyboard focus; download the authorized normalized JSON. Nothing goes to `canvas/command`. Focus is in the chat inspector, not a shared or cross-island viewport edit. |
| Map move / pin / unpin | `position` with known node ID, bounded coordinates and explicit resulting pin state. |
| Arrange | `arrange` with exactly the unpinned moves suggested by the Map ticket’s `planArrangement`. Both surfaces import the same pinned Dagre adapter. |
| Sketch shapes and arrows | `add` for note, rectangle, ellipse and arrow; arrow endpoints refer to existing elements. |
| Label, move, resize, group / ungroup | `update` with a closed nonempty patch, including null for clearing a group. |
| Remove | `remove` with source ID and visible references for cascaded arrows. |
| Undo | `undo` with the latest eligible receipt ID from the authorized projection. Undo is another preview and explicit authorization, not an implicit action. |
| Promotion / relationship | `promote` or `proposeEdge` with source references, and graph revision for edges. Separate human review and approval; no apply action. |

The bounded request vocabulary and complete action picker are separate from model replies. Every write preview includes the exact JSON, author and referenced objects. A click or keyboard activation of **Authorize and send via Pi** sends that exact object to the same Canvas service used by people. Browser fencing checks scope, capabilities, and graph and presentation revisions; server authority, CAS, receipt replay and semantic validation remain in the existing bridge and service. No automatic retry or rebase. The assistant never reads model output and never accepts executable input or a vendor scene.

## Evidence

With the integrated `apps/studio-client` and its locked dependencies installed:

```sh
node --test test/contributor-parity/parity.test.mjs
PARITY_PLAYWRIGHT=/path/to/playwright-core \
  PARITY_CHROMIUM=/path/to/chrome-headless-shell \
  node --test test/contributor-parity/browser.test.mjs
```

Ticket-only worktree: point `PARITY_STUDIO_DIR` at an overlay containing `parity.jsx`, `parity.css`, the Map ticket's `map-layout.mjs`, and the lead's installed Studio dependencies. Tested with Node 22.23.5, Dagre 3.1.4, esbuild 0.28.2, Playwright Core 1.57.0 and Chromium 143.0.7499.4, Linux, 390×844. Synthetic fixtures only. Four unit cases and one real-browser component case passed: closed payloads across the catalog, canonical arrangement bytes and pins, revision/author/capability fencing, malformed input rejection, no model/cancel writes, exact preview versus posted body, scoped undo UI, out-of-order refresh, conflict without retry, local focus/export, strict same-origin CSP and no external requests.

The component browser harness uses an in-memory bridge. The shipped run below uses the bundled app and the real database.

## Shipped image — 2026-12-03

`rizzforge:contrib-r1`, local image ID `sha256:52cd2f88583973b728f7076d07a3c009355e0156e74006adb678a51252168555`, image under test for `5462126`. Linux x86_64, Docker 26.1.5, Node 22.23.5, Playwright Core 1.53.2, Chromium headless shell 152.0.7977.30, desktop viewport 1440×1280. Fresh loopback installation; owner setup and independently enrolled contributor and observer. The test reads the one-time credential in memory and never logs it. No model call or provider spend.

From the ticket worktree next to `main` (choose a new disposable name and free port on each run):

```sh
../main/infra/pi-test/run.sh start rf-g3-parity-h 17846 rizzforge:contrib-r1
set -a; . "$HOME/.cache/rizzforge-pi/browser.env"; set +a
PARITY_CONTAINER=rf-g3-parity-h PARITY_ORIGIN=http://127.0.0.1:17846 \
  PARITY_CAPTURE=1 node --test test/contributor-parity/shipped.test.mjs
../main/infra/pi-test/run.sh stop rf-g3-parity-h
```

**Result: 1/1 shipped browser test passed.** All eight command kinds went from Chat through exact preview, explicit authorization, real service response, and actor/`via` history. The human Sketch UI sent the same `add` command shape; the Pi picker produced the same command fields and the same normalized element except for its server-assigned ID. The service replayed the original browser key without creating a duplicate. A second enrolled actor wrote after authorization but before the browser request reached the service; the original write returned `409 stale_revision` with no retry or overwrite. Observer human/Pi edits and contributor semantic staging returned `403`; a revoked contributor's previously accepted receipt could not be replayed (`401`).

The interactive Sketch inspector and SVG agreed with saved rectangle geometry and arrow endpoints. Removal cascaded to the connector; authorized undo restored both stable IDs and saved presentation. All rendered React Flow coordinates matched the arrangement projection, including the preserved pin. Promotion and a typed `marker depends_on guide` edge produced open proposals without changing the approved graph. Approval and compiler digests were unchanged, as was the chat thread. Inspect, focus, export and canceled previews made no canvas mutations. No browser page exceptions or off-loopback requests were observed.

[Screenshot: deterministic assistant previewing a planned label edit before authorization](../screenshots/contributor-pi-canvas.png). The displayed identifiers are synthetic actor and element IDs only. No proposal was executed for the screenshot.

**Observed UI gap:** the assistant may preview a `decorative` relationship to a non-artifact Map node; the service correctly returns `404`. The passing typed proposal used two editable work-package endpoints. This ticket does not change the picker or the service. Event-retention recovery, restart durability, and independent release review are separate gates and were not exercised in this run.
