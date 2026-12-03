# Contributor chat: production Chromium verification

## Result and scope

**Pass for the automated scenario below**, not the entire V1/V2/V3/Q1 acceptance matrix. On 2026-12-03, `node test/contributor-browser/run.mjs` reported 1 pass, 0 failures (15.2 s test duration), against the shipped production Docker image `rizzforge:contrib-r1`, image ID `sha256:52cd2f88583973b728f7076d07a3c009355e0156e74006adb678a51252168555`, built by the integrator from `54621265f26ce3a37d1e5e77ce18f2a61dbf2598`. The successful fresh installation was `rizzforge-contrib-f13702ccaf7a`; its API and worker were started by `infra/pi-test/run.sh` on a dynamically selected loopback port. Host: Linux 6.12.113+deb13-cloud-amd64 x86_64, Docker server 26.1.5, Node v20.19.6, Playwright Core 1.53.2, Chrome for Testing headless shell 152.0.7977.30. Node is below the root package's declared >=22.19 requirement; this is an observation for the stated environment.

The Pi provider was the **networkless deterministic `atlas-test` worker**, not a live model or provider result. No real spend or live provider was tested. The two contributors are separately enrolled human-device principals in independent Chromium contexts, operated by automation, **not two human usability participants**. Their names, questions, answers and project are synthetic.

## Observed through the shipped entry point

- The harness consumed a fresh setup token in memory, enrolled two separate contributor devices using `test/e2e/device-helper.mjs` (invitation, approval, possession proof, activation and session exchange), and opened the owner and both contributor sessions in isolated browser contexts. Enrollment was API-driven, **not UI redemption**; browser interaction starts after enrollment. Owner and session cookies remain in process memory and are not written to profiles, screenshots, traces or logs.
- The owner disabled Pi in settings; a contributor's Ask Pi control was disabled. Both contributors posted team messages concurrently through their composers, observed each other's messages without a reload, and API projections confirmed server sequence and distinct actor attribution. No Pi turn was created by those posts.
- Through settings, the owner configured, checked and activated the keyless `atlas-test / atlas-small-v1` profile. A contributor explicitly selected Ask Pi, sent a question, and the browser displayed the completed sandbox response. This is the configured local fixture, not evidence of live inference.
- The owner started the design interview through the UI. For each of its three questions, both contributors concurrently submitted their own attributed answers via UI. The owner selected both distinct answers and advanced using UI controls. The recap included both selected contributors' answers, the owner corrected it through the UI, and the resulting recap retained source IDs. The owner staged a requirement proposal, then navigated to the separate Studio proposal card and confirmed Apply; the server returned an accepted proposal. **Apply is not specification approval**, which was not performed.
- Ask Pi was disabled while awaiting a person. In addition to checking that the projected turn did not change, scoped aggregate PostgreSQL queries in the isolated container compared active-chat and planner job counts and the local test wallet's remaining/pending values before and during all three questions; they did not change. This observation is limited to the sampled intervals and this fixture. Exhausted-budget behavior was not tested.
- The test reloaded the contributor, revoked that device, checked its API session was denied and its reloaded page no longer displayed the synthetic private message, while the other contributor remained authorized. It restarted only the labelled API container, waited for readiness, confirmed revocation persisted, and reloaded the other contributor to see the corrected recap and persisted proposal ID.
- At 1440 px and 390 px viewport widths with reduced motion, the pages mounted and the root had no horizontal overflow; a Tab press moved keyboard focus off the body. Responses carried a CSP without `unsafe-eval` or wildcard HTTP origins; the test saw no cross-origin browser requests or uncaught page exceptions. This is a targeted check, not a full CSP, accessibility, screen-reader or keyboard audit. Browser network monitoring does not independently establish absence of all server egress; the test worker container is started with `--network none` by the helper.

Visually reviewed screenshots: [landing](../screenshots/contributor-landing.png), [chat and sandbox reply](../screenshots/contributor-chat.png), and [corrected recap](../screenshots/contributor-recap.png). They show real app views and synthetic content only. Capture occurs after setup and enrollment, checks that no password input is visible and local/session storage are empty, and records no traces. The landing is the signed-in contributor's empty Chat view, **not** the invite-redemption screen.

## Reproduction

From this verification checkout, with a local image built from the integrated production source and with Node, Docker, Playwright Core and Chromium available:

```sh
export RIZZFORGE_TEST_IMAGE=rizzforge:contrib-r1
export CONTRIBUTOR_PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs
export CONTRIBUTOR_CHROMIUM=/absolute/path/to/chromium
export CONTRIBUTOR_CAPTURE=1
node test/contributor-browser/run.mjs
```

The runner resolves and prints the image ID, chooses a fresh random installation name and loopback port, and invokes `../main/infra/pi-test/run.sh start NAME PORT IMAGE_ID`. It checks the dedicated installation label and exact binding before reading the setup token into memory. It performs writes, revokes a device and restarts the named API container. **Never point this at a shared installation.** It intentionally leaves its labelled containers and volumes for inspection; each retry gets fresh resources. There is a small port-allocation race between the probe and Docker bind; failure is safe and a new run chooses another port. `CONTRIBUTOR_CAPTURE=1` overwrites the three screenshot paths; inspect any new captures before sharing. Do not enable recording, persistent browser profiles, or real provider credentials.

## Iterations and remaining coverage

A preliminary build failed because the then-incomplete integrated checkout referenced an absent `parity.jsx`; the integrated commit supplied it and the production build succeeded. An initial browser attempt reached the interview but the harness used a PostgreSQL role not permitted by the shipped socket HBA; it was corrected to use the mapped admin role with explicit project/workspace RLS scope. A second attempt hit a strict locator ambiguity because the question appeared in both thread and interview; it was corrected to scope the locator to the question panel. The succeeding fresh runs passed. Capture-enabled installation `rizzforge-contrib-27cc23ce418b` produced the reviewed screenshots; the final run above also asserted that the scoped wallet was actually visible and had no pending reservation.

Not tested here: UI invite redemption, real human task walkthroughs, 200% zoom, screen-reader announcements, detailed keyboard/error focus, exhausted budget, approval, stale/replay/cursor expiry, foreign tenant isolation, active-stream revocation timing, preserved unsent input, upgrade, real provider or two-host transport. Other tests may address some of these, but this proof does not claim them. Re-run against any subsequent image before applying this result to that image.
