# Unified project hydration: observed projections into Map, Sketch, Board and Specification

Unified project hydration turns the reconciled read-only Operations snapshot into one coherent project experience across Project Map, Sketch, Board, Specification and the Operations dashboard. It is a deterministic projection layer over already-materialized Operations evidence; it is **not** a second GitHub synchronization pipeline and it is **not** an execution authority.

## Read-only boundary and state model

Three state classes remain strictly separate:

| Class | Meaning | Storage | Authority |
| --- | --- | --- | --- |
| **OBSERVED** | Evidence derived from reconciled GitHub/Operations state (`ops_entities`, `ops_findings`, `ops_snapshots`, pull requests and branches). | `ops_hydration_projections` plus existing Operations tables | Read-only evidence; never executable work or approval. |
| **PROPOSED** | Items suggested for adoption into the managed project, including the proposed specification draft and staged adoption proposals. | `ops_hydration_projections`, `ops_hydration_adoptions`, and ordinary Studio proposals in `rf_project.value.proposals` | Draft only. Nothing is approved or managed until explicit owner-controlled adoption and separate spec approval. |
| **MANAGED** | Explicitly adopted or human-authored Studio artifacts, specification baselines, plans, board cards, decisions and windows. | Existing `rf_project` state | Existing RizzForge governance, CAS revisions, proposals, leases and approvals. |

Hydration never writes observed data into `state.board`, `state.artifacts`, `state.edges`, `state.canvas`, `state.approvedDigest` or `state.snapshots`. In particular:

- Observed work cards never become claimable cards, reservations, leases, waves or assignments.
- Adopting observed items through the proposal workflow creates ordinary unapproved Studio draft artifacts with observed lineage. It does not approve the specification, compile a plan or release work.
- Observed evidence refreshes never overwrite human-authored annotations, positions, planning copies or managed edits. Discrepancies are surfaced by deterministic reconciliation instead.

## Architecture

```text
Operations worker / reconcile
  -> ops_entities + ops_findings + ops_snapshots + pull requests/branches
  -> buildHydrationProjection(ctx)                     [pure, deterministic]
       products, components, architecture edges, roles, assignments
       milestones, work packages, dependencies, verification
       release candidates/artifacts/blockers/gates, decisions, findings
       observed Board lanes, 5 Map perspectives, 5 Sketch canvases
       proposed specification draft + source mappings
  -> ops_hydration_projections (one materialized row per workspace/project)
  -> read-only hydration endpoints
       -> Project Map (Observed project mode)
       -> Sketch (Observed canvases mode)
       -> Board (Observed work mode)
       -> Specification (Proposed specification panel)
       -> Operations -> Hydration (controls)
  -> per-actor presentation overlay in ops_hydration_state
       positions, filters, collapsed groups, annotations, planning copies,
       freezes, selection
  -> explicit owner review/adoption
       ops_hydration_adopt -> Studio proposal -> existing applyProposal route
       -> managed draft artifact with content.observedSource lineage
```

### Deterministic projection

`apps/api/operations/hydration.mjs` builds a canonical projection from the existing reconciled context:

- Stable identifiers use source keys/entity IDs (`observed:work:card:T1`, `observed:component:core`, etc.) and do not depend on titles, insertion order or current time. Renaming an entity preserves its ID; removed entities disappear from the current projection.
- Every projected object carries provenance, confidence (`confirmed`, `strongly_inferred`, `tentative`), evidence type (`observed`, `documented`, `configured`, `derived`, `inferred`) and observation timestamps.
- Relationships distinguish explicit/observed evidence from inferred or configuration-derived links; inferred map edges are dashed amber and labelled.
- The projection digest is computed over canonical semantic content, excluding volatile envelope timestamps and volatile source revision strings. Repeated hydration of unchanged evidence is a no-op and never creates duplicate objects.
- Source revision and observation timestamps live in the projection envelope and API responses.
- No LLM calls, stochastic layout, random IDs or live GitHub I/O occur in the builder.
- Generic logic contains no historical RizzDAW commit hashes, answer lists, product names or milestone counts; project-specific architecture names live in declarative config. An anti-overfitting test enforces this.

### Configuration: architecture metadata

Repositories differ in how architecture is documented. Add an optional `architecture` block to the Operations config:

```json
{
  "architecture": {
    "components": [
      {
        "key": "core",
        "name": "Core runtime",
        "kind": "runtime",
        "layer": 1,
        "productKeys": ["atlas-app"],
        "paths": ["src/core/"],
        "summary": "Core services",
        "evidence": { "path": "docs/shared.md" }
      }
    ],
    "relationships": [
      {
        "from": "atlas-app",
        "to": "core",
        "type": "uses",
        "label": "uses core runtime",
        "evidence": { "path": "docs/shared.md" }
      }
    ]
  }
}
```

