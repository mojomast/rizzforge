# Independent A09 offline worker review, round 4

Reviewed base `28168be3055913ca19fd4d9f70fbcd0969bccec1`; requirement R-SEC-01, acceptance A09. This is a worker-specific review, not an A09 pass. Only synthetic local data is authorized; no real repository, provider, credentials or online integration was used.

## Boundary review

The opt-in backend retains the production entrypoint and PostgreSQL and adds a second Unix socket. The launcher uses UID/GID 65532, a read-only socket volume and root filesystem, no network, dropped capabilities, no-new-privileges and resource limits. The operator peer uses UID 65531; the API/startup/backend share UID 999. Peer maps bind OS identities to DB identities, rather than accepting a caller-selected SQL role. The backend and its operator, Docker daemon and host remain trusted; this is not isolation of the API from its administrative DB role or PostgreSQL. The worker image copies the production Node dependencies, so its filesystem is broader than just its executable, though no provider or credentials are mounted by the launcher.

The worker login has no direct application table grants; the non-login, non-inheriting function owner has scoped column grants and scoped event deletion. SECURITY DEFINER functions pin search_path and override scope GUCs; they check the assignment using `session_user` and restrictive RLS repeats it. Assignment is operator-managed, project-wide, not an immutable per-intent or per-repository capability; the worker cannot modify it under the reviewed grants. Trusted operators can change assignments, and the worker can fence any eligible assigned intent. This is an administrative scope boundary, not immutable assignment provenance or a defense against a compromised backend/host. Public database metadata and availability remain shared.

Removal denies fresh work, not necessarily in-flight work: open transactions can retain snapshots or complete transitions. The documented stronger procedure stops worker containers, removes the assignment and terminates remaining sessions, optionally setting NOLOGIN; committed effects persist. Recovery selects at most 32 stale dispatching intents, then fences each independently with a revision guard. A marker produces `reconciling` and preserves the reservation rather than claiming provider reconciliation. This is offline fencing, not a live sender, external outcome reconciliation, or crash/restore proof.

## Reproduction and result

Environment: Linux 6.12.113+deb13-cloud-amd64 x86_64, Debian 13, Docker 26.1.5+dfsg1 overlay2; checkout clean at the base. Build and execution results are recorded below. Docker 26 is below the documented 28+ networking prerequisite; the test uses `--network none` and no published ports.

The clean production Dockerfile build below **failed** at the first `npm ci` with npm's `Exit handler never called!` under `--network none`; no network-enabled retry was authorized. Thus a clean independently built production image is **not proved**. As a fallback only, the prior local image `rizzforge:verify-b35c4ea` (`sha256:ca6b977111626c358dd04a241dd0a6c0ea2660b0b73fe2fcd1404999da2cfebb`) was used to construct a derivative: source diff in Dockerfile production inputs between `b35c4ea` and the reviewed base contains only the new `apps/workers/github/isolated-offline.mjs`, which was copied into that image. This is not an independent clean rebuild or proof of the provenance of the cached image. The worker target itself copies that script directly from the reviewed checkout.

**Fallback run passed:** the existing synthetic harness reported production startup and HTTP readiness, then peer/privilege/assignment, stale and replay, concurrent fence, bounded recovery, rollback, and 37 event checks. It tests assignment removal for subsequent work, not in-flight revocation or the full termination procedure. Fallback image IDs: production `sha256:d61f61f1c5491a8b9928499fe20847722ba1f3f3064f5f31d2b82828c45a4187`; backend `sha256:7786b54457ab0b98384f8bae7b1d0dbf53bf8c7de4446fe332fed953ca56cbdc`; worker `sha256:9bb1252eb5a5f536777f513fe12b50c5306de19988e23968c6bd001d36cd11b1`. The fallback contains Node 22.23.5 and PostgreSQL client 17.12. Existing test code and seeded data are fixtures; readiness and worker invocations are observations of these local container entrypoints, not live-provider results.

