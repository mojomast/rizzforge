# Independent Linux coordinator — follow-up evaluation prompt (v2)

You are the independent Linux coordinator evaluating the second RizzForge operational-intelligence revision. Preserve your original baseline results without modification and report your own measurements; RizzForge engineering will not participate in or influence scoring.

## Baseline to preserve (do not modify)

- Original results: `/home/mojo/rizzdaw-pilot/` (your original directory).
- Published v2 engineering baseline (before factual corrections): `/home/mojo/rizz-operations/evaluation-baseline-v2/` with SHA256SUMS. It contains known defects corrected in v2.1 and v2.2 (r2 transfer confirmation, RC3 compliance, ownership-dispatch handoff completion, accepted-work count reconciliation, published-handoff cross-document reconciliation, and superseding RC4 verifier evidence); preserve it and report before/after differences. The historical v2.1 coordination sample is retained at `docs/operations-linux-coordination-sample-v2.1.md`; it is not the final state.
- Repository immutable copy: `test/fixtures/operations-intelligence/linux-pilot-baseline-v1/` with `manifest.json` and `pilot-12.zip` SHA-256 `440c8ad716586ecc7cafd7eef03df34d416d2d1696d1d350d2eeec2c62af7488`.
- Original summary: A (GitHub) / B (RizzForge standalone) / C (hybrid replay): median output bytes 11,787 / 305,885 / 105,930; recovery recall 85.7% / 39.3% / 92.9%; critical recall 86.7% / 53.3% / 100%; recommendation at that time: keep GitHub authoritative and use RizzForge as supplement.

Do not edit `/home/mojo/rizzdaw-pilot/`, the repository baseline fixture, existing credentials/cursors/role bindings, RizzDAW, or live managed project state. Do not perform live adoption, card release, assignment, merges or GitHub writes. Use only read-only observation and existing authorized access.

## Deployment under evaluation

