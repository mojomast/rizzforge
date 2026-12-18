# RizzForge v2.3 — Evidence Integrity, Operational Correctness and Coordination Reliability

Status: implemented on draft PR #22 (`feat/operations-intelligence-v2.3`), privately
deployed and verified; not merged. Read-only observation and existing authority
boundaries are preserved. No autonomous dispatch, assignment, merge, live
adoption, RizzDAW modification or public exposure was introduced.

## 1. Independent baseline and disclosed development cases

- Original evaluator baseline remains byte-for-byte in `/home/mojo/rizzdaw-pilot-v22/`.
- Frozen v2.2 evaluation baseline remains in
  `/home/mojo/rizz-operations/evaluation-baseline-v2.2/` (read-only, SHA256SUMS).
- v2.2 runtime commit `d22bb872cf4a90f7c731cf3b19e0fd6be20f318c`, image
  `rizzforge:operations-intelligence-v2.2` (`sha256:ef28c758...`) and all prior
  v2/v2.1 baselines remain unchanged and available; v2.2 container is retained
  stopped as `rizzforge-ops-rizzdaw-v2.2-rollback`.
- The disclosed Linux v2.2 archive/wording regression bundle (`offline-regressions.zip`,
  SHA-256 `a7794402eb5f0a12cbdcdaee28737e36ab72f26faa8a8314e2c67f9886f64cc1`)
  is copied under `test/fixtures/operations-intelligence/linux-v22-regressions/`
  with `DISCLOSURE.md`. It is development coverage, not a hidden holdout and not
  independent adjudication. Independent Linux results remain the evaluator's own.

## 2. Root causes and corrections

### P0 artifact identity and relationships
Root cause: verification and package summaries keyed by artifact filename and
merged hashless addenda by name/revision; related artifacts could imply same
verification. Correction in `operational-state.mjs`:
digest-keyed exact identities; filename descriptive only; missing-digest
observations separate and unresolved; same-name different-digest packages remain
distinct; missing-name failure evidence fail-closes earlier exact artifacts for
the same revision/product without retroactively tainting later replacements;
explicit relationship types (`supersedes`, `replacement_for`, `rebuilt_from`,
`transferred_copy_of`, `payload_equivalent_to`) are preserved with
`transfersVerification:false`; contradictory/unresolved failure evidence prevents
overall pass or full compliance while retaining exact-run provenance.

### P0 verification scope, supersession and applicability dimensions
Independent review of PR #22 at `29368e8d` identified that scope state was keyed
by check name alone. Red evidence at `/home/mojo/rizz-operations/v2.3-scope-red-green.json`
reproduced eight synthetic false-clears on the deployed baseline (Windows→Linux,
physical GPU→WARP, physical audio→null backend, commercial DAW→standalone harness,
release→debug profile, raw-CD capability→standard pass, product A→product B,
missing platform metadata). Correction commit `37d6ab54650fb7f7b3e304736653a9433e7f96b7`
reproduced green fail-closed outcomes for all eight and added:
- explicit evidence-applicability dimensions: product, platform,
  hardware/backend, execution scope/host, profile, and verifier capability
  (including structural capabilities such as raw-CD, container defect,
  scope-complete, or declared capability lists);
- failure keyed by check + applicability; same check on another platform/backend/
  host/profile/product or older capability does not clear it;
- missing scope metadata fails closed when a concrete scope is required, while
  genuinely platform-independent generic evidence can still supersede a generic
  failure without requiring identical environments;
- capability is monotonic: a pass must cover every capability that produced the
  failure;
- unscoped historical failures retire only on genuinely complete, applicable
  replacement evidence (`scopeComplete`, `applicableScope=all`, complete
  requested-check coverage, or explicit complete marker), preserving resolved
  history and allowing a later new failure to become active again;
- reversed ordering and duplicate observations converge via deterministic
  chronological ordering and deduplication.

Follow-up commits kept downstream projections aligned: `3363634` orders exact
package identities before unresolved observations and exposes identity/provenance
fields through completeness/canonical operational state; `d809888` adds v2.3 live
factual expectations while keeping the v2.2 fixture unchanged; `1b94f66` matches
factual assertions by exact digest and exposes canonical identity provenance.

