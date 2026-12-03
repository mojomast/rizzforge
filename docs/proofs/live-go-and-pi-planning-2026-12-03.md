# Live Go chat and Pi planning on a self-hosted install (2026-12-03)

**Historical field report:** this describes the operator's original deployment, before the repairs in this PR. For the current planner, grant limits and separately verified synthetic results see the [planning walkthrough](../pi-planner-quickstart.md#plan-and-chat-with-opencode-go) and [integrated loop evidence](loop-preview.md).

**Result: the deployment runs, live chat works, and the plan → divide → claim → park → decide → resume → review loop was exercised end to end. Seven defects and five design gaps were found; six are fixed in this branch, the rest are recommendations. This is not an upstream release qualification.**

## Environment

| | |
| --- | --- |
| Host | Linux 7.0.0-43-generic, Docker 29.1.3 (rootful), no passwordless sudo |
| Image | `rizzforge:production` → `b5b3576857d8`, sidecars `e706b2ba6671` (go-worker), `cfb96ad489a1` (broker) |
| Runtime | Node v22.23.5 in-container, PostgreSQL 17.12 |
| Access | loopback `127.0.0.1:17411`; tailnet `https://moltussy-1.tailec998.ts.net:9449` behind a TLS + Host/Origin rewriting shim |
| Provider | OpenCode Go subscription, model `deepseek-v4.1-flash` (the id this key actually serves) |
| Data | one workspace, Night garden synthetic demo, one enrolled agent (`implementer`) |

Upstream ships `kimi-k3` as the only Go model. That model is not on this key's
plan; the relay serves `deepseek-v4.1-flash`. Everything below was run against
`deepseek-v4.1-flash`.

## The two lanes, and why they do not meet

`apps/api/pi/jobs.mjs` refuses proposals unless `settings.mode === 'test'`
(`pi_live_not_approved`). OpenCode Go is chat-only: `contracts/opencode-go.md`
states "No Pi proposal planner dispatch on this chat-only profile". So in one
workspace you can have **either** a live model in chat **or** Pi proposals, not
both:

| Mode | Studio chat | Pi proposals | Board |
| --- | --- | --- | --- |
| `go` | live `deepseek-v4.1-flash` | ✗ | any |
| `test` | deterministic sandbox (Atlas/Cedar) | ✓ | any |
| `demo` | deterministic local demo | ✗ | any |

Switching to `test` keeps the Ask Pi composer enabled but silently routes to the
synthetic model ("Ask Pi uses the configured test sandbox (atlas-small-v1)"). The
UI is otherwise identical, which is an easy way to believe you are talking to
the live model when you are not.

## Test matrix

`PASS` = observed working; `FAIL` = defect reproduced; `PARTIAL` = works only
with an undocumented input.

| # | Scenario | Result | Evidence |
| --- | --- | --- | --- |
| T1 | Live Ask, canvas command prompt | PASS | "Pi turn: Completed · deepseek-v4.1-flash", preview suggestion, no shared change |
| T2 | Live Ask, second prompt, same grant | FAIL → PASS after fix | first run `go_invalid_usage`; see D2 |
| T3 | Live Ask, free-form (non-canvas) prompt | PASS | returned a plain-text suggestion |
| T4 | Live Ask after settings change | FAIL | `go_grant_denied`, surfaced as "not covered by the OpenCode Go authorization"; see D4 |
| T5 | Four asks, one grant, distinct prompts | PASS | 6 receipts, 6 settled allowance rows, $0.00061 total |
| T6 | Concurrent asks | PARTIAL | one active slot per workspace (`rate_limited`) |
| T7 | Load Night garden demo | PASS | 5 artifacts, 6 typed relationships, dependency chain present |
| T8 | Queue Pi invocation (Atlas test) | PASS | 202 → `proposed`, proposal cites both selected revisions |
| T9 | Apply proposal | PASS | requirement rev 1 → rev 2, "Proposal applied to Studio draft." |
| T10 | Approve specification | PASS | snapshot digest `7e945075…`, immutable baseline |
| T11 | Compile plan | PASS | Wave 1 = guide + marker (max parallel 2, disjoint paths); Wave 2 blocked |
| T12 | Release Wave 1 | PASS | 2 cards `ready`, plan digest bound |
| T13 | Agent enrollment (invite → helper → approve → token) | PASS | `whoami` scopes: `workspace:read, card:comment, decision:request, card:claim, card:submit` |
| T14 | Briefing / ready cards | PASS | 2 ready cards with plan digest and package ids |
| T15 | Claim + heartbeat | PASS | fence `1`, lease renewed, revisions 2 → 3 |
| T16 | Checkpoint | PARTIAL | works, but only on `/internal/...`, undocumented; see D7 |
| T17 | Decision request | PARTIAL | `evidenceIds` and `ownerRole` are required, undocumented; CLI hides the field; see D6 |
| T18 | Park card on decision | PASS | card `parked`, Mission Control shows blocker, affected revision, options, evidence |
| T19 | Human answers decision | PASS | decision `answered`, card returns to `ready` at rev 6 |
| T20 | Agent resumes (resumeAttemptId) | PASS | fence bumped to `2` |
| T21 | Submit evidence | PARTIAL | needs `headSha` and tests whose `artifactId` is inside `artifactIds`; see D5 |
| T22 | Assign reviewer + accept | PASS | review accepted at rev 9, "No GitHub merge was authorized" |
| T23 | Wave 2 unblocks after one card | PASS | reason narrows to "Complete and accept 1 Wave 1 card" |
| T24 | Container health | FAIL → PASS after fix | `docker inspect` healthy now; see D3 |

