#!/usr/bin/env bash
set -euo pipefail
: "${RIZZFORGE_WORKER_IMAGE:?set the local isolated worker image}"
: "${RIZZFORGE_WORKER_SOCKET_VOLUME:?set the dedicated worker socket volume}"
# Only a pre-existing named volume, not a host path or Docker socket.
[[ "$RIZZFORGE_WORKER_SOCKET_VOLUME" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]+$ ]]
docker volume inspect "$RIZZFORGE_WORKER_SOCKET_VOLUME" >/dev/null
# The Docker CLI can inject proxies from its client config without --env.
# Override those too; proxy URLs can themselves contain credentials.
exec docker run --rm --pull never --network none --ipc none --read-only \
  --user 65532:65532 --cap-drop ALL --security-opt no-new-privileges \
  --memory 192m --pids-limit 32 \
  -e HTTP_PROXY= -e http_proxy= -e HTTPS_PROXY= -e https_proxy= -e FTP_PROXY= -e ftp_proxy= \
  -e ALL_PROXY= -e all_proxy= -e NO_PROXY= -e no_proxy= \
  --mount "type=volume,source=$RIZZFORGE_WORKER_SOCKET_VOLUME,target=/run/rizzforge-worker-pg,readonly,volume-nocopy" \
  "$RIZZFORGE_WORKER_IMAGE" "$@"
