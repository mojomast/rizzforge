# Human invite to decision approval — isolated Chromium production run

## Result

**Pass for the automated local handoff scenario below**, on 2026-12-03. The test ran against `rizzforge:contrib-r4`, image `sha256:e076656cbe823c63f1f046bf32b603cabe935846f8a3063dd0b01f9580c0396d`, identified by the integrator as built from `50a16d53234ed3e91dc12943a5b820e574c5304b`. Fresh installation `rizzforge-invite-fa768fc264d4`: 1 test passed, 0 failed (14.7 s). Linux 6.12.113+deb13-cloud-amd64 x86_64; Docker server 26.1.5; Node 22.19.0; Playwright Core 1.53.2; Chrome for Testing headless shell 152.0.7977.30. All names, project data and inputs were synthetic.

The owner and contributor used separate ephemeral browser contexts. **The contributor received no injected cookie, storage state or API-created session**: the browser generated its own Ed25519 device key and completed the actual invitation, confirmation, activation and pairing flow. The owner created a contributor invitation and approved the independently entered matching device fingerprint using the owner UI; the test passed the one-time invitation and approval receipt between the two contexts in process memory. This simulates the out-of-band exchange, but is not proof that two real people verified an independent channel or completed a usability study. No real external host or provider was used.

## Observations

1. From a fresh labelled installation, the owner completed setup in the UI. A scoped read confirmed the new project had zero artifacts and proposals. The owner created a human **contributor** invitation in People & devices, read the one-time material from the UI and cleared its delivery drawer. In the separate empty context, the participant used the local browser-connect flow, supplied the instance and invitation material, and started enrollment. The owner reloaded the pending-approval view, entered the fingerprint presented by the participant and approved it. The one-use receipt was taken from the owner UI and its drawer cleared; the participant used it to activate and pair. No fingerprint, receipt, token or endpoint is printed by the harness.
2. From the signed-in participant's next-question link, the browser reached `#chat/next` and saw the initially empty thread. The contributor posted a team message, which returned no Pi turn, and explicitly selected Ask Pi and sent a question. The UI displayed a Pi reply. The fresh workspace used its deterministic **local demo** Pi mode; this is not a live model or provider result and does not establish real spend behavior.
3. The owner selected **Clarify a decision** and started the interview. The contributor entered an unsent answer, navigated to Studio and back within the authorized session, followed the next-question link and recovered the in-memory draft. Focus landed on the current question. Local and session storage were empty at that checkpoint; the browser device key is intentionally held in the ephemeral browser's IndexedDB, not in those stores. The contributor then submitted a saved answer. For each of all three decision questions, the owner selected the attributed answer and advanced via the UI.
4. The owner saw a recap containing the first and third synthetic answers, staged the proposal, navigated to the separate Studio proposal queue and explicitly applied it. Only afterwards, in the separate Specification UI and confirmation dialog, the owner approved the baseline. The approval returned a digest and its snapshot appeared in the UI. No uncaught browser page errors were observed.

No screenshot was captured: the optional landing image was unnecessary to establish this gate and avoiding capture ensures enrollment materials and fingerprints cannot appear in an image. No trace, persistent profile or browser recording was created. This is a single local automation run, not blanket V1/V2/V3/Q1 acceptance; it does not cover remote transport, recovery of drafts after page reload, real user comprehension, or live provider behavior.

## Reproduce

From this verification checkout, with the integrated source/helper at `../main`, Docker, Node, Playwright Core and Chromium installed:

```sh
export TMPDIR="$HOME/.cache/rizzforge-contrib/tmp"
export RIZZFORGE_TEST_IMAGE=rizzforge:contrib-r4
export CONTRIBUTOR_PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs
export CONTRIBUTOR_CHROMIUM=/absolute/path/to/chromium
node test/contributor-invite-browser/run.mjs
```

The runner resolves the image ID, generates a fresh random installation name and loopback port, invokes the integrator's `infra/pi-test/run.sh`, and suppresses the helper's endpoint-bearing output. It checks the installation label and binding before reading the one-use setup material into memory. It makes real product writes and approves a specification. **Do not run against or repurpose any existing installation.** Labelled containers and volumes created by the helper are intentionally retained; retries use new names and volumes. A port-probe/bind race can cause a safe startup failure; retry with a new run. Do not enable trace/video recording or provide real credentials.

## Iterations

The first attempts exposed harness issues, not product acceptance passes: the generic accessible-role locator failed to select the owner invitation role, and the initial pairing response helper tried to parse a body intentionally canceled by the browser client. The harness was corrected to scope the role selector and check pairing HTTP success without reading that body. The final fresh run above additionally checked that the project started with no artifacts or proposals. Failed-run resources were not modified or deleted.
