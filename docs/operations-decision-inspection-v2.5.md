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
| 1x | briefing | 563,060 → 2,712 B | 99.52% | 15,791 → 697 B | 300 | 0.02 |
| 5x | completeness | 1,701,180 → 6,945 B | 99.59% | 44,154 → 870 B | 300 | — |
| 5x | briefing | 2,637,111 → 10,761 B | 99.59% | 71,562 → 1,124 B | 300 | — |
| 10x | completeness | 3,411,631 → 12,723 B | 99.63% | 85,729 → 1,105 B | 300 | — |
| 10x | briefing | 5,242,135 → 20,861 B | 99.60% | 136,662 → 1,623 B | 300 | — |
| 1x | sources | 8,860 → 2,000 B | 77.43% | 400 → 349 B | 300 | 0.01 |
| 1x | investigation | 86,063 → 6,565 B | 92.37% | 2,858 → 713 B | 300 | 0.03 |

These are synthetic transport/serialization figures, not live deployment measurements; decoded and compressed sizes are reported separately. Cold/warm/unchanged/changed states are represented by full/compact changed payloads and header-only 304 unchanged responses; actual network proxy/gzip overhead varies. No live production benchmark is claimed because the evaluation deployment is frozen. `test/operations/v25-decision-inspection.test.mjs` asserts critical omissions, source gaps, required source rows, targets and budgets are retained.

## 5. Priority 4 — Operational engineering quality

Integration/review plan for PRs #20–#23 is in [`docs/operations-pr20-24-integration-plan.md`](operations-pr20-24-integration-plan.md). Summary: stacked order PR #20 → #21 → #22 → #23 → this branch; no DB schema migration was added here (bounded reads only); existing RLS scope (`rf.workspace`, `rf.project`) is preserved by API/read helpers; duplicated pure parsers in operational-state/actionable-subjects/artifact-receipts are intentional to keep offline replay/data-URL modules self-contained and are covered by consistency tests; drift-operations retains project-specific heuristics for Forge/Studio/consumer gates that should move behind project adapters (identified, not rewritten); `complete` remains the largest live full JSON transfer, now mitigated in Markdown CLI path via compact projection. Genuine quick debt fixed here: artifact extension hard-coding, `check_091_*`/`smoke_091_*` heuristic generalization, local API/CLI route wiring, and test coverage for explain/history/compact routes/modules.

## 6. Priority 5 — Generalization

Test `second unrelated synthetic project supports different products, roles, artifact extensions and ownership without RizzDAW identifiers` in `test/operations/v25-decision-inspection.test.mjs` exercises a synthetic `acme-robotics/relay-mesh` project with products `gateway-core` / `mesh-cli`, roles `relay-release` / `firmware-verifier` / `cli-verifier` / `human-owner`, `.tar.gz` artifact, verifier results, receiver and ownership, product disambiguation, canonical exact-digest package reconciliation and decision inspection with no RizzDAW identifiers in output.

Generic fixes made:
- artifact extraction recognizes `.zip`, `.tar.gz`, `.tgz`, `.tar.bz2`, `.tar.xz`, `.7z`, `.whl`, `.deb`, `.rpm`, `.dmg`, `.pkg`, `.exe`, `.bin` and hash contexts (`tar`, `wheel`, `image`, `binary`);
- completeness artifact filter uses the same generic extension set; non-final wording no longer names RC4;
- packaging drift regex uses configurable project files / generic `check_*`/`smoke_*` names rather than fixed RizzDAW check IDs.

Remaining implicit assumptions (documented, not rewritten in this branch): project-specific heuristics in `drift-operations.mjs` for Studio target-dir packaging, Forge consumer gates, D12 naming and product-specific notice checks; RizzDAW role aliases and product aliases live in `infra/operations/rizzdaw.config.json` as project configuration (not production logic); `parsing.mjs` has domain heuristics for checks/patterns; these should be extracted into per-project config/adapters before claiming provider-agnostic drift detection.

## 6A. PR #24 independent-review follow-up (corrective commits `4dfad07`, `ede9e0c`, `7229434`)

