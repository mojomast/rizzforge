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
