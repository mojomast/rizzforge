# Independent A11/A09 handover review

Reviewed base `609dc7583db1ef9f087645c41f0758fd74621996`, including worker attribution commit `0d54c7fc670d8cc46a6b275c0ff67ff6b7869900`. Independent review by Terra; no provider credentials, real repositories, external provider traffic, screenshots, or live merge. Evidence below is local and synthetic. It is not a release-gate or live-provider attestation.

## Results and boundaries

* **Production entry point exercised:** `docker build -q -t rizzforge:terra-handover-609dc75 .` then `RIZZFORGE_TEST_IMAGE=rizzforge:terra-handover-609dc75 bash test/e2e/run.sh` passed (6 transport checks, one container workflow). The workflow uses synthetic local board/review data, not a provider merge. It does not test repository-scoped handover HTTP or its column permissions.
* **Current worker, fixture provider:** `PATH="/tmp/opencode/rf-terra-bin:$PATH" bash test/sync/run.sh` passed, including `test/worker/intent.mjs` and `test/worker/authority.mjs`: rollback/event/watermark, CAS, fixture worker transitions, authority revocations, stale claim recovery, late response fencing, scoped rival fixture, and reconciling handover. PostgreSQL is disposable and non-bypass for worker tests; provider transport and private policy/approval are synthetic. The handover test calls `windowHttp` directly, not authenticated HTTP nor the production role split. The synthetic window is seeded because public preview cannot provision repository windows. This is not an end-to-end live worker/provider test.
* **Independent attribution regression:** `/tmp/opencode/rf-terra-node --test test/terra-handover/*.test.mjs` passed: unique matching, stale fence, wrong actor/status, plan, repo/package, newer submission and ambiguity rejected. Pure unit test.
* Initial `bash test/sync/run.sh` failed because `pg` was absent and host Node was 20.19.6. A second attempt using the image's Node 22.23.5 and root dependencies failed for missing planner dependencies. For the passing run, both dependency trees and Node were copied from the locally built production image, without invoking npm or inheriting package credentials:

```sh
c=$(docker create rizzforge:terra-handover-609dc75)
docker cp "$c:/app/node_modules" ./node_modules
docker cp "$c:/app/apps/planner/node_modules" ./apps/planner/node_modules
docker cp "$c:/usr/local/bin/node" /tmp/opencode/rf-terra-node
docker rm "$c"
mkdir -p /tmp/opencode/rf-terra-bin
ln -sf /tmp/opencode/rf-terra-node /tmp/opencode/rf-terra-bin/node
PATH="/tmp/opencode/rf-terra-bin:$PATH" bash test/sync/run.sh
/tmp/opencode/rf-terra-node --test test/terra-handover/*.test.mjs
```

Environment: Linux, Docker server 26.1.5+dfsg1, pinned Dockerfile Node and PostgreSQL 17 images; image Node 22.23.5. `test/sync/run.sh` generates and destroys its own disposable DB credential. Do not capture it in logs.

## Review observations and remaining gates

* Register checks approval, policy and project under shared transaction locks, computes a link only at authorization, requiring latest submission, submitted attempt, same actor/fence, plan, repository and package, and exactly one matching window. It does not reconstruct links on recovery. Per-transition intent update, project sequence update and event insert share a transaction. Handover takes `FOR SHARE` on the project row before reading provider rows; a concurrent worker transition cannot commit its project sequence until the reader finishes, giving the report a consistent committed watermark. Competing updates may wait or PostgreSQL may abort a deadlock; callers must tolerate failures. No independent controlled concurrent handover/transition race was run here.
* Handover filters by workspace, project, window and window repository, excludes authorized, and orders in-flight and merged-without-receipt before terminal results before limiting to 129; projection emits 128 plus truncation, and only a syntactically valid stored merge SHA is shown as merged. The priority/truncation behavior was inspected, not independently exercised with >128 rows. A malformed non-null merged SHA is projected as reconciling but is not prioritized by SQL; trusted worker settlement validates SHA before writing, so this depends on trusted DB integrity.
* Migration grants HTTP role only selected intent columns; RLS filters workspace/project, and internal route demands authenticated workspace read and project match before window authorization. Reviewed source, **not independently verified** against a repository-scoped HTTP request in the shipped split-role container, including cross-window denial. This is a remaining A11/A09 integration evidence gap, not a pass. No claim that seed rows were worker-produced.
* `infra/github-worker/profile.sql` / `test/worker-role/run.sh` explicitly apply a historical patch to a `b4bdb53` worker fixture; they are not evidence that the current worker's new attribution/receipt column updates work under a separated worker role. Current production image starts the API; it does not establish a separately deployed least-privilege live worker. Treat current role deployment, repository-window provisioning, real provider operation, and authenticated scoped handover proof as blocked/not run until separately demonstrated.
