# Integration and review plan — Operations PRs #20–#23 (+ afternoon v2.5 branch)

Status: read-only review of the existing stacked branches; no merges, no deployment over the frozen v2.4 evaluation target. Branch sequence:
`main` → PR #20 `feat/project-hydration` → PR #21 `feat/operations-intelligence-hardening` → PR #22 `feat/operations-intelligence-v2.3` → PR #23 `feat/operations-intelligence-v2.4` → `feat/operations-decision-inspection-v2.5` (this development branch).

## 1. Stacked dependencies and recommended merge order

1. **PR #20 (project hydration)** — base of the stack. Contains hydration storage/state, Board/Map/Sketch/Specification views, disposable acceptance harness and managed-state isolation. Merge first only after review; no dependency on operations PRs.
2. **PR #21 (operations intelligence hardening)** — builds on #20 for hydration projections and board consistency. Contains ~/. operations intelligence completeness, source freshness, investigation, state consistency and factual verifier. Merge after #20.
3. **PR #22 (v2.3 evidence integrity)** — builds on #21 plus prioritization base commits (`ceb8dbd`, `571b730` from `feat/operations-prioritization`, not yet merged to main). It includes evidence identity/scoped applicability/statement semantics/lifecycle/compact coordination and disclosed v2.2 regression fixtures. Merge after #21 (and the prioritization base commits are already contained in its history; do not merge `feat/operations-prioritization` separately after #22).
4. **PR #23 (v2.4 evidence/decision correctness)** — stacked on #22. Fixes ranking identity order, missing/conflict/missing-receipt classification, closed-work retirement, duplicate requests, typed scope/negative controls, prose scopes, commit-vs-tree, Forge attribution, receipt lifecycle, evidence-directed investigation and compact coordinate wire packet. Merge after #22. Note: it is the frozen evaluation target `141de4c` (image `sha256:8126eb...`); independent evaluation is in progress.
5. **Afternoon branch `feat/operations-decision-inspection-v2.5`** — stacked on #23 docs head `3b395a1`; adds decision inspection API/CLI/UI, historical reconstruction/compare, compact projections for complete/sources/investigate/brief, benchmark and generalization fixes. Merge after #23 only after independent v2.4 results are reconciled.

Do not merge any branch in the stack while independent evaluation is running; do not modify #23's evaluated deployment/image/fixtures. When merge is approved, prefer fast-forward/merge order above and avoid merging `feat/operations-prioritization` separately (its commits are incorporated in #22).

## 2. Database migrations and schema compatibility

- Operations schema is idempotent SQL in `apps/api/operations/schema.sql` plus inline `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` statements in `apps/api/store.mjs` / operations store initialization; there is no numbered migration directory. Existing PRs #20–#23 add tables/columns (hydration projections/snapshots/state/adoptions, sync request targets/mode, evidence tables) with `IF NOT EXISTS` and grants to the read-only service role.
- Afternoon v2.5 adds **no schema migration and no unbounded history table**; `history/compare` reads existing `ops_events`/`ops_records` with a bounded limit and existing indexes/order. This avoids upgrade/rollback risk on the frozen deployment.
- Review required before merge: diff `schema.sql`/store initialization across #20–#23 in order, verify every `CREATE TABLE` has matching RLS policy/grants, verify inline ALTERs are additive and default-safe for existing rows, and test upgrade from a v2.2 snapshot restore. Rollback for schema changes is restore-from-backup (pre-v2.2/pre-v2.3/pre-v2.4 cold volume tars exist); forward-only additive columns are generally backward-compatible with older v2.2/v2.3 images except newly required reads.
- RLS boundary: tables use `w`/`p` scope with `SET LOCAL rf.workspace/rf.project`; new read endpoints (`explain`, `history/compare`) execute inside the same `withOpsScope`/operations HTTP handler and filter `w`/`p` explicitly. They are GET-only and not in `MUTATING`; no managed-state writes. `history/compare` query includes `w=$1 AND p=$2` and bounded `LIMIT`; verify the read-only role grants remain sufficient (no new tables/grants).
- Authorization: all operations routes require `workspace:read`; agent requests require active role binding; explain/history are read-only advisory and expose no write/dispatch/approval operations. No public exposure or onboarding change.

## 3. Upgrade and rollback paths

- v2.2 baseline: image `rizzforge:operations-intelligence-v2.2` / `sha256:ef28c758...`, stopped container `rizzforge-ops-rizzdaw-v2.2-rollback`.
- v2.3 frozen baseline: `rizzforge:operations-intelligence-v2.3-eval-1b94` / `sha256:8a38893b...`, stopped container `rizzforge-ops-rizzdaw-v2.3-eval-rollback`.
- v2.4 frozen evaluation target: `rizzforge:operations-intelligence-v2.4-eval-141de4c` / `sha256:8126eb60...`, live container `rizzforge-ops-rizzdaw` (do not change during independent testing).
- Backups: pre-v2.2 tar, pre-v2.3 stopped tar, pre-v2.4 stopped tar (`backups/pre-v2.4-v2.3-data.tar`, SHA-256 `7f9bdcfe...`), plus correction checkpoints. Rollback proof: starting v2.3 rollback container against same volumes served `/healthz` 200, then v2.4 restored healthy.
- Future v2.5 deployment (not performed): build separate image tag from branch commit, stop/rename current container, cold backup volume, deploy, run consistency/factual/acceptance/explain/history smoke checks, retain v2.4 rollback container; restore backup + v2.4 tag on failure.