## Defects

### D1 — the Go model id is hardcoded in seven places
`models.mjs`, `broker-security.mjs`, `adapter.mjs`, `api/pi/go-allowance.mjs`,
two SQL check constraints (`rf_pi_chat_turn_check4`,
`rf_pi_go_allowance_model_id_check`) and `api/pi/settings-wire.mjs` (which
rejects dotted ids because it reuses the entity-id pattern). Missing any one
produces a different failure: 500 on settings, INSERT constraint violation,
`pi_model_unavailable`, or `go_invalid_usage`.

### D2 — live SSE usage arrives inline, so every real Ask fails
The Go relay with `stream_options.include_usage` puts `usage` on the **same**
frame as the terminal choice:

```
data: {...,"choices":[{"index":0,"finish_reason":"stop","delta":{}}],"usage":{...}}
data: [DONE]
```

`broker-wire.mjs::validatedStream` and `worker-broker.mjs::checkFinalUsage` both
required a trailing frame with `choices.length === 0`, so every live Ask was
rejected as `go_invalid_usage` — surfaced in the UI as "OpenCode Go usage could
not be confirmed". Reproduced by capturing a real stream and replaying it through
both validators (offline, no grant spent).

### D3 — container health is permanently `unhealthy` on any published port
`infra/container/health.mjs` uses `fetch()` with a `Host` header, which undici
silently refuses to override, so the probe reaches the API as
`Host: 127.0.0.1:7410` and is rejected `host_mismatch` whenever
`RIZZFORGE_ORIGIN` carries a different port. `docker ps` shows `(unhealthy)`
while `/readyz` answers 200 from the host.

### D4 — stale grant bindings are reported as an authorization failure
The grant binds `configRevision` and `profileRevision`. Saving or activating a
profile (or switching mode) increments them, and the next Ask fails
`go_grant_denied`, rendered as *"This question was not covered by the OpenCode Go
authorization. Ask your server operator to review access."* The prompt was
identical; only a revision differed. Observed live: grant at cfg 3 / profile 1,
settings at cfg 4 / profile 2. Diagnosis requires reading the DB or the grant
file by hand.

### D5 — evidence submission needs an exact head SHA even for local-only work
`board/index.mjs::submit` requires `evidence.headSha` (`exact_head_required`),
and every `tests[].artifactId` must also appear in `evidence.artifactIds`
(`missing_test_artifact`). Neither is in `docs/client.md`. In a workspace with
"GitHub merge: disabled" and no repository tuple, an agent must attach a commit
SHA from somewhere to finish a card — the review panel then says "Local only —
no repository tuple".

### D6 — decision creation hides two required fields, and the client hides why
`DecisionCreate` requires `evidenceIds` and `ownerRole`; `docs/client.md`
describes only "describe the decision, affected revisions, choices, and blocking
cards". Omitting them returns `422 invalid_input` and the CLI prints only
"check input and current state" — the problem+json detail is dropped. Five round
trips were needed to build a valid body.

### D7 — a parked card needs a checkpoint the public client cannot create
`card park` requires `checkpointId`; checkpoints exist only at
`POST /internal/projects/{p}/cards/{c}/checkpoint`, outside the documented
v1 surface and without a CLI command. It does accept the agent bearer (scope
`workspace:read`), so the loop works, but only if the operator reverse-engineers
the route.

