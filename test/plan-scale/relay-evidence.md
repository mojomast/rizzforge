# P0: offline relay replay (synthetic control)

Base `fbad7dcdc3ad1ed4262c1deeffdb3085078c1aee`, Node 22.23.5, pinned Pi AI 1.7.0, local Unix sockets. `node --test test/plan-scale/relay.test.mjs` writes a generated SSE fixture to a temporary file, then replays it through the broker verifier (or a fault-injected broker socket), the real worker and Pi SDK, worker IPC, and the app Go chat client. It does not exercise auth or a real TLS provider. No real capture was provided; the historical `provider_error` is not reproduced or attributed by these data.

Measured **before changing relay code**: 1,173 JSON SSE frames plus `[DONE]`, 165,313 total bytes, 2,713 output usage, 4,368 bytes of visible JSON (43 operations). One terminal choice carries inline usage, followed by `[DONE]`.

| Replay | On unmodified base | Base with local budget-only override (512 → 8192 in `models` and app receipt cap; fixture broker policy 8192) |
| --- | --- | --- |
| 64 KiB byte prefix | `go_invalid_usage` | `go_invalid_usage` (no terminal usage or `[DONE]`) |
| 128 KiB byte prefix | `go_invalid_usage` | `go_invalid_usage` (no terminal usage or `[DONE]`) |
| 256 KiB slice (whole 165,313-byte file) | `go_invalid_usage` | `invalid_graph_plan` with verified usage (adapter's 2,048-byte graph text check) |
| 512 KiB complete synthetic companion | `go_invalid_usage` | `go_invalid_usage` (broker–worker body limit) |

This is a prefix bisect, not proof of a 128 KiB transport cap. The complete 165,313-byte reply survives inline usage handling with the budget override: no evidence that `checkedEvents` rejects an ordinary inline-usage finish. The visible-text cap is the first *post-budget* failure on this control; the 12 KiB typed frame ceiling was not reached. The 512 KiB control keeps a terminal receipt, so it tests size, not just EOF. The temporary budget-only override was reverted before implementation.

## Implemented and verified in the transport lane

- The 64/128 KiB prefixes now fail `relay_eof_before_usage`; the complete stream yields a 43-operation `graphPlan`; the 512 KiB complete stream fails `relay_sse_too_large` at either hop. No case dispatched more than once.
- Verified `length` with no visible content (with or without reasoning deltas) produces `graph_plan_truncated` and a receipt. A mismatched receipt is rejected. Graph JSON at 16 KiB crosses the 12 KiB ordinary chat IPC boundary; 16 KiB + 1 yields `graph_plan_too_large`. Separate 64 KiB typed IPC and 128-byte permit-control ceilings reject overflow before parsing.
- `RIZZFORGE_DEBUG_RELAY=1` on the worker logs one structured stderr record per valid invocation, using fixed fields for numeric counts, wire bytes, verified usage, first/last event categories, stop category, disposition and stage. No image or writable root is necessary once this source is built. Invalid provider output rejected before broker forwarding cannot populate worker SSE/usage fields. Diagnostics are off by default.
- Verification: `TMPDIR=/tmp/opencode node --test test/plan-scale/relay.test.mjs test/opencode-go-worker/*.test.mjs test/opencode-go-adapter/*.test.mjs test/opencode-go-broker/*.test.mjs` (Node 22.23.5 and locked dependencies installed). The synthetic replay fixture itself intentionally uses an effective broker policy of 8192; it does not replace the real broker grant tests.

## Integration dependencies

The broker entry point and request budget belong to the budget lane. For graph-only SSE errors to survive real broker/TLS ingress, wire `const graph = Object.hasOwn(binding, 'baseRevision')` into both `transport.chat({ ...authenticated, body, graph })` and `validatedStream(stream, policy, worstAllowance, { graph })`, and allowlist the exported `relaySseCodes` in the broker status map (502). Keep the budget lane's request template (`GO_GRAPH_OUTPUT_TOKENS` for graph, `GO_OUTPUT_TOKENS` for ordinary chat) and per-grant effective `max_tokens` override. The transport receipt cap is likewise 8192 for graph and 512 for ordinary chat. No app settlement, UI staging, or true provider run is exercised by this fixture.
