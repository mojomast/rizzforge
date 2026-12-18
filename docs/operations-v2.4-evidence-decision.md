# RizzForge v2.4 — Evidence integrity and operational decision correctness

**Adoption verdict remains SHADOW ONLY.** v2.4 does not expand onboarding, introduce coordination authority, dispatch work, promote managed state, merge, modify RizzDAW or expose the service publicly. GitHub remains authoritative.

## 1. Phase 0 preservation and independent v2.3 reproduction

- `/home/mojo/rizzdaw-pilot-v23/` inspected; all `SHA256SUMS` entries verified OK; read-only frozen copy at `/home/mojo/rizz-operations/evaluation-baseline-v2.3/`.
- v2.3 runtime `1b94f66...` / image `sha256:8a38893b...` preserved as image tag `rizzforge:operations-intelligence-v2.3-eval-1b94` and stopped container `rizzforge-ops-rizzdaw-v2.3-eval-rollback`; v2.2/v2.1/v2 baselines unchanged.
- The disclosed v2.3 offline regression bundle (`hold.mjs`, `rank.mjs`, `lifecycle.mjs`) was unpacked to `/home/mojo/rizz-operations/independent-v23-working/bundle/` and rerun as disclosed **development** evidence. It is no longer an unseen holdout.

| Baseline v2.3 development replay | v2.3 red | v2.4 green |
|---|---:|---:|
| Disclosed package/identity controls | 4/4 | 4/4 |
| New holdout-style reducer/typed/scope cases | 33/36 | **36/36** |
| Duplicate request rows | 2 executable recommendations | **1 executable + 1 semantic duplicate excluded** |
| `pass-first` vs `failure-first` rank identity | failure bound to pass artifact A when list order swapped | **both orders bind failure to digest B; no A evidence in action** |
| Conflict/missing-only package | conflict escalated to confirmed blocker/replacement | **conflict = conflicting_evidence_requires_review; missing receipt = missing_transfer_receipt; no confirmed blocker/replacement** |
| Typed profile/executionScope | release failure cleared by debug/standalone pass | **preserved; pass does not clear** |
| Typed negative-control failedChecks | failed check survived | **suppressed, non-actionable, no package failure** |
| Prose archive failures | 5/7 | **7/7 including generic named scopes** |

## 2. Architecture audit and corrections (evidence flow)

`GitHub ingestion → raw records → extractModel/entity extraction → actionable subjects → canonical operational state (identity/applicability/lifecycle) → completeness/canonical projections → prioritization eligibility → serialization → coordination/dashboard/CLI`.

Losses found and corrected:

1. **Ranking identity loss** — `prioritization.mjs` matched canonical packages by digest OR filename using first-match order, allowing a same-name passing package to bind to another digest's gap. Canonical lookup now requires exact digest when a digest exists; unresolved name-only packages match only unresolved name-only records (or a unique named record without digest); identity is carried into action evidence. Ordering/permutation tests confirm swapping list order does not transfer evidence between artifacts.
2. **Missing/conflict misclassified as defect** — `pkg.status === 'conflicting'` was treated as confirmed failure; missing transfer receipt became replacement action. Observed failure now requires actual failed scopes/compliance/transfer mismatch from the exact canonical identity. Conflict-only and missing-receipt obligations are monitoring/conflicting evidence with explicit non-defect wording; missing receipt never implies replacement build.
3. **Closed/rejected work ranked as active** — closed/rejected artifact failures are retired before active-candidate blocker classification. Duplicate request rows deduplicate before eligibility; exact-revision verification results retire matching requests while preserving correct recipient attribution.
4. **Tree IDs emitted as target commits** — extraction now prefers explicit head/pin/commit patterns (`exact head`, `Exact Source Identity: commit`, `Forge Pin`, `target`) over tree labels; tree remains in `targetTree`. Forge product resolution prioritizes explicit product aliases/names over noisy match terms, avoiding desktop misattribution.
5. **Scope/statement semantics** — generic prose failures (`Archive integrity failed; credits passed`, `The current archive-integrity check failed`) recover named check scopes; counterfactual/hypothetical wording (`would have failed otherwise`), requirements, negatives, quotes and historical failures remain non-failures. Five-check `hold.mjs` semantics all pass.
6. **Typed evidence boundary** — `evidence-integrity.mjs` preserves `scope.profile`, `scope.executionScope`, host/backend/hardware/product and rejects unsupported top-level/scope/artifact/candidate fields explicitly. Negative controls/hypotheses cannot create failed checks. Missing/truncated digests remain unresolved.
7. **Artifact receipt convention** — new pure `artifact-receipts.mjs` and inline reducer support `BUILD_COMPLETE → ARTIFACT_HASHED → TRANSFER_INITIATED → AVAILABLE_TO_RECEIVER → RECEIVER_HASH_VERIFIED → VERIFICATION_CLAIMED → VERIFICATION_COMPLETE → ACCEPTED | REJECTED`. Sender, intermediary, intended receiver and independent verifier are separate fields. Intermediate attachment/receiver-hash gaps are delivery blockers only (never product defects/replacement). `RECEIVER_HASH_VERIFIED` satisfies transfer receipt facts; explicit `ACCEPTED`/`REJECTED` tokens are required to avoid prose false positives. R4 synthetic lifecycle replay covers interim blocker, receiver hash verification, claimed, complete and accepted stages.
8. **Eligibility before ranking** — explicit actionable work and confirmed blockers are executable; release gates, blocked work, monitoring obligations, awaiting verification, historical work and owner decisions are separate. No-action output carries justified status and the smallest useful investigation; abstention is not automatically credited when unresolved work lacks a safe receiver/scope.
9. **Evidence-directed investigation** — `planInvestigation` now emits bounded read-only targets for unresolved monitoring/blocked/gate gaps even when source freshness is recent, including exact source URL/comment ID, reason, expected information value, request budget 1 and freshness-vs-inspection distinction. Live plan returns 4 bounded targets with exact references instead of zero.
10. **Wire cost** — CLI Markdown `coordinate` now requests `compact=1`; server returns only compact decision packet (markdown, decisionBrief/decisive evidence, recommended actions, snapshot lag, cursor). Decoded HTTP response for coordinate dropped from **~909 KB (v2.3)** to **45,157 bytes (v2.4)** while the Markdown decision packet remained ~7.6 KB. `--json` still returns the full structured response. Remaining bulk is dominated by `complete` (~1.40 MB) and is a documented next optimization, not hidden.

