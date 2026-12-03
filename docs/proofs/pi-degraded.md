# V4 / PI-SET-03 — Chromium settings degradation

**Observed 2026-12-03:** the narrow degradation probe passed twice on fresh installations. Source under test: `fa21ffdc65445b1bb813993dc21f72febad03f58`; local shipped `rizzforge:pi-feature` resolved to Docker image ID `sha256:52bd17b19e5619559cacb2f10406c6b6491ca258f477019c0e6d98900cb83410`. Host: Debian 13, Linux `6.12.113+deb13-cloud-amd64` x86_64; Docker `26.1.5+dfsg1`, Node `20.19.6`, Playwright Core `1.53.2`, Chromium headless shell `152.0.7977.30`.

| Shipped browser action | Observed outcome |
| --- | --- |
| Two owner tabs save different profiles from the same settings revision. | Actual POSTs released together, with no mocked responses. One `200`, one `409 pi_config_changed`; one profile and one revision increment. The stale tab shows an alert, locks edits, and focuses Reload Pi settings. Enter reloads the winning model. |
| Both tabs explicitly check the saved profile. | One `200 test_ok`, one `429 rate_limited`. Success is a live status; the limit is an alert. Demo mode and the config revision are unchanged, with no jobs. |
| Activate a stored synthetic profile, stop the isolated worker, and queue from Studio. | `202`, then an invocation `role=status` shows failed / uncertain test accounting and the row gives `pi worker unavailable` as the reason. The job retains its exact model and configuration revision and has no proposal. |
| Restart the worker, verify a socket connection, then remove only the disposable master-key file. | Settings still shows configured test, with `Missing · version 1` and `Credential missing`. Explicit check returns `200` with `checkState: missing`. A new Studio attempt receives `503 pi_credential_unavailable` with a Settings-directed alert, and no extra job. |

Across both faults there was no demo button on the source note, no legacy `/propose` POST, no proposal or specification change, no foreign browser request, and no page exception. Inspected API and worker logs contained none of the generated setup token, CSRF token, or synthetic credential. Cleanup left no probe containers or volumes.

**Actionable accessibility defect:** When a check returns `checkState: missing`, the visible profile summary says “Credential missing,” but the live status says only “Profile check completed locally.” The normal focus target is Activate profile, which is disabled for a missing credential. In `apps/web/app.js`, derive the check announcement and focus target from the returned profile state: announce “Credential missing” and focus an enabled recovery control (for example, Credential action). Add an assertion for the missing-specific live announcement. This probe records the shipped behavior, not a fix.

## Reproduce

From the repository root, with Docker and Node 20+, set `PI_BROWSER_PLAYWRIGHT` to an absolute Playwright Core module path and `PI_BROWSER_CHROMIUM` to the Chromium executable. The runner accepts a local image, not an installation name or URL.

```sh
node --check test/pi-degraded/browser.test.mjs
bash -n test/pi-degraded/run.sh
RIZZFORGE_TEST_IMAGE=sha256:52bd17b19e5619559cacb2f10406c6b6491ca258f477019c0e6d98900cb83410 \
  bash test/pi-degraded/run.sh
```

The shipped launcher creates a UUID-named install on a free loopback port and a networkless test worker. The probe uses its own setup, synthetic credential and bundled Night garden fixture; it never opens the happy-path installation. No provider account, real project data, screenshots, or traces are used. The worker and key losses are real Docker operations against the probe's labeled resources, not HTTP stubs.

Limits: two tabs of one owner session, one supported browser build, one stopped-worker case and one absent-key-file case. Live-region assertions check DOM roles and messages, not a screen-reader run. Unavailable catalog entries, corrupt keys, other adapters or live providers, successful generation, and upgrade/restore are outside this proof.
