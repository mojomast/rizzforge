# Opt-in offline worker deployment

Use a trusted local rizzforge **production** image built from the same release as this profile (PostgreSQL 17). This is a companion to the current merge-intent schema. It is not the historical worker patch, and it does not modify or replace the standard deployment. The backend target keeps the production entrypoint, supervisor, API and migrations; it supplies a peer-auth config and a small PostgreSQL launch wrapper to expose a second Unix socket. No TCP database listener is added. The worker target contains the offline CLI, not the API or GitHub broker.

## Install

On one Linux Docker engine, with matching UID mappings across the two containers, build both targets from the repository root. Use local images or trusted pinned base images in production.

```sh
export RIZZFORGE_IMAGE=rizzforge:local  # same-release production image
export RIZZFORGE_WORKER_BACKEND_IMAGE=rizzforge:offline-backend
export RIZZFORGE_WORKER_IMAGE=rizzforge:offline-worker
docker build --network none -f infra/worker-isolated/Dockerfile --target backend \
  --build-arg RIZZFORGE_IMAGE="$RIZZFORGE_IMAGE" -t "$RIZZFORGE_WORKER_BACKEND_IMAGE" .
docker build --network none -f infra/worker-isolated/Dockerfile --target worker \
  --build-arg RIZZFORGE_IMAGE="$RIZZFORGE_IMAGE" -t "$RIZZFORGE_WORKER_IMAGE" .

export RIZZFORGE_WORKER_SOCKET_VOLUME=rizzforge-worker-pg
docker volume create "$RIZZFORGE_WORKER_SOCKET_VOLUME"
docker volume create rizzforge-data
docker run -d --name rizzforge --pull never --cap-drop ALL --security-opt no-new-privileges \
  -e PORT=8080 -p 127.0.0.1:8080:8080 \
  --mount type=volume,source=rizzforge-data,target=/data \
  --mount "type=volume,source=$RIZZFORGE_WORKER_SOCKET_VOLUME,target=/run/rizzforge-worker-pg" \
  "$RIZZFORGE_WORKER_BACKEND_IMAGE"
```

Use a **new local named volume** for the socket: Docker initializes its owner and mode from the backend image. Do not reuse the data volume or mount other content there. For an existing installation, back up first and stop the previous backend before starting this one against its data. See [standard operations](../README.md) for cold backup/restore and ingress; the socket volume is ephemeral and must not be backed up. The SQL profile is retained in the data backup.

Once `docker exec rizzforge node /opt/rizzforge/health.mjs` succeeds, run this **once** (not on every restart; an already installed profile fails closed on duplicate roles). The command uses an operator-only OS peer to install the SQL profile, not a password or the API's startup role:

```sh
docker exec --user 65531:65531 rizzforge psql -X -v ON_ERROR_STOP=1 \
  -h /run/rizzforge-worker-pg -U postgres -d rizzforge -f /opt/rizzforge/offline-worker.sql
```

The same operator can assign `rf_offline_worker` to exact existing workspace/project pairs, consulting the owner's authorization outside this CLI. Example identifiers below are synthetic:

```sh
docker exec -i --user 65531:65531 rizzforge psql -X -v ON_ERROR_STOP=1 \
  -h /run/rizzforge-worker-pg -U postgres -d rizzforge <<'SQL'
INSERT INTO rf_offline.assignment(login,w,p) VALUES ('rf_offline_worker','workspace','project');
SQL

bash infra/worker-isolated/run.sh recover workspace project
bash infra/worker-isolated/run.sh fence workspace project intent 2
```

`fence` exits 4 if absent, not assigned, terminal or not at the expected revision; `recover` prints a (possibly empty) result array. Recovery considers at most 32 dispatching intents older than two minutes per invocation, oldest first; each transition commits independently. Neither command registers, dispatches, sends, reconciles provider receipts or creates approvals. Run only on operator request; there is no new scheduler or HTTP endpoint.

Delete the assignment to stop fresh work. For immediate revocation, stop the active worker containers, remove the assignment, and terminate any remaining sessions of `rf_offline_worker` as the operator; already committed changes are not undone. For suspension of all assignments, additionally `ALTER ROLE rf_offline_worker NOLOGIN` before terminating sessions. An open transaction may otherwise retain an older assignment snapshot or complete an in-flight transition. To revert the deployment, stop worker jobs and use the original production image without the worker socket; the standard peer config has no worker or operator login path. The profile may remain dormant in the database. Re-run the integration test against a new release before upgrading this profile; it depends on current socket flags, intent states, project sequencing, and event retention.

## Boundary

The [`run.sh`](run.sh) launcher is part of the deployment: separate UID/GID 65532, private network and PID namespaces, no capabilities, no-new-privileges, read-only root filesystem, no environment forwarded from the operator, and **only** the read-only socket volume. Do not inject secrets, attach a network, or mount the backend data, source checkouts, or Docker socket. PostgreSQL checks kernel peer identity even on the shared worker socket: the operator peer (65531) and the existing `postgres` OS peer (999) cannot authenticate as the worker and vice versa. The worker opens only the `rf_offline_worker` login. The login has no direct application table privileges and cannot assume the non-login capability owner. The latter has narrow column privileges and restrictive assignment RLS; the two callable SQL functions enforce actor/scope without trusting caller-set GUCs. An assignment covers **all** fenceable intents in the assigned project, not an individual repository or a delegated human identity. The worker can adversely fence work in its assigned scope; assign only where that authority is intended.

This does not isolate PostgreSQL from the API/startup at the OS/filesystem level: the API, its startup/migration connection and PostgreSQL still share UID 999 and a backend container as in the default topology. The `rizzforge` HTTP SQL role and `rizzforge_admin` migration/owner role keep their distinct existing grants; they are not a hard sandbox against compromise of that shared backend account. The DB instance, merge-intent and project/outbox tables, host kernel, Docker daemon and trusted operators remain shared. PostgreSQL peers still share database resources and public metadata; this profile does not guarantee availability, separate storage, independent backup/restore, or human attribution of `merge.changed` events (`actorId` remains null). The profile does not enable provider token issuance or live GitHub writes. See [proof and limits](../../docs/proofs/worker-isolated.md).