```sh
export TMPDIR="$HOME/.cache/rizzforge-round4/tmp" DOCKER_BUILDKIT=0
mkdir -p "$TMPDIR"
docker build --network none -t rizzforge:terra-r4-28168be .
git diff --stat b35c4ea 28168be -- Dockerfile apps packages contracts infra/container package-lock.json package.json
# Fallback only, after the failed clean build:
printf '%s\n' 'FROM rizzforge:verify-b35c4ea' \
  'COPY --chown=999:999 apps/workers/github/isolated-offline.mjs /app/apps/workers/github/isolated-offline.mjs' \
  > "$TMPDIR/terra-r4-rebase.Dockerfile"
docker build --network none -f "$TMPDIR/terra-r4-rebase.Dockerfile" -t rizzforge:terra-r4-fallback .
for target in backend worker; do
  docker build --network none --build-arg RIZZFORGE_IMAGE=rizzforge:terra-r4-fallback \
    --target "$target" -t "rizzforge:terra-r4-$target" -f infra/worker-isolated/Dockerfile .
done
RIZZFORGE_WORKER_BACKEND_IMAGE=rizzforge:terra-r4-backend \
RIZZFORGE_WORKER_IMAGE=rizzforge:terra-r4-worker bash test/worker-isolated/run.sh
```

The existing test seeds synthetic SQL rows as a trusted operator, starts the production backend entrypoint and invokes the shipped opt-in worker launcher. It is not independent provisioning via a real user journey. No screenshot was captured. Full A09 requires separate ingress, stream, token, audit/backup, credential revocation and process-boundary evidence; full A12 requires deployed crash/restore and replay. No provider claims follow from this review.

## Supplied candidate cross-check

The supplied local `rizzforge:rc-92a887c` resolves to immutable image ID `sha256:255f20244c2192ae84cf654db78c963eea78a6464a447db2ff781de9f5286ea0`; its configured entrypoint is the production `bash /opt/rizzforge/entrypoint.sh`. This image is a supplied candidate, not an independently verified build provenance. Candidate source commit `92a887c36af299efcc7f56c952938bd51d03e2e5` differs from the reviewed base in notice-related Dockerfile and browser-bundle build changes and supply-chain files; the worker profile and worker tests have no diff. Thus this cross-check is not an exact-image rebuild of `28168be` and does not erase the failed clean build above.

**Final result: both opt-in targets built and the offline synthetic harness passed** with the supplied candidate: production startup/HTTP readiness, peer/privilege/assignment, stale/replay, concurrent fence, bounded recovery, rollback and 37 event checks. Backend image `sha256:14df5002ad7b2aed98788ba8b12b1c6e2f303a530df001b218f6c461d883c3b2`; worker image `sha256:9bb1252eb5a5f536777f513fe12b50c5306de19988e23968c6bd001d36cd11b1`. This closes the local candidate execution, not the clean-build failure or the outstanding A09/A12 claims.

To reproduce, stage only tracked source at the reviewed commit, make it readable to the Docker daemon, and use the immutable ID rather than resolving the tag again. No secret files are staged:

```sh
export TMPDIR="$HOME/.cache/rizzforge-round4/tmp" DOCKER_BUILDKIT=0
stage=$(mktemp -d "$TMPDIR/terra-r4-src.XXXXXXXX")
git archive 28168be3055913ca19fd4d9f70fbcd0969bccec1 | tar -x -C "$stage"
chmod -R a+rX "$stage"
image=sha256:255f20244c2192ae84cf654db78c963eea78a6464a447db2ff781de9f5286ea0
for target in backend worker; do
  docker build --network none --build-arg "RIZZFORGE_IMAGE=$image" --target "$target" \
    -t "rizzforge:terra-r4-rc-$target" -f "$stage/infra/worker-isolated/Dockerfile" "$stage"
done
RIZZFORGE_WORKER_BACKEND_IMAGE=rizzforge:terra-r4-rc-backend \
RIZZFORGE_WORKER_IMAGE=rizzforge:terra-r4-rc-worker bash test/worker-isolated/run.sh
rm -rf "$stage"
```
