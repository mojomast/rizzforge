# Pi lifecycle production-container proof — deterministic transport

**Outcome:** the independent settings and runtime probes passed through the production entrypoint. See [observed results](#independent-local-execution--2026-12-03-utc). The original pre-integration notes below describe the starting point. Additional integrated cases exercise two separately provisioned installations (`test/pi-lifecycle/two-installations.test.mjs`) and an exact duplicate queued request superseded before any authorized turn (`test/pi-lifecycle/queue.test.mjs`).

Base: `95f8fc88a5b2cb5872132b2f3bb77a6a7888b1b1`. This is an independent black-box test, not a provider capability test. It uses an enrolled synthetic reviewer and a randomly generated synthetic write-only credential. It does not send data to a live provider. Never capture setup tokens, request bodies, database dumps, raw logs or screenshots containing credentials as evidence.

## Reproduction (requires integrated image and deployment helper)

From the integrated repository, build the production Docker image and start a fresh disposable deployment with `infra/pi-test/run.sh start NAME PORT IMAGE`, using a name beginning `rizzforge-pi-` and a loopback port. Then:

```sh
RF_PI_NAME="$NAME" RF_PI_ORIGIN="http://127.0.0.1:$PORT" node --test test/pi-lifecycle/settings.test.mjs
infra/pi-test/run.sh stop "$NAME"
```

The deployment helper is responsible for isolating the API, worker, data, socket and key resources. Dispose of the fresh volumes after investigation. The test avoids printing response bodies and inspects response JSON and container logs in memory for remembered secrets. Input requests carrying write-only credentials are intentionally excluded. This is not a comprehensive secret scan: database rows, receipts, SSE and artifacts are not yet covered.

## Historical pre-integration handoff

**Not run:** the assigned base does not yet contain the Pi API, worker, or `infra/pi-test/run.sh`; an integrated deployment and image have not been supplied. No production-container behavior is claimed. Node syntax can be checked independently with `node --check test/pi-lifecycle/settings.test.mjs`.

**Outstanding / blocked:** two real project scopes and cross-scope denial; credential rotation and key loss; database/receipt/SSE/artifact scanning; explicit-check no-network proof; stale queued/result handling; cancellation on both sides of handoff; budget accounting and no reset; conservative restart; actual sidecar execution. The test's route and status expectations remain unverified against the integration. These gaps block V2/V3/V5 acceptance.

## Runtime probe prepared after initial handoff

`test/pi-lifecycle/runtime.test.mjs` drives the real HTTP entry point and sidecar. It prepares synthetic sample artifacts, replaces and rotates a randomly generated key, replays its idempotency key, checks explicitly, observes SSE in memory, fills the sidecar slot, cancels a queued job and a running job, changes a selected artifact, supersedes configuration, kills and restarts the API during a handoff, exhausts the wallet through HTTP, and tests that exhaustion survives configuration changes and a restart. It also enrolls and revokes a reviewer and temporarily removes then restores the disposable installation's separate master key file. It scans scoped public database rows (including receipts), response JSON, SSE, API and worker logs for the synthetic keys and their SHA-256 hashes without recording those values. These are assertions, **not observed results**. The DB scan is scoped to the test workspace/project, not a forensic scan of PostgreSQL WAL, free pages, external infrastructure or unscoped tenants.

Use a **different fresh installation** from the settings probe; bootstrap is one-shot. Set a bounded delay on the worker before `start`, so a turn is observable and a second job can be queued. Example, once the integrator image and helper are available:

```sh
NAME="rizzforge-pi-$(cat /proc/sys/kernel/random/uuid)"
PORT=17410
IMAGE=rizzforge:pi-integration
RIZZFORGE_PI_TEST_TURN_DELAY_MS=3000 infra/pi-test/run.sh start "$NAME" "$PORT" "$IMAGE"
RF_PI_NAME="$NAME" RF_PI_ORIGIN="http://127.0.0.1:$PORT" node --test test/pi-lifecycle/runtime.test.mjs
infra/pi-test/run.sh stop "$NAME"
```

No screenshots are produced. The test kills/restarts the named API container and manipulates its dedicated key volume; never point it at an existing installation. It retains resources on failure for private investigation. Remove only the disposable containers and their three named volumes after inspection. `node --check test/pi-lifecycle/runtime.test.mjs` passes; the runtime and image have **not** been exercised yet. The runtime probe has not established two independently enrolled project scopes or cross-scope database isolation. Runtime-dependent assumptions, including queue serialization and wallet capacity/rate limiting, still need independent execution and possible correction; none are release evidence until observed.

## Independent local execution — 2026-12-03 UTC

Candidate source supplied by integrator: `201ddb1c0c8f0d3332731664896ce6691e9ff673`; supplied local production image `rizzforge:pi-runtime`, immutable image ID `sha256:5720ac8e9e5ed28e2f4c0c5959a83c55dcb8c39b38f5deb65956193c1e506582`. These are local synthetic test results, not live-provider evidence. Host Linux `6.12.113+deb13-cloud-amd64`, host Node `v20.19.6`; container Node `v22.23.5`, PostgreSQL client `17.12`. The production worker was on Docker network `none`; its derived image ID was `sha256:327871f4355c99b7a3d1d6e1bb059552c104de19bed5d006dbfbbc7c8166a30e`.

- Supplied fresh installation `rizzforge-pi-terra-a`, loopback port `17481`: `RF_PI_NAME=rizzforge-pi-terra-a RF_PI_ORIGIN=http://127.0.0.1:17481 node --test test/pi-lifecycle/settings.test.mjs` **passed** (1 test).
- Supplied fresh installation `rizzforge-pi-terra-b`, port `17482`, synthetic turn delay 1800 ms and claim delay 800 ms: the original `runtime.test.mjs` **passed** (1 test, about 259 s). This earlier run observed HTTP `running` but did not independently confirm an authorized turn and is not counted as proof of after-handoff timing.
- Fresh installation `rizzforge-pi-terra-d`, port `17531`, same image and delays: revised `runtime.test.mjs` **passed** (1 test, about 32 s). The revised probe waits for scoped database job state `running` **and `turns >= 1`** before post-handoff cancellation, source/config changes, crash, and deliberate budget consumption. It also verifies an actual settled proposal and provenance, precise wallet changes on queued versus running cancellation, no balance reset on supersession or restart, the stale/config/restart reasons, exhaustion, restored key binding and revoked reviewer. Exhaustion uses actual running cancellations with uncertain accounting rather than relying on an assumed number of small successful completions.

Reproduce the revised run on a fresh installation, from the integrated repository:

```sh
RIZZFORGE_PI_TEST_TURN_DELAY_MS=1800 RIZZFORGE_PI_TEST_CLAIM_DELAY_MS=800 \
  infra/pi-test/run.sh start "$NAME" "$PORT" rizzforge:pi-runtime
RF_PI_NAME="$NAME" RF_PI_ORIGIN="http://127.0.0.1:$PORT" node --test test/pi-lifecycle/runtime.test.mjs
infra/pi-test/run.sh stop "$NAME"
```

An attempted new installation `rizzforge-pi-terra-c` could not bind port 17483 because another installation owned it; it never reached readiness, was not tested, and its newly allocated resources were removed. No product defect was inferred. Test installations a, b and d were retained for authorized private inspection. The test scans scoped table JSON, responses, SSE and logs in memory; it does not prove absence in WAL, other tenants, or external infrastructure. It does not test two independently enrolled project scopes. Rotation/replay proves persisted version stability, not a live provider key revocation. No live provider, public-network dispatch, or screenshot was used or claimed.
