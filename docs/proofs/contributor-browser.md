# Contributor browser verification — incomplete, not a release pass

Base under test preparation: `98ad04620acb110946d61764e4b30b7061b7bf0c`; frozen proposed interface: `contracts/contributor.md` in the integrator checkout. As of this handoff the integrator checkout has no contributor conversation implementation or integrated image. **No V1, V2, V3 or Q1 acceptance is claimed.** No integrated browser run or screenshots have been obtained. The source-only harness was checked with `node --check test/contributor-browser/browser.test.mjs`; this is not runtime or browser evidence. All names and text in the harness are synthetic; the Pi test worker, when used, is deterministic and networkless, not a live provider. No real users, human usability study, live model, provider spend, or separate-host test has been performed.

## Reproduction (fresh disposable installation only)

From an integrator checkout containing the integrated production image:

```sh
./infra/pi-test/run.sh start rizzforge-contributor-check PORT IMAGE
```

Use a unique name, unused loopback port and the exact locally built integrated production image. The script creates labelled resources; it does not adopt an existing installation. Then from the verification checkout:

```sh
export CONTRIBUTOR_ORIGIN=http://127.0.0.1:PORT
export CONTRIBUTOR_CONTAINER=rizzforge-contributor-check
export CONTRIBUTOR_PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs
export CONTRIBUTOR_CHROMIUM=/absolute/path/to/chromium
node --test test/contributor-browser/browser.test.mjs
```

This consumes the one-use setup token, creates synthetic participants and data, revokes one device and restarts the named API container. Never run it against a shared installation. The harness verifies the container label and exact loopback port before reading the token into memory; it does not log credential material or record a trace. Retry with a fresh installation, not an already consumed one. `CONTRIBUTOR_CAPTURE=1` enables screenshots only after the synthetic conversation; inspect and redact screenshots before retaining them. At present no screenshots are claimed or checked in.

## Current scope and blockers

The initial harness uses the shipped entry point in three isolated browser contexts and enrolls two independent contributors with `test/e2e/device-helper.mjs`. It uses API calls, not UI interaction, to create the synthetic conversation and interview; it checks explicit answer attribution and selection, recap correction/source IDs, staging, reload, device revocation, restart, basic CSP, cross-origin browser requests, focus and viewport overflow. Its assumptions about UI mount, route responses and status codes must be reconciled against the integrated build by running it. Enrollment is API-driven, not UI redemption. Browser contexts are synthetic automation, not two human contributors.

**Still missing:** genuine browser-operated team post and explicit Pi ask, disabled/exhausted-budget and network/worker no-work assertions while waiting, proposal apply and separate approval, stale/replay/concurrency adversarial checks, revocation clearing private visible text, screen-reader announcements, 200% zoom, actual UI usability/focus/error tests, landing screenshot, visually verified screenshots, and live/integrated run results with image digest and environment. The current code does not satisfy the full requested scenario; do not treat its existence as a pass. Browser request monitoring alone does not prove no worker/provider egress. Further independent review and release-gate runs are required.
