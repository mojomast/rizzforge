# Terra resume — starting boundary and reservation retirement

Independent review of base `368ab1b2ed2cdf237b703fef68a76f166442bb30`, Linux amd64, Docker Engine 26.1.5, shipped production image `sha256:5dbc29cdb773d7b9154182eb0d965c6913df1ce92c02ea2ecf071746266579c4`, Node 22.23.5 extracted from that image. Local disposable instances and synthetic identities/data only; no screenshots, remote scanning or provider. This is a bounded review, not acceptance or a separate review of a later candidate.

## Findings / limits

1. **High, existing release blocker — no live merge authorization integration demonstrated.** The earlier `trust-final.md` finding remains applicable to this base: `apps/workers/github/store.mjs` depends on injected trusted authorization and publication; the construction found is in `test/worker/intent.mjs`, not a production GitHub worker. The shipped journey itself returns 501 `capability_unavailable` for a synthetic merge tuple. Keep real-provider merge disabled; wire and independently validate the durable authorization source and provider before enabling. The fixture's exact-head board review is not a real provider gate.
2. **High, coverage gap — actual tenant and authority transitions are not established by this run.** The shipped image creates one workspace and project. A made-up `other` project returned 404, but this is not a second existing tenant or a cross-tenant ownership transfer. Reviewer and implementer are enrolled with different roles, not changed after enrollment; device revocation is not actor-role demotion or owner transfer. Add disposable two-real-tenant tests and exercise role/ownership changes through any shipped administrative entry point, including replays of earlier authorized operations and concurrent retirement, before claiming A06/A09 transition isolation. If the product has no such entry point, mark that transition unsupported/not tested rather than infer it from unknown IDs or SQL fixtures.
3. **Retirement bound:** the real local HTTP journey tested current-plan denial, stale revision denial, reviewer and attempt-owner agent denial, wrong project denial, successful owner retirement after approved-plan replacement, same-key replay, new-key denial, one event, old lease heartbeat denial and subsequent revised-plan release. It does not prove all revocation/demotion races, a director's permissions, different existing tenants, checkpoint-history invariance under every failure, or provider side effects. The implementation documents retirement as local, not prerequisite settlement or a provider call. No additional confirmed exploit was found.

## Results and reproducibility

`test/e2e/run.sh` passed the base journey (1/1) and review tests (6/6); participant run passed (including enrollment and device revocation). The first two review tests are isolated fixtures; the other four are anonymous HTTP denials against the running image. The copied `test/terra-resume/journey.test.mjs` adds benign negative retirement cases to the existing journey and passed 1/1 against a fresh container. The journey uses synthetic evidence and repository identifiers; its local board review is not GitHub evidence. Each journey takes about two minutes due to actual lease expiry. Containers, volumes and secret files are removed by the existing runner. Never use a non-disposable installation.

From repository root (Docker, curl and Node 22 required; no credentials should be printed):

```sh
set -eu
docker build -q -t rizzforge:terra-resume .
mkdir -p /tmp/opencode/terra-tmp
TMPDIR=/tmp/opencode/terra-tmp RIZZFORGE_TEST_IMAGE=rizzforge:terra-resume bash test/e2e/run.sh
TMPDIR=/tmp/opencode/terra-tmp RIZZFORGE_TEST_IMAGE=rizzforge:terra-resume RIZZFORGE_TEST_CASE=participants bash test/e2e/run.sh
# Runner normally selects the base journey. Substitute only that path in a
# temporary copy and keep its explicit worktree root; do not modify the runner.
export TERRA_REPO="$PWD"
sed -e 's@cd "$(dirname "$0")/../.."@cd "$TERRA_REPO"@' \
    -e 's@test/e2e/journey.test.mjs@test/terra-resume/journey.test.mjs@' \
    test/e2e/run.sh > /tmp/opencode/terra-run.sh
TMPDIR=/tmp/opencode/terra-tmp RIZZFORGE_TEST_IMAGE=rizzforge:terra-resume bash /tmp/opencode/terra-run.sh
```

For this run host Node was 20.19.6; Node 22.23.5 was copied from the just-built image into `/tmp/opencode/terra-node` via `docker create`, `docker cp <container>:/usr/local/bin/node /tmp/opencode/terra-node/node`, `docker rm <container>`, then prepended to `PATH`. The test files and runner are local fixtures; the HTTP server, image entrypoint, database, authentication and state transitions exercised were real local components. Prior proof documents describe their own environments and tests and are not reruns here. A07 real-provider and full A06/A09 acceptance remain blocked/not run.
