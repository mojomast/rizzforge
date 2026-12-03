ARG RIZZFORGE_IMAGE
FROM ${RIZZFORGE_IMAGE} AS app
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS runtime
WORKDIR /app
ENV NODE_ENV=production
USER 999:999

FROM runtime AS go-worker
COPY --from=app /app/apps/planner/ /app/apps/planner/
RUN node --check apps/planner/opencode-go/worker.mjs
RUN node --input-type=module -e 'await import("./apps/planner/opencode-go/worker-server.mjs")'
ENTRYPOINT ["node","--max-old-space-size=160","apps/planner/opencode-go/worker.mjs"]

FROM runtime AS broker
COPY --from=app /app/apps/planner/opencode-go/broker*.mjs /app/apps/planner/opencode-go/
COPY --from=app /app/apps/planner/opencode-go/models.mjs /app/apps/planner/opencode-go/
COPY --from=app /app/apps/planner/test-worker/chat-canvas.mjs /app/apps/planner/test-worker/
COPY --from=app /app/apps/planner/domain.mjs /app/apps/planner/
COPY offline-preflight.mjs manage-generations.mjs clear-socket.mjs /app/apps/planner/opencode-go/
RUN test -x /usr/bin/flock && node --input-type=module -e '\
  await import("./apps/planner/opencode-go/broker.mjs"); \
  if (typeof (await import("./apps/planner/opencode-go/broker-security.mjs")).lockSelector !== "function") process.exit(1)'
ENTRYPOINT ["node","--max-old-space-size=160","apps/planner/opencode-go/broker.mjs"]
