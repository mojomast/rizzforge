# Pi owner browser acceptance — prepared, not yet run

Implementation base `95f8fc88a5b2cb5872132b2f3bb77a6a7888b1b1`; preparation against the runtime integration at `201ddb1` and the UI worktree's `test/ui-pi-labels.md` and source. This is **not** passing V1/V3 or PI-SET-01..05 release evidence. The merged image, actual browser execution, and screenshots are pending. The configured Pi test transport uses a networkless deterministic faux provider: neither its output nor the contract examples are live-provider results.

## Reproduction prerequisites

Use an image containing the runtime integration **and** merged UI. Run the integrator's `infra/pi-test/run.sh start NAME PORT IMAGE` from that image's source checkout to make a new, dedicated installation. It provides the DB/API, socket worker and labelled volumes. Do not use an existing/shared installation: this test consumes its setup token, authors data and restarts its API container. The test verifies the installation label and loopback port, reads `/data/setup-token` in memory without printing it, and never deletes containers or volumes. The helper owns those resources. Do not pass a setup token as an environment variable or CLI argument. Keep logs and traces disabled.

Provide Node, Playwright Core 1.53.2 (absolute package directory or entry-point path), and Chromium. From this repository root, after the helper reports readiness:

```sh
export PI_BROWSER_ORIGIN=http://127.0.0.1:PORT
export PI_BROWSER_CONTAINER=NAME
export PI_BROWSER_PLAYWRIGHT=/absolute/path/to/playwright-core
export PI_BROWSER_CHROMIUM=/absolute/path/to/chromium
node --test test/pi-browser/browser.test.mjs
```

`PI_BROWSER_CONTAINER` is the API container, not the worker. Its `7410/tcp` binding must be exclusively the specified loopback host port. The test does not create or destroy installations. If it fails after setup, allocate a new installation for a retry; do not rerun on a consumed token. Use a dedicated clean browser context and no recording, debug logging, or persistent profile. A real provider credential is neither required nor appropriate.

## What the test exercises

Actual Chromium owner setup and fresh Studio authoring; keyless synthetic profile save, local non-generating check and explicit activation; a selected requirement, criterion and optional note submitted to the real queue; proposed/settled status and typed proposal operations, sources and exact model provenance; human confirmation to apply and separately approve; digest-verified JSON download and history inspection; synthetic model switch, API container restart, a new invocation and preservation of old job model attribution; and reopening the identical frozen snapshot. Screenshots are captured to `docs/screenshots/pi-settings.png` and `docs/screenshots/pi-proposal.png` only on this synthetic-data journey, after setup and only when no password input is present. The script checks localStorage and sessionStorage are empty at evidence points. It does not enter a provider credential and therefore does not claim to test credential replacement or storage secrecy for an entered provider secret.

## Result and evidence

Static preparation and `node --check` only. Full journey, screenshots, restart and all acceptance IDs: **not run** pending merged image and fresh installation. The scripted assertions and selectors are unverified against that merged build and may need correction based on a real execution. Record exact image ID, merged commit, Node/Chromium/Playwright versions, command, result, screenshots and any failures here after the run; do not label this scaffold a pass. Do not include tokens, cookies or keys in logs, evidence or screenshots.
