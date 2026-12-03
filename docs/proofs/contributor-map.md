# Contributor map / sketch: shipped verification

**Strict recovery rerun passed** after excluding the unsupported local file pickers from the Sketch bundle. Lead built production from the Git archive at `7b20d3e` (`sha256:7353f934a018936b5e172dd7dc3af651c6199566bc1205c4c6e70ac614aad870`) and ran `bash test/contributor-map-browser/run.sh` in Chromium 152. All S2/S3 assertions in the r4 section below passed, including the zero-uncaught-exception check, in 28.5 s. Earlier runs are retained below to document the failure and the scope of each fix.

Base tested: `98ad046` (production Docker target built from this worktree). Contract reference: the integrator's `contracts/contributor.md` T0; that contract is not present in the tested base. This is **not a G4 S1–S5 acceptance pass**. No integration image was available for this run.

## Reproduction

From the repository root, with Docker available:

```sh
docker build --target production -t rizzforge:map-proof-98ad046 .
RIZZFORGE_TEST_IMAGE=rizzforge:map-proof-98ad046 bash test/contributor-map-browser/run.sh
```

On 2026-12-03, Docker server 26.1.5+dfsg1, host Node v20.19.6, production image Node 22 (Dockerfile pinned), the command **failed**, as expected for the pre-integration base: `contributor canvas projection: HTTP status 404 !== 200`. Before that failure the shipped entry point started in a fresh loopback-only disposable container and volume; synthetic owner setup, actual contributor and observer device invitation/enrollment/activation/session exchange, sample graph creation, graph approval, immutable snapshot read, and baseline plan compilation succeeded. The setup and enrollment credentials are generated per run and are neither logged nor captured. The sample is synthetic, not live provider evidence. Cleanup removes the container and volume.

The executable HTTP test expresses intended T0 checks for both attribution paths, observer denial, sketch projection and snapshot stability after the endpoint exists. Those assertions were **not reached** and may require adaptation to the integration response details. No test here exercises a real Pi model: `via: pi` is only an attribution hint. No browser was exercised, no screenshot was taken, and no React Flow, Dagre, Excalidraw, reorder/restart/pinning, two-browser consistency, compiler equivalence, approval/release/agent claim/park/decision propagation, or semantic editing proof is claimed. These remain required integration work. Screenshots must be captured from the integrated app with synthetic data, never credentials.

## Integration journey prepared (not yet run)

A follow-up adds a Chromium journey using the real app in the same fresh container. Install the pinned browser driver and supply an integration image plus a local Chromium executable:

```sh
npm ci --prefix test/contributor-map-browser --no-audit --no-fund
RIZZFORGE_TEST_IMAGE=<integration-production-image> CHROMIUM_BIN=<chromium-executable> MAP_SCREENSHOTS=1 bash test/contributor-map-browser/run.sh
```

`MAP_SCREENSHOTS=1` writes `docs/screenshots/contributor-map.png` and `docs/screenshots/contributor-sketch.png`, only after synthetic project setup; no screenshots have been produced yet. Separate Chromium contexts use the same owner session; the second context reverses only arrays in the real canvas GET response to test input-order independence, and this interception is a test perturbation, not live provider evidence. The journey includes React Flow geometry, explicit Dagre arrange preview, pin persistence through container restart, human and Pi-attributed canvas writes, denied observer writes, and a synthetic release/agent claim/checkpoint/decision/park/answer flow. It compares immutable snapshot bytes and plan digest around sketch edits. Assertions are prepared but **unverified** pending the integration image; test failures may expose product gaps or incorrect assumptions in the probe.

The inspected Sketch implementation renders an SVG preview; no Excalidraw runtime proof is made. The test does not execute a live Pi model. The enrolled observer and contributor authorization checks are HTTP checks; the two browser contexts are not separate principals. A rerun against the pre-integration image still stops on canvas HTTP 404, before Chromium launches.

## Candidate r1 run — 2026-12-03

Candidate supplied by integrator: source `54621265f26ce3a37d1e5e77ce18f2a61dbf2598`, image `rizzforge:contrib-r1`, inspected image ID `sha256:52cd2f88583973b728f7076d07a3c009355e0156e74006adb678a51252168555`. Proof harness head before this run was `c671dbbb02dfae6c1ed81b0ef7b81ac278eccc8d`; subsequent harness-only fixes are in this proof commit. Docker 26.1.5+dfsg1; host Node v20.19.6; Playwright Core 1.53.2; Chromium 152.0.7977.30. The browser proof also passed using Chromium 143.0.7499.4. The image was supplied, not independently rebuilt from that source SHA.

```sh
npm ci --prefix test/contributor-map-browser --no-audit --no-fund
source /home/mojo/.cache/rizzforge-pi/browser.env
RIZZFORGE_TEST_IMAGE=rizzforge:contrib-r1 CHROMIUM_BIN="$PI_BROWSER_CHROMIUM" MAP_SCREENSHOTS=1 bash test/contributor-map-browser/run.sh
```

