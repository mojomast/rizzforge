# Pi owner browser acceptance — blocked, not release evidence

Base: `95f8fc88a5b2cb5872132b2f3bb77a6a7888b1b1`. This is a preparation pass, **not** a passing V1/V3 or PI-SET-01..05 acceptance result. At this base the Studio labels Pi as a deterministic local fixture and the integrated Pi settings / invocation controls are not present. `contracts/pi-settings.md` and its examples are a test-transport contract and synthetic fixtures, not live-provider results. No screenshots were captured; none should be inferred from this document.

## Resume prerequisites

Integrator must merge the T0/T1/T2/UI integration, supply the built shipped Docker image and its clean-volume launch helper (Postgres, API, and networkless Pi worker), and provide a fresh isolated instance bound to loopback. The owner test consumes the one-time setup token; never point it at a shared or existing installation. The helper, not this test, owns its containers and volumes. Do not delete or reset shared resources. Provide Node and pinned Playwright 1.53.2 plus Chromium. No live provider credentials are needed or permitted: sandbox model choices and data are synthetic.

With the helper's fresh instance already running, from the repository root:

```sh
export PI_BROWSER_ORIGIN=http://127.0.0.1:PORT
export PI_BROWSER_CONTAINER=CONTAINER_NAME
export PI_BROWSER_PLAYWRIGHT=/absolute/path/to/playwright-core
export PI_BROWSER_CHROMIUM=/absolute/path/to/chromium
node --test test/pi-browser/browser.test.mjs
```

The container must expose `7410/tcp` exclusively on the specified loopback port and contain `/data/setup-token`. The test reads that token directly without printing it or placing it in arguments, then uses the actual browser owner setup form. The present scaffold intentionally fails after setup: it is **not** the requested full browser acceptance and must be completed against the integrated UI. It does not restart or remove any container. Disable Playwright tracing, debug logging, and screenshots during setup; never include tokens, session credentials, or keys in evidence.

## Remaining work / acceptance

Implement browser-driven fresh Studio authoring of a requirement, acceptance criterion and optional note; connect and select a synthetic profile, check and activate it, submit selected sources, inspect the resulting proposal changes and sources, explicitly apply and approve, export and reopen the digest-bound immutable snapshot. Switch to a second synthetic model, restart the supplied API container and create another job, checking immutable model attribution and persistence. Assert sensitive input is absent from localStorage/sessionStorage and saved browser artifacts. Capture `docs/screenshots/pi-settings.png` and `docs/screenshots/pi-proposal.png` only after verifying that the rendered page contains exclusively synthetic data and no credentials. Record exact image commit, environment, commands, results, and limitations after an actual run. Never substitute mocks, direct API setup of the requested workflow, or contract examples for browser acceptance. A configured faux provider is a local test transport, not a live model result.

## Evidence at this base

Static source and contract inspection only; Chromium, Docker integration, screenshots, restart and all acceptance IDs **not run**. The integration artifacts and their final accessible controls were unavailable in this worktree. The scaffold has not been validated against an integrated image and must not be counted as a test pass.
