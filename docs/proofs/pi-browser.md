# Pi owner browser acceptance — observed local test transport

## Result and scope

**Pass:** one Chromium owner journey on 2026-12-03 against the shipped Docker image from source `f3be43d06ff22c16b04e75f213184784dae1809f`, image `sha256:47a654be792cbb92fa085044b43661b6707a342d55aecabdfad23b981ba01f3c`, fresh installation `rizzforge-pi-browser-r13` on loopback port 17495. `node --test test/pi-browser/browser.test.mjs` reported 1 pass, 0 failures (12.15 s). Host: Linux 6.12.113+deb13-cloud-amd64 x86_64, Docker client/server 26.1.5+dfsg1, Node v20.19.6, Playwright Core 1.53.2, Google Chrome for Testing 152.0.7977.30. This is browser evidence for the exercised PI-SET-01..05 owner path, not proof of every negative or concurrent case in those IDs. Node is the available host version, below the root package's declared >=22.19 requirement; the observed result is for this environment only.

The configured Pi transport is a **local, deterministic networkless test provider**, not a live provider or model result. No third-party provider or real spend was tested. Contract examples remain synthetic fixtures, not runtime evidence.

The browser authored a synthetic requirement, acceptance criterion and note from an empty project; saved a keyless test profile, performed an explicit local check and activated it; submitted selected sources; inspected proposed/settled status, source revisions and typed `set_requirement` operations and model provenance; confirmed human apply and separate approval; downloaded the JSON snapshot, recomputed its canonical digest and checked its artifacts and verification edge; inspected its history; switched to a second profile/model, restarted the API container, and produced another proposal. The previous job retained its original model attribution. After restart, the browser was reopened with the same human session held **only in memory**, and the immutable snapshot was reopened and compared byte-semantically as JSON. This does not test uninterrupted browser connections during restart. No writes were mocked or performed through direct API setup.

Browser localStorage and sessionStorage were empty at evidence checkpoints. No provider credential was entered, so this does **not** establish secrecy properties for credential replacement. The setup token was used only in the setup form and read into process memory; no trace or persistent browser profile was recorded. Screenshots were taken after setup with no password field present, and visually reviewed: [settings](../screenshots/pi-settings.png) and [proposal](../screenshots/pi-proposal.png) contain synthetic project data and non-secret generated IDs only.

## Reproduction

Use an image containing the runtime integration and UI. Run the integrator's helper from the source checkout (this helper creates separate labelled volumes, API and networkless worker):

```sh
./infra/pi-test/run.sh start rizzforge-pi-browser-NEW PORT IMAGE
```

Use an unused name and port; never point this test at an existing/shared installation. It consumes the setup token, authors data and restarts its API container. It verifies the installation label and loopback port, reads `/data/setup-token` in memory without printing it, and never deletes containers or volumes. The helper owns those resources. Do not put a setup token in an environment variable or CLI argument. Keep logs and traces disabled.

From this repository root, after readiness, using Node, Playwright Core 1.53.2 and Chromium:

```sh
export PI_BROWSER_ORIGIN=http://127.0.0.1:PORT
export PI_BROWSER_CONTAINER=rizzforge-pi-browser-NEW
export PI_BROWSER_PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs
export PI_BROWSER_CHROMIUM=/absolute/path/to/chromium
node --test test/pi-browser/browser.test.mjs
```

The container variable names the API container, not its worker. Its `7410/tcp` binding must be exclusively the specified loopback port. The test waits for readiness after restarting the API and reopens Chromium. If a run fails after setup, allocate a new installation for a retry. Use no recording, debug logging, persistent profile, or real provider credential.

## Iterations and limitations

Initial fresh attempts exposed test-harness issues: the select label lookup was too strict, the activation message differed, CSS uppercased text in `innerText`, and changing the active profile in place did not require a second activation. These were corrected in the script. Attempts r6–r10 queued the post-restart job before the server was genuinely ready and observed `net::ERR_CONNECTION_RESET`; the UI reported an unknown queue outcome and locked resubmission, so no automatic write retry was attempted. The final test waits for `/readyz` from the host and reopens Chromium before submitting the second job. That successful run establishes the fresh-browser-after-readiness path, **not** live-tab recovery across a restart. Earlier attempts and their installations were retained; no shared resources were removed. Re-run on any subsequently changed release image before treating this as evidence for that image.
