ARG RIZZFORGE_IMAGE
FROM ${RIZZFORGE_IMAGE} AS app
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
WORKDIR /app
COPY --from=app /app/apps/planner/ /app/apps/planner/
COPY --from=app /app/contracts/examples/pi-settings.json /app/contracts/examples/pi-settings.json
USER 999:999
ENTRYPOINT ["node","--max-old-space-size=160","apps/planner/test-worker/server.mjs"]
