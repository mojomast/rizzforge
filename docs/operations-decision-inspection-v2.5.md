# RizzForge afternoon development — Decision explainability, historical replay and transfer efficiency

Branch: `feat/operations-decision-inspection-v2.5` (separate development branch; draft PR pending).
**Independent evaluation freeze preserved:** v2.4 runtime `141de4c40c72b54948e656b7f8ecd2b1b98991f0`, docs `3b395a1b39a6a46f4cddfca7d54d7aba22e0ff8d`, image `sha256:8126eb608799c1643773ed94215ccfc291b385f592a423b6b485756dbc8d72e2`. The live evaluation deployment, credentials, reconciliation, production configuration, fixtures, baseline directories and managed state were **not modified or redeployed** during this work. Freeze manifest: `/home/mojo/rizz-operations/evaluation-freeze-v2.4.json`; immutable image tag `rizzforge:operations-intelligence-v2.4-eval-141de4c`.

## 1. Independent v2.4 baseline defects addressed (development only)

The independent v2.3 report remains the disclosed source of defects; v2.4 already corrected identity ordering, canonical conflict/missing-receipt handling, lifecycle dedupe, typed scope loss, negative-control suppression, prose check scopes, tree-vs-commit targets, receipt convention and evidence-directed investigation. This afternoon's branch adds explainability/replay/compact transport/generalization on top without speculative ranking changes based on the unpublished v2.4 evaluation.

Root-cause summary:
- **Explainability gap:** decisions were exposed as final recommendations/exclusions without a single deterministic audit object tying original evidence, extracted facts, normalized identity, applicability dimension, lifecycle transition, rejected/superseding evidence, eligibility, dependency state, priority calculation and closure criteria together.
- **Historical gap:** occurrence time (`occurredAt`/`sourceTimestamp`) and observation time (`observedAt`/`firstObservedAt`) were not independently filterable for point-in-time reconstruction or structured change explanations, and there was no bounded historical comparison API.
- **Transfer gap:** non-compact CLI Markdown paths decoded ~1.4 MB completeness and ~127 KB briefing responses even when the client printed a small summary; only coordinate had a compact wire packet.
- **Generalization gap:** artifact-name extraction and completeness filters recognized only ZIP/TAR-like subset; packaging drift heuristic and messaging contained RizzDAW-era identifiers.
- **Integration debt:** stacked PRs #20–#23 span hydration, intelligence semantics, v2.3 evidence and v2.4 correction commits with duplicated pure helpers (required for offline replay isolation), in-place SQL `ALTER` migrations, and RizzDAW-shaped drift heuristics documented in the companion integration review.

## 2. Priority 1 — Deterministic decision inspection

**Module:** `apps/api/operations/decision-inspector.mjs` (pure, deterministic, read-only).
**API:** `GET /internal/projects/:projectId/operations/explain?target=<id|commentId|artifactSha256|findingId>` (or `?list=1` for deterministic target inventory; `format=markdown` also supported).
**CLI:** `rizzforge explain <target>` (Markdown) / `rizzforge explain <target> --json`; `rizzforge explain --list`.
**Dashboard:** `apps/web/operations-views.js` intelligence tab adds a target input, quick “Explain #rank / blocker” buttons and an inspection panel with the five owner answers, eligibility reasons, normalized identity, scope dimensions, priority, lifecycle transitions, original evidence links, rejected/non-transferable evidence, superseding evidence and closure criteria. Screenshot: `docs/screenshots/v2.5-decision-inspector.png` (269 KB, rendered from the actual renderer against isolated synthetic data; browser page errors = 0).

Inspection output includes:
- `originalEvidence`: exact comment IDs/URLs, occurrence timestamps, excerpts;
- `extractedFacts`: result, failed/passed/test outcomes, verification run/scope, statement classification, receipt signals;
- `normalizedIdentities`: artifact name + full SHA-256, digest algorithm, filename-is-descriptive-only, identity resolution/unresolved flag, target commit vs tree, product/repository, source comments;
- `applicableVerificationDimensions`: product, platform, hardware/backend, execution scope/host, profile, verifier capability, requested/executed/passed/failed/skipped/unavailable scopes, explicit missing dimensions;
- `lifecycleTransitions`, `supersedingEvidence`, `rejectedEvidence` (including non-failure statement classification and fail-closed unresolved identity failure provenance);
- `eligibilityDetermination`: eligible flag, queue (recommended/actionable/unresolved/excluded/audit/monitoring/blocked/gate/awaiting), exclusion reasons, stale flag;
- `dependencyState`, `priorityCalculation` (rank, score, components, explanation), `finalRecipient`, `suggestedAction`;
- `answers`: why still open, why recommended or not executable, why verification insufficient, what changed since previous observation, exact evidence that would close it.
- Missing targets return `target_not_found` with deterministic available target inventory; no target is fabricated. No write/dispatch/approval authority.

