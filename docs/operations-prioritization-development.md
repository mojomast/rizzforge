# Deterministic operational prioritization — development findings (post-v2.2)

**Status:** separately reviewable **development work on branch `feat/operations-prioritization`**, stacked on the published v2.2 docs commit `340938ce61a230b4d940550c6e01b8f5a21da687`. It is **not deployed** and does not alter the running image, private origin, managed state or authority boundaries.

## Evaluation baseline preserved

The independent evaluation baseline is frozen at `/home/mojo/rizz-operations/evaluation-baseline-v2.2/` (README, SHA256SUMS, v2.2 sample, consistency, factual-correctness, measurement, acceptance, image/container inspect, evaluation prompt copy). The recommended evaluation revision remains **v2.2**:

- Runtime commit `d22bb872cf4a90f7c731cf3b19e0fd6be20f318c`
- Docs/measurement commit `340938ce61a230b4d940550c6e01b8f5a21da687`
- Image `rizzforge:operations-intelligence-v2.2` / `sha256:ef28c758fbdc371db2f4b4ad0033ab5cd0c0a821f621d217bd382e6188b303de`

The deployed container remains v2.2; no paired-evaluation target was silently changed. Original v2 baseline remains untouched at `/home/mojo/rizz-operations/evaluation-baseline-v2/`. PR #21 CI runs for `340938c` completed successfully (push run `50217220709`, pull-request run `50217227635`). This prioritization branch is a separately identifiable development finding set for follow-up review, not a replacement for the frozen evaluation revision.

## Findings and corrections

1. **Completed independent-product verification was promoted to next pin.** `docs/operations-linux-coordination-sample-v2.2.md` showed `e4f7189b` on `task/forge-plugin` as next pin even though it was a completed Windows verification of the independent Forge VST3 product. Root cause: next-pin selection took the latest `target_amendment` subject without checking completion, product independence or primary-release scope; the verification also matched the amendment regex via “supersedes prior evidence”. **Correction:** completed verification is informational, independent-product work is separated, and `nextPin` only considers pending non-completed target amendments in the primary product scope. On the frozen v2.2 replay fixture, `nextPin.nextExpectedRevision=null` and kind `no_pending_primary_target_amendment`; the independent verification is in `informationalFindings.independentProductWork`.
2. **Completed verification was classified as a target amendment.** The same class of comment was labelled `target_amendment` and generated the default “retarget outstanding requests” action. **Correction:** actual amendment wording is narrowed to pin/target/respin changes, while completed verification reports/assessments are classified `verification_assessment`; legacy misclassified inputs are also caught as `false_positive` in prioritization. The 7826775621 pin amendment is preserved as a real amendment but marked `superseded` because its target input was later closed/rejected; no pending amendment remains in the primary scope.
3. **Recipient attribution conflated evidence author and requested receiver.** PR #6 comment `7828841732` was authored by Linux, explicitly addressed “Plugin please run the isolated probe…”, and was still routed to `linux-coordinator`. Root cause: role mention matching required long role-name/key phrases and defaulted responsible role to the author. **Correction:** generic role addressing (config-derived full/differentially unique aliases plus explicit direct-addressee patterns) records `evidenceAuthorRoleKey` separately from `requestedReceiverRoleKey`/`requestedReceiverRoleKeys` and `recipientAttribution`. The key cases now resolve as: `7828841732`: author Linux, receiver Forge Plugin; `7820380464`: author Linux, receiver Windows Verification (completed Linux report); `7828631420`: author Windows Integrator, completed verification with no request receiver. Unresolved recipients remain ambiguous rather than falling back to the author (for example `7819877611`). Reply evidence (`Reply to comment …` with additive/slash result counts) is parsed and linked to close the originating request (`7828841732` → `7828950296`; `7828998376` → `7829005929`).
4. **42 immediate obligations / 26 critical omissions audit.** The exact v2.2 replay reproduces **42** raw immediate obligations (12 valid unresolved/confirmed-blocker facts and 30 excluded) and **26** raw critical omissions (many projections/duplicates of the same underlying facts). New deterministic classification collapses/deduplicates them before surfacing; the full row-by-row audit follows below.
5. **Unnamed artifact and optional-unprocessed implications.** The unnamed package row came from PR #2 comment `7825142334`: a triage addendum mentioned a debug executable SHA-256 without a package filename, and `summarizeObservedPackages` turned the hash-only `artifact_transfer` subject into a package row with `name=null`. **Correction:** package rows require an observed package/artifact name; hash-only evidence stays on the subject and is not a package. Unit coverage verifies an unnamed hash-only transfer produces zero package rows. Separately, v2.2 showed `required unprocessed=0` but `optional unprocessed=176` and `pending reconciliation=true`, which made available required evidence look unsettled. **Correction:** `buildEvidenceAvailability` separates required evidence (fresh/processed → confidence high, `requiredPendingReconciliation=false`) from optional local enrichment (`awaiting_local_processing`, local-only, does not block conclusions or justify remote refresh); required stale/missing/unprocessed evidence still lowers confidence. Prioritization-aware investigation reports `awaitingProcessing` and emits no unnecessary remote target for it.

