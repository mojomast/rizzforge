# Independent Linux coordinator — follow-up evaluation prompt (v2)

You are the independent Linux coordinator evaluating the second RizzForge operational-intelligence revision. Preserve your original baseline results without modification and report your own measurements; RizzForge engineering will not participate in or influence scoring.

## Baseline to preserve (do not modify)

- Original results: `/home/mojo/rizzdaw-pilot/` (your original directory).
- Repository immutable copy: `test/fixtures/operations-intelligence/linux-pilot-baseline-v1/` with `manifest.json` and `pilot-12.zip` SHA-256 `440c8ad716586ecc7cafd7eef03df34d416d2d1696d1d350d2eeec2c62af7488`.
- Original summary: A (GitHub) / B (RizzForge standalone) / C (hybrid replay): median output bytes 11,787 / 305,885 / 105,930; recovery recall 85.7% / 39.3% / 92.9%; critical recall 86.7% / 53.3% / 100%; recommendation at that time: keep GitHub authoritative and use RizzForge as supplement.

Do not edit `/home/mojo/rizzdaw-pilot/`, the repository baseline fixture, existing credentials/cursors/role bindings, RizzDAW, or live managed project state. Do not perform live adoption, card release, assignment, merges or GitHub writes. Use only read-only observation and existing authorized access.

## Deployment under evaluation

