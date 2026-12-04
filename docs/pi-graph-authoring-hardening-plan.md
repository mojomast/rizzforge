# Plan: make graph authoring survive a real project

Follow-up to [Pi graph authoring](pi-graph-authoring-plan.md) and the [scale proof](proofs/pi-plan-scale-2026-12-03.md). The caption below is the canvas this work has to make reachable in one action: 7 requirements, 7 acceptance criteria, 7 packages, 22 relationships, four waves.

![Pet Agents canvas: seven requirements, seven acceptance criteria, seven work packages and twenty-two recorded relationships](screenshots/pet-agents-canvas.png)

PR #14 shipped the bundle authoring path; it works for two operations and fails for a real plan. This plan closes that gap and settles the wiring on evidence rather than on the first patch that stops the error.

Implementation: [transport and allowance decision](graph-plan-transport-decision.md) · [relay reproduction](../test/plan-scale/relay-evidence.md) · [receipt migration and settlement](../test/plan-scale/budget-evidence.md) · [two clean shipped-browser runs](../test/plan-scale/shipped-README.md#observations-and-limitations). The field report and workaround below refer to the baseline installations. No live threshold or p95 has been measured. Instead of reserving an estimated p95 while permitting a larger charge, the broker now reserves against the actual hard cap and settles verified broad-grant usage. Unverified receipts retain their worst-case reservation.

## Definition of done

A person describes a project in one paragraph in **Chat with Pi**, presses **Plan with Pi** once, reviews, presses **Apply plan** once, and gets a correct canvas: every requirement has its acceptance criteria attached, every package implements a requirement, dependencies are acyclic and produce the intended parallel waves, and nothing needs hand-wiring afterwards. That must hold for at least 40 operations and for a model that spends most of its output budget on reasoning.

## P0. Diagnose the relay failure before changing anything

`provider_error` hides three different faults (see the proof). Find out which one fires, in one run, without guessing.

1. **Debug image.** Build the worker stage with a writable `/app` (or mount the source), and add an env-gated `RIZZFORGE_DEBUG_RELAY=1` that logs, per turn: number of stream events, bytes in and out, first and last event shape, `stopReason`, `usage`, and the exact `fail()` site (file:line) that raised. Do not log prompt or completion text.
2. **Replay harness.** Save one real upstream SSE stream to a fixture (the 1173-frame, 165 KiB one from the proof). Feed it through `worker-server` → socket → `chat-client` with no network, and assert the app accepts it. Then bisect: truncate to 64 KiB, 128 KiB, 256 KiB and record where it breaks. That produces the actual threshold instead of a hunch.
3. **Fault-injection tests.** One test per `provider_error` site: a chunk after `finish_reason`, a second terminal frame, EOF before usage, a frame between permit and result. Each must produce a distinct, named error — `relay_frame_after_finish`, `relay_double_terminal`, `relay_eof_before_usage`, `relay_frame_before_permit` — never the shared `provider_error`.
4. **Write down the answer** in the proof before proposing a design change. If it is `checkedEvents` rejecting a legitimate trailing frame, that is a ten-line fix plus a regression test, not a redesign.

## P1. Decide the transport for model-authored plans (research first)

The current design is: ask the model for one JSON object as plain text, carry it in a single 2048-byte-checked frame, parse it, validate it, stage it. Every limit in this path was sized for a one-line answer. Before choosing a replacement, the implementing agent must compare the real options and record the decision.

**Research questions, each answered with sources and a recommendation:**

1. **Structured output vs text JSON.** What do the current provider APIs offer for schema-constrained output (JSON mode, structured outputs, response_format with a schema, function/tool calling), and which of those does this relay actually support? Compare failure modes: constrained decoding, partial JSON, refusals, truncation semantics. Does a tool-call argument stream have the same truncation problem?
2. **Streaming assembly.** If the plan arrives as a stream, where should it be assembled — worker, broker, or app — and what is the standard way to bound an accumulating buffer without silently truncating? Look at how established SDKs handle partial JSON (incremental parsers) and at chunked tool-argument accumulation.
3. **Truncation is a first-class outcome.** `finish_reason: length` must never surface as a schema error. Compare how frameworks map truncation to a distinct, retryable state, and what the user-facing remedy is (ask for fewer packages, split the plan, raise budget).
4. **Repair loops.** When a plan is invalid but complete, is a bounded self-repair turn better than a hard failure? What bounds it (attempts, tokens, spend), and how do you keep it from becoming an unbounded spend loop?
5. **Chunking.** For genuinely large projects, is a single bundle the right unit, or should the server accept an ordered series of bundles with a plan id and a monotonic sequence? What does the literature/practice say about atomicity vs incremental authoring for agent-authored graphs?
6. **Reasoning budgets.** How do current reasoning models account reasoning tokens against `max_tokens`, what are typical ratios, and what is the sane way to size an output budget (measured p95 per operation count) instead of a round number?
7. **Cost model coupling.** If a reservation must equal the output budget, a 64k budget forces a ~$1 per-attempt ceiling and collapses a $3 grant to three attempts. What is the standard shape here — a reservation based on measured p95, a per-turn soft cap with settlement, or a separate reasoning allowance?
8. **Frame and control-channel limits.** What limits belong on a local privileged channel (length-prefixed frames, max bytes, max events) and how should they be reported so an operator can tell "too big" from "malformed"?

**Deliverable for P1:** a decision record in this file (or a sibling) with a comparison table — option, what it guarantees, what it costs, what it breaks here — plus the chosen design and the rejected alternatives with reasons. No code until that table exists. If the answer is "keep text JSON but assemble incrementally with a truncation-aware parser", say so and justify it against tool calling.

**Constraints any design must keep:** human-only `proposal:apply`; atomic apply; nothing staged on validation failure; model output can never set paths, capabilities, actors or branches; approved snapshots immutable; one active turn per thread; every bundle attributable (proposal id, base revision, applied revision, created ids).

## P2. Make the plan path correct at the graph level

Independent of transport, these are wrong today:

1. **Orphan acceptance criteria are accepted.** A bundle may create an acceptance artifact with no `verifies` edge. Either require every created acceptance/work package to be referenced by at least one edge inside the bundle, or return a staged warning the human must acknowledge. Prefer the hard rule for bundles; hand-authored single artifacts may stay free.
2. **Artifact IDs are plan-scoped** (`plan_<hash>`), leaking transport identity into the domain. Use the normal `randomUUID()` for artifacts; keep the plan id on the proposal only.
3. **The apply receipt does not name what it created.** Return the created ids and their types so the UI and the API consumer can verify the batch without diffing revisions.
4. **`invalid_graph_plan` carries no repair information.** Include the operation index and a machine-readable rule (`edge_cycle`, `unknown_ref`, `missing_verify`, `truncated`) so the rejection reason can be sent back to the model as the repair input.
5. **Budget model.** Decouple the reservation from the maximum: reserve the measured p95 for the requested operation count, keep a hard ceiling, and settle on reported usage. A failed turn must not hold 32% of a grant.

## P3. UI defects found while exercising the path

1. Work-package creation fails silently when a required field is empty (no request, no message, no highlight).
2. `Add relationship` can reopen `Create artifact` after a create, so the relation never stages.
3. Hidden-tab planning status is now explained (PR #12) — keep that behaviour when the plan path is reworked.
4. A rejected bundle should show the rule and the operation index, not just a red status line.

## Tests (write first; they must fail on `75e1dc4`)

1. A 43-operation fixture (7 requirements, 7 acceptance, 7 packages, 22 edges) assembles, validates, stages and applies in one call.
2. A recorded real provider stream of 165 KiB passes through worker → app without `provider_error`, and a 512 KiB stream is rejected with a named size error.
3. `finish_reason: length` yields `graph_plan_truncated` (retryable guidance), never `invalid_graph_plan`.
4. A bundle whose acceptance artifact has no `verifies` edge is rejected with `missing_verify` and the operation index.
5. Applying twice with one idempotency key creates nothing the second time.
6. A stale `baseRevision` leaves the graph revision unchanged.
7. Every previously shared `provider_error` site now has its own code, asserted by a fault-injection test.
8. Browser: one paragraph, one `Plan with Pi`, one `Apply plan` → canvas shows 7/7/7 with 22 relationships and the compiler derives the expected waves.
9. Reservation equals the configured p95, and a failed turn releases it within one settlement cycle.
10. No artifact ID contains a plan prefix.

## Acceptance criteria

- 40+ operation plan applies in one human action, deterministically, twice in a row on a clean project.
- No truncation or size condition can be reported as a schema error.
- Every failure names a rule and an operation index.
- The canvas is complete without post-hoc edge wiring: no orphans, no cycles, waves as intended.

## Getting the canvas working today (operator instructions)

Until the above lands, these are the working paths, in order of preference:

1. **Small bundles through the UI.** `Chat with Pi` → describe one slice ("one requirement, two acceptance criteria, two packages") → `Plan with Pi` → `Apply plan`. Keep each bundle to about two kilobytes of model output; larger ones fail. Apply several slices in sequence, selecting the existing requirement first so the new acceptance criteria and packages get their `verifies`/`implements` edges.
2. **The graph API for the rest.** `POST /internal/projects/{id}/graph` with `createArtifact` / `addEdge` and the current `expectedRevision`. Work packages need non-empty `work.verification` and `work.handoff` or the write is refused with `invalid_value`. This produces the same graph a bundle would.
3. **Verify the wiring before release.** Requirements must each have at least one `verifies` acceptance edge and one `implements` package edge; dependencies must be acyclic. Approve the specification, compile, and read the waves: if a wave contains a package whose prerequisite is in a later wave, the edges are wrong — fix the graph, do not edit the plan.
4. **Deployment shape used for this evidence.** `docker build --target production`, `infra/opencode-go/run.sh start NAME PORT IMAGE GRANT_ID`, owner setup, OpenCode Go profile with `deepseek-v4.1-flash`, `preflight` + `attach` with a grant whose `maxOutputTokens` matches the image, then `Plan with Pi`. Grant rotation needs a new grant ID (`run.sh renew` refuses to reuse one).