**Result: 1 test passed, 0 failed**, in a new labeled, loopback-only container and dedicated fresh volume, both cleaned by the runner. Synthetic setup and actual contributor, observer, and implementer enrollment were used. The owner and second browser context are separate browser contexts of the **same owner**, not two independently authenticated principals. Canvas array reversal was a client-side response-order perturbation of actual server data, not a live provider. The test exercised approval/compile, real HTTP human and Pi-*attributed* sketch commands, observer denial for both attribution values, approved snapshot byte and plan digest stability, React Flow in both browsers, Dagre arrangement preview and apply, pin preservation, and a real Docker restart. It verified the same node transforms in both contexts after reordering and after restart, plus persisted sketch content. It executed a synthetic wave release, agent claim, checkpoint, blocking decision, park, and owner answer and checked the semantic canvas projection, including blocked/answered edges; the open map updated its decision label without reload. The parked card correctly projects status `parked`, not `blocked`; the unresolved relationship is a `blocks` edge. The first draft test incorrectly expected status `blocked` and was corrected. Another harness-only failure waited for a native `<option>` to be visible rather than attached; it too was corrected.

Screenshots from the passing Chromium 152 run: `docs/screenshots/contributor-map.png` and `docs/screenshots/contributor-sketch.png`. They contain only synthetic fixture data. **Visible issue:** the newly added Sketch note overlaps an existing note and hides its label; the add-placement behavior did not avoid already placed elements in this scenario. The screenshot is evidence of that overlap, not an acceptance pass on layout usability. Map's “Show all” view is also visually very small with this graph and some edges extend past the visible right edge after live changes; this is a visual observation, not a measured accessibility finding.

The shipped Sketch inspected for this run uses an SVG preview, not an Excalidraw surface; Excalidraw reachability remains unproven. `via: pi` exercises attribution and server permission parity, not a model-generated action. No live Pi, GitHub, Tailcat, or cross-principal concurrent browser claim is made. The candidate proof does not cover every canvas command, stale conflict, or semantic relationship review. Those remain separate acceptance work.

## S2/S3 integrated r4 — 2026-12-03

Integrator supplied source `50a16d53234ed3e91dc12943a5b820e574c5304b` and image `rizzforge:contrib-r4`, inspected image `sha256:e076656cbe823c63f1f046bf32b603cabe935846f8a3063dd0b01f9580c0396d`. The source/image relationship was supplied, not independently rebuilt. Host Node 22.19.0, Playwright Core 1.53.2, Chromium 152.0.7977.30, Docker 26.1.5+dfsg1. Each invocation uses its own labeled local container and volume.

```sh
npm ci --prefix test/contributor-map-browser --no-audit --no-fund
source /home/mojo/.cache/rizzforge-pi/browser.env
TMPDIR="$HOME/.cache/rizzforge-contrib/tmp" RIZZFORGE_TEST_IMAGE=rizzforge:contrib-r4 CHROMIUM_BIN="$PI_BROWSER_CHROMIUM" bash test/contributor-map-browser/run.sh
```

The expanded test actually enrolls a separate contributor actor and device, installs its distinct session in a second browser context, and compares both browsers' received canonical canvas projections (excluding per-actor capability and history fields) and rendered node transforms. It checks baseline, release (`ready`), claim (`active`), parked, answered, and restart. Coordinates of every previously existing node, including the pinned node, must remain unchanged as new cards and decisions appear. It checks the deletion in both browsers after the peer was offline, captures two real authenticated `artifact.updated` canvas frames, and replays them over the peer browser's event transport in newest/oldest/newest order. That replay is an explicit **test transport perturbation of real captured notifications**, not evidence the production network itself reordered events; it is separate from reversal of arrays in the canvas GET response. Then 1,001 real synthetic card comments roll retention over while the peer is disconnected; the test observes the peer's actual 410 `resync_required` on its saved cursor, recovery to live, no sketch resurrection, matching authorized projections, and a real Docker restart with no resurrection and stable geometry.

**Final strict run: failed**, at the final zero-browser-exception gate after the workflow, invalidation replay, retention, convergence, and restart assertions had passed. Two consecutive final runs reported uncaught `Failed to fetch dynamically imported module` errors for the same-origin `studio-ui/chunks/file-open`, `directory-open`, and `file-save` chunks during the reconnect/restart journey. Earlier versions of the expanded test produced two consecutive complete passes before the additional post-restart/connected-owner checks were added; an intermediate run also recorded a browser exception without retaining its message. Do not claim a clean final S2/S3 pass. The run intentionally takes one context offline and restarts the container; the trace establishes the uncaught lazy-import failure but does not by itself identify whether offline, restart, or another race initiated it. No production code was changed or exception suppressed. The previous r1 screenshots are not r4 evidence. No live provider or model was used.
