# Single-container deployment

From the integrated source tree (including `apps/api/server.mjs` and its production dependencies):

```sh
docker build -t rizzforge:local .
docker run -d --name rizzforge --stop-timeout 60 --cap-drop ALL --security-opt no-new-privileges \
  --mount type=volume,src=rizzforge-data,dst=/data -p 127.0.0.1:8080:7410 rizzforge:local
```

The setup URL is `http://127.0.0.1:8080/setup`. T01 owns the credential retrieval command and startup instructions; retrieve only over authorized local access, never through the logs. For a remote host with authorized SSH, run `ssh -N -L 127.0.0.1:8080:127.0.0.1:8080 <operator>@<server>` and use the same URL from your desktop. Use Docker Engine 28+ for loopback isolation on shared L2 networks; older releases have a [documented localhost publishing issue](https://docs.docker.com/engine/network/port-publishing/#publishing-ports). Verify from a second host before deploying on an untrusted network. Do not publish port 7410 on all host interfaces for setup.

The image runs Node and PostgreSQL as UID/GID 999. PostgreSQL listens only on a mode-0700 Unix socket. `DATABASE_URL` uses the non-owner `rizzforge` role, and `MIGRATION_DATABASE_URL` uses the database-owning `rizzforge_admin` role. Neither has superuser or `BYPASSRLS`. Migrations must grant the runtime role only required access. Both roles peer-authenticate the same container OS account, so the DB role distinction is not a sandbox against compromised application code. There is no embedded DB password. This image manages its own database; an external database profile is not configured here.

The API binds `0.0.0.0:$PORT` inside the container (`PORT=7410`), serves process liveness at `/livez` and returns 200 at `/readyz` only when ready to serve using PostgreSQL. The Docker health check probes `/readyz` on container loopback. The supervisor stops both services if either exits and gives the API up to 15 seconds to drain before requesting PostgreSQL fast (clean) shutdown. Keep the Docker stop timeout at 60 seconds. Run one instance per volume; a file lock prevents concurrent rizzforge use. Use a local Docker named volume. If binding a host directory at `/data`, provision ownership `999:999` and mode `0700` administratively first. The upstream PostgreSQL image also declares an unused legacy volume at `/var/lib/postgresql/data`; `docker rm -v` prunes that anonymous volume without removing your named data volume.

## Cold backup and quarantined restore

The helper archives the whole data volume only when no rizzforge process holds its lock and PostgreSQL reports a clean shutdown. All durable application state must live in `/data`; external stores, external encryption keys, or a symlink to state outside `/data` are not covered. Use a separate protected key recovery procedure and retain the image digest/architecture with the backup. Restores are physical, for the same image (including PostgreSQL major version), platform and volume layout. They are not a major-version migration method.

With Bash, Docker, GnuPG and an operator-managed GPG recipient/key (`$BACKUP_RECIPIENT`), create a backup as follows. Use a new output path and only retain it if the whole pipeline succeeds.

```sh
set -o pipefail
umask 077
docker stop rizzforge
docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges \
  --mount type=volume,src=rizzforge-data,dst=/data rizzforge:local backup \
  | gpg --encrypt --recipient "$BACKUP_RECIPIENT" --output rizzforge-backup.gpg
# After successful backup, resume service with docker start rizzforge.
```

Use an authenticated backup from your deployment. Decrypt and verify integrity **before** extraction: use a mode-0700 directory on a protected filesystem or sufficiently sized RAM-backed filesystem for the plaintext archive. Keep backups and keys out of build contexts and logs. Use the matching image digest in place of `rizzforge:local` in a release drill.

```sh
umask 077
scratch=$(mktemp -d "${PROTECTED_TMPDIR:?}/rizzforge-restore.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
gpg --decrypt --output "$scratch/restore.tar" rizzforge-backup.gpg &&
docker volume create rizzforge-restore &&
docker run --rm -i --network none --cap-drop ALL --security-opt no-new-privileges \
  --mount type=volume,src=rizzforge-restore,dst=/data rizzforge:local restore < "$scratch/restore.tar" &&
docker run -d --name rizzforge-restored --network none --stop-timeout 60 --cap-drop ALL \
  --security-opt no-new-privileges --mount type=volume,src=rizzforge-restore,dst=/data rizzforge:local
```

Restore rejects nonempty targets. If restore fails, discard the incomplete target volume and retry into a new one. Keep the restored service without ingress or egress while validating data and artifacts. Production release also needs T01/T02/T06 restore procedures to disable sessions and external effects, reconcile outstanding intents, and preserve or rotate identity before allowing network access. Never reconnect a second live instance with the same network identity. For upgrades, stop cleanly and back up first, verify compatibility and migration ownership, then test the new image against a quarantined restore before replacing the running service. To roll back an incompatible schema change, restore the pre-upgrade backup into a new volume using the old image. A PostgreSQL major upgrade requires an explicit migration procedure.
