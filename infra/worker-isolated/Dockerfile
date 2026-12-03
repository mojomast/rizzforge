ARG RIZZFORGE_IMAGE
FROM ${RIZZFORGE_IMAGE} AS production

FROM production AS backend
USER 0:0
RUN groupadd --gid 65531 rf_offline_operator && \
    useradd --uid 65531 --gid 65531 --no-create-home --shell /usr/sbin/nologin rf_offline_operator && \
    groupadd --gid 65532 rf_offline_worker && \
    useradd --uid 65532 --gid 65532 --no-create-home --shell /usr/sbin/nologin rf_offline_worker && \
    install -d -o 999 -g 999 -m 0755 /run/rizzforge-worker-pg
COPY infra/worker-isolated/pg_hba.conf infra/worker-isolated/pg_ident.conf /opt/rizzforge/
COPY infra/worker-isolated/postgres /opt/rizzforge/offline-bin/postgres
RUN chmod 0555 /opt/rizzforge/offline-bin/postgres
COPY infra/worker-isolated/profile.sql /opt/rizzforge/offline-worker.sql
ENV PATH=/opt/rizzforge/offline-bin:$PATH
USER 999:999

FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS worker
RUN groupadd --gid 65532 rf_offline_worker && \
    useradd --uid 65532 --gid 65532 --no-create-home --shell /usr/sbin/nologin rf_offline_worker
WORKDIR /worker
COPY --from=production /app/node_modules ./node_modules
COPY apps/workers/github/isolated-offline.mjs ./
USER 65532:65532
ENTRYPOINT ["/usr/bin/env", "-i", "NODE_ENV=production", "HOME=/nonexistent", "/usr/local/bin/node", "/worker/isolated-offline.mjs"]
