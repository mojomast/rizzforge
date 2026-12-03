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
