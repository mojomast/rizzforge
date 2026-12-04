# Go preview browser verification — integrated image

## Result and scope

**Pass for the two exercised Chromium scenarios**, not the full release acceptance matrix. On 2026-12-03, the owner and separate invite runs each reported 1 pass, 0 failures, using the shipped Docker image `rizzforge:go-integrated`, local image config `sha256:52ab539056d8d35b725d20b63357af59990ae2de9698f7f0f082300a7fbd8e88`, supplied by the integrator as built from `f93bc9ceb7a8332b52330ddd7af47695ff74eca4`. Test checkout base `558f511c8dc24d17c13885d5367195d0f8c19d8e`, harness commit `05c80eb`. Owner installation `rizzforge-contrib-9fe98d8e3ebc`, loopback port 33831; invite installation `rizzforge-invite-c9dcbd2428a7`, port 39043. Both were fresh and cleaned up after their runs. Host: Linux 6.12.113+deb13-cloud-amd64 x86_64; Docker client/server 26.1.5+dfsg1; Node v20.19.6 (below the repository's declared >=22.19); Playwright Core 1.53.2; Chrome for Testing headless shell 143.0.7499.4.

The owner loaded the synthetic Night garden, created a synthetic note, and requested a **deterministic fixture** requirement proposal. Graph artifacts and edges were unchanged both after generation and with the confirmation dialog open; confirming applied one requirement and a derived-from edge. In a separate demo-chat path, `add note:` produced a **local deterministic demo**, not a model result. The test compared canvas revision, elements, positions and history and counted command writes: neither asking nor reviewing changed the canvas; one command applied after explicit authorization.

The owner selected `opencode-go` / `kimi-k3`, saved and activated it without entering a key, restarted the labelled API container and observed the same selected profile. An explicit Ask with no operator grant returned HTTP 503 `pi_go_grant_unavailable`, displayed the operator-provisioning error and left the conversation messages and turn unchanged. This proves the **missing-grant** path for this setup, not a separately provisioned grant with a missing provider key. No Go grant or provider key was supplied, no live Go provider or spend was tested, and profile configuration does not establish entitlement or server-wide absence of egress. The harness observed no cross-origin browser requests; that is not a server egress audit.

The second run used fresh owner and independently enrolled contributor browser contexts via the real invitation UI, then posted a synthetic team message, asked the **networkless deterministic test worker**, answered three shared decision-interview questions, selected answers, staged and explicitly applied a recap, and separately approved the specification. It does not test a contributor Go turn or cross-host use. It is separate from the owner Go run, not a shared owner session. No claim is made here about real human usability or unexercised acceptance cases. README installation instructions were not independently verified in this pass.

## Screenshots and provenance

The four linked PNGs are actual full-page Chromium captures from the successful owner installation above, with synthetic content only: [fixture proposal](../screenshots/go-preview-demo-proposal.png), [demo canvas review](../screenshots/go-preview-canvas-review.png), [Go profile](../screenshots/go-preview-settings.png), and [missing-grant error](../screenshots/go-preview-missing-grant.png). Each was visually inspected; no credentials or personal data were visible, so no pixel redaction was necessary. Synthetic generated IDs remain visible. The harness captured only after setup, checked no password input was visible and local/session storage were empty; setup material and session cookies remained in memory, with no browser trace or persistent profile. Inspection and checks are limited to these captures and are not a general secrecy audit.

Set `GO_BROWSER_CAPTURE=1` to overwrite the four PNGs. Inspect every newly generated capture before sharing.

## Reproduction

From the repository root, with Docker, Node, Playwright Core and Chromium installed, set the following to local paths and the integrated image. Do not provide provider keys, real project data, traces, or persistent browser profiles.

```sh
export TMPDIR="$HOME/.cache/rizzforge-go/tmp"
export RIZZFORGE_TEST_IMAGE=YOUR_INTEGRATED_LOCAL_IMAGE
export CONTRIBUTOR_PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs
export CONTRIBUTOR_CHROMIUM=/absolute/path/to/chromium
GO_BROWSER_CAPTURE=1 node test/opencode-go-browser/run.mjs
node test/opencode-go-browser/run.mjs --invite
```

The runner resolves the image ID and creates randomly named, labelled resources on loopback using `infra/pi-test/run.sh`; the test verifies label and port before reading the one-time setup token into process memory. The `--invite` path reuses `test/contributor-invite-browser/invite.test.mjs`. Cleanup removes only resources carrying the generated installation label. Both commands mutate and destroy their dedicated installations. Treat failures as unverified, not as proof of missing functionality; rerun with fresh resources after debugging. Re-run on any subsequently changed image before applying this result to it.

## Harness smoke run, not Go evidence

On 2026-12-03 both commands above passed (one test each) against the **older** local `rizzforge:contributor-verified` image `sha256:b3d6d74cc7dc96e48b7e3a80b92622e91fc84ba1aa7b5d20843057eba3ed109f`, not the final Go image. They used the helper's deterministic, networkless test worker. The invite run exercised UI invitation, a fresh contributor context, shared interview answers and a proposal confirmation; it is not a Go result. The owner run only checked setup and settings navigation. No screenshots were taken.

Environment: Linux 6.12.113+deb13-cloud-amd64 x86_64, Docker server 26.1.5+dfsg1, Node v20.19.6 (below the repository's declared >=22.19), Playwright Core 1.53.2, Chrome for Testing headless shell 143.0.7499.4. The exact reproduction commands were the two above, with `RIZZFORGE_TEST_IMAGE=rizzforge:contributor-verified`, `CONTRIBUTOR_PLAYWRIGHT=/home/mojo/.cache/rizzforge-round3/check/test/a03-workshop/node_modules/playwright-core/index.mjs` and `CONTRIBUTOR_CHROMIUM=/home/mojo/.cache/rizzforge-contrib/tmp/browsers/chromium_headless_shell-1200/chrome-headless-shell-linux64/chrome-headless-shell`.


## Extended harness pre-integration attempt

The expanded V1 owner test was run against the same older `rizzforge:contributor-verified` image on 2026-12-03, with screenshots disabled. The demo load, note creation, fixture proposal pre-confirmation checks and apply, and local demo chat canvas suggestion/review/authorization assertions completed; the run then **failed at Go profile configuration**, as expected for an image predating that UI. This is a partial harness check on the older production entry point, not a Go pass. Those earlier failures are not results for the integrated image. During harness development an initial canvas projection comparison incorrectly included its event watermark (which changes on chat events); the test now compares canvas revision, elements, positions, and history while separately counting canvas writes.

## Default local planner regression after Go became opt-in (2026-12-04)

The current owner runner still uses `infra/pi-test/run.sh`, which has no Go selector or Go sidecars. Its default-path assertions supersede the historical owner runner's Go-selection and missing-grant stages, not the results or screenshots above. It retains the demo proposal and canvas confirmation checks, then verifies that Settings shows only Atlas and Cedar, a direct Go profile save returns `422 pi_go_not_enabled` without changing settings, and a keyless Atlas test selection survives an API restart. The run found no Go dispatch sockets, no Go allowance rows for the synthetic workspace, and no cross-origin browser requests. This is evidence for the exercised local-only path, not a general server egress audit. Prepared Go flows are exercised separately by `test/loop-browser` and graph-authoring tests.

The owner command `node test/opencode-go-browser/run.mjs` passed (1 test) with the local production image `rizzforge:optin-2f7b3dd` (`sha256:ea9b2fce94bf676a949bd568282641b53ec4b8d4b691b65b107aa4e89ee1b890`), Node 22.23.5, Playwright Core 1.53.2 and Chrome for Testing headless shell 143.0.7499.4. The fresh loopback installation was removed afterward. The passing run used the `TMPDIR` above after the host's full `/tmp` caused an initial Chromium crash. No provider credentials were supplied, no live provider calls were made, and no screenshots were taken; `--invite` was not re-run. If enabled, current owner captures use `local-pi-preview-*` filenames and leave the historical `go-preview-*` captures untouched.
