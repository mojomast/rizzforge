# Operations intelligence hardening — implementation, reconciliation and verification

Follow-up branch: `feat/operations-intelligence-hardening` (stacked on `feat/project-hydration`, PR #20; kept independently reviewable and **not merged**).

## 1. Scope and boundary

This work corrects the operational intelligence weaknesses found by the independent Linux coordinator while preserving:

- the read-only GitHub observation boundary (GET-only worker client; no GitHub writes);
- no autonomous dispatch, assignment, card release, execution authorization, approval or merge;
- existing managed project state, credentials, devices, role bindings and cursors;
- the private deployment on `127.0.0.1:18080` (tailnet proxy unchanged);
- no public exposure and no RizzDAW repository modifications.

It does not create a second GitHub sync pipeline. Hydration remains a deterministic projection of reconciled Operations evidence; operational intelligence uses the same materialized evidence plus additive, read-only freshness/completeness/event metadata.

## 2. Immutable original pilot baseline

The Linux coordinator's original results are preserved byte-for-byte in `test/fixtures/operations-intelligence/linux-pilot-baseline-v1/` with `manifest.json` SHA-256/size records and `pilot-12.zip` digest `440c8ad716586ecc7cafd7eef03df34d416d2d1696d1d350d2eeec2c62af7488`. `test/operations/linux-pilot-baseline.test.mjs` asserts every hash and key baseline score. Engineering measurements are recorded separately and never overwrite the baseline; only the Linux coordinator performs the next independent evaluation.

Baseline summary (see original `REPORT.md`/`scorecard.json` in the fixture):

| Metric | GitHub A | RizzForge B | Hybrid C |
| --- | ---: | ---: | ---: |
| Median retrieval | 3.57 s | 0.98 s | 2.39 s |
| P90 retrieval | 4.03 s | 1.65 s | 2.65 s |
| Direct GitHub calls (total) | 80 | 0 | 23 |
| Foreground requests (total) | 80 | 90 | 77 |
| Output bytes median | 11,787 | 305,885 | 105,930 |
| Output bytes total | 882,132 | 3,203,869 | 1,372,091 |
| Recovery recall | 85.7% | 39.3% | 92.9% |
| Recovery precision | 96.0% | 100% | 100% |
| Recovery F1 | 90.6% | 56.4% | 96.3% |
| Critical recall | 86.7% | 53.3% | 100% |

Actual inference token and monetary accounting was unavailable in the baseline and remains unavailable here; byte/4 token figures are labelled proxies only.

## 3. Root-cause analysis of pilot discrepancies and corrections

### 3.1 Low briefing recall (11/28) and omitted operational facts

**Root causes found:** narrow role/category relevance gating dropped coordinator facts; most pilot facts existed only as narrative comments or artifact transfer tables and were never modeled as findings/entities; comment verification detection required narrow report headers, split numbered reports into context-damaged chunks, and conflated execution/result/compliance; artifact gates required a single strict `SHA-256:` + `source pin:` format and discarded multiple artifacts per comment; handoff detection was ownership-table-only; completion of a handoff could be triggered by an unrelated or failed verification; recorded owner approval matching took the newest incidental mention and therefore selected the verification report instead of the owner decision; accepted work packages became “Completed” without carrying ledger review/evidence links or verification applicability.

**Generic corrections:**
- Added `actionable-subjects.mjs` to extract structured, source-anchored operational subjects generically from observed comments: transfer/re-hash receipts, execution vs result vs compliance vs non-final/evaluation-package boundaries, pin amendments and supersession, verification requests/re-runs, QA closeout/no-repeat scopes, handoff acknowledgements, and owner decisions. Historical IDs/hashes/names are confined to tests/fixtures; production logic uses generic patterns and config roles.
- Added `operational-entities.mjs` shared classifiers for work/assignment/release-blocker/verification/request/handoff/artifact/decision state and evidence dimensions.
- Added completeness-driven critical omissions and completed-evidence highlights to briefings, and a new compact coordination response whose first screen orders: baseline candidate verdict → next pin → package/receipt → remaining proof → who owes what, then changes, completed handoffs/evidence, verification obligations, conflicts and explicit overflow continuations.
- Fixed `classifyWorkItem` verification precedence (historical/inapplicable outcomes no longer count as passed); added `applicableVerificationPass` gating for ready-for-integration/completed verification claims.
- Updated verification extraction/result handling so execution completion and test/compliance failure can coexist, and package identity includes SHA-256/transfer/compliance/result/non-final/closeout fields independent of source revision.
- Fixed owner-decision provenance: direct vs relayed vs recognition vs recommendation vs verification/report are separated; primary recorded approval now binds to originating decision comment evidence, never an unrelated verification report. Live primary citation is comment `7824258441` (direct recorded owner decision); relayed `7822021886` and recognition `7822078573` remain separate; independently authenticated owner authorization remains false.

### 3.2 Missing/delayed operational events

**Root causes:** comment events used first Markdown heading as title (generic headings buried instructions); requests/handoffs/decisions outside narrow detectors produced only generic comment rows; pull metadata updates duplicated comments; timeline change-log audience used author role only while unattributed commits/docs broadcast globally; changes were dropped when a budget-trimmed changes array advanced the cursor past omitted entries; role-filtered empty reads did not advance over scanned non-matching entries.

**Generic corrections:**
- Comment events now carry structured actionable subject fields (what changed, product, responsible/affected roles, requested action, previous/current revision, superseded evidence, verification requirements, source evidence, confidence, urgency, dedupe key); generic PR metadata updates are collapsed when a specific event describes the same PR in the same observation window.
- Commit/doc events derive role audience from configured ownership/component/product paths.
- Change log tracks verification, verification-request, handoff, decision, work-item, release-blocker and product changes with field diffs and compact actionable summaries; no full payload bloat.
- Cursor advancement never skips unreturned entries: `setChangesKept` is a no-op, structured changes remain emitted, and page overflow returns `hasMore`/continuation cursor. Role-filtered reads advance over scanned non-matching entries to the log head and report `hasMore` accurately.
- `projectChangeEntry` retains action/target/revisions/artifact/result/compliance/source fields instead of reducing entries to generic entity metadata.

### 3.3 Globally healthy synchronization hid per-source staleness

**Root causes:** a single global freshness check hid per-source lag; last-success timestamps were overwritten on 304/partial responses; conditional requests were only used for non-final cached pages; per-document unchanged skips let source rows age; referenced-commit coverage/pending counts were not exposed; targeted sync requests ignored source/budget; a local 304/empty delta could be mistaken for upstream quietness.

**Corrections:**
- Added `last_conditional_at` and `last_changed_at` sync-state columns; conditional validation and changed retrieval are now separate. `getCollection` uses validators for single/last-page caches too. `evaluateSources` checks recent validation/attempt rather than only last successful content retrieval.
- New `source-freshness.mjs` and `GET /operations/source-freshness` (CLI `sources`) expose per-source last successful retrieval, last conditional validation, last changed/observed revision metadata, last reconciled revision, role-feed projection info, unprocessed evidence (required vs optional split), pending sync requests, known lag, missing/inaccessible sources, local snapshot revision and explicit distinctions: local snapshot unchanged ≠ upstream checked ≠ upstream unchanged; a 304 only means validators matched at that check.
- Targeted refresh queue fields (`source_keys`, `targets`, `reason`, `budget`, `mode`) and worker bounded GitHub client (`maxRequests`, `maxSeconds`) enforce strict targeted request/time budgets; targeted mode skips non-targeted sources and runs local reconcile even when no HTTP content changed.

### 3.4 No deterministic completeness engine

Added `completeness.mjs` and `GET /operations/completeness` (CLI `complete`) with deterministic categorical assessments for candidates, packages, verification requests/claims, handoffs, decisions and work packages:

- required, observed, applicable, missing, conflicting, superseded evidence and unresolved dependencies;
- confidence/attribution basis (no arbitrary confidence percentages);
- safe-to-use conclusion and no false release-ready / no inferred owner authorization;
- duplicate verification request avoidance when exact artifact/scope was assessed and closed;
- handoff closeout preserves residual follow-up obligations;
- critical-omissions list with `subjectType/subjectId/code/whatMissing/why/sourceUrl/expandPath`;
- deterministic section pagination (`section`, `offset`, `limit`, `view=actionable`) for `criticalOmissions`, `verificationRequests`, `handoffs`, `packages`, `decisions`, `candidates`, `workPackages`, `completedEvidence`, `sourceGaps`.

### 3.5 Context size / total investigation payload

**Root causes:** briefings always included both Markdown and full structured JSON, `release-readiness` duplicated product maps and huge matrices, `ready-work` returned every historical item with repeated boilerplate, generic Markdown fell back to recursive object dumps, and CLI JSON outputs were multi-hundred-KB.

**Corrections and measured result:** the recommended decision path is the single compact `coordinate` command (ordered Markdown + structured JSON + explicit overflow continuations). Full evidence remains available through completeness sections, evidence lookup and investigation. Live measurement on the private instance is in `/home/mojo/rizz-operations/investigation-measurement.json` (see table below). Byte/4 token figures are proxies, not actual model tokens; gzip size is reported separately and not conflated with token savings.

| Command (default compact Markdown, `--role linux-coordinator`) | Status | Stdout bytes | Gzip bytes | Byte/4 token proxy | Local HTTP requests | Local HTTP response bytes | Duration |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `coordinate` (primary decision response) | 0 | 8,747 | 2,943 | 2,187 | 1 | 78,915 | 192 ms |
| `complete` | 0 | 4,654 | 1,289 | 1,164 | 1 | 795,440 | 209 ms |
| `sources` | 0 | 2,572 | 491 | 643 | 1 | 105,916 | 126 ms |
| `investigate` | 0 | 4,453 | 1,514 | 1,114 | 1 | 30,778 | 174 ms |
| All four new commands | 0 | 20,426 | 6,237 | 5,108 | 4 | 1,011,049 | 701 ms |
| Legacy `brief --no-cursor` (for comparison) | 0 | 16,024 | 4,696 | 4,006 | 1 | 68,507 | 186 ms |

- Primary `coordinate` response: **8,747 stdout bytes**, 1 local HTTP request, **0 direct GitHub calls** — below the direct-GitHub median collector output (11,787 bytes) and far below pilot B (305,885) and hybrid (105,930). Full four-command diagnostic expansion is 20,426 bytes/4 requests/0 GitHub calls and is intended only on demand; it is larger than the single direct-GitHub median but 15× smaller than pilot B and ~5× smaller than hybrid. Honest limitation: the full diagnostic suite does not beat the direct-GitHub median; the single-response decision path does.
- Structured full JSON remains larger (`coordinate` ~79 KB HTTP including structured fields; `complete` ~0.8–1 MB with all work-package assessments) and is available on demand; the compact Markdown path is the collector-facing payload. This is a known remaining limitation for large JSON consumers.
- Targeted-expansion synthetic scenario (stale required source + 5 gaps, budgets `maxTargets=2`, `maxRequests=4`, `maxSeconds=10`): plan JSON 3,449 bytes (~863 token proxy), 2 targets emitted, 4 omitted by budget with explicit overflow; queueing would consume 1 local POST + at most 4 bounded GitHub GETs. Live sources were `fresh_verified`, so no live remote targeted refresh was justified; planner and request-cap enforcement are covered by tests.

### 3.6 Decision provenance (licensing evidence attribution)

Live root cause: `extractLicensingApprovalProvenance` accepted any comment containing a license token plus approval wording and sorted newest-first, so a later QA/gate verification report became the primary recorded owner approval and contained non-license rule IDs (e.g., task/spec tokens).

Corrections:
- Decision-context parsing requires an owner-decision heading/direct decision statement or explicit relay; verification reports/recognition/recommendations are excluded from recorded approvals; section-level approval phrases and valid license token context are required.
- Output separates `recordedOwnerApproval`, `recordedApprovals`, `directlyRecordedOwnerDecisions`, `relayedOwnerDecisions`, `recognition`, `recommendations`, `decisionEvidenceSeparation`, and `authenticatedOwnerAuthorization` remains false.
- Live result: primary `7824258441` (`direct_owner_decision_record`); relayed `7822021886`; recognition `7822078573`; direct count 1, relayed count 1, recognition count 1; `authenticatedOwnerAuthorization:false`.
- Verification-target revision parsing/result handling now avoids treating first narrative SHA/helper/dependency revision or materialized verification docs as current-candidate proof; non-applicable evidence remains labelled historical/independent-product rather than current-candidate.

### 3.7 Hydration semantic accuracy and the 57-of-58 accepted-work finding

Final live RizzDAW reconciliation (observed read-only projection):

- Products **2**, components **20** (configured architecture + owned components; synthetic `Declared scope` ownership row no longer counted as a component), milestones **4**, roles **12**.
- Work packages **98**: unfinished **40**, in progress (recorded active) **5**, awaiting review **19**, awaiting verification **1**, blocked **10**, ready **5**, ready for integration **0**, integrated **0**, completed (ledger accepted) **58**. Board column distribution: backlog 0, ready 5, in progress 5, awaiting review 19, awaiting verification 1, blocked 10, ready for integration 0, integrated 0, completed 58. “40 active” in earlier copy meant **40 unfinished**, not 40 in progress.
- **57-of-58 accepted-work investigation (corrected):** At the initial semantic audit, 57 of 58 ledger-accepted cards were shown as reported-complete-only, with M2 apparently linked to one passed verification. Investigation found:
  1. The ledger rows for **all 58** accepted cards include review/evidence links and reported acceptance notes; **42/58** explicitly mention checks/tests/spans, and **6/58** carry explicit residual open checks (Q3 WASAPI priority, Q5 physical WASAPI gate, A7 activation-diagnostic bias, V8 unresolved external sources, W1 J8 native Windows, X0 catalog batch pending verification).
  2. Extraction previously kept only stripped scope summary text and discarded evidence link URLs/commit refs/reported checks/residual caveats. That was an **extraction/linking limitation**, not evidence that 57 packages lacked review/verification.
  3. Review documents are not ingested as verification entities, and verification outcomes are release/candidate-scoped rather than keyed to individual card IDs; work-item verification linking only checked request/outcome card/task matches. That is a **modeling/linking limitation**, not 57 independent missing verifications.
  4. The lone apparent non-reported-only link (M2) matched a Forge/independent-product verification outcome whose applicability is `independent_product_evidence`, not primary-product current/exact-scope verification. The classifier previously ignored applicability precedence; it now does not count that as independent verification of the primary card. Therefore the corrected reconciled count is **58 accepted, 58 reported-complete-only, 0 linked to an explicit primary-scope verification outcome, 0 without ledger acceptance evidence, 42 with reported check mentions, 6 with residual open checks**. Genuinely missing per-card independent verification is not claimed absent: the correct statement is that reported acceptance evidence exists for all 58, while independent per-card verification is not linked/established by the current extraction model.
- Ledger acceptance evidence is now preserved per work item (`acceptanceEvidence`: links with resolved repo paths/URLs, review paths, commit refs, reported checks, residual open checks); projected `completionEvidence` classifies each accepted card as explicit linked verification, ledger evidence not linked to verification entity, or no linked evidence. `complete` exposes `completionEvidenceReconciliation`; Board/Map/Sketch/Specification carry the same `entityState.completion` fields; the Map/Sketch/Board/Specification UI displays documented vs latest observed vs reconciled state and reported-complete warnings.
- Assignments: **6 current observed role associations** (branch/PR/comment/claim evidence), **0 explicit RizzForge assignments/leases**; historical age classification supported via `activeBranchHours`.
- Dependencies: **127** edges, all **configured prerequisites** from observed dispatch/ledger work metadata (not observed runtime dependencies); architecture edges count **72** separately; breakdown exposed in `dependencyBreakdown`.
- Release blockers: **26 records** = **5 primary open**, **10 independent-product records**, **11 resolved/passed**; 1 conflicting duplicate canonical group (`version-not-bumped`: failed defect record vs passed blocked/requirement record) preserved and flagged. Only primary open blockers feed primary release requirements.
- Verification records **65** = 38 requests + 27 outcomes; pending/unmatched requests and failed/partial/compliance outcomes are separated; closed-assessment duplicate requests are classified `satisfied_by_closed_assessment` rather than remaining pending.
- Proposed specification **127 items** (40 notes, 33 requirements, 8 documented acceptance criteria, 6 verification obligations, 40 work packages), all proposed/unapproved; 127 source-linked, 0 unsupported; pending claims/requests are no longer labelled acceptance criteria.
- Findings **56** (28 open), decisions **14** (1 open), map perspectives **5**, Sketch canvases **5**, unmapped/ambiguous **0**.
- `stateModel` and reconciliation report explicitly distinguish **documented**, **latest observed**, and **reconciled** state across projection, completeness, Map, Sketch, Observed Board, Specification and CLI/API.

## 4. Canonical cross-surface consistency

Shared module `apps/api/operations/operational-state.mjs` constructs a canonical operational-state snapshot (`activeCandidate`, `work`, `release`, `packages`, recorded owner approval, verification summary, completion-evidence reconciliation, source freshness). It is generated by the same deterministic helpers in coordinate, completeness, investigation, Observed Board, release readiness and Releases dashboard (and freshness subset in source-freshness).

Live verification: `test/operations/verify-state-consistency.mjs` invoked against the private instance produced `/home/mojo/rizz-operations/state-consistency.json`: **59/59 checks passed**, including all seven surfaces agreeing on revision, active candidate (revision/tree/branch/verification/publicReleaseReady false/packagedPrivately/blocked reason), work/release counts, package identities/transfer/compliance/result/closeout flags, recorded owner approval provenance, verification state and source freshness. Unit regression in `test/operations/intelligence-hardening.test.mjs` additionally asserts hydration-projection canonical state equals completeness snapshot and Board projection.

## 5. Verification and acceptance evidence

- `npm run check`: **273 passed / 1 skipped / 0 failed** (at current code; see final run in PR CI).
- `test/operations/hydration.test.mjs`: deterministic replay, synthetic project, empty/incomplete, removed/renamed entities, superseded candidates, preview/adoption/conflict tests, anti-overfitting.
- `test/operations/intelligence-hardening.test.mjs`: 12 tests covering shared classifiers, direct/relayed owner decision provenance, actionable subjects/transfer/closeout/amendments, completeness gaps/no false release-ready/duplicate request avoidance, bounded investigation, change projection, completion-evidence reconciliation, cross-surface canonical state, package hash grouping, targeted request-cap enforcement.
- `test/operations/linux-pilot-baseline.test.mjs`: immutable baseline hashes and scorecard integrity.
- Disposable acceptance suite preserved as repository executable tests: `test/operations/hydration-acceptance/{run.sh,run.mjs,seed.mjs,api.mjs,browser.mjs}`. Re-run on final branch image: **API 51/51 checks passed**, **browser 30/30 checks passed** (managed-state isolation, explicit adoption, lineage, zero cards/plans, stale/duplicate conflicts, managed/observed divergence, annotation/copy/freeze/reset persistence, Map drag persistence, Operations controls, zero page errors/failed requests). Results at `/home/mojo/rizz-operations/hydration-acceptance-results.json`.
- Exact runtime source/deployed revision at evaluation deployment: commit `bf1da0de2d4f9fe4ead3d0a40252516ad0aa0fb7` (branch `feat/operations-intelligence-hardening`; subsequent docs-only commits do not change runtime code). Private image `rizzforge:operations-intelligence-v2`, image ID `sha256:f8db25d3b252c5a40bd8591569535453899b02e17af608ce86daafc5c184c7e9`, label `org.opencontainers.image.revision=bf1da0de2d4f9fe4ead3d0a40252516ad0aa0fb7`, running on `http://127.0.0.1:18080`. Live consistency after deployment: **59/59** (`/home/mojo/rizz-operations/state-consistency.json`); payload/request measurement: `/home/mojo/rizz-operations/investigation-measurement.json`; acceptance: `/home/mojo/rizz-operations/hydration-acceptance-results.json` (51/51 API, 30/30 browser). Coordinator sample: `docs/operations-linux-coordination-sample.md`.
- Post-hardening backup: `/home/mojo/rizz-operations/backups/post-intelligence-hardening-20261218T024845Z.dump` (5,535,722 bytes, mode 0600).

## 6. Honest remaining limitations / unmet targets

- **Independent re-evaluation not yet performed.** This report does not claim independent evaluation success; the Linux coordinator must run the follow-up assessment. The original 28-fact historical recovery benchmark was not self-scored by engineering to avoid contaminating the independent baseline; its raw evidence is preserved immutably.
- **Per-card verification linking remains incomplete.** All 58 accepted cards have ledger acceptance evidence, but review documents are not parsed into verification entities and verification records are not keyed to work package cards. 42/58 mention checks and 6/58 record residual open checks; independent per-card verification remains unestablished/linking-limited rather than universally proven.
- **Targeted live remote expansion was not exercised** because source freshness was recently validated at measurement time; the planner, budget cap and bounded client are tested, and a synthetic stale scenario is measured, but the next live evaluation should exercise a real bounded targeted refresh.
- **Full structured JSON endpoints are large** (complete ~0.8–1 MB; board/readiness/releases ~0.35–0.7 MB) even though default CLI Markdown is compact; consumers should use compact commands/first screens and expand deterministic sections on demand. This is a known efficiency gap.
- **No LLM/token accounting.** Byte/4 values are proxies; actual inference tokens are unavailable. No inference is needed for deterministically unchanged state.
- **Historical decisions/actions are numerous.** There are 31 actionable verification/amendment observations (including historical comment instructions) and 41 completed handoff records; compact Markdown shows prioritized top entries with explicit overflow and deterministic continuation to structured sections rather than silently dropping them.
- **Source freshness optional document slices** can have optional unprocessed evidence (129 in the last sample) while required unprocessed is 0; required and optional are now split and exposed. Optional lag should not be read as required-source completeness.
- **Release dashboard UI** is still large and renders product/release detail; canonical consistency is exposed through `operationalState` and verified by the consistency script. The compact coordination response is the recommended decision surface.
- No live adoption, no managed-state promotion, no GitHub writes, no public exposure, no additional agent onboarding and no autonomous dispatch were performed.

## 7. Delivery and second evaluation

- Hydration PR: `feat/project-hydration` / PR #20 (CI green, not merged).
- Follow-up PR: `feat/operations-intelligence-hardening` stacked on `feat/project-hydration`; see PR for final commit/Ci state.
- Ready-to-use independent evaluation prompt: [`docs/operations-linux-evaluation-prompt-v2.md`](operations-linux-evaluation-prompt-v2.md).
- Rollback/backup: pre-hydration dump `/home/mojo/rizz-operations/backups/pre-hydration-20261218T011740Z.dump`; pre-intelligence-hardening dump `/home/mojo/rizz-operations/backups/pre-intelligence-hardening-20261218T020803Z.dump`; stopped previous containers retained (`rizzforge-ops-rizzdaw-prehydration-rollback`, `rizzforge-ops-rizzdaw-preintelligence-rollback`); existing live volumes/data preserved.
