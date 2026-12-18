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


## 8. Post-publication factual correctness corrections (v2.1, 2026-12-18 — historical revision; final live reconciliation in §9)

This section records the v2.1 corrections and preserves the v2.1 coordination sample. Two further independent findings required the final v2.2 correction in §9; where v2.1 live counts differ from §9 (notably §8.4), §9 is authoritative. The v2.1 image remains available for comparison, while the original v2 baseline remains immutable.

An independent review of the published v2 coordination sample identified four semantic defects. The original v2 outputs and image metadata were frozen before any correction in `/home/mojo/rizz-operations/evaluation-baseline-v2/` (README + SHA256SUMS: original runtime commit `bf1da0de2d4f9fe4ead3d0a40252516ad0aa0fb7`, image `rizzforge:operations-intelligence-v2` / `sha256:f8db25d3b252c5a40bd8591569535453899b02e17af608ce86daafc5c184c7e9`). They are the evaluation baseline and are not overwritten.

Corrected runtime commit: `a9c27c18f377cbb1cf2ad82fcdd2f9ce80c67a82`; image `rizzforge:operations-intelligence-v2.1`, ID `sha256:7a248cdfe3879851568228a0113f4d301a7e75c61bf0a7846f5372f20b144936`, label `org.opencontainers.image.revision=a9c27c18f377cbb1cf2ad82fcdd2f9ce80c67a82`. Documentation/measurement update is a separate docs-only commit.

### 8.1 `usability-r2-reported-zip` transfer confirmed exact

- **Raw evidence:** PR #2 comment `7827917043` states post-transfer ZIP re-hash `9a4b79…` is an **exact byte-for-byte match** for `rizzdaw-0.9.1-eval-usability-r2.zip`.
- **Root cause:** exact-agreement regex recognized "exact match" but not "exact byte-for-byte match"; request/assembly comments could also bleed compliance/scope facts into packages they did not verify.
- **Correction:** generic exact-transfer agreement patterns (byte-for-byte / re-hash / hash agreement / 0 mismatches); request/assembly facts no longer overwrite direct package verification facts; transfer states are `exact_match`, `mismatch`, or `not_confirmed` (no longer conflating unconfirmed with mismatch).
- **Corrected live output:** `rizzdaw-0.9.1-eval-usability-r2.zip`: `transfer=exact_match`, `execution=passed` (`9p/0f/2s; 189p/0f/2s; 172p/0f/4s`), `compliance=passed`, `non-final=true`; source revision `2b926ee5…`. No-repeat/closed scope is separately tracked from acceptance; the later QA assessment says no additional QA execution on that pin is useful without accepting it as RC4 input.

### 8.2 RC3 compliance corrected from passed to failed/blocker

- **Raw evidence:** PR #2 comments `7826331272` and `7826387504`: RC3 `rune-notices` was `3/25 passed, 22/25 failed` with a confirmed packaging-compliance blocker. Comment `7826673737` is a later respin request/source packaging-gate report (`25/25` for the new source build), not a verification of the RC3 package.
- **Root cause:** table-form failure wording was missed, and compliance from the later request/assembly comment was applied to the same source artifact hash.
- **Correction:** expanded generic compliance failure detection incl. `rune-notices | FAILED | 3/25 passed, 22/25 failed`; direct artifact verification facts limited to artifact-transfer/verification-assessment subjects; request/assembly declarations cannot override package compliance.
- **Corrected live output:** RC3 `rizzdaw-0.9.1-rc3-windows-x64.zip`: `transfer=exact_match`, `execution=failed_or_partial` (`7p/3f/1s`), **`compliance=failed_or_blocker`**, `non-final=false`, closed for further exact-scope execution after QA assessment. `rizzdaw-0.9.1-eval-usability.zip` also `compliance=failed_or_blocker`; `rizzdaw-0.9.1-rc2-windows-x64.zip` remains `transfer=not_confirmed`/unknown compliance (no evidence of verification).

### 8.3 Handoffs distinguish published dispatch, receipt and completed work

