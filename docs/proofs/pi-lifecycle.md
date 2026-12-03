# Pi lifecycle production-container proof (incomplete)

Base: `95f8fc88a5b2cb5872132b2f3bb77a6a7888b1b1`. This is an independent black-box test, not a provider capability test. It uses an enrolled synthetic reviewer and a randomly generated synthetic write-only credential. It does not send data to a live provider. Never capture setup tokens, request bodies, database dumps, raw logs or screenshots containing credentials as evidence.

## Reproduction (requires integrated image and deployment helper)

From the integrated repository, build the production Docker image and start a fresh disposable deployment with `infra/pi-test/run.sh start NAME PORT IMAGE`, using a name beginning `rizzforge-pi-` and a loopback port. Then:

```sh
RF_PI_NAME="$NAME" RF_PI_ORIGIN="http://127.0.0.1:$PORT" node --test test/pi-lifecycle/settings.test.mjs
infra/pi-test/run.sh stop "$NAME"
```

The deployment helper is responsible for isolating the API, worker, data, socket and key resources. Dispose of the fresh volumes after investigation. The test avoids printing response bodies and inspects response JSON and container logs in memory for remembered secrets. Input requests carrying write-only credentials are intentionally excluded. This is not a comprehensive secret scan: database rows, receipts, SSE and artifacts are not yet covered.

## Evidence and limitations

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