### Decision inspector identity ambiguity
- `matchesTarget()` substring/first-match association was replaced with deterministic candidate bundles and tiered matching: tier 0 exact canonical identifiers (full obligation/request/raw id, exact comment id, exact source URL, package full SHA-256, exact full revision) win; tier 1 exact descriptive filename/title/check scope or unique abbreviated hex identity is considered only if no tier-0 match; tier 2 partial/substring candidates are **never auto-selected** and return `ambiguous_target`.
- Ambiguous searches return `found:false, error:'ambiguous_target', requiresDisambiguation:true, candidates:[...]` sorted canonically, with id, title, queue, artifact name/full SHA-256, product, revision, comment id, receiver and match reason. `target_not_found` includes available target inventory. Package canonical identity is SHA-256; package revision/check fields do not create false package matches. Duplicate projections (recommended action + underlying obligation) merge by canonical obligation id; subjects attach only to exact comment-id obligation bundles; filenames never merge identities.
- Regression tests cover identical filenames/different SHA-256 (`same-name.zip`), filename ambiguous candidate set under both package permutations, abbreviated revision prefix ambiguity (`abcdef1` matching two full commits), exact full revision selection, overlapping obligation ids (`obligation:req-1` vs `obligation:req-10`, partial `obligation:req` and `req-1` ambiguous), identical check names across products (`archive-integrity` alpha/beta ambiguous; exact id resolves product/digest), and repeated-subject/reversed-order permutation invariance.
- Disposable integration confirmed exact comment id resolves, filename returns candidates without selection, missing target 422, unknown target explicit not_found, GET-only enforcement.

### Historical verification applicability
- `history-replay.mjs` now maps historical verification/evidence records into the same subject shape and reduces them through **canonical production `summarizeObservedPackages`**, removing the separate simplified scope interpretation engine. Production reducer now also exports `verificationScopeDetails` with scope labels for downstream/history parity.
- Historical reconstruction preserves platform, hardware/backend, execution scope/host, build profile, product and verifier capability (including raw-CD/container/scope-complete and explicit capability lists) exactly as production applicability defines them. Historical package blockers and verification scopes are derived from canonical packages; failed/passed scopes retain distinct applicability signatures and remaining active failures. Deleted/superseded/corrected records are kept as provenance-only after lifecycle cutoff and excluded from active state; missing scope metadata fails closed.
- Regression tests replay all earlier scope counterexamples historically: Windows→Linux, physical GPU→WARP, physical audio→null backend, commercial DAW→standalone harness, release→debug, product A→B, raw-CD→standard capability, missing metadata, reversed/duplicate ordering, same-scope legitimate clearing and generic platform-independent supersession; parity with production reducer fields is asserted.
- Disposable integration history compare verified Windows archive-integrity failure remains active after Linux pass, and preserves distinct failed/passed applicability dimension objects while `resolvedBlockers` stays 0 (apart from explicit deleted/corrected provenance transitions in separate lifecycle probe).

### Historical retrieval completeness/retention and deleted records
- `/operations/history/compare` now reads `ops_events` and `ops_records` with bounded **count + offset pagination** (ascending ordering, per-table limit default 2000/max 5000, `eventOffset`/`recordOffset`), retains soft-deleted rows (`deleted_at` selected), maps deleted/superseded/corrected lifecycle timestamps, and returns:
  - `completeness: {complete, truncated, reason, retrievalLimit, returnedEvidenceCount, returnedRecordCount, totalAvailable, omittedByRetrievalLimit, pagination, continuation, retention}`;
  - `pagination` per table with returned/total/offset/hasMore/nextOffset and deterministic continuation URL;
  - `retention` bounded-read/storage policy (no new unbounded history store; existing sync/database backup retention);
  - state `conclusionsStatus` (`complete_evidence` or `unresolved_incomplete_history`) and `conclusionsUnresolved`.
- `compareHistoricalStates` returns `reconstructionComplete`, `conclusionsStatus`, `unresolvedConclusions` and marks every transition `qualifiedByIncompleteEvidence:true` / `confidence:'unresolved_incomplete_history'` when truncated; Markdown leads with `INCOMPLETE HISTORY — CONCLUSIONS UNRESOLVED`. Absence of a transition cannot be read as complete history when limit exceeded or partial page offset is used.
- Tests cover configured retrieval limit smaller than history, earliest deterministic slice, continuation/retention indicators, comparison unresolved qualification, soft-deleted active-before/expired-after cutoff provenance, superseded/corrected provenance-only state. Disposable integration seeded 8 events + 4 records and limit=2 returns truncated true, continuation with next offsets, unresolved conclusions and provenance-only deleted/superseded/corrected count 3.

