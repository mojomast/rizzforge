# Operations intelligence hardening — progress report

Follow-up branch: `feat/operations-intelligence-hardening` (stacked on project hydration branch / PR #20; kept independently reviewable, not merged).

Started 2026-12-18 after the independent Linux coordinator pilot evaluation (`/home/mojo/rizzdaw-pilot/REPORT.md`). Full architecture, root-cause analysis, measurements and limitations: [`docs/operations-intelligence-hardening.md`](operations-intelligence-hardening.md).

| Phase | Objective | Status | Evidence |
| --- | --- | --- | --- |
| 0 | Complete/publish project hydration | Complete | PR #20 (`feat/project-hydration`, commit `08a8eb2`) opened; both CI runs passed; private deployment `rizzforge:project-hydration-final3`; 18 live screenshots; backups/performance/cleanup verified; owner/coordinator credentials/binding/cursor functional; no live adoption; not merged. |
| 1 | Independent pilot results | Complete | Baseline preserved byte-for-byte in `test/fixtures/operations-intelligence/linux-pilot-baseline-v1/` (`pilot-12.zip` SHA-256 `440c8ad...`); manifest/hash test added; independent evidence read. |
| 2 | Hydration semantic accuracy | Complete | Shared classifiers; documented/latest/reconciled dimensions; live counts 20 components / 98 work / 40 unfinished / 5 in progress / 58 reported-accepted / 6 observed role associations / 0 explicit assignments / 127 configured deps / 5 primary open vs 10 independent vs 11 resolved blockers / 1 conflicting group / 127 proposed items. Accepted-work 57-of-58 investigation corrected to 58/58 reported-complete-only with 58 ledger evidence (42 check mentions, 6 residual open checks), 0 linked primary-scope verification; M2 cross-product link excluded. |
| 3 | Evidence applicability | Complete (with linking limitation documented) | Actionable subjects for transfer/re-hash, execution vs result vs compliance, non-final/eval packages, amendments, QA closeout/no-repeat, handoffs; package canonical summary; duplicate verification avoided when closed scope observed; residual limitations documented. |
| 4 | Operational event delivery | Complete | Comment events carry actionable subject fields; generic PR churn collapsed; role audience includes affected/target roles; change log tracks verification/request/handoff/decision/work/blocker/product changes; cursor never advances over unreturned entries; role-filter read advances over scanned non-matching rows. |
| 5 | Source-specific freshness | Complete | `last_conditional_at`/`last_changed_at`; conditional single/last page support; `/operations/source-freshness` and CLI `sources`; required vs optional unprocessed split; 304/local-delta caveat; per-source lag/missing/pending; live `fresh_verified`, required unprocessed 0. |
| 6 | Deterministic completeness engine | Complete | `completeness.mjs` + CLI `complete` + section pagination/continuation; candidates/packages/verification requests/handoffs/decisions/work packages; missing/conflicting/superseded/unresolved; no false release-ready; no inferred owner authorization; critical omissions explicit. |
| 7 | Targeted hybrid investigation | Complete (live remote refresh not required at measurement time) | `investigation.mjs` local-first planner with explicit targets/limitations/overflow; queue fields and bounded worker GitHub client (`maxRequests`/`maxSeconds`/depth 1); unit tests for budget enforcement; live sources fresh so zero live targets; synthetic scenario measured. |
| 8 | Reduce total investigation context | Complete with documented caveat | Primary `coordinate` 8,747 stdout bytes / 1 local request / 0 GitHub calls (below direct-GitHub median 11,787; 35× below pilot B); all four new commands 20,426 bytes/4 requests/0 GitHub calls; optional full JSON remains large (documented gap). |
| 9 | Decision provenance | Complete | Direct recorded owner decision `7824258441` primary; relayed `7822021886`, recognition `7822078573` separated; verification report excluded; authenticated owner authorization false. |
| 10 | Cross-surface consistency | Complete | Shared `operational-state.mjs`; live consistency script 59/59 checks passed across coordinate, complete, sources, investigate, Observed Board, release readiness and Releases dashboard; unit consistency test. |
| 11 | Independent validation / anti-overfitting | Complete for engineering tests; independent evaluation pending | Generic production logic has no historical IDs/hashes; synthetic/randomized/historical fixture tests; immutable baseline; Linux coordinator follow-up prompt prepared. Independent success not claimed. |
| 12 | Acceptance targets | Measured honestly | See docs table: zero false release-ready test coverage, zero inferred owner auth, no silent cursor loss, no managed promotion/execution; sample sizes and unmet targets documented. |
| 13 | Delivery | Implementation/verification complete; final push/PR/CI in progress | Runtime commit `bf1da0d`; image `rizzforge:operations-intelligence-v2` (`sha256:f8db25d3…`) deployed; follow-up PR stacked on PR #20 (not merged); exact commit/deployed image also recorded in `docs/operations-linux-evaluation-prompt-v2.md`. |

## Verification snapshot

- `npm run check`: 273 passed / 1 skipped / 0 failed (latest run before final docs commit; final CI authoritative).
- Disposable acceptance reproducible suite: `test/operations/hydration-acceptance/run.sh` — API 51/51, browser 30/30 passed on hardening image; output `/home/mojo/rizz-operations/hydration-acceptance-results.json`.
- Cross-surface consistency: `/home/mojo/rizz-operations/state-consistency.json` 59/59 checks.
- Investigation measurement: `/home/mojo/rizz-operations/investigation-measurement.json`.
- No PR merged; no additional agents onboarded; no autonomous dispatch; no live adoption; no public exposure; no RizzDAW writes.


## Post-publication factual corrections (v2.1)

- Preserved original v2 evaluation baseline in `/home/mojo/rizz-operations/evaluation-baseline-v2/` before edits (image `rizzforge:operations-intelligence-v2`, ID `sha256:f8db25d3…`, runtime `bf1da0d`).
- Corrected runtime commit `a9c27c18f377cbb1cf2ad82fcdd2f9ce80c67a82`; image `rizzforge:operations-intelligence-v2.1` `sha256:7a248cdf…`.
- Fixed r2 exact byte-for-byte transfer confirmation (`exact_match`); RC3 historical compliance failure (`failed_or_blocker`, no later request/source-gate override); ownership-boundary handoffs acknowledged-not-completed vs explicit closure; status-report parser + 58/64 NL1 ledger/reported reconciliation (synthetic 59/64 mismatch disclosed, not overwritten).
- Added generic synthetic regression tests (16 hardening tests total), independent factual correctness verifier (189/189 live checks) and combined live acceptance script; consistency 65/65; acceptance 51/51 API + 30/30 browser; `npm run check` 277 passed / 1 skipped. Original outputs preserved; corrections published as separate commits on PR #21, not merged.

## Final post-publication corrections (v2.2)

- Recommended evaluation revision: runtime commit `d22bb872cf4a90f7c731cf3b19e0fd6be20f318c`; image `rizzforge:operations-intelligence-v2.2`, ID `sha256:ef28c758fbdc371db2f4b4ad0033ab5cd0c0a821f621d217bd382e6188b303de`; live private deployment validated, PR #21 unmerged.
- Corrected generic document discovery/cross-document acceptance reconciliation (published ledger 58/64 @405340f3; latest handoff report 59/64 @95619a8d; Q2/T-211 reported additional acceptance; working ledger 4c33a2df unavailable; campaign 59/98) and superseding RC4 verifier reconciliation (original `d3cbae9a...` failed `archive-integrity` under `1cad54cb...`, unaffected checks preserved, earlier `fa17d1eb...`/`a15756f6` passes retained as superseded; `packageFullyCompliant=false`).
- Development synthetic cases added and disclosed for published ledgers behind newer documented working revisions, unavailable referenced commits, cross-document acceptance claims, multiple verifier revisions on identical artifacts, and new verifier capabilities invalidating an earlier overall pass while preserving unaffected scoped evidence.
- Final validation: `npm run check` 279 passed / 1 skipped / 0 failed (280 tests, 18 hardening); docs references validated; live consistency 65/65 (`state-consistency-v2.2.json`); factual correctness 339/339 (`factual-correctness-v2.2.json`); disposable acceptance API 51/51 + browser 30/30 (`hydration-acceptance-results-v2.2.json`); coordinate 9,752 stdout bytes / 3,294 gzip bytes / 1 local request / 0 GitHub calls; all four new commands 24,648 bytes / 4 requests / 0 GitHub calls (`investigation-measurement-v2.2.json`).
- Original v2 baseline `/home/mojo/rizz-operations/evaluation-baseline-v2/` preserved; v2.1 rollback container/image and historical sample preserved; pre-v2.2 data-volume backup `/home/mojo/rizz-operations/backups/pre-v2.2-data-20261218T031847Z.tar`; no live adoption/managed-state change, no RizzDAW writes, no merges, no added agents, no autonomous dispatch, no public exposure.
- Push/PR CI and final docs/measurement commit: see PR #21 and final report.

## v2.3 evidence-integrity correction and delivery

- Draft PR #22 (`feat/operations-intelligence-v2.3`, stacked on PR #21 with prioritization base commits) delivers v2.3 evidence integrity, statement semantics, obligation lifecycle, compact decision-first retrieval and optional typed evidence format.
- Independent review of `29368e8d` identified check-name-only scope reconciliation. Red/green synthetic evidence confirmed eight false-clears (platform/backend/host/profile/capability/product/missing metadata) and the correction commit `37d6ab54650fb7f7b3e304736653a9433e7f96b7` adds explicit applicability dimensions and fail-closed behavior while preserving complete applicable supersession and unscoped-failure retirement.
- Final recommended runtime revision: `1b94f66bb5d2fdc8e07995c81ac858da08ccca47`; image `rizzforge:operations-intelligence-v2.3`, ID `sha256:8a38893b5a398cba36aa18d839cfa43fe20c6c2d1e29e7273b7b43498ef3f579`.
- Verification: `npm run check` 295 pass / 1 skip; independent offline replay 7/7; holdout-style probes 16/16; live consistency 65/65; live factual correctness 411/411; disposable API 51/51 + browser 30/30; compact coordinate 7,605 bytes, four decision commands 24,547 bytes / 4 local requests / 0 GitHub calls; live managed state unchanged (0 adoptions/snapshots).
- Backup/rollback: stopped-v2.2 volume tar `backups/pre-v2.3-data-stopped-v2.2.tar` SHA-256 `49403f0f...`; correction checkpoints retained; stopped v2.2 rollback container started healthy (`/healthz` 200) then stopped and v2.3 restored healthy (`v2.3-rollback-proof.json`).
- Full details: `docs/operations-v2.3-evidence-integrity.md`, `docs/operations-evidence-format.md`, `docs/operations-linux-evaluation-prompt-v2.3.md`. v2.2 independent baseline and prompt remain preserved; independent Linux v2.3 evaluation not yet initiated and numeric independent targets are not claimed.

## v2.4 evidence integrity and operational decision correctness

- Draft PR #23 (`feat/operations-intelligence-v2.4`) addresses independent v2.3 evaluation root causes: ranking identity/order, missing/conflict vs failure, closed-work retirement, duplicate request dedupe, typed scope/negative controls, prose scopes, commit-vs-tree targets, Forge attribution, receipt lifecycle, separate eligibility classes, evidence-directed investigation and compact wire packet.
- Recommended runtime `141de4c40c72b54948e656b7f8ecd2b1b98991f0`; image `rizzforge:operations-intelligence-v2.4` ID `sha256:8126eb608799c1643773ed94215ccfc291b385f592a423b6b485756dbc8d72e2`; v2.3 baseline and pre-v2.4 backup preserved.
- Verification: `npm run check` 302 pass / 1 skip; disclosed v2.3 bundle hold 36/36; rank/lifecycle/typed/scope red cases green; live consistency 65/65, factual 411/411, API 51/51, browser 30/30; coordinate HTTP decoded bytes reduced from ~909KB to 45,157 bytes; investigate emits 4 bounded exact-source targets. Independent v2.4 evaluation not yet run; Phase 8 population targets not independently claimed. See `docs/operations-v2.4-evidence-decision.md` and `docs/operations-linux-evaluation-prompt-v2.4.md`.

## PR #24 review corrections and disposable integration (afternoon development)

- Corrective commits on `feat/operations-decision-inspection-v2.5` (PR #24): `4dfad07` exact/ambiguous decision identity resolution, canonical production history applicability reduction, bounded paginated historical completeness/deleted provenance; `ede9e0c` HTTP role scoping, compact projection parity and disposable integration harness; `7229434` integration transfer measurements/screenshot.
- Disposable integration image built from `ede9e0c...` (`rizzforge:decision-inspection-v25-dev`, ID `sha256:dfb695b5a175a7b810f9be1149c6786c932dad5c984d8748d3c7d1973dd5f583`) in a fresh loopback container with embedded PostgreSQL, production auth/enrollment/binding, RLS, extraction+persistence, explain/history/compact endpoints, CLI and actual renderer UI agreement: **31/31 checks pass**, secretsLeaked=false (`/home/mojo/rizz-operations/v2.5-disposable-integration.json`).
- The frozen v2.4 evaluation deployment/credentials/config/baselines remained untouched; no deployment, merge, onboarding or authority expansion. Full check after corrective commits: **309 pass / 1 skip / 0 fail** (expanded v25 tests). Prioritized PR #20–#24 debt/integration plan: `docs/operations-pr20-24-integration-plan.md`.
