# Coordination — Linux Coordinator (linux-coordinator)

**Baseline:** Active formal candidate ade891149c69 (task/091-integration) exact-candidate verification is not_verified; public release is NOT ready.
**Next pin:** `2b926ee5f8699d7d42e6daf141820161f1634162` on task/091x-usability-sprint — Pin amendment + journeys C–E definitions — respin target is now `2b926ee5f8699d7d42e6daf141820161f1634162` (https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7826775621)
**Package/receipt:** rizzdaw-0.9.1-eval-usability-r2.zip [9a4b79c72de93cd6…]: transfer=missing_or_mismatch; exec=observed; compliance=passed; non-final=true; no-repeat=true | rizzdaw-0.9.1-eval-usability.zip [080fbee6d6f09ca3…]: transfer=exact_match; exec=failed_or_partial (8p/3f/0s;20p/0f/0s;8p/1f/2s); compliance=failed_or_blocker; non-final=true; no-repeat=true | rizzdaw-0.9.1-rc2-windows-x64.zip [2a4a463957286ab0…]: transfer=missing_or_mismatch; exec=unknown; compliance=unknown; non-final=false; no-repeat=false | rizzdaw-0.9.1-rc3-windows-x64.zip [a26624f1b8cce82b…]: transfer=exact_match; exec=failed_or_partial (7p/3f/1s); compliance=passed; non-final=true; no-repeat=true
**Remaining proof:** 37 immediate obligation(s) (10 listed; continuation: /operations/completeness?role=linux-coordinator&section=verificationRequests&view=actionable&offset=0&limit=40); 31 verification request/amendment(s); 18 critical omission(s); completeness=conflicting_or_incomplete.
**Who owes what:** unassigned: re-target outstanding requests to the amended pin/branch; supers; Please review the mapping against `ScalarControl`/`ScalarTransac | windows-verification: re-target outstanding requests to the amended pin/branch; supers; required gate stability | linux-coordinator: please inventory `f539c3775567bda360e7b4dc5efef6d81eb24258` incl; Please prioritize M/S routing**: targeting an unintended strip c | windows-integrator: Please use existing request threads; handoffs await receiving ag; no matching completed verification result observed
**Completion evidence:** 58 accepted; 58 with ledger acceptance evidence; 0 linked to explicit verification; 58 unlinked (primarily extraction/linking limitation); 6 with residual open checks.

## Changes since cursor
- Initialized at head cursor eyJ2IjoxLCJzZXEiOiI3ODMwIn0; no historical changes replayed.

## Completed handoffs (8 listed of 41)
- CLOSED Acknowledged in response to comment 7827468226. Resuming `task/forge-shared-ui` from `3144
- CLOSED Release Engineering handoff: [current dispatch](https://github.com/mojomast/rizzdaw/pull/2
- CLOSED Plugin handoff: [current dispatch](https://github.com/mojomast/rizzdaw/pull/2#issuecomment
- … 33 more completed handoff(s) not emitted in this page; continuation: /operations/completeness?role=linux-coordinator&section=handoffs&offset=8&limit=20

## Completed evidence and assessments (12)
- [verification_assessment] Windows QA acceptance assessment — usability r2 cannot be accepted as RC4 inpu result=observed — closed/no-repeat — non-final/input (#7828415614)
- [artifact_transfer] Native Windows Verification — Priority 1 Checkpoint 1 (`usability-r2-reported- @ 2b926ee5f869 result=passed compliance=passed — non-final/input (#7827917043)
- [verification_request_and_assembly] Evaluation package r2 + RC4 assembly — transfer complete @ 224433d1 result=observed compliance=passed — non-final/input (#7826860057)
- [target_amendment] Pin amendment + journeys C–E definitions — respin target is now `2b926ee5f8699 @ 2b926ee5f869 (#7826775621)
- [verification_assessment] Linux independent replay PASS on `3144e821cd957fe74904a8cf11170801de3a6208`, t @ 3144e821cd95 result=passed (#7826762849)
- [verification_request_and_assembly] Respin ready for re-verification — `task/091x-usability-sprint` @ `f86f7ba6f1d @ f86f7ba6f1d0 result=observed compliance=passed — non-final/input (#7826673737)
- [handoff_acknowledgement] Release Engineering acknowledgement of QA artifact assessment `7826478883`: ag result=observed compliance=failed_or_blocker — closed/no-repeat (#7826499950)
- [verification_assessment] Windows QA assessment of exact artifact verification (`rc3-reported-zip` / `us result=observed compliance=failed_or_blocker — closed/no-repeat — non-final/input (#7826478883)
- … 4 more in structured completedEvidence; continuation: /operations/completeness?role=linux-coordinator&section=completedEvidence&offset=12&limit=20
- … 38 additional completed evidence item(s) beyond structured page; continuation: /operations/completeness?role=linux-coordinator&section=completedEvidence&offset=12&limit=20

## Verification still required / requests and amendments (31)
- Pin amendment + journeys C–E definitions — respin target is now `2b926ee [target_amendment] @ 2b926ee5f8 — re-target outstanding requests to the amended pin/branch;  (#7826775621)
- Linux joint PASS | actual Forge.so · standalone verification [target_amendment] @ ac5e1a36c6 → windows-verification — re-target outstanding requests to the amended pin/branch;  (#7820380464)
- Plugin coordination for Interface pin `3144e821cd957fe74904a8cf11170801d [pending_actionable] @ 3144e821cd — Please review the mapping against `ScalarControl`/`ScalarT (#7827833236)
- Linux stream handback · required gate stability [pending_actionable] @ deac64e3a9 → windows-verification — required gate stability (#7821064854)
- Linux candidate review: please inventory `f539c3775567bda360e7b4dc5efef6 [pending_actionable] → linux-coordinator — please inventory `f539c3775567bda360e7b4dc5efef6d81eb24258 (#7819877611)
- Current `ForgeNode::controls` mixes anchored PPQ with project-zero sampl [pending_actionable] → windows-verification — please review; Linux will keep this isolated pending agree (#7816911990)
- [Six-agent map and 0.9.1 handoffs](https://github.com/mojomast/rizzdaw/b [pending_actionable] → windows-integrator — Please use existing request threads; handoffs await receiv (#7816464593)
- Thanks for merging the dock and the compact fixes. The earlier Linux ful [pending_actionable] — Please verify forward and reverse access to the toolbar/gr (#7815982389)
- … 23 more verification obligations are in structured verificationRequired; deterministic continuation: /operations/completeness?role=linux-coordinator&section=verificationRequests&view=actionable&offset=0&limit=40

## Conflicts and unresolved uncertainty (18 critical omissions)
- [critical] candidate Candidate ade891149c69: exact-candidate full gate status: not_verified (2#issuecomment-7821762553)
- [critical] package rizzdaw-0.9.1-eval-usability.zip: compliance outcome=failed_or_blocker (2#issuecomment-7826387504)
- [critical] package rizzdaw-0.9.1-eval-usability.zip: execution=completed_with_failures result=failed (8p/3f/0s;20p/0f/0s;8p/1 (2#issuecomment-7826387504)
- [critical] package rizzdaw-0.9.1-eval-usability-r2.zip: transfer hash mismatch observed (2#issuecomment-7826860057)
- [critical] package rizzdaw-0.9.1-rc2-windows-x64.zip: compliance outcome not observed for this package (2#issuecomment-7821411810)
- [critical] package rizzdaw-0.9.1-rc2-windows-x64.zip: no artifact transfer/receipt evidence for this exact package (2#issuecomment-7821411810)
- [critical] package rizzdaw-0.9.1-rc2-windows-x64.zip: verification execution/result for this package not observed (2#issuecomment-7821411810)
- [critical] package rizzdaw-0.9.1-rc3-windows-x64.zip: execution=completed_with_failures result=failed (7p/3f/1s) | execution=o (2#issuecomment-7821837062)
- [high] candidate Candidate ade891149c69: outstanding: physical audio / real-speaker checks; MIDI hardware check;  (2#issuecomment-7821762553)
- [high] candidate Candidate ade891149c69: execution=completed_with_failures result=failed counts=88p/0f/0s;2136p/6 (2#issuecomment-7821762553)
- [high] release_decision Licensing/owner approval and implementation: packaged verification=not_observed (2#issuecomment-7824258441)
- [high] verification_request check_091_assets.py passes against the exact ext: no matching completed verification result observed (091-readiness.json)
- … 6 more are present in structured criticalOmissions; deterministic continuation: /operations/completeness?role=linux-coordinator&section=criticalOmissions&offset=12&limit=40

Freshness: fresh_verified; upstream checked recently=true; required unprocessed=0; optional unprocessed=133; pending reconciliation=true; local snapshot unchanged does not imply upstream unchanged.
Expand: full briefing, completeness sections, source freshness, evidence/investigate endpoints. Read-only advisory; no writes/merge/dispatch/assignment/approval authority.
Budget: ~2148 tokens / 8591 chars (limit 2500 tokens / 10000 chars).