## 4. Duplicate implementations and architectural coupling

- **Intentional duplication for replay isolation:** `operational-state.mjs` must remain import-free/self-contained for offline data-URL replay, and `actionable-subjects.mjs` must remain import-free for replay; receipt parsing therefore exists in `artifact-receipts.mjs`, inline in `operational-state.mjs`, and in extraction signals in `actionable-subjects.mjs`. Risk: drift in patterns. Mitigation in v2.4/v2.5: consistent strict explicit-token/actor rules and tests (`v24-evidence-decision`, `v25`); future refactor should generate inline parser from one source or add a cross-module parity test.
- **Ranking vs completeness:** prioritization reconstructs package eligibility from summaries again; canonical package identity is shared via `summarizeObservedPackages`, but `prioritization.test`/`rank.mjs` found a real first-match OR-name bug. Keep exact-digest lookup tests; avoid growing a second reducer inside prioritization.
- **History replay** imports `summarizeObservedPackages` and re-derives simplified blocker/defect/request/scope state; it is an explanatory projection, not a second authoritative reconciliation engine. Do not let historical reconstruction feed write/reconciliation paths.
- **Extraction heuristics vs project adapters:** `drift-operations.mjs` still contains RizzDAW/Forge/Studio packaging and consumer-gate heuristics; `parsing.mjs` has domain regexes. These are coupling points for portability. v2.5 generalizes artifact extensions and `check_*`/`smoke_*` patterns, and documents remaining project-specific heuristics; move them into project config/adapters in a dedicated follow-up rather than a large unrelated rewrite.
- **UI coupling:** Operations intelligence tab uses lazy-loaded `operations-views.js` pure renderer; new inspection panel receives data via `operations.js` action and no new framework dependency. Static asset allowlist tests cover module graph.

## 5. Test coverage gaps and risks

- Strong coverage: evidence identity/permutation, typed envelope boundaries, scoped applicability, receipt lifecycle, statement semantics, prioritization eligibility, compact projections, decision inspect/history synthetic tests, static asset graph, contract tests, full `npm run check`.
- Gaps identified: (a) no live end-to-end HTTP test of new `/explain` and `/history/compare` routes against disposable DB in this branch (unit tests cover modules; evaluation deployment untouched to avoid deployment changes; a disposable-compose smoke test should be added before production merge); (b) history reconstruction from raw GitHub `ops_records.body` is simplified and should be mapped through the real extractor in an integration test; (c) drift-operations project heuristics lack a second-project fixture; (d) no browser E2E clicking the real live dashboard with auth (screenshot verified actual renderer against isolated synthetic data); (e) no large-scale DB performance test for compact completeness generation (serialized response sizes measured, server materialization still computes full state). Track these as pre-merge review items, not hidden claims.
- `test/operations/v25-transfer-benchmark.mjs` and `docs/screenshots/v2.5-decision-inspector.png` provide reproducible benchmark/UI evidence.

## 6. Configuration portability, docs, resources

- Generic production logic is separated from `infra/operations/rizzdaw.config.json` for products/roles/repositories/aliases; synthetic `relay-mesh` test confirms custom products/roles/artifact types/ownership. Remaining RizzDAW-specific heuristics are listed above and should be moved to adapters.
- Document consistency: baseline prompts/baselines remain frozen; afternoon branch documentation (`operations-decision-inspection-v2.5.md`) clearly distinguishes development results from independent evaluation. PR #23 docs remain the frozen evaluation target; do not amend them during evaluation.
- Production resource requirements: shared VPS (~4 vCPU/16 GB, disk ~6 GB free at freeze) constrained; no heavy image build/deploy in afternoon branch. Operations HTTP materializes full shared context per request; compact projections reduce network/client parse cost, not necessarily DB/materialization CPU. Monitor memory/GC under 10x packages/work items; bounded history query caps at 5000 records. Avoid concurrent Docker builds with Linux coordinator; retain backups, clean dangling dev images only with owner approval.

## 7. Genuine technical debt actions taken vs deferred

Taken in reviewable commits here:
- v2.4 fixes itself were separated into reviewable commits (`a46182e`, `224f1be`, `b68b81d`, `6b43cb0`, `5f6bd20`, `50d69f6`, `141de4c`) plus docs.
- v2.5 fixes: generic artifact extensions in extraction/completeness, generalized packaging check pattern, deterministic explain/history modules with pure APIs, compact wire projections with preservation assertions, CLI command wiring and actual-renderer UI screenshot.
Deferred (documented, not rewritten): unify duplicated receipt/statement parsers via generated/shared pure source; move `drift-operations` Forge/Studio/consumer heuristics into adapters; add disposable DB integration harness for new endpoints; deeper client-side caching/streaming pagination for completeness beyond compact summary; consolidate schema ALTER statements into numbered migrations.