- Source branch: `feat/operations-intelligence-hardening` (stacked on `feat/project-hydration`, PR #20; follow-up PR not merged).
- Runtime source commit under evaluation: `d22bb872cf4a90f7c731cf3b19e0fd6be20f318c` (final v2.2 corrections after independent factual review); original v2 runtime baseline `bf1da0de2d4f9fe4ead3d0a40252516ad0aa0fb7` remains preserved in `/home/mojo/rizz-operations/evaluation-baseline-v2/`. v2.1 runtime commit `a9c27c18f377cbb1cf2ad82fcdd2f9ce80c67a82` is retained for comparison; docs/measurement updates are a separate docs-only commit on PR #21.
- Deployed image under evaluation: `rizzforge:operations-intelligence-v2.2` (image ID `sha256:ef28c758fbdc371db2f4b4ad0033ab5cd0c0a821f621d217bd382e6188b303de`, label `org.opencontainers.image.revision=d22bb872cf4a90f7c731cf3b19e0fd6be20f318c`); v2.1 image `rizzforge:operations-intelligence-v2.1` / `sha256:7a248cdf…` and original v2 image `rizzforge:operations-intelligence-v2` / `sha256:f8db25d3…` retained for comparison on private origin `http://127.0.0.1:18080`; project `0b3182d2-7da8-4f96-aaaf-34f6b01a91a7`, workspace `9d4a74f6-a6f3-48f5-9ef1-b60a49793dd2`; tailnet proxy unchanged at `http://100.72.41.9:18084` / `http://mail.tailec998.ts.net:18084`.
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
10. **Check the two v2.2 factual corrections independently:**
    - **Cross-document acceptance reconciliation:** verify that `docs/next-level/ledger.md@405340f3` remains the enumerable published ledger (58/64 NL1, 58/98 campaign; Q2/T-211 `review`), while `docs/handoff/091-next-wave.md@95619a8d` is retrieved as published engineering-handoff evidence reporting 59/64 NL1 and 59/98 campaign from working ledger `4c33a2df...` (tree `189ac233...`, 85 rows). Confirm working ledger `4c33a2df...` is disclosed as unavailable (read-only remote 422/404), Q2/T-211 is surfaced as reported additional acceptance (1), neither source overwrites the other, and `investigate` retrieves the document claim. Also inspect generic discovery logic (pinned document links, referenced sibling commit documents, bounded commit/file metadata, cross-document claim extraction) for hardcoded paths/card IDs/counts, and verify a synthetic alternative repository/card ID case behaves equivalently.
    - **Superseding verifier evidence on the exact RC4 archive:** verify `rizzdaw-0.9.1-rc4-candidate.zip` SHA-256 `d3cbae9a7d0d9a3ccd8a201d7f95958d068f05f2937c3e3fd75d5a0394e94524` (source revision `5d9d135c...`, non-final notices candidate) is currently `execution=failed_or_partial` / `compliance=failed_or_blocker` with `scopedComplianceOutcome=passed`, `packageFullyCompliant=false`, latest verifier `1cad54cb...`, failed scopes `archive-integrity`/`portable-safe-entry-paths` (510/519 raw backslash entries), and 13 unaffected scoped checks preserved. Verify historical `fa17d1eb...` and `a15756f6` 14/14 runs are preserved as superseded, the earlier overall pass is not current, and no unrelated passing check is invalidated. Note the newer upstream replacement POSIX archive `b958c2c7...` (verifier `e71eb051...` 14/14 passed) separately; it does not erase the original artifact failure.
11. **Development cases disclosed to the evaluator:** the repository contains synthetic generic development regression cases in `test/operations/intelligence-hardening.test.mjs` for (a) published ledgers behind newer documented working revisions, referenced commits unavailable, and cross-document acceptance claims; (b) multiple verifier revisions assessing identical artifacts and new verifier capabilities invalidating an earlier overall pass while preserving unaffected scoped evidence. These are **development cases**, not hidden holdout tests and not independent validation. Treat them as disclosed development coverage and construct your own independent/holdout cases.
12. **Prepare an independent report** for the owner containing:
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


## Disclosure: revision under evaluation and prior baseline

- Recommended independent evaluation revision: runtime commit `d22bb872cf4a90f7c731cf3b19e0fd6be20f318c`, image `rizzforge:operations-intelligence-v2.2`, ID `sha256:ef28c758fbdc371db2f4b4ad0033ab5cd0c0a821f621d217bd382e6188b303de`, label `org.opencontainers.image.revision=d22bb872cf4a90f7c731cf3b19e0fd6be20f318c`; docs/measurement updates are in the docs-only commit on PR #21 branch `feat/operations-intelligence-hardening`.
- Original v2 runtime commit `bf1da0de2d4f9fe4ead3d0a40252516ad0aa0fb7` and image `rizzforge:operations-intelligence-v2` (`sha256:f8db25d3…`) are preserved as baseline; v2.1 (`a9c27c18...` / `rizzforge:operations-intelligence-v2.1`) corrects the first four factual defects, and v2.2 corrects the handoff/document-discovery and superseding-verifier defects. Do not overwrite `/home/mojo/rizz-operations/evaluation-baseline-v2/` or `/home/mojo/rizzdaw-pilot/`.
- New factual-correctness assertions (`test/operations/verify-factual-correctness.mjs` + `verify-live-acceptance.sh`) are separate from cross-surface agreement and must pass in addition to consistency; all surfaces agreeing on an incorrect state must fail independent factual checks.
- Development regression cases disclosed (synthetic, in `test/operations/intelligence-hardening.test.mjs`): published ledgers behind newer documented working revisions; referenced commits unavailable from remote; cross-document acceptance claims; multiple verifier revisions assessing identical artifacts; new verifier capabilities invalidating an earlier overall pass while preserving unaffected scoped evidence. These are development cases, not holdout tests; construct independent cases.
- Expected corrected facts: r2 reported zip transfer exact byte-for-byte match (`exact_match`), RC3 compliance `failed_or_blocker` (historical notice failure; later source-gate pass does not apply), five ownership-boundary dispatches acknowledged but not completed work, NL1 published ledger **58/64 @405340f3** with latest reported **59/64 from `docs/handoff/091-next-wave.md@95619a8d`** and reported additional acceptance Q2/T-211 (working ledger `4c33a2df...` unavailable; preserve both revisions and authority/scope); original RC4 candidate `d3cbae9a...` failed `archive-integrity` under verifier `1cad54cb...` with unaffected scoped checks preserved and historical 14/14 passes superseded; newer upstream replacement POSIX archive `b958c2c7...` separately `14/14 passed`, still non-final and not final combined RC4.
