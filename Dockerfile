FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS node

FROM postgres:17-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7 AS runtime
COPY --from=node /usr/local/bin/node /usr/local/bin/node
RUN install -d -o 999 -g 999 -m 0700 /data /run/rizzforge-pg
COPY infra/container/ /opt/rizzforge/
WORKDIR /app
ENV PORT=7410 RIZZFORGE_DATA=/data NODE_ENV=production
USER 999:999
VOLUME ["/data"]
EXPOSE 7410/tcp
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=5s --timeout=3s --start-period=30s \
  CMD ["node", "/opt/rizzforge/health.mjs"]
ENTRYPOINT ["bash", "/opt/rizzforge/entrypoint.sh"]

FROM runtime AS recovery-fixture
COPY test/recovery/server.mjs /opt/rizzforge/recovery-fixture.mjs
CMD ["node", "/opt/rizzforge/recovery-fixture.mjs"]

FROM node AS app-build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY apps/planner/package*.json apps/planner/
RUN npm ci --prefix apps/planner --omit=dev --no-audit --no-fund
COPY apps/draft-client/package*.json apps/draft-client/
RUN npm ci --prefix apps/draft-client --include=dev --no-audit --no-fund
COPY apps/studio-client/package*.json apps/studio-client/
RUN npm ci --prefix apps/studio-client --include=dev --ignore-scripts --no-audit --no-fund
COPY apps/ apps/
COPY infra/operations/ infra/operations/
COPY infra/supply-chain/notice-browser-draft.txt infra/supply-chain/notice-browser-draft.txt
COPY infra/supply-chain/webhook-notices/ third-party-notices/standardwebhooks/
RUN npm run build --prefix apps/draft-client && cp apps/draft-client/dist/draft.js apps/web/draft.js && rm -rf apps/draft-client
RUN npm run build --prefix apps/studio-client && mv apps/studio-client/dist apps/web/studio-ui && rm -rf apps/studio-client
COPY packages/ packages/
COPY contracts/ contracts/

FROM runtime AS production
ENV RIZZFORGE_BIND=0.0.0.0 RIZZFORGE_ORIGIN=http://127.0.0.1:8080
COPY --from=app-build /app/ /app/
CMD ["node", "apps/api/server.mjs"]
