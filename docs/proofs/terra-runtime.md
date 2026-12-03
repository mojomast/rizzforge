# Terra second pass — participants and concurrency

Base `19fccc7f2faebc50b905af222ff6f2a0cf09cbe9`. Review and implementation are this independent Terra lane, not a separate third reviewer. All participant names, keys, and projects below are synthetic. No GitHub provider was contacted; no screenshot was taken. A separate UI/screenshot pass remains outstanding.

## Shipped-entry-point evidence

On Linux, Docker Engine 26.1.5, `docker build -q -t rizzforge:terra-races .` built image `sha256:3e31e4a72211752f67836ef0cd289201210d7e46fe367e7101980dc735aa19c7` from the base tree. The image pins Node and PostgreSQL in the Dockerfile. With a fresh Docker volume and the real HTTP server, the companion runner passed using Node 22.23.5. It consumes the one-use owner setup, creates independent observer-human and implementer-agent identities, performs real generated Ed25519 start/approval/confirm/activation and fresh challenge signatures, checks replay rejection and credential types, owner-only list denials, unknown-project denial, missing-CSRF denial, and revokes the human device while its SSE connection is open. The stream closed after revocation, a fresh HTTP request returned 401, and the agent sibling remained authorized. The first attempt incorrectly expected 403 from a nonexistent POST endpoint (404); the corrected test targets device revocation and passed on a new volume. No live Tailcat, transport attestation, or remote enrollment is demonstrated: transport is explicitly `local-dev`.

A01/A02/A09: this is real local image/HTTP evidence, not a unit fixture. The unknown-project check is not a second real tenant; actual cross-tenant behavior is separately tested in the database fixture below. CSRF coverage is one missing-token case, not every origin/host/cookie combination. A07: no real GitHub and no merge via shipped entry point. A12: not established by these checks. Do not treat this as a release acceptance pass.

## Reproduce standalone (destructive to the fresh deployment)

Run from this worktree. Requires Docker and curl, with port 17435 free. Uses a dedicated temporary volume, loopback publication, protected local setup file, and guaranteed cleanup. The file and all generated secrets must remain local and must not be printed, captured, or committed. Never point this at an existing installation: it consumes its setup token. The runner exports `runParticipants({origin, setupFile})` for other harnesses.

```bash
set -eu
umask 077
id="terra-participants-$(date +%s)-$$"
root=$(mktemp -d /tmp/opencode/terra.XXXXXX)
cleanup() { docker rm -fv "$id" >/dev/null 2>&1 || :; docker volume rm "$id" >/dev/null 2>&1 || :; rm -rf "$root"; }
trap cleanup EXIT
docker build -q -t rizzforge:terra-races .
origin=http://127.0.0.1:17435
docker run -d --name "$id" --mount "type=volume,src=$id,dst=/data" \
  --cap-drop ALL --security-opt no-new-privileges \
  -e RIZZFORGE_ORIGIN="$origin" -p 127.0.0.1:17435:7410 rizzforge:terra-races >/dev/null
for i in $(seq 1 120); do curl -fsS "$origin/readyz" >/dev/null 2>&1 && break; sleep .25; done
curl -fsS "$origin/readyz" >/dev/null
docker exec "$id" cat /data/setup-token > "$root/setup-token"
docker run --rm --network host -v "$PWD/test/e2e/participants.mjs:/runner.mjs:ro" \
  -v "$root/setup-token:/setup-token:ro" -e RIZZFORGE_ORIGIN="$origin" \
  -e RIZZFORGE_SETUP_FILE=/setup-token node:22-bookworm-slim node /runner.mjs
```

The container-based client avoids relying on a host Node older than the package's Node 22 requirement. Image tags for the client and test PostgreSQL below are not digest pinned; record the resolved digest when reproducing for release.

## Concurrency review and fixtures

`node --test test/github/broker.test.mjs`: 45 passed, Node 20.19.6 on host. In-memory synthetic fixtures exercise two competing CAS dispatches, generation/pause/revocation races at the modeled send boundary, exact-head invalidation, ambiguous result quarantine and no retry. This is not durable-store, integrated HTTP, actual provider enforcement, or live GitHub evidence. In particular the fixture's `beginSend` and provider behavior are injected assumptions; production still needs the transactionally fenced store, trusted gate inputs, and real provider proof described in `f2.md`. The irreversible gap between committing a marker and writing to a remote socket cannot be resolved by this test.

Identity fixture: 5 passed, including actual PostgreSQL lock-wait observations in both revocation orderings, two-tenant isolation on a reused pool, concurrent owner setup/confirm, and restricted runtime role. This tests identity module transactions directly, not HTTP streams or independent deployed instances. Reproduce using a disposable network/database (trust is permitted only within this isolated test network):

```bash
set -eu
id="terra-pg-$$"; net="$id"
cleanup() { docker rm -f "$id" >/dev/null 2>&1 || :; docker network rm "$net" >/dev/null 2>&1 || :; }
trap cleanup EXIT
docker network create "$net" >/dev/null
docker run -d --name "$id" --network "$net" -e POSTGRES_HOST_AUTH_METHOD=trust postgres:17-bookworm >/dev/null
for i in $(seq 1 60); do docker exec "$id" pg_isready -U postgres >/dev/null 2>&1 && break; sleep .25; done
docker run --rm --network "$net" --entrypoint node -v "$PWD/test/identity:/app/test/identity:ro" \
  -e IDENTITY_TEST_DATABASE_URL="postgresql://postgres@$id/postgres" -e IDENTITY_TEST_SPLIT_ROLE=1 \
  rizzforge:terra-races --test /app/test/identity/identity.test.mjs
```

No contract changes; remaining live provider, multi-host, UI screenshot, and full acceptance gates are blocked/not run, not inferred from these tests.
