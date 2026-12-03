# OpenCode Go: integrated offline synthetic verification

**Result: offline synthetic integration passed; live-provider evidence not run.** The shipped API and its PostgreSQL runtime handled a real owner session and settings/Ask HTTP requests, with the actual Go coordinator, worker socket, pinned Pi adapter and grant-checking broker. The broker's upstream was a test-only in-process synthetic transport, not OpenCode or a subscription. No real provider account, key, or live approval was used. This is not proof of live entitlement, billing, endpoint behavior, browser confirmation, or production deployment isolation.

## Reproduction and environment

**Production image follow-up:** On image `sha256:52ab539056d8d35b725d20b63357af59990ae2de9698f7f0f082300a7fbd8e88` built at `f93bc9c`, both scenarios below passed again with the shipped API and worker entry points and **no application code overmounts**. Only the broker's upstream and the operator-side test driver were synthetic. The production-image PostgreSQL tests also passed (two settings, two turn tests), including token counts and the settled billing-source/allowance receipt. The current self-hosted release suite runs both image scenarios automatically. To reproduce separately:

```sh
docker build --target production -t rizzforge:local .
RIZZFORGE_TEST_IMAGE=rizzforge:local bash test/opencode-go-integrated/run.sh tool
RIZZFORGE_TEST_IMAGE=rizzforge:local bash test/opencode-go-integrated/run.sh bad-billing
```

### Earlier source-mount rehearsal

Tested integration tree `86e8f6f6ef999ec81661cb9d01a053959203b9e1` (merge of `6791672` and `f93bc9c`) plus this ticket's harness. Debian Linux x86-64 kernel `6.12.113+deb13-cloud-amd64`; Docker server `26.1.5+dfsg1`; host Node `/home/mojo/.local/bin/node` `22.19.0`. The locally cached production runtime image `rizzforge:contributor-verified` resolved to `sha256:b3d6d74cc7dc96e48b7e3a80b92622e91fc84ba1aa7b5d20843057eba3ed109f`, Node `22.23.5`, PostgreSQL `17.12`, and `@earendil-works/pi-ai` `1.7.0`. The harness bind-mounts this tree's API and Go implementation read-only onto that image; other runtime files and installed dependencies come from the image. It is therefore **not** a freshly built production image for the integrated tree.

The earlier source-mount rehearsal used both `tool` and `bad-billing` at ticket commit `e3ec526`. Use the production-image commands above for the current runner.

Each scenario passed once with a fresh named and labelled disposable API/PG installation, an ephemeral data volume, and separate worker and broker containers. The runner deletes only its own labelled resources. The API is exposed only at a random loopback port. Both sidecars use Docker `--network none`, read-only roots and separate Unix sockets; the worker has no broker key or ledger mount. The test verifies the Docker network mode and mount separation, but did not run an independent packet-capture or sandbox-escape test. The broker uses its actual default `/run/secrets/opencode-go-key` and `/run/secrets/opencode-go-grant` paths, synthetic `0400` files owned by its UID, and a `0700` persistent ledger volume. Only the test bootstrap calls `createBroker({transport})`; the production launcher/binary has no endpoint or transport override. Files and credentials are synthetic and never printed.

## Observations

- Through the real API, a freshly bootstrapped owner saved, checked, and activated `opencode-go/kimi-k3` in `go` mode. Synthetic upstream call counters stayed at zero throughout. A grant was then scoped to the actual workspace, project, actor, selected profile/revisions and exact synthetic prompt, with a one-request synthetic billing policy.
- Explicit Ask traversed the real coordinator, nonce permit, worker, pinned SDK adapter, broker grant checks and synthetic upstream. The strict tool response became a preview-only `canvasRequest`, with the initiating Ask in the response's `sourceIds`. The entire canvas projection was unchanged apart from its shared event watermark. Broker recorded exactly one synthetic usage call and one synthetic chat call and created its persistent consumed-grant marker.
- An idempotent replay returned the same turn. A new duplicate Ask was refused with `pi_go_grant_consumed`, without a second synthetic call or a changed database receipt. The scoped durable receipt retained exact turn/profile/config/source provenance, `settled`, 120 input and 24 output tokens, Go billing source and synthetic allowance `0.00072`.
- The test explicitly submitted the corresponding Pi-attributed canvas command to the real HTTP endpoint, simulating human confirmation; the expected note appeared. An independently approved synthetic snapshot remained byte-identical. **This does not exercise the browser review/confirmation control.**
- In a separate fresh bad-billing scenario, the upstream returned nonzero cost. The broker rejected it, the real turn failed with `go_invalid_usage`, no Pi result or canvas write was published, the durable charge remained conservatively `uncertain` at 2048/512, and a second Ask did not make another synthetic call. The approved snapshot stayed unchanged.

The first pre-integration attempt returned HTTP 500 at settings because the Go settings wire was not yet integrated. After `f93bc9c` was merged, an initial assertion incorrectly expected the shared event watermark not to advance; the test was corrected to compare the canvas independently of that watermark, and both scenarios passed. No screenshots were captured. Failure, replay and synthetic usage checks here do not establish remote cancellation, real billing, real provider behavior, or restart persistence; those remain separate gates.
