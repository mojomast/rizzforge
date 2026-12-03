# G3 — deterministic canvas command assistant

Base: `f2ddcb3cfcf6f40ba42f78d4f72ccd011248431f`. Scope: [Canvas/Islands](../../contracts/contributor.md), [G3 / S2 and S4](../graph-canvas-plan.md), R-STU-01/02 and R-PI-01. This is component evidence, not an integrated release qualification.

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

The browser harness uses an in-memory bridge, not the shipped app or database. S2/S4 across disposable authenticated actors, actual receipt replay, server denial/CAS, persistence, and independent release review remain integrated gates. No provider credentials or remote provider writes were used.
