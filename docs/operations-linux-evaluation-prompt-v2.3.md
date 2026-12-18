# Independent Linux coordinator — follow-up evaluation prompt (v2.3)

You are the independent Linux coordinator evaluating RizzForge v2.3 Evidence
Integrity, Operational Correctness and Coordination Reliability. Preserve all
prior baseline results without modification and report your own measurements;
RizzForge engineering will not participate in or influence scoring.

## Baselines to preserve (do not modify)

- Original results: `/home/mojo/rizzdaw-pilot/` and v2.2 results
  `/home/mojo/rizzdaw-pilot-v22/`.
- Frozen v2.2 engineering baseline: `/home/mojo/rizz-operations/evaluation-baseline-v2.2/`
  (read-only with SHA256SUMS) and original v2 baseline
  `/home/mojo/rizz-operations/evaluation-baseline-v2/`.
- Repository immutable Linux baseline fixture: `test/fixtures/operations-intelligence/linux-pilot-baseline-v1/`.
- Do not edit baselines, existing credentials/cursors/role bindings, RizzDAW or
  live managed state. Do not perform live adoption, assignment, merges, GitHub
  writes or public exposure. Use only read-only observation and existing
  authorized access.

## Deployment under evaluation (exact recommended revision)

- Source branch: `feat/operations-intelligence-v2.3` (draft PR #22 stacked on
  PR #21 `feat/operations-intelligence-hardening`, which is stacked on PR #20;
  prioritization base commits `ceb8dbd`, `571b730` included); not merged.
- Recommended runtime source commit: `1b94f66bb5d2fdc8e07995c81ac858da08ccca47`.
- Image: `rizzforge:operations-intelligence-v2.3`, image ID
  `sha256:8a38893b5a398cba36aa18d839cfa43fe20c6c2d1e29e7273b7b43498ef3f579`,
  label `org.opencontainers.image.revision=1b94f66bb5d2fdc8e07995c81ac858da08ccca47`.
- Private origin: `http://127.0.0.1:18080`, project
  `0b3182d2-7da8-4f96-aaaf-34f6b01a91a7`, workspace
  `9d4a74f6-a6f3-48f5-9ef1-b60a49793dd2`; tailnet proxy unchanged and private.
- v2.2 (`d22bb87` / `rizzforge:operations-intelligence-v2.2` /
  `sha256:ef28c758...`), v2.1 and v2 images remain preserved for comparison.
  Stopped v2.3 interim baseline images/containers are also retained.
- Live managed state, role binding (`linux-coordinator`) and cursor are preserved;
  do not reset them unless performing an explicit documented recovery test.

## Evaluation tasks

1. **Repeat paired observations** with your independent collector/scoring
   methodology: 12 live paired observations, 10 primary comparison cycles,
   14 historical scenarios, 3 isolated fresh-coordinator recovery exercises, plus
   your own unseen/synthetic holdout cases. Keep v2.2 results as frozen baseline.
2. **Measure compact decision-first retrieval** (`coordinate --role linux-coordinator`,
   plus `complete`, `sources`, `investigate`, and legacy commands as needed):
   record stdout bytes, gzip bytes, byte/4 token proxies, local RizzForge requests,
   direct GitHub requests, targeted worker requests, timing, and whether default
   compact output includes material changes, exact source URLs/comment IDs,
   recommended actions with why-now/recipient/evidence/completion/invalidators,
   blockers/receivers, critical uncertainties, freshness/snapshot lag, minimum
   targeted investigations and progressive disclosure without silent critical
   omission. Verify whether the hybrid path is materially less costly than v2.2.
3. **Artifact identity and relationships:** independently test same-name
   different-digest artifacts, byte-backed ZIP pairs, missing/truncated digests,
   explicit relationships (`supersedes`, `replacement_for`, `rebuilt_from`,
   `transferred_copy_of`, `payload_equivalent_to`), contradictory/unresolved
   failure evidence fail-closed behavior, removal of digest from failure evidence,
   and reverse/duplicate ordering. Confirm zero false verification inheritance.
