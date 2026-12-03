# Integrated screenshot and accessibility spot review

Runtime source base `26667f2b50da5b3baee81363c5136dd3ef0f6918`, Linux x86-64, Docker Engine 26.1.5, Node 24.11.1 (capture runner), Chromium Headless Shell 152.0.7977.30, axe-core 4.10.3. Built image ID `sha256:dbe2ac824c75f979bfe3eead9d2d63f634db22a6fe8c98082425be307c29837a`. The README Docker build and run were exercised with its security flags, fresh names and an initially nonexistent volume. The captures are genuine renders of that image, not the UI test server, mock injection, or replacement CSS. All pictured content is the explicitly selected built-in synthetic Night garden sample. After setup the project chrome read **Night garden** and the identity read **Garden director**, as entered. No real provider was connected.

## Reproduce

From this repository root, with port 8080 free and Docker available. Choose unused disposable names; never remove someone else's resources. Set `CHROMIUM_BIN` to a Chromium headless shell executable and use Node 22+.

```sh
docker build -t rizzforge-final-ui:local .
docker run -d --name rizzforge-final-ui --stop-timeout 60 --cap-drop ALL \
  --security-opt no-new-privileges \
  --mount type=volume,src=rizzforge-final-ui-data,dst=/data \
  -p 127.0.0.1:8080:7410 rizzforge-final-ui:local
mkdir -p /tmp/opencode/rizzforge-axe-final
npm install --prefix /tmp/opencode/rizzforge-axe-final --no-save --no-package-lock axe-core@4.10.3
CONTAINER_NAME=rizzforge-final-ui CHROMIUM_BIN=/path/to/chrome-headless-shell \
  AXE_JS=/tmp/opencode/rizzforge-axe-final/node_modules/axe-core/axe.min.js \
  node test/screenshots/capture.mjs
docker rm -f -v rizzforge-final-ui
docker volume rm rizzforge-final-ui-data
```

The script reads the one-time setup credential directly from the container into process memory, never prints it, and removes its temporary Chromium profile. Do not publish container logs or profiles. A fresh volume is required for every run. It creates an owner/project, opts into the sample, approves the specification, previews the plan and releases wave 1 through the UI. The plan capture is pre-release; Mission Control follows release. Axe is installed separately, not included in the shipped image.

## Captures and scope

All PNGs are 1600 × 1100, viewport-only, with no browser chrome or address bar.

* `studio.png`: synthetic Night garden artifacts and their semantic relationships in Studio (A03).
* `plan.png`: compiled synthetic plan preview; wave 2 depends on wave 1 packages (A04/A05).
* `mission-control.png`: synthetic decision and illustrative exact-head review context, not a GitHub review (A07).

The sample decision is informational because no supported response scope is present. The exact-head review and its checks are illustrative; this is not live GitHub, real review eligibility, merge authority, a Pi provider run, or evidence of an end-to-end real-provider journey. Approving the sample specification and releasing the wave exercised the integrated backend, not all A04/A05/A07 acceptance requirements. No credential was captured.

## Checks and limitations (A01/A12)

The capture runner tested the shipped entry point, not fixtures alone. axe-core ran against each displayed desktop view with tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`: Studio **0 violations, 1 incomplete**, Plan **0 violations, 0 incomplete**, Mission Control **0 violations, 0 incomplete**. No serious or critical violations were reported. An incomplete check requires manual review; axe is not a complete accessibility evaluation. The runner also checked setup's skip link focus, Escape restoring focus on the sample confirmation, zero unnamed non-ignored Mission Control buttons in Chromium's accessibility tree, Studio document width 360 at a 360 CSS-pixel viewport, and zero runtime exceptions during this journey. It does not establish full keyboard, screen reader, contrast, dialog, graph, or responsive coverage.

On the same running container, `curl -s -o /dev/null -w '%{http_code}\\n'` returned 200 for `/setup`, `/connect.html`, `/connect.js`, and `/readyz`. A separate signed-out headless Chromium `--dump-dom` spot check found **Recover an existing owner session** on `/setup` and **Nonsecret welcome packet** on `/connect.html`. This does not test an invitation or actual recovery. A local Markdown link-existence check found no missing relative paths in README (16), `docs/onboarding.md` (2), or `infra/README.md` (0); external links and linked content were not validated. `test/ui/browser.test.mjs` is separate fixture-only evidence, not an integrated or real-provider result. Engine 26 does not establish loopback isolation on a shared network; follow the README's Engine 28+ guidance.
