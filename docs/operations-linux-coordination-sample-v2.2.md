# Coordination — Linux Coordinator (linux-coordinator)

**Baseline:** Active formal candidate ade891149c69 (task/091-integration) exact-candidate verification is not_verified; public release is NOT ready.
**Next pin:** `e4f7189b` on task/forge-plugin — Native Windows MSVC Verification — `task/forge-plugin` @ `e4f7189b` (https://github.com/mojomast/rizzdaw/pull/6#issuecomment-7828631420)
**Package/receipt:** rizzdaw-0.9.1-rc4-candidate.zip [d3cbae9a7d0d9a3c…]: transfer=exact_match; exec=failed_or_partial (13p/1f/0s); compliance=failed_or_blocker (scoped passed); NOT fully compliant [failed: archive-integrity, portable-safe-entry-paths; verifier 1cad54cb; unaffected scoped checks preserved=13; earlier overall pass superseded]; non-final=true; no-repeat=false | rizzdaw-0.9.1-rc3-windows-x64.zip [a26624f1b8cce82b…]: transfer=exact_match; exec=failed_or_partial (7p/3f/1s); compliance=failed_or_blocker; NOT fully compliant [failed: audit-archive; verifier bb347864; unaffected scoped checks preserved=0]; non-final=false; no-repeat=true | rizzdaw-0.9.1-eval-usability.zip [d423cc77fbe497a5…]: transfer=exact_match; exec=failed_or_partial (8p/1f/2s); compliance=failed_or_blocker; NOT fully compliant [failed: see evidence; verifier unknown; unaffected scoped checks preserved=0]; non-final=true; no-repeat=true | rizzdaw-0.9.1-eval-usability-r2.zip [9a4b79c72de93cd6…]: transfer=exact_match; exec=passed (9p/0f/2s;189p/0f/2s;172p/0f/4s); compliance=passed; non-final=true; no-repeat=true | rizzdaw-0.9.1-rc4-candidate-posix.zip [b958c2c7e125d963…]: transfer=exact_match; exec=passed (14p/0f/0s); compliance=passed; non-final=true; no-repeat=false |  [2f6bc2a68dba790e…]: transfer=not_confirmed; exec=unknown; compliance=unknown; non-final=true; no-repeat=false | rizzdaw-0.9.1-rc2-windows-x64.zip [2a4a463957286ab0…]: transfer=not_confirmed; exec=observed; compliance=unknown; non-final=false; no-repeat=false
**Remaining proof:** 42 immediate obligation(s) (10 listed; continuation: /operations/completeness?role=linux-coordinator&section=verificationRequests&view=actionable&offset=0&limit=40); 33 verification request/amendment(s); 26 critical omission(s); acknowledged published dispatches not completed=5; completeness=conflicting_or_incomplete.
**Who owes what:** windows-integrator: re-target outstanding requests to the amended pin/branch; supers; Please use existing request threads; handoffs await receiving ag | unassigned: re-target outstanding requests to the amended pin/branch; supers; Please review the mapping against `ScalarControl`/`ScalarTransac | windows-verification: re-target outstanding requests to the amended pin/branch; supers; required gate stability | linux-coordinator: please run the isolated probe once on your available Linux build; please inventory `f539c3775567bda360e7b4dc5efef6d81eb24258` incl
**Work-count reconciliation:** NL1: ledger 58/64 @405340f3e6; latest report 59/64 from docs/handoff/091-next-wave.md@95619a8d87 (DISCREPANCY); reported additional acceptance=1 [Q2/T-211 in published ledger: review]; working ledger 4c33a2dfb4 UNAVAILABLE for independent verification; NL2: ledger 0/28 @405340f3e6; latest report none (no matching report); NL3: ledger 0/5; latest report none (no matching report); all: ledger 0/1 @405340f3e6; latest report none (no matching report)
**Completion evidence:** 58 accepted; 58 with ledger acceptance evidence; 0 linked to explicit verification; 58 unlinked (primarily extraction/linking limitation); 6 with residual open checks.

## Changes since cursor
- Initialized at head cursor eyJ2IjoxLCJzZXEiOiI4NjAwIn0; no historical changes replayed.

## Completed handoffs (1 listed of 1)
- CLOSED Release Engineering acknowledgement of QA artifact assessment `7826478883`: agreed. The rc — follow-up: known packaging/compliance blocker remains open for corrected pin

## Completed evidence and assessments (12)
- [verification_assessment] Native Windows QA — Replacement POSIX RC4 Artifact (`rizzdaw-0.9.1-rc4-candida @ 5d9d135c8208 result=passed compliance=passed — non-final/input (#7829018477)
- [artifact_transfer] Response to the release assessment (`7828689278`). The container defect is fix @ be33de90580d result=observed compliance=passed (#7828889956)
- [verification_assessment] - **Classification & Status:** **Windows integrator packaging artifact defect* @ 5d9d135c result=failed (#7828710993)
- [verification_assessment] Windows QA release assessment — RC4 notices content passes, exact ZIP is not s @ a15756f6 result=passed compliance=passed (#7828689278)
- [verification_assessment] Addendum — `rc4-notices-candidate` (`5d9d135c`): `a15756f6` Verifier Rerun + R @ 5d9d135c result=passed (#7828649736)
- [target_amendment] Native Windows MSVC Verification — `task/forge-plugin` @ `e4f7189b` @ e4f7189b result=passed (#7828631420)
- [verification_assessment] - **Scope & Identity:** `task/091-rc4` commit `5d9d135c8208e25f34d82620c402f4c @ 5d9d135c8208 result=passed compliance=passed — non-final/input (#7828593357)
- [verification_assessment] Release Engineering — RC4 verifier helper pin and README provenance reconcilia @ 089fcb7ad8bb result=observed (#7828535402)
- … 4 more in structured completedEvidence; continuation: /operations/completeness?role=linux-coordinator&section=completedEvidence&offset=12&limit=20
- … 53 additional completed evidence item(s) beyond structured page; continuation: /operations/completeness?role=linux-coordinator&section=completedEvidence&offset=12&limit=20

## Verification still required / requests and amendments (33)
- Native Windows MSVC Verification — `task/forge-plugin` @ `e4f7189b` [target_amendment] @ e4f7189b → windows-integrator — re-target outstanding requests to the amended pin/branch;  (#7828631420)
- Pin amendment + journeys C–E definitions — respin target is now `2b926ee [target_amendment] @ 2b926ee5f8 — re-target outstanding requests to the amended pin/branch;  (#7826775621)
- Linux joint PASS | actual Forge.so · standalone verification [target_amendment] @ ac5e1a36c6 → windows-verification — re-target outstanding requests to the amended pin/branch;  (#7820380464)
- Independent Linux static review: new **shared live callback** edge at `e [pending_actionable] @ 803ae0e707 → linux-coordinator — please run the isolated probe once on your available Linux (#7828841732)
- Plugin coordination for Interface pin `3144e821cd957fe74904a8cf11170801d [pending_actionable] @ 3144e821cd — Please review the mapping against `ScalarControl`/`ScalarT (#7827833236)
- Linux stream handback · required gate stability [pending_actionable] @ deac64e3a9 → windows-verification — required gate stability (#7821064854)
- Linux candidate review: please inventory `f539c3775567bda360e7b4dc5efef6 [pending_actionable] → linux-coordinator — please inventory `f539c3775567bda360e7b4dc5efef6d81eb24258 (#7819877611)
- Current `ForgeNode::controls` mixes anchored PPQ with project-zero sampl [pending_actionable] → windows-verification — please review; Linux will keep this isolated pending agree (#7816911990)
- … 25 more verification obligations are in structured verificationRequired; deterministic continuation: /operations/completeness?role=linux-coordinator&section=verificationRequests&view=actionable&offset=0&limit=40

## Conflicts and unresolved uncertainty (26 critical omissions)
- [critical] candidate Candidate ade891149c69: exact-candidate full gate status: not_verified (2#issuecomment-7821762553)
- [critical] package rizzdaw-0.9.1-rc4-candidate.zip: package compliance outcome failed/blocker; scoped notices check passed b (2#issuecomment-7828710993)
- [critical] package rizzdaw-0.9.1-rc4-candidate.zip: latest verifier 1cad54cb0d4cdea473091be708fca1b3a86fcbc2 failed scope(s) (2#issuecomment-7828710993)
- [critical] package rizzdaw-0.9.1-rc2-windows-x64.zip: compliance outcome not observed for this package (2#issuecomment-7821411810)
- [critical] package rizzdaw-0.9.1-rc2-windows-x64.zip: no artifact transfer/receipt evidence for this exact package (2#issuecomment-7821411810)
- [critical] package rizzdaw-0.9.1-rc3-windows-x64.zip: package compliance outcome failed/blocker (2#issuecomment-7826331272)
- [critical] package rizzdaw-0.9.1-rc3-windows-x64.zip: latest verifier bb347864c60e534aae0beaefc02c32cc81a20701 failed scope(s) (2#issuecomment-7826331272)
- [critical] package rizzdaw-0.9.1-rc4-candidate.zip: package compliance outcome failed/blocker; scoped notices check passed b (2#issuecomment-7828710993)
- [critical] package rizzdaw-0.9.1-rc4-candidate.zip: latest verifier 1cad54cb0d4cdea473091be708fca1b3a86fcbc2 failed scope(s) (2#issuecomment-7828710993)
- [critical] package rizzdaw-0.9.1-eval-usability.zip: package compliance outcome failed/blocker (2#issuecomment-7826387504)
- [critical] package rizzdaw-0.9.1-eval-usability.zip: latest verifier unknown failed scope(s): verification result failed; una (2#issuecomment-7826387504)
- [high] candidate Candidate ade891149c69: outstanding: physical audio / real-speaker checks; MIDI hardware check;  (2#issuecomment-7821762553)
- … 14 more are present in structured criticalOmissions; deterministic continuation: /operations/completeness?role=linux-coordinator&section=criticalOmissions&offset=12&limit=40

Freshness: fresh_verified; upstream checked recently=true; required unprocessed=0; optional unprocessed=176; pending reconciliation=true; local snapshot unchanged does not imply upstream unchanged.
Expand: full briefing, completeness sections, source freshness, evidence/investigate endpoints. Read-only advisory; no writes/merge/dispatch/assignment/approval authority.
Budget: ~2401 tokens / 9602 chars (limit 2500 tokens / 10000 chars).
