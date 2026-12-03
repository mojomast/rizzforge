# Terra round 3 — event retention and release evidence

Independent bounded review of immutable base `bdd33952def2908a040b446cecad971de649b9e4`; Linux x86-64 `6.12.113+deb13-cloud-amd64`, Docker Engine 26.1.5, Node 22.23.5 extracted from the just-built production image (`sha256:b249410b6560525080d0e78c31133e5d0864841b7f5b3ac75c5846cbf129b023`). All identities and data are synthetic; the production image, entrypoint, PostgreSQL, HTTP authentication, writes and event reads are real and local. No provider or remote testing, screenshots, or hosted CI run. This is not acceptance of a later SHA.

## Actionable findings

1. **Medium — draft event notifications cannot recover once project history exceeds retention.** `apps/api/events.mjs` treats a missing `Last-Event-ID` as zero and rejects a cursor below `seq - 1000`. Against the actual image, after 1,001 ordinary note commits, a newly opened authenticated events request without a cursor returned 410; cursor 1 opened and began with event 2. `apps/web/draft-src.js` creates a new `EventSource` without a cursor or history binding, closes it on error, and repeats the same subscription; consequently its new subscription cannot recover after this boundary. Its 12-second periodic draft-diff GET and error-triggered GET remain as a fallback, so this is loss of event-driven updates, not demonstrated data loss. Address the server/client bootstrap and history-bound resume together (for example, a supported authenticated snapshot-to-stream mechanism compatible with browser APIs), then add an actual browser two-context test above retention and after restart, verifying notification recovery as well as diff fallback. Do not claim actual browser behavior was observed in this run: no desktop browser was connected. The no-cursor 410 is an observed HTTP result; the repeated browser failure is a source-level inference.
2. **Release automation coverage gap.** `.github/workflows/local.yml` runs `test/release.sh`, whose sync suite runs DB-backed workflow cases and whose image journey exercises a bounded window. It does not run this retention case or a real-browser event-recovery case. Existing `test/interop/interop.test.mjs` proves CLI recovery with an impossible future cursor and restart, but explicitly does not generate more than 1,000 events. Add this retention regression and a browser job or explicit gated browser evidence. The workflow file and previous locally documented checks are not evidence that GitHub CI executed on this SHA. `docs/proofs/release-candidate-supply.md` reports an intermediate inventory/signature and explicitly no hosted execution; scans, notices, trusted release signer, registry artifact and release approval remain open.
3. **Authorization ordering scope.** For well-formed old or stale-history requests, anonymous clients got 401 with no history header, and an authenticated wrong project got 404 before history disclosure. Both events and snapshots returned 410 to an authorized caller for a deliberately mismatched history. This is not a universal auth-first parsing guarantee: a malformed `Last-Event-ID` gets 400 `invalid_parameter` before authentication. It reveals syntax validation, not event history in the tested response; clarify wording if strict auth-first for *all* failures is intended. No security impact beyond that ordering is established here.

## A09 and A11 assessment

The `docs/status.md` **Pending** labels are appropriate. A09's second tenant and reused-pool evidence is fixture-provisioned (`test/workflow/tenancy.test.mjs`), not two independently provisioned release tenants; the default container OS identity remains shared for privileged and HTTP components. Cross-tenant WebSocket, worker and token issuance, complete revocation, diagnostic/audit/backup secret review and production process isolation remain unproved; unsupported surfaces cannot be inferred from REST. This run only adds the narrowly described same-project HTTP cases, not a cross-tenant proof.

A11's prior `workflow-candidate.md` describes a real server and PostgreSQL with synthetic fixtures, not an overnight or real-provider run. The known DAG, low-confidence unknown duration, cap, pause and expiry have bounded local proof; upstream work remains unsettled and downstream wave release is denied. Empty external-action/in-flight lists do not prove provider reconciliation or a handover matched against real provider history. The Docker journey has a smaller window/pause subset; don't promote these to complete A11 acceptance. The earlier proof's SQL-aged independent lease is a fixture manipulation, not elapsed real time. Neither gate was fully rerun here.

## Reproduce

Only use a disposable local Docker host. The test runner creates and removes a fresh container, volume and private setup directory. It uses 1,001 actual authorized HTTP note writes, not database seeding. It checks an empty authenticated snapshot; bound expired and boundary cursors; an unbound new stream; fresh snapshot and heartbeat resume; stale-history/auth/project ordering. It does not test a restart or an actual browser. The first two `test/review` cases printed by the runner are fixtures; the other four are live anonymous HTTP denials. On this run review 6/6 and retention 1/1 passed. An initial version of the new test incorrectly expected `invalid_cursor` for malformed input; actual route validation produced `invalid_parameter`, and the corrected assertion was rerun successfully.

```sh
set -eu
docker build -q --target production -t rizzforge:terra-round3 .
mkdir -p /tmp/opencode/terra3-node /tmp/opencode/terra3-tmp
c=$(docker create rizzforge:terra-round3)
docker cp "$c":/usr/local/bin/node /tmp/opencode/terra3-node/node
docker rm "$c" >/dev/null
export PATH="/tmp/opencode/terra3-node:$PATH" TERRA_REPO="$PWD"
sed -e 's@cd "$(dirname "$0")/../.."@cd "$TERRA_REPO"@' \
    -e 's@test/e2e/journey.test.mjs@test/terra-round3/retention.test.mjs@' \
    test/e2e/run.sh > /tmp/opencode/terra3-run.sh
TMPDIR=/tmp/opencode/terra3-tmp RIZZFORGE_TEST_IMAGE=rizzforge:terra-round3 bash /tmp/opencode/terra3-run.sh
```

The runner substitutes only the journey file and keeps its normal Docker entrypoint, isolated volume and cleanup. Test credentials are held in the runner's private directory and memory, not reported. Full release profile, actual browser/fetch semantics, provider reconciliation and hosted CI were not run. Browser setup was attempted but the browser service was disconnected; no screenshots were captured.