### D8 — the v1 decisions collection omits the answer
After the human answers, `GET /api/v1/projects/{p}/decisions` returns
`state: "answered"`, `revision`, and the original request — no recorded option,
no answer text. An agent that parked cannot learn *what* was decided from the
API it is given; it has to infer from the card state or tail the event stream.

## UI observations

- **U1 (reproduced twice).** Confirmed-action dialogs are never removed from the
  DOM. After apply-proposal, approve-spec and release-wave, three `<dialog>`
  elements remained stacked and intercepted input; their own Cancel buttons did
  nothing. Only a full reload cleared them.
- **U2.** "Pi proposal queue" sat on "Loading job status…" until a reload.
- **U3.** After any failed send the chat composer stays locked (`state.stale`) and
  a hash-only navigation does not reset it.
- **U4.** Programmatic clicks on `.click()` radios/options frequently do not
  update React state (e.g. the decision consequence preview never rendered);
  real label clicks are required.

## Accounting

Nine allowance rows: 6 `settled` ($0.00061328 total), 3 `uncertain` from
attempts that were permitted but failed upstream. Upstream remains deliberately
conservative here, but there is no reconciliation path, so an operator's ledger
accumulates permanent `uncertain` rows that never settle or expire out of the
report.

## Changes applied in this branch

Not upstreamed before this PR; each is a repair, not a redesign.

1. `deepseek-v4.1-flash` in the catalog, broker, worker, both SQL constraints and
   the allowance table.
2. A separate model-id pattern (`[A-Za-z0-9][A-Za-z0-9._-]`) in
   `settings-wire.mjs` so dotted ids are accepted where entity ids are not.
3. `validatedStream` and `checkFinalUsage` accept terminal usage on the same
   frame as the final choice, still requiring exactly one terminal
   `finish_reason` and a single usage record.
4. `health.mjs` probes with `node:http` so `Host` can carry the published port.
5. Optional operator grant mode: `policy.promptScope: "any"` skips the prompt-hash
   comparison (server and broker), `maxRequests` is any integer ≥ 1, and receipts
   are keyed per `(grant, turn)` with the allowance table keyed on `(workspace,
   turn)`. Grants may be issued for up to 90 days.

### What change 5 gives up

The upstream grant is a one-prompt, one-request capability. With
`promptScope: "any"` an operator can ask anything until expiry; the remaining
bounds are the per-request envelope (2,048 input / 512 output tokens, 30 s,
$0.014 allowance), the key digest, the subscription entitlement check, and one
in-flight Ask per workspace. The prompt-hash scope was the control that limited
*what* could be sent, and it is no longer there. Receipts also stop being unique
per grant, so "this grant was used" no longer implies "this exact prompt was
approved".

## Recommended fixes, in order

1. Resolve the model id from the provider catalog instead of constants, and
   generate the SQL constraints from that value — or drop the constraint and
   validate in one place.
2. Make the SSE validator shape-tolerant: accept usage on any terminal frame,
   and add the captured upstream stream as a fixture test.
3. Report grant failures precisely: `grant_binding_stale` naming the field(s)
   that changed, and show "configuration changed since the grant was issued,
   re-issue it" instead of "not covered by the authorization".
4. Support grant rotation in the launcher. Replacing a bind-mounted secret file
   keeps the old inode, and the API bakes the grant id into its env, so a
   rotation currently needs hand-built containers. Mount the secret *directory*
   and read the grant id from the file.
5. Ship a `card checkpoint` command in the CLI and document the checkpoint
   prerequisite for park.
6. Expose the recorded answer in the v1 decisions resource (option id, answered
   by, answered at).
7. Return problem+json field errors from the CLI, at least as an optional
   `--verbose-errors` flag.
8. Clear dialog state after a confirmed action; add a regression test that runs
   apply → approve → release in one session.
9. Decide the local-only submission story: either accept work without a head SHA
   when no repository tuple exists, or state plainly that a SHA is required.
10. Provide a documented, supported way to run Pi proposals on the live Go model.
    Two-lane mode switching is the largest product gap for "plan and divide work
    with the agent": the planning half is deterministic-only.

## What remains unproven

- No upstream test suite was run (`test/release.sh` images and fixtures were not
  built here).
- Only one subscription, one model, one workspace, one agent; no concurrency
  beyond the one-slot serialization, no multi-project isolation test.
- GitHub merge, review windows, handover reports and Tailcat ingress were not
  exercised (all disabled in this build).
- Submission used a synthetic `headSha`; nothing was merged or verified against
  a real commit.
- The tailnet path uses a rewriting shim, not an SSH forward or Tailcat; upstream
  neither ships nor supports that hop.
