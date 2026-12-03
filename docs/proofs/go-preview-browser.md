# Go preview browser verification — pending integrated image

**Status: blocked / not run.** This is a verification harness handoff, not release evidence. Base checkout `558f511c8dc24d17c13885d5367195d0f8c19d8e` predates the Go integration; no final Docker image was supplied during this pass. No screenshot has been captured. No claim is made that the Go profile, demo, missing-key error, interview or proposal works on the integrated app, nor that README instructions have been verified.

The new owner test currently verifies only fresh setup and navigation to Pi planner settings. It must be extended against the integrated UI to verify demo behavior; Go profile save, selection and persistence across restart without a key or spend; explicit missing-key failure; and Pi canvas proposal non-application before confirmation and application afterward. Capture actual synthetic-data screenshots only after checking the displayed content for credentials and other sensitive information. Review screenshots before committing them. Existing invite test exercises separately enrolled contributor UI, a shared interview answer and explicit proposal confirmation with the **networkless deterministic test worker**, not Go or live inference; it does not establish the missing Go cases. The two commands below use separate fresh installations, not a shared owner session.

## Reproduction (pending final image)

From the repository root, with Docker, Node, Playwright Core and Chromium installed, set the following to local paths and the integrated image. Do not provide provider keys, real project data, traces, or persistent browser profiles.

```sh
export TMPDIR="$HOME/.cache/rizzforge-go/tmp"
export RIZZFORGE_TEST_IMAGE=YOUR_INTEGRATED_LOCAL_IMAGE
export CONTRIBUTOR_PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs
export CONTRIBUTOR_CHROMIUM=/absolute/path/to/chromium
node test/opencode-go-browser/run.mjs
node test/opencode-go-browser/run.mjs --invite
```

The runner resolves the image ID and creates randomly named, labelled resources on loopback using `infra/pi-test/run.sh`; the test verifies label and port before reading the one-time setup token into process memory. The `--invite` path reuses `test/contributor-invite-browser/invite.test.mjs`. Cleanup removes only resources carrying the generated installation label. Both commands mutate and destroy their dedicated installations. Treat failures as unverified, not as proof of missing functionality; rerun with fresh resources after debugging. The runner needs to be exercised against the final image and its precise environment, image ID, commands and outcomes recorded here before any release claim.

## Harness smoke run, not Go evidence

On 2026-12-03 both commands above passed (one test each) against the **older** local `rizzforge:contributor-verified` image `sha256:b3d6d74cc7dc96e48b7e3a80b92622e91fc84ba1aa7b5d20843057eba3ed109f`, not the final Go image. They used the helper's deterministic, networkless test worker. The invite run exercised UI invitation, a fresh contributor context, shared interview answers and a proposal confirmation; it is not a Go result. The owner run only checked setup and settings navigation. No screenshots were taken.

Environment: Linux 6.12.113+deb13-cloud-amd64 x86_64, Docker server 26.1.5+dfsg1, Node v20.19.6 (below the repository's declared >=22.19), Playwright Core 1.53.2, Chrome for Testing headless shell 143.0.7499.4. The exact reproduction commands were the two above, with `RIZZFORGE_TEST_IMAGE=rizzforge:contributor-verified`, `CONTRIBUTOR_PLAYWRIGHT=/home/mojo/.cache/rizzforge-round3/check/test/a03-workshop/node_modules/playwright-core/index.mjs` and `CONTRIBUTOR_CHROMIUM=/home/mojo/.cache/rizzforge-contrib/tmp/browsers/chromium_headless_shell-1200/chrome-headless-shell-linux64/chrome-headless-shell`.