- Source branch: `feat/operations-intelligence-hardening` (stacked on `feat/project-hydration`, PR #20; follow-up PR not merged).
- Source commit: `bf1da0de2d4f9fe4ead3d0a40252516ad0aa0fb7` (final follow-up branch HEAD at evaluation deployment).
- Deployed image: `rizzforge:operations-intelligence-v2` (image ID `sha256:f8db25d3b252c5a40bd8591569535453899b02e17af608ce86daafc5c184c7e9`) on private origin `http://127.0.0.1:18080`; project `0b3182d2-7da8-4f96-aaaf-34f6b01a91a7`, workspace `9d4a74f6-a6f3-48f5-9ef1-b60a49793dd2`; tailnet proxy unchanged at `http://100.72.41.9:18084` / `http://mail.tailec998.ts.net:18084`.
- Live state remains read-only observed views; live managed state was preserved (no live adoption/promotion). Existing Linux coordinator role binding (`linux-coordinator`) and coordinator cursor are preserved; do not reset them unless you need an explicit recovery test, and if you do, record before/after cursor values in your private results.

## Evaluation tasks

1. **Repeat the original paired observations** using your independent collector/scoring methodology: 12 live paired observations, 10 primary comparison cycles, 14 historical scenarios, 3 isolated fresh-coordinator recovery exercises. Keep the same labelled recovery facts for direct comparison, but add independent unseen/synthetic cases and holdout cases not present in the original 28 facts.
2. **Measure the compact investigation path**:
   - Primary single response: `rizzforge coordinate --role linux-coordinator` (default Markdown; also capture `--json` separately).
   - On-demand diagnostics: `complete`, `sources`, `investigate` (including `investigate <anchor>` / `--refresh` in a bounded stale-source scenario if available), plus legacy `brief`, `changes`, `ready`, `verify`, `handoffs`, `decisions`, `readiness`, `health` as needed.
   - Record per-command and total collector stdout bytes, gzip bytes, byte/4 token proxies (clearly labelled proxies; actual inference tokens unavailable), local RizzForge HTTP requests, direct GitHub REST/CLI requests, cold/warm timing, and any targeted worker requests. Do not conflate gzip bytes with inference-token savings.
   - Verify that `coordinate` default payload is compact and includes ordered baseline → next pin → package/receipt → remaining proof → who owes what, changes, completed evidence, verification still required, conflicts/uncertainty, source freshness and overflow continuations.
3. **Check evidence applicability and event delivery** on the historical comments from the original evaluation:
   - transfer/re-hash identity and independent rebuild distinction;
   - verification execution completed with test failures vs overall compliance;
   - private/evaluation/non-final package vs authorized release candidate;
   - corrected usability verification request, independent Forge editor replay, amended target pin, new RC4 notice branch/assembly and evaluation package handoff;
   - resolved handoff closeouts with residual follow-ups, without duplicate outstanding verification requests;
   - owner licensing decision provenance: direct recorded owner decision vs relayed/recognition/verification report, with independently authenticated owner authorization never inferred from shared-account authorship.
4. **Check deterministic completeness and explicit omissions**:
   - `complete` and `coordinate` must expose missing/conflicting/superseded evidence, unresolved dependencies, categorical confidence/attribution and critical omissions;
   - no critical obligation may disappear via briefing/coordination budget trimming: verify overflow indicators and deterministic continuation endpoints (`section`, `offset`, `limit`, `view=actionable`; `since` cursor continuation for changes);
   - verify zero false release-ready conclusions and zero inferred owner authorizations.
5. **Check cross-surface consistency**:
   - compare `coordinate`, `complete`, `sources`, `investigate`, Observed Board (`/operations/hydration/board` / `#plan`), release dashboard (`#operations` Releases and `/operations/release-readiness`) for identical canonical revision, active candidate, work/release counts, package identities/transfer/compliance/result/closeout flags, recorded owner approval provenance, verification summary and source freshness;
   - run `test/operations/verify-state-consistency.mjs` against the private origin and independently verify its checks are not tautological; inspect the actual hydrated Map/Sketch/Board/Specification/Operations Hydration/Intelligence surfaces and confirm documented vs latest observed vs reconciled state is visible and consistent.
6. **Check hydration semantic accuracy and the accepted-work question**:
   - verify counts and state labels against raw evidence: 2 products, 20 components, 4 milestones, 98 work packages (40 unfinished, not 40 in progress; 5 recorded active; 58 ledger accepted/reported complete), 0 explicit RizzForge assignments (6 observed role associations), 127 configured dependencies (not observed runtime dependencies), 26 release-blocker records = 5 primary open + 10 independent-product + 11 resolved/passed with 1 conflicting duplicate canonical group, 14 decisions, 127 proposed specification items;
   - evaluate whether the accepted-work reconciliation correctly distinguishes genuinely missing verification from extraction/linking limitations (ledger review/evidence links present for accepted cards, residual open checks preserved, no per-card verification overclaim) and whether the lone apparent M2 link is correctly treated as independent-product/non-current scope rather than primary-scope verification.
7. **Check source-specific freshness**:
   - inspect `sources`/`/operations/source-freshness` for per-source last successful retrieval, conditional validation, last observed/changed revision, last reconciled revision, role-feed projection info, required vs optional unprocessed evidence, pending reconciliation, lag and missing/inaccessible sources;
   - confirm a 304/empty local delta is never presented as proof of GitHub-wide quietness; test stale-source behavior where safely possible without mutating production sources/cursors.
8. **Check targeted hybrid investigation**:
   - verify `investigate` reads materialized state/local cache first, identifies obligations and evidence gaps, emits bounded targets and explicit limitations when evidence is unavailable/stale, has strict `maxTargets`/`maxRequests`/`maxSeconds`/depth=1 budgets and no recursion or writes;
   - if a bounded targeted refresh is justified in your isolated harness, count actual local POSTs and worker GitHub GETs and confirm the worker stops at budget and reconciles through the existing read path.
9. **Check generalization / anti-overfitting**:
   - inspect generic production logic for hardcoded historical IDs/hashes/comment IDs/known answers (fixtures/tests are allowed);
   - run or extend randomized identifiers/timestamps, independent synthetic repositories, unseen event sequences, reordered/duplicate evidence, missing sources, incomplete sync, conflicting reports, reverted changes, concurrent candidates, multiple products, expired/interrupted cursors and newly observed real development events. Keep development and holdout cases separate.
10. **Prepare an independent report** for the owner containing:
    - exact evaluated source/deployed revision and date/time;
    - scorecard with sample sizes and medians/P90/totals for accuracy, critical recall, precision, false release-ready, inferred owner authorization, silent critical omissions, duplicate obligations after restart, total payload bytes (stdout/gzip/byte-4 proxy) and requests (local, direct GitHub, targeted worker);
    - before/after comparison to the immutable original baseline;
    - root-cause disposition for each original discrepancy and any remaining/new discrepancies;
    - cross-surface consistency results, per-source freshness results, event delivery results and targeted-expansion results;
    - explicit unmet targets and limitations; do not declare success where evidence is insufficient.

## Constraints

- Do not contact or modify other agents, their credentials, role bindings or cursors.
- Do not modify RizzDAW or any observed repository.
- Do not change RizzForge managed state, promote observed artifacts, release work or merge PRs.
- Keep all credentials private; do not paste tokens or session cookies into reports.
- Report honestly; independent coordinator judgment is authoritative for this evaluation.