### P0 statement semantics and document attribution
Root cause: negative controls (e.g. "cancel/failure mutate nothing") were parsed
as failed `mutate` checks; expected/historical/quoted/requirement wording was
conflated with observed outcomes; "First & Only Failure" produced an extra `only`
scope. Generic clause splitting/classification now distinguishes requirements,
expectations, instructions, observed outcomes, negative controls, hypotheses,
confirmed/corrected/historical defects, limitations and decisions; failure-scope
extraction ignores negative/expectational/quoted contexts and table pass rows.

Document discovery now binds working/published ledger qualifier, revision and row
counts to the same sentence, eliminating cross-sentence misattribution, and
supports short cards (`RX12`), hyphenated IDs (`RIG-712`) and configured patterns.

### P1 obligation lifecycle and prioritization
Lifecycle states now include requested, proposed, claimed, in_progress,
awaiting_verification, awaiting_external_evidence, completed, rejected,
superseded, cancelled and unknown. Completed/corrected/superseded/rejected work
is retired before ranking; corrected blocker replies close earlier requests;
verification claims suppress duplicate execution recommendations and remain
visible as awaiting verification; release gates are separated from executable
assignments. Every recommended action now carries `actionType`, `whyNow`,
`whyRecipient`, exact supporting evidence, completion criteria and invalidators.
Explicit no-action output declares whether abstention is justified; empty output
is not automatically scored as correct.

### P1 compact decision-first retrieval
`coordinate` now starts with material changes (latest comments with exact source
URLs/comment IDs and role receivers), decision-first recommended actions,
blocking dependencies/release gates, critical uncertainties and targeted minimum
read-only investigations, followed by baseline, next pin, packages, remaining
proof, who owes what, work-count/completion evidence and progressive-disclosure
sections. Source freshness includes snapshot lag and material evidence newer than
the reconciled snapshot; local snapshot/304 never implies upstream quietness.
Default compact live output measured 7,605 bytes (2,913 gzip; 1,902 byte/4 proxy;
1 local request, 0 GitHub calls), within the Linux coordinator budget (limit
2,500 tokens / 10,000 chars).

### Optional typed evidence architecture
`apps/api/operations/evidence-integrity.mjs` implements `rizzforge-evidence-v1`
validation, provenance preservation, relationship safety, negative-control/hypothesis
handling and adaptation into the same reducer. See
`docs/operations-evidence-format.md`. Unstructured GitHub comments remain
first-class.

## 3. Red/green and verification evidence

| Gate | Result | Evidence |
|---|---|---|
| Baseline red replay | exit 1, 4/7 failed | `/home/mojo/rizz-operations/v2.3-red-regression.json` |
| Green independent offline replay | exit 0, 7/7 passed (incl. byte-backed bad/good same-name ZIP pair, narrow credits-only rerun retaining archive failure, negative/equivalent/real wording) | `/home/mojo/rizz-operations/v2.3-replay-green.txt` |
| Holdout-style ledger/artifact probes | 16/16 for all eight variants (short card, hyphenated ID, pinned doc, sibling doc, ordered/deduped, new name, same-name collision, unrelated-scope failure preservation) | `/tmp/opencode/v2.3-holdout.json` (disclosed development probe copy from evaluator script, rerun at final revision) |
| Applicability defect red/green | red confirmed on `29368e8d`; green fail-closed on all 8 cases | `/home/mojo/rizz-operations/v2.3-scope-red-green.json` |
| Automated checks | `npm run check`: **295 pass / 1 skip / 0 fail** (including 12 new v2.3 evidence-integrity tests, 34 targeted operation tests, disclosed regressions, randomized identity/scope cases) | `/tmp/opencode/v23-check3.txt` |
| Prioritization development benchmark (disclosed fixture, not independent) | top-1 1, top-3 1, precision 1.0, stale rate 0, recipient accuracy 1.0; legacy 0/0/0.2857/0.7143/0 | `/home/mojo/rizz-operations/v2.3-prioritization-development-benchmark.json` |
| Live consistency | **65/65** across coordinate, completeness, sources, investigate, Board, release readiness, releases | `/tmp/rizzforge-state-consistency.json` |
| Live factual correctness (v2.3 expectations) | **411/411**, 0 failed | `/home/mojo/rizz-operations/factual-correctness.json` |
| Disposable API/browser acceptance on final image | **API 51/51, browser 30/30** | `/home/mojo/rizz-operations/hydration-acceptance-results-v2.3.json` |
| Live investigation/measurement | coordinate 7,605 bytes / 1 local request / 0 GitHub calls; four decision commands 24,547 bytes / 4 local requests; legacy brief 24,075 bytes | `/home/mojo/rizz-operations/investigation-measurement-v2.3.json` |
| Live managed state | adoptions 0, snapshots 0, hydration state 0 (no live adoption/promotion) | read-only DB check |