- **Raw evidence:** PR #7 comment `7816351101` publishes role/ownership boundaries and says transfer is pending each receiving agent’s acknowledgement. Receiving acknowledgements/claims exist (e.g., `7816380626`, `7816369447`, `7816605072`). The raw extractor nevertheless marked all five ownership handoffs `completed` because a later unrelated verification by the target role occurred.
- **Correction:** `classifyHandoff` now records `dispatchKind` (`published_ownership_boundary_dispatch` vs `task_handoff`), publication, receiving acknowledgement/claim with recipient-role matching, explicit handoff-scoped closure, and a rejected completion-inference object for later unrelated verification/activity. Generic acknowledgement comments with only referenced IDs are no longer treated as completed closures; only explicit closed scope/assessment acknowledgements are handoff closures.
- **Corrected live output:** all **5** ownership boundary dispatches are published dispatches with receipt (`published_role_boundary_dispatch_acknowledged`, `completed=false`, `workCompletionEstablished=false`, `completionInferenceRejected=true`); completed explicit handoff closure count is **1** (the QA artifact assessment closeout), not 36/41. Coordinate reports `acknowledged published dispatches not completed=5`.

### 8.4 Accepted ledger entries (58) versus reported 59/64 NL1 (v2.1 status-only view; corrected in §9.2)

- **Raw source revision:** `docs/next-level/ledger.md` synchronized from `preview/next-level-nl1` at `405340f3e6e8101263a3b70c8591ad6bb5bd4bd8` (observed 2026-12-17T20:14Z) enumerates **58 accepted / 64 NL1** rows (and 58/98 campaign). Synchronized Linux status comments (e.g., `7793563576`, `7790052164`, `7758547168`, `7754887926`) state **58/64 NL1**; historically Linux distinguishes locally accepted from published ledger counts (e.g., comment `7743407594` says 56 locally accepted, published contains 55; `7718118248` says published ledger 29 with five further local acceptances).
- **v2.1 limitation:** v2.1 only saw configured/PR documents and status comments, so it could not see the published engineering handoff `docs/handoff/091-next-wave.md` at `95619a8d...` reporting **59/64 NL1** (and 59/98 campaign) from working ledger `4c33a2df...`. See §9.1–§9.2 for the retrieval/interpretation root cause and final reconciliation: published ledger remains **58/64 @405340f3e6**, latest reported is **59/64 @95619a8d87** (additional Q2/T-211 acceptance after the older RC3 ledger), and working ledger `4c33a2df...` is unavailable for independent verification.
- **Additional root cause found and fixed in v2.1:** status-report parsing could select unrelated ratios (`43/43 stages`, `42/42`, `167/167`, `1/600`, `24/24`) as accepted counts due broad context windows and regex milestone patterns matching substrings such as `d2` inside SHA hex.
- **Correction carried into v2.2:** status-report parser requires accepted/campaign/explicit milestone token boundaries near the ratio, rejects stage/performance-only counts, and preserves `acceptedAlternates`; `workCountReconciliation` exposes documented ledger counts + source path/ref/URL/timestamp, latest reported status or handoff document claim + source revision, agreement and explicit differences without overwriting either side. The v2.1 live snapshot showed 58/64 agreeing because the handoff document had not been discovered; v2.2 supersedes that live result with the documented discrepancy.
- **Source revision differences:** synchronized ledger ref `405340f3`; earlier local acceptance comments refer to revisions `a505d58a`, `7607e14c`, `5cb2f0dc`, `405340f3` etc.; ledger rows preserve acceptance notes at the synchronized ref. Current live snapshot has 64 NL1 cards and 58 accepted, 3 active, 3 review; 98 total campaign cards. The newer handoff reports 85 rows in the working ledger (59 accepted, 16 review, 5 active, 4 deferred, 1 blocked) and a 98-card dispatch; it is preserved as a reported claim, not substituted for the published ledger enumeration.

### 8.5 Regression and factual-correctness validation

