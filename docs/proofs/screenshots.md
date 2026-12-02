# Integrated screenshot and accessibility spot review

Base `dbc7315a439665eeb4d95e84bbffe627fbfb41bc`. Linux x86-64; Docker Engine 26.1.5; Node 22.19.0; headless Chromium 152.0.7977.30. The production Dockerfile target was built and run with a fresh Docker volume. The captures are real Chromium renders of that running image, not the UI test server, mock injection, or replacement CSS. All pictured content is the explicitly selected built-in synthetic Night garden sample. The project creation requested “Night garden”; the chrome instead shows “Workspace project” and “Workspace member” after setup: this is a visible identity-label discrepancy, not a screenshot alteration.

## Reproduce

From the repository root with port 8080 free and Docker available (names below are disposable; remove only if yours):

```sh
docker build -t rizzforge-screens:local .
docker volume create rizzforge-screens-temp
docker run -d --name rizzforge-screens-temp -p 127.0.0.1:8080:7410 -v rizzforge-screens-temp:/data rizzforge-screens:local
CHROMIUM_BIN=/path/to/chrome-headless-shell node test/screenshots/capture.mjs
docker rm -f rizzforge-screens-temp
docker volume rm rizzforge-screens-temp
```

Use Node 22. The script reads the one-time setup credential directly from the container into its process memory, never prints it, and uses a temporary Chromium profile removed on exit. Do not publish container logs or profiles. A fresh volume is required for every run. It creates an owner/project, opts into the sample, approves the specification, compiles and releases wave 1 through the UI. The plan capture is intentionally pre-release to show the ordered preview; Mission Control follows release. No real provider is connected.

## Captures and scope

All PNGs are 1600 × 1100, viewport-only, with no browser chrome or address bar.

* `studio.png`: “Synthetic Night garden artifacts and their semantic relationships in Studio.” (A03)
* `plan.png`: “Compiled synthetic plan preview: Wave 2 depends on Wave 1 packages.” (A04/A05)
* `mission-control.png`: “Synthetic decision and illustrative exact-head review context; not a GitHub review.” (A06/A07)

The sample decision is informational because no supported response scope is present. The exact-head review and its checks are explicitly illustrative; this is not live GitHub, real review eligibility, merge authority, a Pi provider run, or evidence of an end-to-end real-provider journey. Approving the sample specification and releasing the wave exercised the integrated backend, not proof of all A04/A06/A07 acceptance requirements. No screenshot of a credential was made.

## Accessibility spot checks (A12)

On the integrated setup page Tab reached the named skip link and Enter focused main. Escape dismissed the sample confirmation and restored focus to its trigger (trigger was programmatically focused before clicking, matching keyboard activation). At Mission Control Chromium's accessibility tree contained zero unnamed, non-ignored buttons. At a 360 CSS-pixel mobile viewport Studio had document width 360 (no page-level horizontal overflow). No runtime exceptions observed during this journey. These are targeted automated checks, not an axe audit, screen reader evaluation, contrast audit, comprehensive keyboard traversal or full responsive review. The source graph's internal behavior and other dialogs still need independent accessibility testing. `test/ui/browser.test.mjs` is separate fixture-only evidence, not an integrated or real-provider result.