## 3. Verification and measurements

- `npm run check`: **302 pass / 1 skip / 0 fail** (includes `test/operations/v24-evidence-decision.test.mjs`).
- Disclosed v2.3 offline bundle on v2.4 source: **hold 36/36, all 4 disclosed package controls, rank identity/missing/conflict cases, lifecycle duplicate/cancelled/prose cases green**.
- Live private origin `http://127.0.0.1:18080`:
  - consistency **65/65** across coordinate, completeness, sources, investigate, Board, release readiness, releases;
  - factual correctness against v2.3 source-derived expectations **411/411** (v2.3 fixture preserved; v2.4 parser/reconciliation verified after full read-only reconciliation);
  - disposable API **51/51**, browser **30/30** (`hydration-acceptance-results-v2.4.json`);
  - live `coordinate` default Markdown ~7.6–8.6 KB, within role budget (2,500 tokens / 10,000 chars);
  - measurement `/home/mojo/rizz-operations/investigation-measurement-v2.4.json`: coordinate **1 local request / 0 GitHub calls**, CLI **7,602 bytes**, decoded HTTP **45,157 bytes**; complete 20,139 CLI bytes / 1,403,522 HTTP bytes; sources 2,427 / 112,626; investigate 1,982 / 123,243; four commands total **24,547→32,150 CLI bytes** (includes v2.4 compact anchors/receipts and larger completeness) and **4 local requests**; legacy brief 26,478 / 127,235.
- Live managed state unchanged: 0 adoptions, 0 snapshots, 0 hydration state.

### Honest acceptance-target status
The independent v2.3 evaluation remains the latest independent scorecard (standalone decisive 1/10, critical 1/8, top-1 0/10, top-3 0/10, historical 4/28, precision upper bound 2/60, stale 58/60, hybrid 10/10 with preselected URLs). v2.4 has **not yet been independently evaluated**. Local development evidence demonstrates the architectural defects above are fixed and the disclosed regression bundle is green, but it does not establish the Phase 8 population-level targets (standalone decisive ≥90%, critical 100%, top-1 ≥90%, top-3 ≥95%, precision ≥90%, stale ≤5%). Independent Linux evaluation is required; no independent success is claimed. Zero false artifact association, cross-scope clearance, release authorization and owner authorization remain enforced by automated invariants and live checks; population precision/recall must be remeasured by the coordinator.

## 4. Known limitations / unresolved cases

- Live historical packages still include multiple unresolved/monitoring observations (64 monitoring, 14 blocked at measurement time); they are reported separately rather than suppressed, preserving legitimate unresolved work. Independent evaluation should judge whether discovery links expose decisive morning evidence without an oracle.
- Live receipt convention adoption is optional and existing prose comments may not use exact stage tokens; parser recognizes explicit tokens and clear natural phrases while avoiding lowercase prose `rejected` false positives. No agent reporting procedure changes required.
- `complete` (and legacy briefing) still transfer ~1.3 MB decoded JSON per call; only compact coordinate CLI path is wire-minimized. Further server-side triage serializers are recommended.
- No new independent holdout was created by engineering; the disclosed v2.3 bundle is development evidence only.

## 5. Deployment, backup and rollback

- Runtime commit: `141de4c40c72b54948e656b7f8ecd2b1b98991f0`; image `rizzforge:operations-intelligence-v2.4`, ID `sha256:8126eb608799c1643773ed94215ccfc291b385f592a423b6b485756dbc8d72e2`.
- Pre-v2.4 stopped cold backup: `/home/mojo/rizz-operations/backups/pre-v2.4-v2.3-data.tar` (SHA-256 `7f9bdcfe1c0305dc19a50235c7ebe345d2ea3849786a0c342246ebf0210c6de9`, 368 MB).
- Rollback containers retained: `rizzforge-ops-rizzdaw-v2.3-eval-rollback` (v2.3 image 1b94), `...-v2.4-a46182e-rollback`, `...-v2.4-224f-rollback`, `...-v2.4-b68b-rollback`, `...-v2.4-50d-rollback`; final image private deployment on `http://127.0.0.1:18080`.
- Fresh independent evaluation instructions: `docs/operations-linux-evaluation-prompt-v2.4.md`.