Tests: recommended, excluded duplicate and missing-target inspection; deterministic repeat; evidence identity, rejection reasons and Markdown rendering in `test/operations/v25-decision-inspection.test.mjs`.

## 3. Priority 2 — Historical replay and change explanation

**Module:** `apps/api/operations/history-replay.mjs` (pure, bounded, read-only).
**API:** `GET /internal/projects/:projectId/operations/history/compare?at=<occurredCutoff>&observedBefore=<observedCutoff>&sourceRevision=<sha>&compareAt=...&compareObservedBefore=...&compareSourceRevision=...&limit=<bounded>`; `format=markdown` supported.
**CLI:** `rizzforge history-compare --at ... --observed-before ... --source-revision ... --compare-at ... --compare-observed-before ...` (`--json` available).

Behavior:
- Reconstructs normalized packages/blockers/defects/candidates/ownership/requests/verifications/decisions/recommendations from existing `ops_events` + `ops_records` (bounded read, default 2000, max 5000 records). No new unbounded historical storage or schema migration is introduced; retention follows existing sync/backup database policies.
- Filters occurrence time and observation time independently. A record that occurred before the point-in-time cutoff but was observed/reconciled later is excluded from the earlier state (prevents future leakage); records missing observation time fail closed when an observation cutoff is requested. Source revision filtering supports exact or prefix match against commit/revision fields.
- Returns `excludedForLeakage` counts (`futureOccurrence`, `futureObservation`, `wrongSourceRevision`) and explicit `timingDistinction` text.
- `compareHistoricalStates` emits structured transitions with before/after state and causing evidence: newly introduced blockers, resolved blockers/defects, superseded candidates, changed ownership, newly verified scopes, reopened obligations, changed recommendations, and new evidence. Deterministic Markdown renderer included.

