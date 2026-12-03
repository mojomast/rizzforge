# Shipped-browser Go planning walkthrough

This is a synthetic offline acceptance run, not a live-provider test. It drives Chromium against the production image's HTTP app and built browser assets. The API is on a Docker internal network behind a loopback relay; its real worker and broker have `--network none`. The broker's test-only transport returns synthetic SSE and a synthetic scoped grant is installed only in the disposable sidecar. Seed data, profile and owner session are created through the real API. The test itself clicks the live planning, apply, approve, compile and release controls, verifies the server projections, counts top-level document requests (hash navigation does not reload), and checks that dialogs do not stack. It blocks foreign browser requests. This is not a packet-capture or sandbox-escape test.

Run from the repository root (Node 22 and a working Docker daemon required):

```sh
RIZZFORGE_TEST_IMAGE=rizzforge:loop-integrated-e3acaaf \
CONTRIBUTOR_PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs \
CONTRIBUTOR_CHROMIUM=/absolute/path/to/chromium \
LOOP_BROWSER_SCREENSHOT=/tmp/opencode/loop-browser.png \
bash test/loop-browser/run.sh
```

`LOOP_BROWSER_SCREENSHOT` is optional; only use synthetic project content. The runner resolves the image to an immutable ID, mounts only the synthetic broker fixture, and deletes only its labelled disposable resources. Browser traffic goes to the actual app; no HTTP APIs are mocked. The local grant is bounded to three fixture calls; this scenario asserts one.

## Observed result

On 2026-12-03, image `sha256:0d8a6cf7a1cc2c5e042b8d9d8f707afa4bfa4270af6b735ff8cac92d4d80a4a7`, Node 22.19.0, Docker server 26.1.5, Playwright 1.57.0, Chromium 138.0.7204.0, Linux x86-64: the command above **passed** (one test). `synthetic-proposal.png` is from that run, before applying the synthetic proposal; it contains no credentials. A prior attempt with full-page capture failed because Chromium could not capture the full page; the final run uses a viewport capture. A subsequent attempt without a screenshot also reached the end but initially counted same-document hash changes as document navigations; the final test counts document requests instead and passed.

**Known review limitation on this image:** the synthetic sample already has the `field_check → quiet_path` verifies edge, and the test confirms it remains after adding the selected criterion. The proposal card nevertheless reads existing acceptance IDs from the artifact rather than the graph edges and displays “None recorded on this artifact.” The confirmation does not disclose that existing relationship. The screenshot records the reviewed synthetic state; this passing interaction test does **not** waive that exact-effects UI defect, prove real Go entitlement, or prove any later image.