4. **Scoped verification applicability:** independently probe whether a pass can
   clear a failure across platform (Windows vs Linux), hardware/backend (physical
   GPU vs WARP, physical audio vs null backend), execution scope (commercial DAW
   vs standalone harness), profile (release vs debug), verifier capabilities
   (raw-CD/new capability vs standard/older), independent products, and missing
   metadata. Also verify genuinely complete/applicable replacement evidence can
   retire a generic or unscoped historical failure, and that later new failures
   are not permanently suppressed. Confirm the same invariant across completeness,
   briefing, release readiness, prioritization and Observed Board/Releases.
5. **Statement semantics and document attribution:** test negative controls,
   expectations, requirements, hypotheses, quotes, historical/corrected failures,
   mixed results, tables and punctuation; test working/published ledger
   qualifier/revision/counts bound to the same sentence, shuffled sentence order,
   short cards and hyphenated identifiers; inspect for repository-specific regex
   patches or hardcoded historical answers.
6. **Obligation lifecycle and prioritization:** verify full lifecycle states,
   retirement of completed/superseded/rejected/cancelled/duplicate work before
   ranking, corrected-blocker retirement, claimed/awaiting-verification handling,
   release gates vs executable assignments, explicit no-action justification,
   and every recommendation's why-now/recipient/evidence/completion/invalidators.
   Compute precision/recall/stale-rate/top-1/top-3/recipient metrics with
   denominators and abstentions; do not score empty output as automatically correct.
7. **Completeness, omissions and consistency:** verify missing/conflicting/
   superseded evidence, overflow indicators, deterministic continuations, zero
   false release-ready and zero inferred owner authorization. Compare coordinate,
   completeness, sources, investigate, Observed Board, release dashboard and
   Releases for canonical revision, package identity/transfer/execution/
   compliance/provenance/failed/unaffected scopes, work counts and freshness.
8. **Source freshness and lag:** inspect per-source state and snapshot lag;
   verify local snapshot/304 is never presented as upstream quietness, material
   comments newer than reconciled snapshot are disclosed, and targeted minimum
   investigations are bounded/read-only with explicit limitations.
9. **Typed evidence compatibility:** inspect `docs/operations-evidence-format.md`
   and `evidence-integrity.mjs`; verify optional envelopes cannot transfer
   verification, incomplete identity stays unresolved, negative controls are not
   failures, and unstructured comments remain first-class.
10. **Disclosed development cases:** `test/operations/v23-evidence-integrity.test.mjs`
    and `test/fixtures/operations-intelligence/linux-v22-regressions/` contain
    disclosed development regressions and randomized synthetic cases, including
    the applicability defect red/green evidence
    (`/home/mojo/rizz-operations/v2.3-scope-red-green.json`). Treat these as
    development coverage, not hidden holdouts; construct your own independent and
    holdout cases.
11. **Prepare an independent report** for the owner: exact evaluated revision/image
    and timestamps; scorecard with sample sizes, medians/P90/totals for accuracy,
    recall (hybrid/standalone), precision, stale rate, false release-ready,
    false artifact inheritance, ungrounded owner authorization, silent critical
    omissions, duplicate obligations after restart, payload bytes/token proxies
    and local/direct-GitHub/targeted-worker requests; before/after comparison to
    v2.2; root-cause disposition of every discrepancy; cross-surface consistency,
    per-source freshness, event delivery and targeted expansion results; explicit
    unmet targets, abstentions/denominators and limitations. Do not claim success
    where evidence is insufficient.

## Constraints and authority boundaries

- Do not contact or modify other agents, credentials, role bindings or cursors.
- Do not modify RizzDAW, observed repositories, baseline directories or live
  managed state; no dispatch, release, promotion, merge or public exposure.
- Keep credentials private; never include tokens or cookies in reports.
- Independent coordinator judgment is authoritative for this evaluation; engineering
  must not influence or score it.