- Components merge with ownership records, configured role components and shared technology boundaries; overlapping keys enrich one component rather than duplicating it.
- Relationships can be marked `evidenceType: "inferred"` when they are not directly documented. Components/relationships with a stored document path are labelled `documented`; configuration-only entries are labelled `configured`.
- `infra/operations/rizzdaw.config.json` contains RizzDAW's explicit architecture metadata. Generic examples are in `infra/operations/example.generic.config.json` and `example.second.config.json`.

### Storage and isolation

New additive tables are created by the existing Operations schema migration (`initOperationsSchema`, advisory lock, forced RLS, runtime grants):

| Table | Purpose |
| --- | --- |
| `ops_hydration_projections` | Materialized deterministic projection JSON, digest, source revision and summary counts, keyed by `(w,p,projection_key)`. |
| `ops_hydration_state` | Per-actor presentation overlay for `map`, `sketch`, `board`, `specification`, `overview`; bounded to 300 KB per surface. |
| `ops_hydration_snapshots` | Immutable frozen historical projection slices created by explicit freeze actions. |
| `ops_hydration_adoptions` | Durable lineage records for staged/applied observed adoption proposals and digests used in reconciliation. |

All tables use `(w,p)` RLS policies (`rf.workspace`, `rf.project`), are workspace/project isolated, and are separate from `rf_project`'s 8 MB reducer state. User presentation state is keyed by actor ID, so one user's positions/filters/annotations never change another user's view or the shared projection.

### Incremental maintenance and restart safety

- The authenticated read-only Operations worker refreshes the projection inside the reconcile transaction after `persistModel` when evidence changes (`apps/workers/operations/sync.mjs`).
- Inline identity-correction reconciliation also refreshes it.
- Hydration read endpoints lazily materialize when no row exists, when the Operations snapshot revision changed, or when the projection schema version changed; an unchanged fresh build does not rewrite the stored projection.
- Materialized rows/digests and user state are durable in PostgreSQL, so API restarts preserve all projections, annotations, positions, freezes and lineage. Repeated population after restart is idempotent.
- Old frozen snapshots and stale saved positions are retained rather than silently deleted; reconciliation reports orphaned layout references for removed observed objects.

## API surface

All endpoints are under `/internal/projects/{projectId}/operations/hydration/...` and require workspace membership with `workspace:read`. Mutations log local presentation/observed state only; none call GitHub or mutate RizzDAW.

| Method | Path | Access | Effect |
| --- | --- | --- | --- |
| GET | `preview` | workspace read | Fresh counts, stored deltas/digests and operation explanations without writing. |
| POST | `populate` | human owner/director | Materialize read-only observed projections; unchanged evidence is a no-op. |
| POST | `refresh` | human owner/director | Recompute from current Operations evidence; no-op when unchanged. |
| POST | `reset` | human owner/director | Restore generated layouts/filters for the actor's view; preserves managed state, human annotations and planning copies unless `includeAnnotations: true` is explicit. |
| GET | `map?perspective=...` | workspace read | One of five perspectives or the default `architecture`; includes actor presentation state. |
| GET | `board` | workspace read | Observed columns/cards + separate deferred/superseded/ambiguous collections and filter metadata. |
| GET | `sketch` | workspace read | Five generated canvases, user state, planning copies and optional frozen snapshot view. |
| GET | `proposed-specification` | workspace read | Proposed specification draft, adoptions and deterministic reconciliation. |
| GET | `source-mappings` | workspace read | Object-to-evidence mappings with confidence, source revision and URLs/paths; supports `q`/`kind`. |
| GET | `conflicts` | workspace read | Read-only reconciliation of managed lineage/layout against observed state. |
| GET | `state?surface=...` | workspace read | Actor presentation state for one surface (or all surfaces). |
| POST | `state` | human owner/director/contributor | Save actor presentation state for one surface. |
| POST | `freeze` | human owner/director | Create an immutable snapshot slice and optionally activate frozen view. |
| POST | `duplicate` | human owner/director | Create an editable planning copy of an observed Sketch canvas in actor overlay state. |
| GET | `snapshots` | workspace read | Frozen snapshot metadata (or full snapshot with `?snapshot=`). |
| POST | `adopt/preview` | human owner/director | Preview managed draft artifacts/conflicts for selected proposed items, including edited text. |
| POST | `adopt` | human owner/director | Deterministically stage an ordinary Studio proposal (`kind: observed_adoption`) with base revisions and observed-source digests. Duplicate staging reuses the same proposal. |