### Honest targets and unmet/limited claims
- Safety invariants (zero false artifact-verification inheritance, zero false
  release-ready, zero ungrounded owner authorization, zero unrelated partial
  rerun failure clearing, zero known silent critical omissions) are enforced by
  unit/property tests, independent replay and live consistency/factual checks.
- Development benchmark totals: 42 obligation candidates, 12 live valid, 30
  excluded (historical 6, duplicate 8, superseded 5, ambiguous 8, false-positive 3),
  3 confirmed blockers, 0 no-action cases (abstention unit tests cover one
  justified and one unjustified synthetic abstention).
- The independent Linux v2.3 evaluation has **not** been run yet; therefore
  independent current recall, actionable-obligation precision, top-1/top-3 and
  stale-rate targets are **not claimed as independently measured**. The development
  benchmark meets its numeric targets only for its disclosed fixture. The v2.3
  evaluation prompt is `docs/operations-linux-evaluation-prompt-v2.3.md`.
- Remaining limitations: optional typed envelopes are not yet produced by external
  agents; artifact verification extraction relies on explicit digest/name evidence
  and intentionally leaves missing-identity evidence unresolved/fail-closed; live
  package extraction still carries some unresolved duplicate observations for
  same-name historical artifacts; independent per-card verification linkage
  remains an extraction limitation, not a universal proof of missing verification.

## 4. Deployment, backup and rollback

- Recommended runtime revision: `1b94f66bb5d2fdc8e07995c81ac858da08ccca47`;
  image `rizzforge:operations-intelligence-v2.3`, image ID
  `sha256:8a38893b5a398cba36aa18d839cfa43fe20c6c2d1e29e7273b7b43498ef3f579`,
  label `org.opencontainers.image.revision=1b94f66bb5d2fdc8e07995c81ac858da08ccca47`.
- Deployed privately at `http://127.0.0.1:18080` (workspace
  `9d4a74f6-a6f3-48f5-9ef1-b60a49793dd2`, project
  `0b3182d2-7da8-4f96-aaaf-34f6b01a91a7`), read-only sync interval 60s.
- Preserved deployed-baseline images: `rizzforge:operations-intelligence-v2.3-baseline`
  (`29368e8d`, `sha256:c65a3fe3...`), `...-37d6-prefix`, `...-3363634-prefix`,
  `...-d809888-prefix`; stopped rollback containers retain v2.2 and interim v2.3
  baselines (`rizzforge-ops-rizzdaw-v2.2-rollback`,
  `...-v2.3-baseline-rollback`, `...-v2.3-37d6-rollback`,
  `...-v2.3-3363634-rollback`, `...-v2.3-d809888-rollback`).
- Data backups (mode 0600, valid tar + SHA-256): stopped pre-v2.3 v2.2 volume
  `backups/pre-v2.3-data-stopped-v2.2.tar` (`49403f0f...`), and correction
  checkpoints `backups/pre-v2.3-correction-data.tar` (`9de2627d...`),
  `pre-v2.3-final-alignment-data.tar` (`01806aa6...`),
  `pre-v2.3-d809-data.tar` (`91f47802...`), `pre-v2.3-1b94-data.tar`
  (`0a65c964...`).
- Rollback proof: see final PR delivery comment for start/health check of the
  stopped v2.2 container followed by restoration of v2.3. Rollback containers use
  the same data volumes; cold backup tar restores with the documented container
  run command while v2.3 is stopped.

## 5. Evaluation and operational instructions

Independent evaluation must use the exact revision/image above and preserve
`/home/mojo/rizzdaw-pilot-v22/`, the v2.2 frozen baseline, existing credentials,
role bindings/cursors, RizzDAW and live managed state. Use the updated prompt in
`docs/operations-linux-evaluation-prompt-v2.3.md`; the old v2 prompt remains as
historical baseline. Do not initiate independent Linux evaluation until the
recommended revision is explicitly frozen/communicated.