- Generic regression coverage added in `test/operations/intelligence-hardening.test.mjs` (now **16 tests**) using synthetic alternative identities/names/hashes/report orderings:
  - exact byte-for-byte transfer agreement recognized; request/assembly comments do not override package compliance; distinct hashes remain isolated; reversed report order yields identical canonical package state;
  - published role-boundary dispatch + acknowledgement + later unrelated verification is **not** completed work; task handoff with explicit closure is completed; generic acknowledgement without closeout scope does not become completed closure;
  - status parser rejects stage/performance ratios and handles NL1 vs campaign counts; synthetic 59/64 report flags discrepancy against 58/64 ledger without overwriting.
- Independent factual-correctness verifier added: `test/operations/verify-factual-correctness.mjs` + `test/fixtures/operations-intelligence/live-factual-expectations-v2.json`, with expectations transcribed from raw source comments/ledger rather than normalized surface output. `test/operations/verify-live-acceptance.sh` runs **both** cross-surface consistency and factual correctness, so all surfaces agreeing on an incorrect state cannot pass live acceptance.
- Final v2.1 live results:
  - `npm run check`: **277 passed / 1 skipped / 0 failed** (278 tests; includes 16 hardening tests).
  - Live cross-surface consistency: **65/65 checks passed** (`/home/mojo/rizz-operations/state-consistency-v2.1.json`).
  - Live independent factual correctness: **189/189 checks passed** (`/home/mojo/rizz-operations/factual-correctness-v2.1.json`).
  - Disposable acceptance on final image: **API 51/51, browser 30/30** passed (`/home/mojo/rizz-operations/hydration-acceptance-results-v2.1.json`).
  - Historical v2.1 coordination sample: `docs/operations-linux-coordination-sample-v2.1.md`; measurement: `/home/mojo/rizz-operations/investigation-measurement-v2.1.json` (`coordinate`: 8,720 stdout bytes / 2,923 gzip bytes; 1 local request, 0 GitHub calls; all four new commands 20,308 bytes/4 requests). These are v2.1 historical numbers; final v2.2 results are in §9.5.
- Updated recommended independent evaluation revision/image: see `docs/operations-linux-evaluation-prompt-v2.md` (runtime commit `a9c27c18…`, image `rizzforge:operations-intelligence-v2.1`, ID `sha256:7a248cdf…`); prior v2 baseline remains preserved for before/after comparison. Independent evaluation success is not yet claimed.


## 9. Final post-publication corrections (v2.2, 2026-12-18)