Applying a staged observed-adoption proposal uses the **existing** public `POST /api/v1/projects/{projectId}/proposals/{proposalId}/apply` route with `expectedRevision` and `baseRevisions`. The apply handler re-checks base revisions, proposal state/revision, projection digest, source revision, current snapshot revision and observed item digests before creating draft artifacts. It leaves `approvedDigest` untouched and returns the contract-valid `Proposal` shape. Work packages adopted this way receive conservative defaults (empty owned paths/resources/capabilities, default priority when non-numeric) for owner review.

## Surface behavior

### Project Map

Observed mode is the default when Operations is configured. Managed map remains available via toggle.

- **Perspectives**: Product architecture, Development roadmap, Work dependencies, Agent ownership, Release readiness. Only the selected perspective's coherent graph is shown, avoiding a single unreadable "everything" graph.
- **Layout**: deterministic hierarchical layout by layer/group; roadmap groups work packages under milestones (default collapsed with explicit Expand/Collapse), with explicit overflow/summary counts rather than hidden truncation.
- **Interaction**: search, type/status filters, fit-to-screen, focus selected, dependency highlighting (incident edges highlighted; unrelated nodes/edges dim), expand/collapse groups, source evidence inspector, persistent personal positioning by dragging cards, reset generated layout.
- **Source inspection**: each node shows ID, status, confidence, evidence type, structured metadata and evidence links with paths/timestamps.
- **Read-only**: observed cards cannot stage relationships or navigate to managed Studio artifacts; managed map remains separate.

### Sketch

Observed canvases mode is the default when Operations is configured; managed Sketch remains available.

- Five generated canvases: System architecture, Development team and responsibilities, Release verification workflow, Current milestone roadmap, Shared technology and dependency relationships.
- Generated elements are rendered from evidence with deterministic bands/sections; each section that caps displayed items adds an explicit overflow card pointing to complete Board/Map/Operations data (never silent truncation).
- Generated observed elements carry status/confidence/evidence-type styling and source inspector links.
- **Human overlay**: manual annotations, generated-element personal positions, user planning copies and freezes are stored in `ops_hydration_state`/`ops_hydration_snapshots`, separate from generated elements. Synchronization never overwrites them.
- **Actions**: add/edit/remove human annotations, save personal element positions, duplicate any canvas as an editable planning copy, preview regeneration (fresh vs materialized digest/counts), refresh observed projection, freeze snapshot, return to live projection, reset generated layout (preserves annotations/copies by default).

### Board

- Observed Work mode is the default for configured Operations projects; Managed execution board remains alongside it.
- Nine observed lanes: Backlog, Ready, In Progress, Awaiting Review, Awaiting Verification, Blocked, Ready for Integration, Integrated, Completed.
- Deferred, Superseded and Ambiguous work is excluded from active lanes and available through separate visibility toggles/sheets.
- Cards show title, description, product, milestone, responsible role, priority/tier, branch, revision, dependencies, verification status/outcome, last meaningful activity, blocking reason, source evidence links, related findings and explicit read-only/not-executable labels.
- Filters: search, agent/role, milestone, product, priority, verification state and release candidate. Lane rendering paginates after 20 cards with explicit "Show N more"; filters reset button; filters persist in actor overlay state.
- Work package, branch and PR evidence are consolidated onto one observed card per work package rather than duplicate cards. No claim, lease, retire, release or assignment controls are exposed.

### Specification

- Proposed specification panel appears below the managed working draft and approved snapshot history when Operations is configured.
- Clearly labelled **PROPOSED DRAFT · NOT APPROVED**; includes purpose, products, components, milestones, known requirements, acceptance criteria where documented, completed/outstanding work, dependencies, release requirements/blockers/gates, open questions, recorded decisions, source revision/digest and counts.
- Reconciliation summary shows managed vs observed state, applied adoptions, unadopted observed proposal items, conflicts/divergences and managed baseline status.
- Items can be filtered/searched, selected individually or by filtered set (excluding already adopted), and edited for adoption text. The edit never mutates observed projection data or managed artifacts; it changes only the preview and staged proposal payload.
- Owner/director can preview adoption changes/conflicts, stage an ordinary proposal, then explicitly apply it through the existing workflow. Applying creates managed draft artifacts; the specification remains unapproved until separately approved.
- Managed artifacts edited after adoption and observed items changed after adoption are both surfaced as reconciliation conflicts; neither side is overwritten automatically.

### Operations hydration controls