### Compact briefing size investigation and semantic preservation
- **Why synthetic compact briefing stayed exactly 3,414 bytes at 1x/5x/10x:** the original benchmark constructed a fixed 500-line synthetic `markdown` string independent of evidence scale, and `compactBriefing` preserved that constant markdown verbatim. It was a benchmark-fixture artifact, not a production trimming guarantee. Real `buildBriefing` applies a role/max token-char budget with explicit overflow metadata; compact briefing must not silently drop material obligations.
- `compactBriefing` now preserves the exact Markdown, Markdown byte length, budget/withinBudget/overBudget, **all criticalOmissions + criticalOmissionsTotal + criticalOmissionsComplete**, full explicit `overflow` structure/continuations, and cursor/resync changes, while dropping bulky optional sections. Benchmark generator now emits obligations/overflow proportional to scale; 1x/5x/10x Markdown+compact sizes now grow and saturate with explicit continuation (table in §4 above).
- Disposable integration compact/full equivalence: completeness 46,559 → 14,961 decoded bytes with identical overall/counts/criticalOmissions/sourceGaps; briefing 24,622 → 15,606 bytes with identical Markdown, criticalOmissions and overflow; investigation 32,780 → 11,288 bytes with identical status/targets/budgets. Unit coverage repeats semantic equivalence at 1x/5x/10x synthetic scale including >80 critical omission continuation.

### Complete disposable integration verification
- Isolated production image built from branch revision `ede9e0c31b8b335cafa53715773a0029e9cf8bd8`: `rizzforge:decision-inspection-v25-dev`, image ID `sha256:dfb695b5a175a7b810f9be1149c6786c932dad5c984d8748d3c7d1973dd5f583` (label revision `ede9e0c...`). A separate temporary container with fresh embedded PostgreSQL and anonymous `/data` volume was started on a loopback ephemeral port; frozen v2.4 container, image, volumes, credentials and baselines were never touched. Container/data removed after run.
- Harness: `test/operations/v25-disposable-integration/{run.mjs,seed.mjs}`. Seed runs **production `extractModel` + `persistModel`** on a synthetic sanitized relay-mesh corpus then persists normalized entities/events/records/change log using production `saveProjectConfig`. Setup uses production owner authentication, device enrollment, owner role-binding API and agent credential; RLS is active throughout (`rf.workspace`, `rf.project`).
- Result: **31/31 checks pass**, secretsLeaked=false, screenshot from actual API explanation rendered by production `renderIntelligenceTab` (0 page errors, 5 answers, title/SHA/why-open agree) at `/home/mojo/rizz-operations/v2.5-integration-screenshot.png` and repository copy `docs/screenshots/v2.5-decision-inspector-integration.png` (492,611 bytes).
- Checks include: owner access; unbound agent 403 role_binding_required; bound coordinator access; bound coordinator requesting another role 403 role_forbidden; owner/agent cross-project path 404 (no leak); get-only explain 405; missing/unknown/ambiguous targets; history invalid cutoff 422; occurrence/observation/future leakage counts (`futureOccurrence=1, futureObservation=1, wrongSourceRevision=1`); deleted/superseded/corrected provenance; limit=2 truncation/continuation/unresolved; compact/full equivalence; CLI explain JSON/Markdown, complete Markdown and history-compare agree with API using private 0600 token file; actual renderer/API dashboard agreement. Output evidence: `/home/mojo/rizz-operations/v2.5-disposable-integration.json`.
- Remaining integration limits: second-project isolation is verified by cross-project path denial and RLS-scoped seed for one project, not by seeding two distinct workspaces in one container; no live deployment or evaluation-instance mutation was performed. CI for final branch head is tracked separately on PR #24.

## 7. Tests, evidence and limitations

- `npm run check` on this branch after corrective commits: **309 pass / 1 skip / 0 fail** (310 tests; includes expanded v25 tests + existing suites; v2.4 frozen baseline untouched).
- UI screenshots captured from real `renderIntelligenceTab` renderer: isolated synthetic preview `docs/screenshots/v2.5-decision-inspector.png`; disposable-integration actual API data `docs/screenshots/v2.5-decision-inspector-integration.png` (page errors 0, explanation panel 1, answer rows 5).
- No live deployment/build over the evaluated instance; no changes to `/home/mojo/rizz-operations/evaluation-baseline-v2.*`, credentials, fixtures, reconciliation worker or managed state. Linux coordinator resource usage was not competed with beyond unit/browser fixture work.
- Limitations: history API reconstructs from bounded existing event/record tables with simplified non-verification state derivation (verification/scope reduction reuses production reducer; arbitrary raw comment re-extraction is not performed); historical pagination returns explicit incomplete pages rather than client-side page stitching; explain matching is deterministic exact/candidate matching (partial/substring searches require disambiguation; no fuzzy natural-language Q&A); compact projections vary by caller and require `--json` for deep section drill-down; no independent v2.4 results were accessed and no ranking changes were made speculatively.
