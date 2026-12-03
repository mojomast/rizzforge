# Go preview browser verification — pending integrated image

**Status: blocked / not run.** This is a verification harness handoff, not release evidence. Base checkout `558f511c8dc24d17c13885d5367195d0f8c19d8e` predates the Go integration; no final Docker image was supplied during this pass. No screenshot has been captured. No claim is made that the Go profile, demo, missing-key error, interview or proposal works on the integrated app, nor that README instructions have been verified.

The owner harness now implements the planned journey: loads the synthetic Night garden demo, creates a synthetic source note, requests a deterministic fixture proposal, checks graph artifacts and edges remain unchanged before confirmation, then applies it. Separately it asks the local demo for an `add note:` canvas suggestion, compares canvas revision/elements/positions/history and verifies no canvas command is posted before review and authorization, then confirms one authorized edit. It selects `opencode-go` / `kimi-k3`, saves and activates without entering a key, restarts the labelled API, checks the selection survives, and expects an explicit missing-grant Ask Pi to return `pi_go_grant_unavailable` without appending a turn or answer. These are test assertions, **not yet a pass on the integrated image**. Saving/activation are local configuration operations; they do not establish subscription entitlement, provider access, actual provider behavior, or absence of all server egress. The separate invite test uses the **networkless deterministic test worker**, not Go or live inference.

Set `GO_BROWSER_CAPTURE=1` to capture synthetic-data app views for fixture proposal, canvas review, Go settings, and missing-grant error at `docs/screenshots/go-preview-*.png`. Captures occur only after setup and assert no visible password field and empty browser local/session storage. These checks are not a substitute for visually inspecting each PNG for secrets and personal data before sharing. No traces or persistent browser profiles are used.
## Reproduction (pending final image)

From the repository root, with Docker, Node, Playwright Core and Chromium installed, set the following to local paths and the integrated image. Do not provide provider keys, real project data, traces, or persistent browser profiles.

```sh
export TMPDIR="$HOME/.cache/rizzforge-go/tmp"
export RIZZFORGE_TEST_IMAGE=YOUR_INTEGRATED_LOCAL_IMAGE
export CONTRIBUTOR_PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs
export CONTRIBUTOR_CHROMIUM=/absolute/path/to/chromium
GO_BROWSER_CAPTURE=1 node test/opencode-go-browser/run.mjs
node test/opencode-go-browser/run.mjs --invite
```

The runner resolves the image ID and creates randomly named, labelled resources on loopback using `infra/pi-test/run.sh`; the test verifies label and port before reading the one-time setup token into process memory. The `--invite` path reuses `test/contributor-invite-browser/invite.test.mjs`. Cleanup removes only resources carrying the generated installation label. Both commands mutate and destroy their dedicated installations. Treat failures as unverified, not as proof of missing functionality; rerun with fresh resources after debugging. The Go journey needs to be exercised against the final image and its precise environment, image ID, commands and outcomes recorded here before any release claim.

## Harness smoke run, not Go evidence

On 2026-12-03 both commands above passed (one test each) against the **older** local `rizzforge:contributor-verified` image `sha256:b3d6d74cc7dc96e48b7e3a80b92622e91fc84ba1aa7b5d20843057eba3ed109f`, not the final Go image. They used the helper's deterministic, networkless test worker. The invite run exercised UI invitation, a fresh contributor context, shared interview answers and a proposal confirmation; it is not a Go result. The owner run only checked setup and settings navigation. No screenshots were taken.

Environment: Linux 6.12.113+deb13-cloud-amd64 x86_64, Docker server 26.1.5+dfsg1, Node v20.19.6 (below the repository's declared >=22.19), Playwright Core 1.53.2, Chrome for Testing headless shell 143.0.7499.4. The exact reproduction commands were the two above, with `RIZZFORGE_TEST_IMAGE=rizzforge:contributor-verified`, `CONTRIBUTOR_PLAYWRIGHT=/home/mojo/.cache/rizzforge-round3/check/test/a03-workshop/node_modules/playwright-core/index.mjs` and `CONTRIBUTOR_CHROMIUM=/home/mojo/.cache/rizzforge-contrib/tmp/browsers/chromium_headless_shell-1200/chrome-headless-shell-linux64/chrome-headless-shell`.


## Extended harness pre-integration attempt

The expanded V1 owner test was run against the same older `rizzforge:contributor-verified` image on 2026-12-03, with screenshots disabled. The demo load, note creation, fixture proposal pre-confirmation checks and apply, and local demo chat canvas suggestion/review/authorization assertions completed; the run then **failed at Go profile configuration**, as expected for an image predating that UI. This is a partial harness check on the older production entry point, not a Go pass. The full run, screenshots, README verification, and integrated image identity remain pending. During harness development an initial canvas projection comparison incorrectly included its event watermark (which changes on chat events); the test now compares canvas revision, elements, positions, and history while separately counting canvas writes.