## Implemented generic separation rules

- **Evidence author vs requested receiver:** `role-address.mjs` derives role aliases from config and explicit direct-address patterns; subject shapes carry both dimensions.
- **Completed verification vs target amendments:** explicit pin/target amendment patterns only; completed verification reports/assessments are informational; legacy completion-as-amendment is a classified false positive.
- **Current release scope vs independent products:** product config `independent` flag and branch patterns separate primary-scope work from independent-product completion/requests; primary blockers/actions rank ahead of independent work.
- **Historical instructions vs outstanding obligations:** explicit reply references and same-revision/branch verified-result closures, older-revision status, closed/rejected inputs, meta-ownership duplicates and a configurable staleness threshold (`prioritization.staleObligationHours`, default 6h) exclude stale instructions from executable work with an explicit reason.
- **Available evidence vs evidence awaiting processing:** required freshness/unprocessed state controls confidence; optional local enrichment is disclosed separately without false uncertainty or remote refresh.
- **Informational findings vs executable work:** completed verifications, independent-product results and acknowledged role-boundary dispatches are informational; actionable requests require concrete scope and resolved receiver.
- **Confirmed blockers vs uncertainty:** failed active-candidate artifacts are confirmed blockers (routed to release assembly/manifest ownership), missing candidate/package/readiness evidence is unresolved uncertainty, and derived duplicate facts collapse.

## Development measurements (not independent evaluation)

The benchmark is `test/operations/prioritization-benchmark.mjs` on frozen v2.2 input fixture `test/fixtures/operations-intelligence/prioritization-development-v2.2.json`; output is `/home/mojo/rizz-operations/prioritization-development-benchmark.json`. Gold labels are explicit development audit labels disclosed in the fixture, not hidden holdout tests or independent evaluation.

| Measure | v2.2 baseline (legacy) | Prioritized development output |
| --- | --- | --- |
| Top-1 recommended-action correctness | false (0) | **true (1)** |
| Top-3 recommended-action correctness / hit rate | false (0/0) | **true (1/1)** |
| Actionable/valid obligation precision (valid current / surfaced) | 12/42 = **0.2857** | 12/12 = **1.0** |
| Strictly executable actionable requests in frozen baseline | 0 | 0 (12 legitimately unresolved; no fresh explicit primary request in frozen sample) |
| Stale obligation rate (historical/superseded/duplicate/false/stale among surfaced) | 30/42 = **0.7143** | 0/12 = **0** (30 excluded and classified) |
| Recipient accuracy (key author/receiver cases) | 0/3 = **0** | 3/3 = **1** |
| Unnecessary investigation targets | 0 remote targets; 26 duplicate/non-actionable gap entries | **0 remote targets; 3 unique gaps; 23 gap entries suppressed** |
| Investigation replay payload | 32,655 JSON bytes; 10 local matches | **16,412 JSON bytes (−16,243); 11 prioritized local items** |

