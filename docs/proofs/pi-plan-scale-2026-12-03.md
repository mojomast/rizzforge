# Proof: graph-plan scale limits and the relay failure

Date 2026-12-03 · `main` at `75e1dc4` (PR #14 merged) plus the output-budget branch `fix/output-budget-64000` · fresh self-hosted installs on Docker 29.1.3, PostgreSQL 17.12, `opencode-go / deepseek-v4.1-flash` · owner session, local board live.

This records what was measured while trying to author a real project ("Pet Agents", seven packages) from one chat turn. It exists so nobody re-derives it, and so the fix is aimed at the actual wall.

## Summary

Two independent walls, not one:

1. **Output budget.** A seven-package plan does not fit 512 output tokens on a reasoning model: the model spends the entire budget thinking and returns **zero characters** of content with `finish_reason: length`.
2. **Reply plumbing.** After the budget was raised to 64000 (and separately tested at 8192), the same request fails with `provider_error` **after** a complete, well-formed upstream plan has been produced. The provider reply was replayed directly and verified clean twice, so the failure is inside the app's own relay/validation path, not in the model.

Small bundles work. A 1–2 operation bundle applies normally at 64000 output tokens.

## Evidence 1: 512 tokens produce nothing

Direct replay of the graph-plan request shape with `max_tokens: 512`:

```
finish: length | output_tokens: 512 | content chars: 0 | reasoning chars: 1300+
```

The app surfaces that as `invalid_graph_plan`, which reads as a validation problem. It is truncation before the first content token.

With a deliberately tiny request the same shape succeeds at **509 of 512** tokens — no headroom.

## Evidence 2: raising the budget is eight caps, not one

Raising `max_tokens` alone changed nothing. These bound the reply end to end (after-values are the sibling branch `fix/output-budget-64000`, PR #15):

| Cap | File | Before | After |
| --- | --- | --- | --- |
| `GO_OUTPUT` (accounting + reservation) | `apps/api/pi/go-allowance.mjs:9` | 512 | 64000 |
| `GO_MS` (app deadline) | `apps/api/pi/go-allowance.mjs:7` | 30 s | 300 s |
| `GO_OUTPUT_TOKENS` (request `max_tokens`) | `apps/planner/opencode-go/models.mjs:7` | 512 | 64000 |
| `MAX_OUTPUT` / `MAX_TIME` (grant bounds) | `apps/planner/opencode-go/broker-security.mjs:16-17` | 512 / 30 s | 64000 / 300 s |
| `OUTPUT_LIMIT` (worker→app frame) | `apps/planner/restricted-process/protocol.mjs:6` | 12 KiB | 320 KiB |
| adapter graph text check | `apps/planner/opencode-go/adapter.mjs:103` | 2048 B | 256 KiB |
| worker `go_result` checks | `apps/planner/opencode-go/worker-server.mjs:22,118` | 2048 B | 256 KiB |
| API `go_result` check | `apps/api/pi/go-client.mjs:36` | 2048 B | 256 KiB |
| `rf_pi_go_allowance` checks | `apps/api/pi/go-allowance.sql:18,22` | `<= 512` | `<= 64000` |

Also relevant: `maxAllowanceUSD` is bounded to ≤ $1 by `usdUnits(value, 1)`, and with `maxOutputTokens: 64000` the per-attempt reservation is **$0.96614401**. A large-output budget forces the grant ceiling to almost exactly one dollar per attempt, which silently caps a $3 aggregate grant at three attempts. That is a budget-model problem, not a bug in the arithmetic.

## Evidence 3: the upstream reply is fine; the relay is not

Replayed the exact graph-plan request (same system prompt, same request text) directly against `https://opencode.ai/inference/go/openai/v1/chat/completions`:

```
status 200 text/event-stream
elapsed_s 22.8 finish stop out 2713 content_chars 4368 bytes 165313
frames 1173 done_marker true
finish at 1172 of 1173 choices 1 usage_on_chunk true usage_on_choice false
frames after finish: 1 [ { n: 1, u: true } ]
```

The plan parses and is coherent: 43 operations — 7 requirements, 7 acceptance criteria, 7 work packages, 22 edges. It even names its own parallel start set.

The same request through the app: `Live planning turn: Failed · deepseek-v4.1-flash · provider_error`, at both `maxOutputTokens: 64000` and `8192`. So neither the budget nor the provider is the remaining blocker.

`provider_error` is produced in three places that are indistinguishable from the outside:

- `apps/planner/opencode-go/adapter.mjs` — the `catch` around `stream(...)`, which also swallows `onProviderStreamEvent` validation throws (`checkedEvents`, including the "chunk after finish" rule at line 21-26 and the tool-argument budget at line 45);
- `apps/planner/opencode-go/adapter.mjs:97` — `stopReason === 'error' | 'aborted'`;
- `apps/api/pi/chat-client.mjs:28,32,39` — the socket frame loop (terminal frame seen twice, EOF before usage, or a result frame before permit).

Narrowing that requires a debug build: the worker container's rootfs is read-only, so the usual `docker cp` + restart instrumentation is impossible.

## What does work

- One- and two-operation bundles: `Plan with Pi` → staged proposal → `Apply plan` → artifacts and edges on the canvas, atomically.
- The compiler, waves and board: three independent runs produced parallel waves, blocked reasons and released cards correctly.
- Authoring the same graph through the graph API (`createArtifact`, `addEdge`) produces an indistinguishable project — 21 artifacts, 22 edges, four waves — which is how the Pet Agents demo was completed after the button failed.

## Browser-side findings from the same runs

1. **Orphan artifacts are applied without complaint.** A bundle of two acceptance criteria applied with no `verifies` edge when the requirement was not selected — the canvas ends up with verification nodes attached to nothing.
2. **Generated artifact IDs are plan-scoped** (`plan_9be139…`), so they look like plan records in the inspector and in API responses.
3. **Work-package creation fails silently** from the create dialog when a required field is empty: no request, no error, no field highlight.
4. **`Add relationship` can reopen `Create artifact`** after a create, so the relation is never staged.
5. **`max_tokens: 64000` is accepted by the provider** and honoured; nothing upstream caps it.

## Not verified

- The cause of the relay `provider_error` — no instrumentation was possible in the shipped container.
- Any bundle between 2 and 43 operations; the boundary was not bisected, so "small works" is a range, not a threshold.
- Cost accuracy at the new budget: receipts settle on reported usage, and the reservation is the ceiling, so a failed turn holds $0.97 of a $3 grant until settled.