Tests cover occurrence/observation leakage, wrong revision, future occurrence exclusion, resolved/reopened transitions, candidate supersession, ownership change, newly verified scope (with causing comment #), recommendations, and Markdown output.

## 4. Priority 3 — Remaining API and transfer efficiency

Profile of v2.4 live measurement (`/home/mojo/rizz-operations/investigation-measurement-v2.4.json`, read-only baseline):
- coordinate CLI 7,602 bytes corresponded to **45,157 decoded HTTP bytes** (already compact after v2.4 `compact=1`).
- complete CLI 20,139 bytes corresponded to **1,403,522 decoded HTTP bytes**; legacy brief CLI 26,478 bytes corresponded to **127,235 decoded HTTP bytes**; sources 2,427 → 112,626; investigate 1,982 → 123,243.
- Cause: server returned full structured projections including packages/workPackages/requiredFacts/evidence and operationalState even when CLI printed only a summary/Markdown. Serialization and network transfer dominated; database retrieval materializes the shared snapshot once per request.

Implemented compact projections (used automatically by CLI Markdown paths; `--json` still requests full structured data; API callers opt in with `compact=1`):
- `compactCompleteness`: preserves overall/counts/criticalOmissions/sourceGaps/completionEvidenceReconciliation/workCountReconciliation plus deterministic continuation links; drops bulk section arrays and operationalState.
- `compactSources`: preserves all required source rows and freshness distinctions; reports omitted optional source count.
- `compactInvestigation`: preserves targets, budgets, status, top 12 local evidence, limitations, uncertainties and overflow.
- `compactBriefing`: returns Markdown, budget, cursor/resync state only.
- Conditional caching/ETag/304 behavior already exists in `respondData`/`respondText` for unchanged revisions; compact responses reduce changed-state transfer while unchanged polling remains header-only (~300-byte representative 304).

Isolated synthetic benchmark (`node test/operations/v25-transfer-benchmark.mjs`, output `/home/mojo/rizz-operations/v2.5-transfer-benchmark.json`; evaluation deployment untouched):

| scale | projection | full decoded → compact decoded | reduction | full gzip → compact gzip | unchanged 304 bytes | compact serialize ms |
|---|---|---:|---:|---:|---:|---:|
| 1x | completeness | 337,824 → 2,336 B | 99.31% | 9,906 → 659 B | 300 | 0.03 |
| 1x | briefing | 563,893 → 3,414 B | 99.39% | 15,600 → 319 B | 300 | 0.02 |
| 5x | completeness | 1,701,180 → 6,945 B | 99.59% | 44,154 → 870 B | 300 | — |
| 5x | briefing | 2,629,896 → 3,414 B | 99.87% | 71,044 → 319 B | 300 | — |
| 10x | completeness | 3,411,631 → 12,723 B | 99.63% | 85,729 → 1,105 B | 300 | — |
| 10x | briefing | 5,224,820 → 3,414 B | 99.93% | 135,707 → 319 B | 300 | — |
| 1x | sources | 8,860 → 2,000 B | 77.43% | 400 → 349 B | 300 | 0.01 |
| 1x | investigation | 86,063 → 6,565 B | 92.37% | 2,858 → 713 B | 300 | 0.03 |

These are synthetic transport/serialization figures, not live deployment measurements; decoded and compressed sizes are reported separately. Cold/warm/unchanged/changed states are represented by full/compact changed payloads and header-only 304 unchanged responses; actual network proxy/gzip overhead varies. No live production benchmark is claimed because the evaluation deployment is frozen. `test/operations/v25-decision-inspection.test.mjs` asserts critical omissions, source gaps, required source rows, targets and budgets are retained.

## 5. Priority 4 — Operational engineering quality

Integration/review plan for PRs #20–#23 is in [`docs/operations-pr20-23-integration-review.md`](operations-pr20-23-integration-review.md). Summary: stacked order PR #20 → #21 → #22 → #23 → this branch; no DB schema migration was added here (bounded reads only); existing RLS scope (`rf.workspace`, `rf.project`) is preserved by API/read helpers; duplicated pure parsers in operational-state/actionable-subjects/artifact-receipts are intentional to keep offline replay/data-URL modules self-contained and are covered by consistency tests; drift-operations retains project-specific heuristics for Forge/Studio/consumer gates that should move behind project adapters (identified, not rewritten); `complete` remains the largest live full JSON transfer, now mitigated in Markdown CLI path via compact projection. Genuine quick debt fixed here: artifact extension hard-coding, `check_091_*`/`smoke_091_*` heuristic generalization, local API/CLI route wiring, and test coverage for explain/history/compact routes/modules.

## 6. Priority 5 — Generalization

Test `second unrelated synthetic project supports different products, roles, artifact extensions and ownership without RizzDAW identifiers` in `test/operations/v25-decision-inspection.test.mjs` exercises a synthetic `acme-robotics/relay-mesh` project with products `gateway-core` / `mesh-cli`, roles `relay-release` / `firmware-verifier` / `cli-verifier` / `human-owner`, `.tar.gz` artifact, verifier results, receiver and ownership, product disambiguation, canonical exact-digest package reconciliation and decision inspection with no RizzDAW identifiers in output.

Generic fixes made:
- artifact extraction recognizes `.zip`, `.tar.gz`, `.tgz`, `.tar.bz2`, `.tar.xz`, `.7z`, `.whl`, `.deb`, `.rpm`, `.dmg`, `.pkg`, `.exe`, `.bin` and hash contexts (`tar`, `wheel`, `image`, `binary`);
- completeness artifact filter uses the same generic extension set; non-final wording no longer names RC4;
- packaging drift regex uses configurable project files / generic `check_*`/`smoke_*` names rather than fixed RizzDAW check IDs.

Remaining implicit assumptions (documented, not rewritten in this branch): project-specific heuristics in `drift-operations.mjs` for Studio target-dir packaging, Forge consumer gates, D12 naming and product-specific notice checks; RizzDAW role aliases and product aliases live in `infra/operations/rizzdaw.config.json` as project configuration (not production logic); `parsing.mjs` has domain heuristics for checks/patterns; these should be extracted into per-project config/adapters before claiming provider-agnostic drift detection.

## 7. Tests, evidence and limitations

- `npm run check` on this branch: **306 pass / 1 skip / 0 fail** (includes v25 tests + existing suites; v2.4 frozen baseline untouched).
- UI screenshot captured from real `renderIntelligenceTab` renderer against isolated synthetic data: `docs/screenshots/v2.5-decision-inspector.png` (page errors 0, explanation panel 1, answer rows 5).
- No live deployment/build over the evaluated instance; no changes to `/home/mojo/rizz-operations/evaluation-baseline-v2.*`, credentials, fixtures, reconciliation worker or managed state. Linux coordinator resource usage was not competed with beyond unit/browser fixture work.
- Limitations: history API reconstructs from existing event/record tables and simplified generic state derivation (not full re-extraction of arbitrary raw comments); explain target matching is deterministic current-snapshot matching (no fuzzy natural-language Q&A); compact projections vary by caller and require `--json` for deep section drill-down; no independent v2.4 results were accessed and no ranking changes were made speculatively.
