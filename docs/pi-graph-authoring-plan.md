# Pi graph authoring (chat-first plan authoring)

This plan covers the change that lets a person describe a project in chat and have Pi author the graph: requirement, acceptance criteria, work packages and typed relationships, staged as **one** proposal and applied with **one** human action. It replaces the current split where Pi can describe a plan but cannot write it, and the person retypes it through Studio dialogs.

Baseline: `main` at `d30ae8f`. Evidence and the manual walkthrough that motivated this are in [the code review workflow proof](proofs/pi-authored-plan-walkthrough-2026-12-03.md). Related: [Pi chat and collaborative interviews](pi-chat-interviews-plan.md) · [graph canvas plan](graph-canvas-plan.md) · [client](../docs/client.md).

**Implementation:** [Walkthrough](pi-planner-quickstart.md#author-a-graph-from-chat) · [acceptance results for cases 1–10](../test/graph-authoring/shipped-README.md#integration-results). The decisions below retain the original design. The two authoring actions produce a draft; approving, compiling and releasing are separate deliberate steps. The public apply receipt uses the existing `accepted` state and reports the graph revision and created IDs inside `changes`; the internal graph proposal keeps its `applied` state and full reviewed batch.

## The problem, stated precisely

Today three surfaces claim to be "with Pi" and none of them writes the graph:

| Surface | What it actually does |
| --- | --- |
| Chat with Pi | Calls the model. Returns a `go_result` text frame. `canvasRequest` is a fixed suggestion string, not an operation. Chat replies cannot submit changes. |
| "Canvas commands with Pi" | Deterministic parser. The sheet says "Nothing here is sent to a model". One command per submit; the person performs every step. |
| "Propose a graph change with Pi" | A form. The sheet says "chat replies cannot submit changes". One artifact or one edge per proposal. |

The only model-driven write path is `studioPlan`, which produces a single `set_requirement` proposal from a requirement plus selected acceptance criteria. Everything else — acceptance criteria, work packages, `implements` and `depends_on` edges — is typed by hand.

A person who wants "a code review workflow" therefore: asks Pi (text), starts an interview (text), stages and applies one proposal (requirement), then opens the create dialog four times for acceptance criteria and four times for packages, then wires eleven edges. The model did the thinking; the person did the data entry.

## The change

**D-PIGA-01. One bundle, one proposal, one apply.** A chat turn may return a typed `graph_plan` frame: an ordered list of operations drawn from the existing graph actions (`createArtifact`, `updateArtifact`, `addEdge`, `removeEdge`). The server validates the whole batch against the current graph revision and stages it as a **single** proposal whose base revision is that graph revision. The person reviews the batch and applies it once. Applying is atomic: either every operation lands or none does.

**D-PIGA-02. Authority does not move.** Model output can only ever produce a proposal. `proposal:apply` is still a human session scope; approving a specification stays a separate action with its own scope. There is no auto-apply path, no "trust this model" mode, and no proposal from a Pi turn that a human has not applied. A refused or abandoned bundle leaves the graph byte-identical.

**D-PIGA-03. Closed operation set, bounded.** The worker contract gains exactly one frame type, `graph_plan`, carrying `{operations: [...], summary, baseRevision}`. Operations reuse the existing graph action schemas; no new mutation verbs are invented for the model. Bounds: at most 60 operations per bundle, at most 2000 artifacts per project (existing limit), titles ≤ 256, text ≤ 12000, one bundle per turn.

**D-PIGA-04. Deterministic validation before staging.** The server rejects a bundle — with a machine-readable reason list the chat can show and Pi can be asked to fix — when: an edge would create a `depends_on` cycle; an edge's endpoints do not match the relation's allowed types; two work packages in the same wave claim overlapping `ownedPaths`; a proposal would exceed graph capacity; a `depends_on` target is not in the bundle or the graph; the bundle's `baseRevision` is stale. Nothing is staged on failure.

**D-PIGA-05. Explicit intent, explicit context.** Sending a message never silently authors the graph. The composer offers **Plan with Pi**, which sends the thread plus the artifacts the person explicitly selects (the existing planning context rules: ids and revisions only, short excerpts, no history of unselected artifacts). The reply is either a `graph_plan` proposal or ordinary text; the UI never mistakes one for the other.

**D-PIGA-06. Deterministic layout after apply.** Applying a bundle also places the created nodes (columns by artifact type, row by wave) and routes the edges, so the canvas and Project map are readable immediately without "Arrange automatically". Personal focus and zoom stay personal and are never written by a bundle.

**D-PIGA-07. Text stays data.** Titles and text pass the existing plain-label rules (no markup, no link targets, no C0 controls). Model text is never rendered as markup, never becomes a button label, and cannot set paths, capabilities, branches or actor identity.

**D-PIGA-08. Partial repair, not partial write.** When the person rejects a bundle with a reason, the reason is sent back as the next turn's context so Pi can emit a corrected bundle. Rejection does not mutate the graph and does not consume the proposal id.

## Contract sketch

Internal only; the public v1 surface is unchanged.

| Surface | Behavior |
| --- | --- |
| `POST /internal/projects/{id}/conversation/action` | Existing `ask`/`plan`. `plan` gains an optional `artifactIds[]` selection and may return a `graph_plan` proposal reference instead of a `set_requirement` proposal. |
| Proposal record | `kind: 'graph_plan'`, `baseRevision`, `operations[]`, `summary`, `state: open|applied|rejected`, plus the existing revision and actor fields. |
| `POST /api/v1/projects/{id}/proposals/{id}/apply` | Unchanged shape. Executes the batch under one graph revision with compare-and-set; returns the new revision and the created ids. |
| Worker frame | `graph_plan` with `operations`, `summary`, `baseRevision`; validated by `graph-input` before it reaches storage. |
| Events | One `artifact.updated` per created artifact plus one `graph.plan.applied`, so the canvas, map and board refresh from existing channels. |

## UI

- Composer: **Plan with Pi** next to **Ask Pi**, with the same "what is sent" explanation the planning form already uses.
- Proposal card: the whole batch, grouped by operation, with a per-op line (create requirement, create acceptance, create package, add edge) and the exact endpoints for edges. One **Apply plan** button; **Reject with reason** opens a text field.
- Studio: after apply, the canvas shows the plan with edges typed and nodes arranged; the person can still edit anything by hand, and the existing per-artifact dialogs remain the escape hatch for a single change.
- Failure: the batch never half-applies; the message names the rule that failed and the op that broke it.

## Tests (write these first; they must fail on the pre-change revision)

1. A `graph_plan` bundle of 1 requirement + 4 acceptance + 4 packages + 11 edges applies in one call and yields exactly that graph, one proposal, one revision transition per artifact group.
2. Applying the same bundle twice with the same idempotency key returns the first result and creates nothing.
3. A stale `baseRevision` rejects the whole bundle with `stale_proposal` and leaves the graph revision unchanged.
4. A bundle containing a `depends_on` cycle is rejected before staging; no proposal record exists afterwards.
5. Two packages in one wave with overlapping `ownedPaths` are rejected with a rule-specific reason.
6. A turn without `plan` intent cannot create a proposal (`graph_plan` from a plain `ask` is a contract error).
7. An agent session cannot apply a proposal (`proposal:apply` is human-only), even for a bundle it authored.
8. Text with markup, a URL, or a control character in a title is rejected and the rest of the bundle is not applied.
9. Browser test: one chat request plus one apply produces the canvas, the Project map and a compiled plan with the expected waves, with no dialog ever opened.
10. Rejecting a bundle with a reason leaves the graph untouched and produces a follow-up turn that carries the reason.

## Acceptance criteria

- A person can go from "we need a code review workflow" to an approved specification, compiled waves and a released card using exactly two human actions after the description: **Plan with Pi**, then **Apply plan** (spec approval stays its own deliberate action).
- No artifact created by a bundle requires a second dialog, manual positioning, or hand-wired edges to be coherent.
- Every bundle is attributable: proposal id, actor, base revision, applied revision and the ids it created are recorded and queryable.
- Nothing in the flow weakens existing guarantees: one-active-turn, budgets, grant binding, ledger settlement, human-only apply, immutable approved snapshots.

## Out of scope

- Pi editing the canvas freely during a conversation (this is a deliberate bundle per turn, not an agent loop).
- Authoring code, branches or merge intents from model output.
- Letting a model choose providers, models, budgets or paths.
- Multi-project bundles.

## Migration

Existing proposals keep their current kinds and apply path. The `graph_plan` kind is additive; a project with no bundles behaves exactly as it does today. The three deterministic "with Pi" sheets stay, because they are still the right tool for a single hand edit from an agent-free client, but they stop being the only way to author.
