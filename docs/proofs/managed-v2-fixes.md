# Shipped browser findings (independent synthetic run)

Base under review: `27729be85957faeb70818b9c6134611570d71530`. On 2026-12-03 the runner below passed against local production image `rizzforge:verify-8586d42`, image ID `sha256:96d364d462345e68f9682972a18579234e05787eca3bed4e85018eed8de4d55d`. The image tag names a different commit; its exact correspondence to the reviewed source has not been established. This is **not** evidence for the integrated candidate or for a real provider.

```sh
RIZZFORGE_TEST_IMAGE=rizzforge:verify-8586d42 \
CONTRIBUTOR_PLAYWRIGHT=/tmp/opencode/rf-map-fit/node_modules/playwright-core/index.mjs \
CONTRIBUTOR_CHROMIUM=/home/mojo/.opencode-v2/cache/ms-playwright/chromium-1243/chrome-linux64/chrome \
bash test/findings-shipped/run.sh
```

Host: Linux x86-64, Node v20.19.6, Docker server 26.1.5+dfsg1, Playwright 1.57.0, Chromium 153.0.8010.12. Container runtime and built UI are from the inspected image. The test uses the existing offline synthetic broker response and a disposable scoped synthetic grant, networkless broker and worker, an isolated API network, real HTTP API and browser assets, and no mocked API. Browser foreign requests are blocked. No live installation, provider or key was used. The fixture is not evidence of live Go availability or production timing.

The run directly opened Studio, then opened chat and performed two browser reloads without pressing a status-reload button. At each chat load the Ask Pi control became enabled; no provider calls occurred before sending. One synthetic Ask Pi completed with the expected synthetic response and exactly one recorded ask. A separate explicit planning request yielded the exact expected synthetic proposal, one additional synthetic provider call, unchanged graph before application, and after application the expected text and both new and retained links. No unexpected browser document navigation or page error was observed. This tests readiness through an enabled chat control, **not** an explicit visible “ready” status. It does not establish Studio status readiness after direct Studio reloads. Screenshot capture, if `LOOP_BROWSER_SCREENSHOT` is set, contains synthetic content only.

**Not run / limitations:** The human decision option, pre-confirmation consequence, and persisted decision choice are not covered by this runner. The original field failures were not reproduced by this fast synthetic upstream; no deliberately delayed/racing responses were injected. The unrelated approval step in an earlier exploratory extension timed out waiting for an approval POST; it was removed from this bounded runner and remains uninvestigated, not a pass. The integrated candidate was not supplied at the time of this run; rerun the exact command with its immutable image ID and record the result before claiming acceptance. These limitations prevent claiming N1–N3 complete.