Frozen v2.2 baseline top-3 recommendations were the three target amendments (`e4f7189b`, `2b926ee5`, `Linux joint PASS`); prioritized top-3 are (1) confirmed active-candidate RC3 artifact blocker (`verification_execution_result`, routed to Windows Integrator), (2) active-candidate exact-verification gate (`windows-verification`), (3) candidate outstanding hardware/runtime uncertainty. Completed independent-product verification is informational and not a top action.

**Live v2.2 investigation note (read-only observation, no deployment):** the deployed v2.2 endpoint returned 64,052 JSON bytes / 4,453 CLI stdout bytes for the default investigate response, with 171 local matches (30 returned), 3 role-filtered candidate gaps, 0 remote targets, and optional unprocessed observations not distinguished from required status. The prioritized development path reports optional 176 observations as `awaiting_local_processing` (local-only) with `confidence=high` for required fresh evidence and no remote refresh target.

## Row-by-row audit of the 42 v2.2 immediate obligations

| # | Source / raw id | Classification | Category | Receiver | Evidence |
| --- | --- | --- | --- | --- | --- |
| 1 | actionable:comment:7794948992 | ambiguous | stale_unclosed_instruction | (none) | Linux Runtime results · mixer shortcuts edit the wrong track on `060a14ff` |
| 2 | actionable:comment:7811105139 | ambiguous | stale_unclosed_instruction | (none) | Windows: after the NL1 and VM work, please check `task/T-229-nl-b4` at `4b8a5ad5b2438d4ab3b… |
| 3 | actionable:comment:7813771912 | ambiguous | stale_unclosed_instruction | (none) | Q4 Linux VM — please run one separate timing diagnostic on the same quiet machine.** The fa… |
| 4 | actionable:comment:7814108354 | historical | completed_or_answered_request | (none) | Please keep ownership of Notes and shared chrome. The Forge integration run separately chec… |
| 5 | actionable:comment:7814214720 | historical | completed_or_answered_request | (none) | 0.9.1 native verification: `task/091-transport-recovery` ready at `e1bc60c72ec669739deeaeac… |
| 6 | actionable:comment:7815135453 | historical | completed_or_answered_request | (none) | Forge parity suite is now available: #6** at `b26ac152` over Windows `6196a06e`. [Interface… |
| 7 | actionable:comment:7815982389 | ambiguous | stale_unclosed_instruction | (none) | Thanks for merging the dock and the compact fixes. The earlier Linux full Arrange probe on … |
| 8 | actionable:comment:7816464593 | ambiguous | stale_unclosed_instruction | windows-integrator | [Six-agent map and 0.9.1 handoffs](https://github.com/mojomast/rizzdaw/blob/task/091-team-h… |
| 9 | actionable:comment:7816911990 | ambiguous | stale_unclosed_instruction | windows-verification | Current `ForgeNode::controls` mixes anchored PPQ with project-zero sample comparisons, whic… |
| 10 | actionable:comment:7819877611 | ambiguous | stale_unclosed_instruction | (none) | Linux candidate review: please inventory `f539c3775567bda360e7b4dc5efef6d81eb24258` includi… |
| 11 | actionable:comment:7820380464 | false_positive | misclassified_completed_verification | windows-verification | Linux joint PASS \| actual Forge.so · standalone verification |
| 12 | actionable:comment:7821064854 | ambiguous | stale_unclosed_instruction | windows-verification | Linux stream handback · required gate stability |
| 13 | actionable:comment:7826775621 | superseded | target_amendment | (none) | Pin amendment + journeys C–E definitions — respin target is now `2b926ee5f8699d7d42e6daf141… |
| 14 | actionable:comment:7827833236 | historical | completed_or_answered_request | (none) | Plugin coordination for Interface pin `3144e821cd957fe74904a8cf11170801de3a6208`: the plugi… |
| 15 | actionable:comment:7828631420 | false_positive | misclassified_completed_verification | (none) | Native Windows MSVC Verification — `task/forge-plugin` @ `e4f7189b` |
| 16 | actionable:comment:7828841732 | historical | completed_or_answered_request | forge-plugin | Independent Linux static review: new **shared live callback** edge at `e4f7189b`, outside t… |
| 17 | candidate:ade891149c697030cdfde09803f814e01df3aea9:exact_candidate_verification | legitimately_unresolved | unverified_required_gate | windows-verification | Active candidate ade891149c69: Exact-candidate full gate verification |
| 18 | candidate:ade891149c697030cdfde09803f814e01df3aea9:outstanding_hardware_or_runtime_checks | legitimately_unresolved | pending_hardware_checks | windows-verification | Active candidate ade891149c69: Outstanding hardware/runtime checks |
| 19 | candidate:ade891149c697030cdfde09803f814e01df3aea9:verification_execution_result | legitimately_unresolved | candidate_confirmed_or_conflicting_evidence | windows-verification | Active candidate ade891149c69: Verification execution and result separated |
| 20 | decision:licensing-approval:package_verification_stage | legitimately_unresolved | missing_packaged_verification | release-engineering | Licensing/owner approval and implementation: Extracted packaged-notice verification |
| 21 | package:7828649736:compliance_notices | duplicate | derived_from_same_artifact_blocker | release-engineering | rizzdaw-0.9.1-rc4-candidate.zip: Compliance/notices/package outcome |
| 22 | package:7828649736:package_full_compliance | duplicate | derived_from_same_artifact_blocker | windows-integrator | rizzdaw-0.9.1-rc4-candidate.zip: Package fully compliant across current verification scopes |
| 23 | package:7828649736:package_identity | false_positive | canonical_identity_observed_elsewhere | windows-integrator | rizzdaw-0.9.1-rc4-candidate.zip: Package name and SHA-256 identity |
| 24 | package:artifact:comment:7821411810:compliance_notices | superseded | older_candidate_artifact | release-engineering | rizzdaw-0.9.1-rc2-windows-x64.zip: Compliance/notices outcome |
| 25 | package:artifact:comment:7821411810:transfer_receipt | superseded | older_candidate_artifact | windows-integrator | rizzdaw-0.9.1-rc2-windows-x64.zip: Transfer/receipt exact hash |
| 26 | package:artifact:comment:7821837062:compliance_notices | duplicate | derived_from_same_artifact_blocker | release-engineering | rizzdaw-0.9.1-rc3-windows-x64.zip: Compliance/notices/package outcome |
| 27 | package:artifact:comment:7821837062:package_full_compliance | duplicate | derived_from_same_artifact_blocker | windows-integrator | rizzdaw-0.9.1-rc3-windows-x64.zip: Package fully compliant across current verification scop… |
| 28 | package:artifact:comment:7821837062:verification_execution_result | legitimately_unresolved | confirmed_blocker | windows-integrator | rizzdaw-0.9.1-rc3-windows-x64.zip: Verification execution and test/compliance result |
| 29 | package:d3cbae9a7d0d:compliance_notices | duplicate | derived_from_same_artifact_blocker | release-engineering | rizzdaw-0.9.1-rc4-candidate.zip: Compliance/notices/package outcome |
| 30 | package:d3cbae9a7d0d:package_full_compliance | duplicate | derived_from_same_artifact_blocker | windows-integrator | rizzdaw-0.9.1-rc4-candidate.zip: Package fully compliant across current verification scopes |
| 31 | package:d3cbae9a7d0d:verification_execution_result | superseded | replaced_by_newer_verified_artifact | windows-integrator | rizzdaw-0.9.1-rc4-candidate.zip: Verification execution and test/compliance result |
| 32 | package:d423cc77fbe4:compliance_notices | historical | closed_failed_artifact_evidence | release-engineering | rizzdaw-0.9.1-eval-usability.zip: Compliance/notices/package outcome |
| 33 | package:d423cc77fbe4:package_full_compliance | duplicate | derived_from_same_artifact_blocker | windows-integrator | rizzdaw-0.9.1-eval-usability.zip: Package fully compliant across current verification scopes |
| 34 | package:d423cc77fbe4:verification_execution_result | duplicate | derived_from_same_artifact_blocker | windows-verification | rizzdaw-0.9.1-eval-usability.zip: Verification execution and test/compliance result |
| 35 | readiness:verification:verify-assets-extracted | legitimately_unresolved | structured_requirement_or_gate | windows-verification | check_091_assets.py passes against the exact extracted candidate ZIP |
| 36 | readiness:verification:verify-clean-install-smoke | legitimately_unresolved | structured_requirement_or_gate | windows-verification | smoke_091_cli.py passes from a fresh extraction outside the checkout with version 0.9.1 |
| 37 | readiness:verification:verify-desktop-launch | legitimately_unresolved | structured_requirement_or_gate | windows-integrator | Desktop launches from the extracted package without the source checkout, including factory … |
| 38 | readiness:verification:verify-physical-audio | legitimately_unresolved | structured_requirement_or_gate | windows-integrator | Physical device-rate switching, Stop during verification, reconnect, playback and rollback … |
| 39 | readiness:verification:verify-release-notes | legitimately_unresolved | structured_requirement_or_gate | release-engineering | Release notes and known limitations are generated only from evidence-cited structured input… |
| 40 | readiness:verification:verify-save-collect-interactive | legitimately_unresolved | structured_requirement_or_gate | windows-integrator | Interactive moved-project, Save As, Collect, Undo/Redo, offline-media and trusted-open chec… |
| 41 | readiness:verification:verify-windows-full-gate | superseded | older_revision_request | windows-verification | Full native Windows repository gate passes on the final exact RC4 candidate |
| 42 | readiness:verification:verify-windows-gpu-snapshots | legitimately_unresolved | structured_requirement_or_gate | windows-integrator | WARP software-renderer differences are owner-accepted; one real-GPU visual review remains r… |

**Tally:** legitimately unresolved/current = **12** (0 actionable + 12 legitimately unresolved; includes 7 structured readiness gates, 1 confirmed active-candidate artifact blocker, 1 missing packaged verification, 3 candidate-level unresolved facts); historical = **6**; duplicate = **8**; superseded = **5**; ambiguous = **8**; false positive = **3**. Total = **42**.

## Row-by-row audit of the 26 v2.2 critical omissions

| # | Subject / id | Code | Classification | Category | Title |
| --- | --- | --- | --- | --- | --- |
| 1 | candidate:candidate:ade891149c697030cdfde09803f814e01df3aea9 | exact_candidate_verification | legitimately_unresolved | critical_omission_projection_of_obligation | Candidate ade891149c69 |
| 2 | package:package:7828649736 | compliance_notices | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc4-candidate.zip |
| 3 | package:package:7828649736 | verification_execution_result | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc4-candidate.zip |
| 4 | package:package:artifact:comment:7821411810 | compliance_notices | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc2-windows-x64.zip |
| 5 | package:package:artifact:comment:7821411810 | transfer_receipt | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc2-windows-x64.zip |
| 6 | package:package:artifact:comment:7821837062 | compliance_notices | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc3-windows-x64.zip |
| 7 | package:package:artifact:comment:7821837062 | verification_execution_result | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc3-windows-x64.zip |
| 8 | package:package:d3cbae9a7d0d | compliance_notices | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc4-candidate.zip |
| 9 | package:package:d3cbae9a7d0d | verification_execution_result | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc4-candidate.zip |
| 10 | package:package:d423cc77fbe4 | compliance_notices | duplicate | derived_from_same_artifact_blocker | rizzdaw-0.9.1-eval-usability.zip |
| 11 | package:package:d423cc77fbe4 | verification_execution_result | duplicate | derived_from_same_artifact_blocker | rizzdaw-0.9.1-eval-usability.zip |
| 12 | candidate:candidate:ade891149c697030cdfde09803f814e01df3aea9 | outstanding_hardware_or_runtime_checks | legitimately_unresolved | critical_omission_projection_of_obligation | Candidate ade891149c69 |
| 13 | candidate:candidate:ade891149c697030cdfde09803f814e01df3aea9 | verification_execution_result | legitimately_unresolved | critical_omission_projection_of_obligation | Candidate ade891149c69 |
| 14 | package:package:7828649736 | package_full_compliance | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc4-candidate.zip |
| 15 | package:package:7828649736 | package_identity | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc4-candidate.zip |
| 16 | package:package:artifact:comment:7821837062 | package_full_compliance | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc3-windows-x64.zip |
| 17 | package:package:d3cbae9a7d0d | package_full_compliance | duplicate | duplicate_critical_omission_projection | rizzdaw-0.9.1-rc4-candidate.zip |
| 18 | package:package:d423cc77fbe4 | package_full_compliance | duplicate | derived_from_same_artifact_blocker | rizzdaw-0.9.1-eval-usability.zip |
| 19 | release_decision:decision:licensing-approval | decision_package_verification_stage | legitimately_unresolved | critical_omission_projection_of_obligation | Licensing/owner approval and implementation |
| 20 | verification_request:readiness:verification:verify-assets-extracted | verification_obligation_open | legitimately_unresolved | critical_omission_projection_of_obligation | check_091_assets.py passes against the exact extracted candidate ZIP |
| 21 | verification_request:readiness:verification:verify-clean-install-smoke | verification_obligation_open | legitimately_unresolved | critical_omission_projection_of_obligation | smoke_091_cli.py passes from a fresh extraction outside the checkout with versi… |
| 22 | verification_request:readiness:verification:verify-desktop-launch | verification_obligation_open | legitimately_unresolved | critical_omission_projection_of_obligation | Desktop launches from the extracted package without the source checkout, includ… |
| 23 | verification_request:readiness:verification:verify-physical-audio | verification_obligation_open | legitimately_unresolved | critical_omission_projection_of_obligation | Physical device-rate switching, Stop during verification, reconnect, playback a… |
| 24 | verification_request:readiness:verification:verify-release-notes | verification_obligation_open | legitimately_unresolved | critical_omission_projection_of_obligation | Release notes and known limitations are generated only from evidence-cited stru… |
| 25 | verification_request:readiness:verification:verify-save-collect-interactive | verification_obligation_open | legitimately_unresolved | critical_omission_projection_of_obligation | Interactive moved-project, Save As, Collect, Undo/Redo, offline-media and trust… |
| 26 | verification_request:readiness:verification:verify-windows-gpu-snapshots | verification_obligation_open | legitimately_unresolved | critical_omission_projection_of_obligation | WARP software-renderer differences are owner-accepted; one real-GPU visual revi… |

**Tally:** these 26 raw omissions are projections/duplicates of the same underlying facts: 12 unique unresolved facts are represented by multiple critical-omission rows plus 15 raw package-gap facts (some derived/duplicate/false positive). The prioritized output reports **12 unique unresolved critical omissions** instead of presenting 26 independent blockers.

## Code, tests and reviewability

- New generic module: `apps/api/operations/prioritization.mjs` (pure deterministic prioritizer, evidence availability, ranking, metrics evaluator; no historical IDs/hashes/counts).
- New generic role addressing: `apps/api/operations/role-address.mjs`.
- Action extraction: `actionable-subjects.mjs` (explicit receiver vs author, amendment/assessment/request precedence, slash result parsing, reply closure references).
- Package/canonical fixes: `operational-state.mjs` (no unnamed hash-only package), `completeness.mjs` (canonical package merge, identity fact, derived fact collapse).
- Coordination/investigation: coordination now exposes `recommendedActions`, `prioritization`, prioritized `remainingProof`, and evidence-availability Markdown; `investigation.mjs` accepts prioritization, emits prioritized local evidence, suppresses duplicate/non-actionable gaps, exposes optional local-only processing and keeps bounded planner/targets unchanged.
- Generic tests: `test/operations/prioritization.test.mjs` (4 synthetic tests using alternative roles/products/hashes/orderings; no repository-specific answers), plus existing 18 hardening tests.
- Benchmark/audit fixture and script: `test/operations/prioritization-benchmark.mjs`, `test/fixtures/operations-intelligence/prioritization-development-v2.2.json`.
- Local verification: `npm run check` **283 passed / 1 skipped / 0 failed** (284 tests); `node test/docs.mjs` validated documentation references; benchmark output generated at `/home/mojo/rizz-operations/prioritization-development-benchmark.json`.
- Boundary: read-only advisory only; no live deployment of this branch, no PR merge, no RizzDAW writes, no managed-state/adoption/credential/cursor change, no public exposure. The frozen v2.2 baseline and running v2.2 image remain the independent evaluation target.
