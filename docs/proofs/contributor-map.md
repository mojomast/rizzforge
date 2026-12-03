# Contributor map / sketch independent proof — blocked at baseline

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
