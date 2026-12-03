# Studio and Mission Control browser slice (T03/T07)

Owned paths: `apps/web/{index.html,app.js,style.css}`, `test/ui/`, and this proof. Lane base `e2e8474c94129d9bbad293786bf677d70ba74633`; API inputs inspected at `690622b`, composed board at `5b54513`, identity at `c6de24f`, and sample compatibility correction at `19fccc7`.

## Reproduction

Open `/setup` on a clean local deployment and use the locally retrieved setup credential. For the synthetic journey, name the project **Night garden**, then explicitly choose **Load Night garden demo** before adding any notes. In Studio inspect **A garden after dusk**, request the deterministic Pi fixture, review its source and base revisions, then apply. Approve the specification, reopen the frozen snapshot, and preview the plan. Inspect the server-supplied wave order and the pilot's prerequisite links, then release Wave 1. In Mission Control inspect the marker-finish decision and the illustrative review's exact head, base, and checks.

## Evidence and limits

| Case | UI portion | Evidence / remaining gap |
| --- | --- | --- |
| A01 | Session gate and owner setup | Browser fixture pass; terminal setup credential lifecycle and restart are entry-point responsibilities. |
| A03 | R-STU: keyboard operable typed graph, text equivalents and source links | Browser fixture pass; simultaneous/offline drafts and layout editing are not surfaced here. |
| A04 | R-PI/R-SPEC: deterministic proposal with actor and revision metadata, literal text, explicit apply/approval, digest-addressed snapshots | Browser fixture pass; real Pi/provider, Markdown export and discovery of historical snapshots not covered. Historical baselines already used by a plan can be reopened from that plan. |
| A05 | R-PLAN: render manifest waves without compiling or reordering in the browser, release with exact plan digest/revision, display blocked release | Browser fixture pass with supplied waves; compiler and durable releases require integrated evidence. |
| A06 | R-MC: present decision evidence and submit a scoped answer | Browser fixture pass for a card-targeted decision. The integrated sample's artifact-only decision has no answer scope accepted by the v1 schema/board; it is labeled informational. Studio's server projection at `19fccc7` exposes only ready cards, so this UI reports visible cards, not all work. |
| A07 | R-MC: read-only exact-head fixture | Browser fixture pass for visible label and untruncated SHA; live provider evidence, eligibility and merge authorization not covered. |
| A12 | Focus/keyboard and small viewport spot check | Chromium fixture pass; full accessibility review and release/recovery not run in this lane. |

Run from the repository root with Node v22.19.0 and an existing Chromium binary (tested on Linux x86-64, headless Chromium `138.0.7204.0`):

```sh
node --check apps/web/app.js
node --check test/ui/fixture.mjs
CHROMIUM_BIN=/path/to/chromium node --test test/ui/browser.test.mjs
```

The test uses Node's built-in WebSocket client and starts a disposable loopback fixture, not the product backend. It validates request payloads and mutation headers, skip-link focus, modal dismissal/focus restoration, keyboard selection, literal proposal text, snapshot read, wave order, a blocked release, ready card display, decision input names in Chromium's accessibility tree, and mobile-width reflow. A browser pass here is fixture evidence only. Integrated captures are separate.