**Recommended independent evaluation revision:** runtime commit `d22bb872cf4a90f7c731cf3b19e0fd6be20f318c`; image `rizzforge:operations-intelligence-v2.2`, image ID `sha256:ef28c758fbdc371db2f4b4ad0033ab5cd0c0a821f621d217bd382e6188b303de`, label `org.opencontainers.image.revision=d22bb872cf4a90f7c731cf3b19e0fd6be20f318c`. Documentation and measurement updates are a separate docs-only commit on branch `feat/operations-intelligence-hardening` (PR #21); the PR is not merged. Runtime commit `a9c27c18...` / image `rizzforge:operations-intelligence-v2.1` and the original v2 baseline (`bf1da0de...` / `rizzforge:operations-intelligence-v2` / `sha256:f8db25d3...`) remain available for comparison, and `/home/mojo/rizz-operations/evaluation-baseline-v2/` is unchanged.

### 9.1 Why the published handoff was missed and how discovery was generalized

- **Missing evidence:** `docs/handoff/091-next-wave.md` at commit `95619a8d87b84130d32e77df235e4683fb153942` contains Section 1, “Close delivered work before expanding scope,” explicitly citing working ledger `4c33a2dfb49906b0ed598b86e381301401dc9545`, tree `189ac233367b75f0d4cacff92b73e5f1c3a4c92d`, **59 accepted / 16 review / 5 active / 4 deferred / 1 blocked among 85 rows**, a 98-card dispatch, the statement that the RC3 ledger predates Q2 acceptance, and **formal totals 59/64 NL1, 59/98 campaign**.
- **Why it was not retrieved/interpreted in v2/v2.1:** configured document targets covered only specific paths/refs; PR document discovery only inspected files changed by open PRs; the coordination comment that once linked the handoff was edited upstream to remove that link; and the commit-detail completeness check compared the number of changed files against GitHub `stats.total` (total changed lines), so commit file metadata was never marked complete and sibling documents from a referenced commit were skipped. In addition, document extraction only interpreted configured ledger/readiness/ownership/dispatch/consumer-gate kinds, not generic cross-document acceptance claims in handoff documents.
- **Generic correction:** document discovery now (a) extracts pinned GitHub blob document links from comments/PRs, (b) resolves short commit references to immutable full SHAs, (c) retrieves bounded commit metadata for referenced commits and enumerates sibling documentation changed in those commits (plus recently synced complete commits), with per-commit/total caps, and (d) fixes commit file-list completeness using line-count agreement with stats rather than confusing `stats.total` with file count. No repository-specific paths, card IDs, counts or hashes are hardcoded in generic reconciliation logic.
- **Cross-document interpretation:** generic `document-discovery.mjs` parses acceptance/ledger claims from documents (published/working ledger qualifiers, revisions, trees, row counts, state breakdown, formal totals, predating-acceptance identifiers), persists `document_acceptance_claim` evidence, exposes it through `reconcileWorkCounts`, coordination/briefing Markdown, canonical operational state, completeness/factual checks, and bounded investigation search. The retrieved handoff is preserved at both `95619a8d...` and the prior `3fa61c0f...` revision; `95619a8d` is selected as the latest reported source.

### 9.2 Reconciled 58 versus 59/64 NL1 acceptance

- **Published ledger (documented state):** `docs/next-level/ledger.md` at `405340f3e6e8101263a3b70c8591ad6bb5bd4bd8` enumerates **58/64 accepted** NL1 rows (58/98 campaign); Q2/T-211 remains `review` in that ledger.
- **Latest reported (handoff document claim):** `docs/handoff/091-next-wave.md` at `95619a8d87b84130d32e77df235e4683fb153942` reports **59/64 NL1** and **59/98 campaign**, working ledger revision `4c33a2dfb49906b0ed598b86e381301401dc9545`, tree `189ac233367b75f0d4cacff92b73e5f1c3a4c92d`, 85 rows (59 accepted, 16 review, 5 active, 4 deferred, 1 blocked).
- **Reported additional acceptance:** the delta is **1**; the published-ledger work item identified by the handoff’s predating-acceptance mention is **Q2/T-211**, still `review` at `405340f3...`. It is surfaced as a reported candidate, not silently marked accepted.
- **Underlying working revision:** `4c33a2df...` is **unavailable for independent verification**. It is not present in synchronized read-only evidence, and read-only GitHub checks returned HTTP 422 for the commit and HTTP 404 for `docs/next-level/ledger.md` at that ref. Both source revisions and their authority/scope are preserved: published ledger rows are documented state; the handoff claim is reported state; the working revision is unresolved.
- **Canonical live result:** `status=documented_reported_discrepancy_working_revision_unavailable`, `agreement=false`, differences `accepted_count_mismatch` (58 vs 59) and `reported_additional_acceptance` (Q2/T-211 review), `reportedAdditionalAcceptance=1`, `reportedCampaignTotals` 59/98, `latestReported.kind=document_acceptance_claim`. Neither side overwrites the other. A synthetic regression case also covers availability becoming true if a referenced ledger revision document is later synchronized.
- **Investigation:** querying `investigate` for `59/64` or the ledger revision returns the `document_acceptance_claim` with source path/revision and referenced working ledger.

### 9.3 Superseding RC4 verification evidence

- **Raw evidence:** PR #2 comment `7828593357` records verifier `fa17d1eb...` with **14 passed / 0 failed** (including an archive check that missed raw central-directory backslashes); `7828649736` records verifier `a15756f6` with **14 passed / 0 failed** while identifying the verifier blind spot and raw **510/519** entries using `0x5C` backslashes; `7828710993` records verifier `1cad54cb...` with **13 passed / 1 failed**, `archive-integrity` / `portable-safe-entry-paths` failing on raw backslash separators, prior `14/14` runs superseded, and unaffected scoped checks remaining valid supporting evidence. The exact artifact is `rizzdaw-0.9.1-rc4-candidate.zip`, SHA-256 `d3cbae9a7d0d9a3ccd8a201d7f95958d068f05f2937c3e3fd75d5a0394e94524`, source revision `5d9d135c8208e25f34d82620c402f4c2a929adff` (non-final notices candidate; not final combined RC4). A subsequent replacement POSIX archive `b958c2c7...` published at `7829018477` is reconciled separately (below) and does not erase the original artifact’s failure.
- **Root causes:** verification-addenda comments without a `.zip` filename or carrying a tree/verifier target revision were not associated with the artifact package; package `sourceRevision` could be overwritten by a later target/tree revision; a “0 missing” phrase near “notice” triggered a compliance false positive; and there was no generic notion of multiple verifier runs/capabilities superseding an earlier overall pass while preserving scoped evidence.
- **Generic correction:** extract explicit artifact/payload-pin revisions separately from `targetRevision`; prefer the full artifact revision over target/tree metadata; associate verification runs by exact artifact SHA/name or artifact revision; extract verifier pin, passed/failed scopes, container defect evidence, blind-spot/boundary limitations and supersession wording; reconcile runs per exact artifact with the newest run as current, earlier overall passes retained as `historicalVerificationRuns` with `superseded=true`, failed scopes removed from succeeded scopes, and unaffected scoped checks preserved. Package summaries/completeness/coordination expose `verifierRevision`, `currentVerificationRun`, `historicalVerificationRuns`, `failedScopes`, `unaffectedScopedChecks`, `packageFullyCompliant` and `supersededOverallPass`; conflicting `verification_execution_result`, `compliance_notices` and `package_full_compliance` facts are surfaced without discarding scoped passes. Zero-count phrases such as “0 missing” are treated as passing evidence.
- **Corrected live state for original RC4 candidate:** `transfer=exact_match`; `sourceRevision=5d9d135c...`; `nonFinal=true`; `executionResult=failed_or_partial` (13p/1f/0s); `complianceOutcome=failed_or_blocker` with `scopedComplianceOutcome=passed` (notices/content checks remain valid); `packageFullyCompliant=false`; `verifierRevision=1cad54cb0d4cdea473091be708fca1b3a86fcbc2`; failed scopes `archive-integrity`, `portable-safe-entry-paths`; 13 unaffected scoped checks preserved (`assets`, `audit-archive`, `audit-tree`, `compat`, `inventories`, `manifest-archive`, `manifest-compare`, `manifest-tree`, `package-readme`, `rune-notices`, `smoke-cli`, `upgrade-rollback`, `version`); historical runs `fa17d1eb...` (14/14 passed) and `a15756f6` (14/14 passed, blind spot recorded) marked superseded; `supersededOverallPass=true`; `closedForFurtherExecution=false`. No unrelated passing check is invalidated and the package is not reported fully compliant.
- **Subsequent live replacement observed upstream (not part of the original finding):** `rizzdaw-0.9.1-rc4-candidate-posix.zip` SHA-256 `b958c2c7e125d96326f258a568d27aea2aa480d8d8a4f2afe63dab83642a3aa2`, source payload `5d9d135c...`, verifier `e71eb051...` **14/14 passed** with raw direct inspection (`0` backslashes), reconciled separately as `nonFinal=true` and still not final combined RC4. The original `d3cb...` package remains failed/not fully compliant; upstream live evidence can continue to evolve and the evaluator should record the exact observation time.

### 9.4 Development regression cases (explicitly disclosed)

The following are **synthetic development cases** in `test/operations/intelligence-hardening.test.mjs`, using alternative repositories/identities/names/hashes/timestamps/ordering. They are disclosed as development coverage, not hidden holdout tests and not claims of independent validation:

1. `referenced handoff documents are discovered and reconcile a newer reported ledger without overwriting published counts` — covers **published ledgers behind newer documented working revisions**, **referenced commits unavailable from remote evidence**, **cross-document acceptance claims**, sibling commit-document discovery, local investigation retrieval, and the conditional availability transition. It uses synthetic repo/path/commit/card IDs (`C7`/`T-907`), not RizzDAW answers.
2. `multiple verifier capabilities reconcile the latest archive-integrity failure while preserving superseded passes and unaffected checks` — covers **multiple verifier revisions assessing identical artifacts** and **new verifier capabilities invalidating an earlier overall pass while preserving unaffected scoped evidence**, with synthetic verifier pins, artifact `widget-7.zip`, 510/519 container defect, and passed/failed scope lists.
3. Existing generic development cases also cover exact transfer recognition, package isolation/order independence, published dispatch vs acknowledgement vs completed handoff, status parser ratios, and commit file-completeness normalization against GitHub aggregate stats (including the fixed `stats.total` line-count vs file-count confusion).

### 9.5 Final v2.2 verification and measurements

- `npm run check`: **279 passed / 1 skipped / 0 failed** (280 tests; 18 hardening tests).
- `node test/docs.mjs`: **105 references resolve** after this docs update.
- Live cross-surface consistency: **65/65 passed** (`/home/mojo/rizz-operations/state-consistency-v2.2.json`).
- Independent live factual correctness: **339/339 passed** (`/home/mojo/rizz-operations/factual-correctness-v2.2.json`), covering all prior corrected facts plus the handoff/working-ledger discrepancy and superseding RC4 verifier state across coordinate, completeness, investigation, board, release-readiness, and releases surfaces.
- Disposable acceptance on final v2.2 image: **API 51/51, browser 30/30** passed (`/home/mojo/rizz-operations/hydration-acceptance-results-v2.2.json`).
- Final coordination sample: `docs/operations-linux-coordination-sample-v2.2.md` (9,752 stdout bytes; gzip 3,294 bytes; 1 local request, 0 GitHub calls; within role budget 2,418 estimated tokens / 9,671 chars). All four new commands: **24,648 stdout bytes / 4 local requests / 0 GitHub calls** (`/home/mojo/rizz-operations/investigation-measurement-v2.2.json`). The v2.1 sample is retained at `docs/operations-linux-coordination-sample-v2.1.md` for before/after comparison.
- Deployment evidence: `rizzforge:operations-intelligence-v2.2` / `sha256:ef28c758...` running on private origin `http://127.0.0.1:18080`; pre-correction v2.1 container retained stopped as `rizzforge-ops-rizzdaw-v2.1-rollback`; stopped pre-intelligence and pre-hydration rollback containers retained; pre-v2.2 data-volume backup `/home/mojo/rizz-operations/backups/pre-v2.2-data-20261218T031847Z.tar`; live managed state/adoptions/snapshots were not modified; owner/coordinator identities and role binding preserved.
- CI/PR state: branch commits `a9c27c18...` (v2.1 corrections) and `d22bb872...` (v2.2 code/tests) plus the docs-only commit are pushed to PR #21 for CI; the PR remains unmerged. See final PR/CI report for exact run results.

### 9.6 Limitations and boundaries

- The working ledger revision `4c33a2df...` is unavailable from the remote (read-only 422/404); 59/64 remains a documented handoff claim and is never substituted for the enumerable published ledger state.
- Unaffected verifier checks are preserved as scoped evidence, not as proof the archive container was valid; the failing artifact remains non-final and not fully compliant.
- Independent Linux coordinator re-evaluation has **not** been performed by engineering; no success is claimed. Development synthetic cases are disclosed above; evaluator should run its own holdout/live scenarios.
- Live upstream evidence is mutable (for example, the newer replacement POSIX RC4 archive appeared during this work); the evaluator should record exact observation timestamps and revisions.
- No PR merged, no RizzDAW writes, no public exposure, no added agents, no autonomous dispatch, no live adoption/promotion, and no managed-state/credential/cursor reset.