New Operations tab **Hydration** shows actual counts (products, components, milestones, work packages, active assignments, dependencies, verification records, release blockers, decisions, unmapped/ambiguous), source rev/digest, stored-vs-current deltas, operation explanations, Preview/Populate/Refresh/Reset, source mappings search, and reconciliation conflicts.

## Performance and incremental behavior

- Page reads use the materialized `ops_hydration_projections` row, not a rebuild or GitHub call. Only a lazy ensure check compares snapshot revision/schema version and rebuilds when stale.
- Heavy user-specific projections (map perspective, board cards, Sketch canvases, spec items) are served from the stored JSONB; no per-page deterministic layout calculation is required on the client for node coordinates (ReactFlow uses stored coordinates; Sketch canvases use stored SVG geometry).
- UI avoids rebuilding the managed graph or board reducer. Client retains filter/selection/scroll/annotation state; expensive diagrams are rendered only in their active view.
- Board lanes paginate; Specification renders at most 200 filtered items at a time with an explicit "showing first 200" note, while counts include all items.
- Measured on the private RizzDAW deployment at hydration delivery (2 products, 21 components, 98 work packages, 154 proposed items; post-pilot semantic reconciliation yields 20 components and 127 proposed items as noted in the follow-up section), loopback private origin, 5 samples per endpoint (`/home/mojo/rizz-operations/hydration-performance.json`):

| Endpoint | Median | P95 | Response bytes |
| --- | ---: | ---: | ---: |
| `preview` (fresh deterministic build from persisted Operations state, no stored read) | 319.8 ms | — | 3,588 |
| `map?perspective=architecture` | 53.9 ms | 61 ms | 73,084 |
| `map?perspective=roadmap` | 61.4 ms | — | 79,668 |
| `board` | 63.0 ms | — | 250,320 |
| `sketch` | 62.3 ms | — | 141,873 |
| `proposed-specification` | 68.4 ms | — | 574,698 |
| `source-mappings` | 69.9 ms | — | 308,905 |
| `conflicts` | 68.6 ms | — | 10,644 |

  Stored projection reads are 50–70 ms locally without rebuilding; only `preview` (or lazy stale/version ensure) runs the full deterministic builder. A repeat preview resource check on the live service measured median 264 ms (min 223 / max 391 ms) across 8 sequential requests. Container memory sampled immediately after the loop was **424.7 MiB / 15.62 GiB (2.65%)** including PostgreSQL, API/worker and Node runtime, with the container at ~0.46% CPU when idle (cgroup memory.current 513,556,480 bytes). Response sizes are uncompressed JSON on loopback; the UI limits rendered Specification items to 200 filtered rows and Board lanes to 20 cards with "Show more".
- Materialized refresh is an upsert keyed by `(w,p,projection_key)`; repeated unchanged hydration does not insert rows or duplicate objects.

## Verification record

Automated coverage added in `test/operations/hydration.test.mjs`:

- deterministic and idempotent historical replay; stable digest
- independent synthetic project with unfamiliar names/roles/architecture
- empty repository and incomplete/ambiguous evidence
- changed assignments, renamed/removed entities, superseded candidates
- selection preview edits/conflicts/duplicate prevention without mutation
- managed divergence, observed change, orphaned layout reconciliation
- anti-overfitting identifier scan over generic hydration code

Additional local/private verification (2026-12-18):

- `npm run check`: **260 passed / 1 skipped / 0 failed** at hydration delivery (**272 passed / 1 skipped** after follow-up intelligence hardening; see `docs/operations-intelligence-hardening.md`)
- `test/graph-authoring/manual.sh` Chromium proof: **5/5 passed** after CI flake fix
- Disposable production-container API E2E: **51/51 checks passed** (populate/no-op, board lanes/hidden categories, all perspectives/canvases, state/reset/freeze/duplicate, adoption preview/stage/apply, stale/duplicate rejection, lineage, unapproved draft, zero managed cards, managed divergence, observed change, mapping)
- Disposable production-container UI E2E: **30/30 checks passed** (map filters/inspector/drag persistence, Sketch annotations/copy/freeze/live/reset/managed switch, board hidden toggles/search/managed board, spec edit/preview/stage/apply, Operations hydration actions, zero page errors/failed requests)

### Post-pilot semantic reconciliation (follow-up branch)

