# A09 / R-SEC-01 — current offline worker isolation

**Base:** `b35c4ea3080a5e875e994a0ff1840fe9d1d769f4`. Deployable opt-in profile for the current `rf_merge_intent` fence/recovery contract, not the historical worker-role experiment. [Deployment and operations](../../infra/worker-isolated/README.md).

The Docker backend target runs the unchanged production startup and API. The sidecar has a separate OS identity, only one read-only Unix socket volume, no provider client or secret inputs, and no network attachment. Peer auth maps the kernel identity to `rf_offline_worker`; it is not selected by an application GUC or credential. The login can execute only the two application capabilities and has no table grants. Their sealed, non-login owner can read intent eligibility columns, update state/revision/outcome, advance the project sequence, and write and prune the outbox. It cannot read policy, approval, identity, writer, receipt or project payload columns. Each capability checks an operator-managed assignment against `session_user`; restrictive RLS repeats the assignment check alongside the existing scope policies. There is no path to register, set a marker or writer, dispatch, reconcile a provider result, or mint approval/policy/identity authority. Marker-present transitions retain the reservation and only move to `reconciling`.

## Reproduction

Linux `6.12.113+deb13-cloud-amd64` x86-64, Docker `26.1.5+dfsg1`, PostgreSQL `17.12` and Node `22.23.5`, local base production image `sha256:ca6b977111626c358dd04a241dd0a6c0ea2660b0b73fe2fcd1404999da2cfebb` (`rizzforge:verify-b35c4ea`). The test starts that base's production entrypoint via the derivative image, waits for HTTP readiness, installs the checked-in SQL as the operator and seeds synthetic rows. All eligible transitions are performed by invoking the actual worker image entrypoint through the deployment launcher. Test resources are temporary; no provider credentials, real repositories or provider requests are used.

```sh
export TMPDIR="$HOME/.cache/rizzforge-round4/tmp"
export DOCKER_BUILDKIT=0 # local legacy builder, no image pull
for target in backend worker; do
  docker build --network none --build-arg RIZZFORGE_IMAGE=rizzforge:verify-b35c4ea \
    --target "$target" -t "rizzforge:isolated-$target-b35c4ea" \
    -f infra/worker-isolated/Dockerfile .
done
RIZZFORGE_WORKER_BACKEND_IMAGE=rizzforge:isolated-backend-b35c4ea \
RIZZFORGE_WORKER_IMAGE=rizzforge:isolated-worker-b35c4ea bash test/worker-isolated/run.sh
```

Passed: production HTTP readiness before and after the run; peer login separation from both admin SQL roles and the runtime OS peer; catalog-checked worker/owner grants; cross-workspace and sibling-project denial; assignment checks across a reused session with preset custom GUCs; assignment removal; stale, fresh, mismatched-revision and replay behavior; marker preservation; one winner for concurrent fences; oldest-first 32-item recovery; transition rollback on failed event publication; retained unrelated events; and 37 events validated against the production `ProjectEvent` contract. The first readiness attempt with the stock mismatched internal port/origin did not pass the health probe; the verified profile listens on `8080` to match the configured loopback origin, without changes to the stock health code.

## Limits

This is a worker-specific slice of A09, not a complete acceptance pass. API and startup roles remain distinct in SQL but share UID 999 and the PostgreSQL container. The trust boundary excludes the Docker host, operators and the shared database backend. Assignment scope is project-wide and limits what the worker can do, not who has permission to run Docker. DB resource exhaustion and cross-tenant timing/metadata are not isolated; a worker can perform the allowed destructive fence operation in scope. Existing stock `worker.mjs` remains unchanged and its administrative offline invocation is not used in this profile. No live provider token issuance, GitHub writes, ingress/REST/SSE/WebSocket review, backup disclosure tests, upgrade testing or independent security approval are claimed.