The follow-up `feat/operations-intelligence-hardening` branch keeps hydration read-only while correcting operational semantics. Current live observed reconciliation: **2 products, 20 components, 4 milestones, 98 work packages** = **40 unfinished** (5 recorded active/in-progress, 19 awaiting review, 1 awaiting verification, 10 blocked, 5 ready, 0 ready for integration/integrated) + **58 ledger-accepted/reported-complete-only**; **6 current observed role associations** (0 explicit RizzForge assignments); **127 configured prerequisites**; **65 verification records** (38 requests + 27 outcomes); **26 release-blocker records** = **5 primary open + 10 independent-product + 11 resolved/passed** with **1 conflicting duplicate canonical group**; **14 decisions** (1 open); **56 findings** (28 open); **127 proposed specification items** (40 notes, 33 requirements, 8 documented acceptance criteria, 6 verification obligations, 40 work packages) all source-linked and unapproved. All 58 accepted work packages carry ledger review/acceptance evidence links (42 mention checks, 6 record residual open checks); per-card independent verification is not linked (58 reported-complete-only; the apparent M2 link was independent-product/non-current-scope evidence and is not counted as primary-scope verification). See [`docs/operations-intelligence-hardening.md`](operations-intelligence-hardening.md) for root causes, reconciliation, cross-surface tests and measurements.

### Original hydration delivery snapshot (populated observed views only; historical)

- Products: **2**; Components: **21**; Milestones: **4**
- Work packages: **98** total (**40 active**, **58 completed**; deferred/superseded/ambiguous **0** at snapshot time)
- Active assignments: **6**; Roles: **12**
- Dependencies (depends_on/consumes): **127**; total relationship edges: **361**
- Verification records: **65** (38 requests, 27 outcomes)
- Release blockers: **26** (23 open); Release gates: **5**; Release candidates: **6**; private artifacts: **2**
- Decisions: **14** (1 open); Findings: **56** (28 open)
- Proposed specification items: **154**; Map perspectives: **5**; Sketch canvases: **5**
- Unmapped/ambiguous observed records: **0**

Live screenshots are in `/home/mojo/rizz-operations/screenshots/live-hydration-*.png` (5 map perspectives, 5 Sketch canvases, Board, Specification overview/adoption/full, Hydration controls with mappings/conflicts).

### Private deployment and rollback

- Pre-migration RLS dump: `/home/mojo/rizz-operations/backups/pre-hydration-20261218T011740Z.dump` (mode 0600; copy of container `/data/backups/pre-hydration-20261218T011740Z.dump`).
- Live private instance: `http://127.0.0.1:18080` (private tailnet proxy unchanged at `http://100.72.41.9:18084` / `http://mail.tailec998.ts.net:18084`).
- Existing owner device, Linux coordinator device/role binding, token/cursors and all managed RizzDAW project state were preserved; the Linux coordinator remains in read-only shadow mode.
- Previous container retained stopped as `rizzforge-ops-rizzdaw-prehydration-rollback` for rollback alongside the dump.

## Remaining limitations

- Observation is GitHub-only through the existing read-only Operations provider; hydration does not add other providers or bypass GitHub access controls.
- Architecture richness depends on configuration and stored documentation. Components/relationships not present in config, ownership records, shared surfaces or role components are not invented; arbitrary source-code architecture inference is not implemented.
- Relationship edges inferred from configured ownership/undeclared UI crossing are labelled, but inferred linkages remain heuristic and cannot prove runtime dependency semantics.
- Observed Board hides absent status semantics in lanes with zero cards (for example Backlog/Integrated on the current RizzDAW snapshot); Integrated/Ready-for-Integration mapping is derived from observed state/verification evidence, not exhaustive release integration proof.
- Proposed specification adoption creates draft Studio artifacts only. It does not automatically create edges between adopted artifacts, compile plans, release waves, or update approved baselines. Work package metadata adopted from observation uses conservative defaults and requires owner review.
- Reconciliation compares adopted lineage, layout references, and projection freshness. Managed artifacts not linked to an observed adoption by lineage are not deeply diffed against arbitrary observed items; unadopted observed items are reported in aggregate.
- User layout/annotation/planning-copy state is per-actor and browser-independent in PostgreSQL, not a collaborative multi-user annotation layer. State is bounded to 300 KB per surface and up to 20 planning copies.
- Freeze snapshots and local hydration state are stored in the private database; they can be cleanly removed without affecting managed project state.
- Generated Sketch canvases are deterministic editable-preview overlays, not additions to the managed collaborative Sketch scene; they intentionally avoid consuming the managed canvas element/history limits.
- Large projected responses (e.g., full proposed specification/source mappings) are not paginated; the live payloads are measured below and the UI explicitly limits rendered items. Board and UI lists paginate as described.
- The temp reviewer used for live screenshot capture is removed after verification; no live observed item was promoted into managed execution state.
