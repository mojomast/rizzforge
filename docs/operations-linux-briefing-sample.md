# Linux Coordinator briefing
Revision: ee8b624c462c · freshness: fresh · availability: unknown (no live heartbeat)

## Current candidate
- Active formal candidate: `ade891149c697030cdfde09803f814e01df3aea9` tree `0791f229611c7080d7b42bb38e301d26bf5cb711` (task/091-integration), frontend Rune, manifest matches: yes.
- Exact-candidate full gate verification: not_verified; packaged privately: yes (not release-ready); confirmed blocking defect: no; public release: BLOCKED.
- Private artifact: rizzdaw-0.9.1-rc2-windows-x64.zip SHA-256 `2a4a463957286ab05e615bd9efdbd245329863fa84ba4585e9c1577717e67de0` from `8e4e63ce4243`, distribution private_owner_delivery, manifest checked: true, releaseReady: false (SUPERSEDED by `ade891149c69`; historical).
- Private artifact: rizzdaw-0.9.1-rc3-windows-x64.zip SHA-256 `a26624f1b8cce82bca3b6cc6e2d31abd1aaca3dcf042d1ea70dd942a6ac20ef3` from `ade891149c69`, distribution private_owner_delivery, manifest checked: true, releaseReady: false (current private package; not release-ready).
- Candidate sequence: `3bfdf0a5` (superseded_formal_candidate) → `c02b61eb` (packaging_reviewed_commit) → `f539c377` (superseded_formal_candidate) → `15b7afc7` (integration_head_update) → `8e4e63ce` (superseded_formal_candidate) → `ade89114` (active_declared_candidate).

## Licensing / owner approval provenance
- Recorded approval: comment 7822021886 by @mojomast (shared GitHub login: yes; attribution human-owner/tentative; relayed_third_person_record). Recorded in a GitHub comment by @mojomast via a shared account used by both the human owner and agents (role attribution: human-owner, confidence tentative). RizzForge cannot independently authenticate that the human owner authored the comment. The wording is a third-person relay (“Owner decision received… confirmed…”).
- Release Engineering recognition: comment 7822706395 by @mojomast (attributed role windows-integrator/tentative; recognition of recorded approval, implementation/verification remains).
- Independently authenticated owner authorization: NOT established — No independently authenticated owner authorization is observed. GitHub comments, including relayed “Owner decision received” comments via shared accounts, are recorded evidence only and are not elevated to authenticated owner authority.
- Implementation stages: configuration=not_observed; dependency notices=not_observed; packaged notices verified=not_observed.

## Owner decisions pending
- Owner decisions requested in PR #2 (https://github.com/mojomast/rizzdaw/pull/2)

## Relevant findings (23)
- [D02 high · human action] Stale release readiness records (2) have matching evidence (https://github.com/mojomast/rizzdaw/blob/6f334d0f41de059b70d90b14c1e7fee5dd183a9a/docs/handoff/091-readiness.json)
- [D02 medium · human action] Stale forge requirement: Native Windows MSVC build, scan, notes, automation and state reload pass in a named host (https://github.com/mojomast/rizzdaw/blob/6f334d0f41de059b70d90b14c1e7fee5dd183a9a/docs/handoff/091-readiness.json)
- [D02 medium · human action] Stale forge requirement: Stable class and host parameter IDs remain append-only with regression coverage (https://github.com/mojomast/rizzdaw/blob/6f334d0f41de059b70d90b14c1e7fee5dd183a9a/docs/handoff/091-readiness.json)
- [D02 medium · human action] Stale known defect: Earlier Forge VST3 combined pin failed MSVC test compilation with six E0308 errors and zero tests executed (https://github.com/mojomast/rizzdaw/blob/6f334d0f41de059b70d90b14c1e7fee5dd183a9a/docs/handoff/091-readiness.json)
- [D12 high] Release notice coverage gap: independent workspace dependency policy unresolved (c02b61ebfb42) (https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7819518471)
- [D10 high] Shared interface drift: task/forge-shared-ui changes Shared Forge runtime and editor contract without consumer compatibility evidence (https://github.com/mojomast/rizzdaw/commit/a440e8c4373151450051aa1b988c657abdaa8512)
- [D04 high] Unverified production changes on task/091-recovery-origin (RizzDAW Desktop) (https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7818964135)
- [D04 high] Unverified production changes on task/windows-nl1-verification (RizzDAW Desktop) (https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7758356402)
- … 13 more; expand via full briefing/evidence endpoint.

## Verification needed / applicability
- REQUIRED: windows full/exact-candidate gate for ade891149c69 — no passed exact-candidate windows verification observed for the active declared candidate
- REQUEST [open] check_091_assets.py passes against the exact extracted candidate ZIP (https://github.com/mojomast/rizzdaw/blob/6f334d0f41de059b70d90b14c1e7fee5dd183a9a/docs/handoff/091-readiness.json)
- REQUEST [open] smoke_091_cli.py passes from a fresh extraction outside the checkout with version 0.9.1 (https://github.com/mojomast/rizzdaw/blob/6f334d0f41de059b70d90b14c1e7fee5dd183a9a/docs/handoff/091-readiness.json)
- REQUEST [open] check_091_compat.py passes on Windows using the released 0.9.0 CLI and candidate CLI on one host (https://github.com/mojomast/rizzdaw/blob/6f334d0f41de059b70d90b14c1e7fee5dd183a9a/docs/handoff/091-readiness.json)
- REQUEST [in_progress] Desktop launches from the extracted package without the source checkout, including factory samples, Forge audition and … (https://github.com/mojomast/rizzdaw/blob/6f334d0f41de059b70d90b14c1e7fee5dd183a9a/docs/handoff/091-readiness.json)
- REQUEST [open] rizz-persist fault-injection suite passes separately on native Windows @ `23ace27e` (https://github.com/mojomast/rizzdaw/blob/6f334d0f41de059b70d90b14c1e7fee5dd183a9a/docs/handoff/091-readiness.json)
- REQUEST [open] Physical device-rate switching, Stop during verification, reconnect, playback and rollback limitations are exercised on… (https://github.com/mojomast/rizzdaw/blob/6f334d0f41de059b70d90b14c1e7fee5dd183a9a/docs/handoff/091-readiness.json)
- Independent product combination (unknown · linux): adapter 2085d9b4 / host 58f087c9 / clock 3056b1c0 — passed (compiled_plugin_module; exact pins only).
- Independent product combination (unknown · windows): adapter 2085d9b4 / host 58f087c9 / clock 3056b1c0 — passed (compiled_plugin_module; exact pins only).
- … 12 more pending request(s); query /operations/verification-needed?role=linux-coordinator.
- Historical passes not applicable to the current candidate: 12.
- Superseded claims for earlier revisions excluded from active obligations: 12.

## Ready / blocked work (advisory only; Linux Coordinator assigns)
- [READY] M6: M6 · Modulators panel and drag-to-assign with live rings — state=planned; dependencies=satisfied; no blocking conflict observed
- [READY] U4: U4 · Undo history panel and command labels — state=planned; dependencies=satisfied; no blocking conflict observed
- [READY] U6: U6 · Plain-language user-facing errors — state=planned; dependencies=none; no blocking conflict observed
- [READY] U7: U7 · Keyboard and accessibility for new panels — state=planned; dependencies=satisfied; no blocking conflict observed
- [READY] U8: U8 · CPU meter breakdown from real telemetry — state=planned; dependencies=satisfied; no blocking conflict observed
- [IN_PROGRESS] A6: A6 · Model-agnostic agent eval harness with replay mode; DeepSeek Flash passes J3 — state=active (not proof of live execution)

## Recommended next actions (deterministic rationale)
- P1: Implement the recorded BSL-1.0 approval and verify packaged dependency notices — Recorded approval in comment 7822021886 is via shared GitHub account (third-person relay); it is not independently authenticated owner authorization. Release Engineering recognition in comment 7822706395. Remaining stages: license-policy configuration, dependency notice generation, packaged notice verification. (https://github.com/mojomast/rizzdaw/pull/9#issuecomment-7822021886)
- P2: Complete exact-candidate verification for ade891149c697030cdfde09803f814e01df3aea9 (tree 0791f229611c7080d7b42bb38e301d26bf5cb711) after any respin — No passed exact-candidate verification is observed for the active product target; earlier passes are historical. (https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7821762553)
- P2: Preserve accepted forge-vst3 linux combination evidence and verify only new runtime-affecting changes — Accepted combination applies only to exact revisions adapter 2085d9b4, host 58f087c9, clock 3056b1c0; later runtime changes need new verification. (https://github.com/mojomast/rizzdaw/pull/6#issuecomment-7820393093)
- P2: Preserve accepted forge-vst3 windows combination evidence and verify only new runtime-affecting changes — Accepted combination applies only to exact revisions adapter 2085d9b4, host 58f087c9, clock 3056b1c0; later runtime changes need new verification. (https://github.com/mojomast/rizzdaw/pull/6#issuecomment-7821076250)
- P3: Consider ready task M6 if assigned by Linux Coordinator — state=planned; dependencies=satisfied; no blocking conflict observed (https://github.com/mojomast/rizzdaw/blob/ae67b07af60a8efeef2b69b67cc0953c29a5927e/docs/next-level/dispatch.json)
- P3: Consider ready task U4 if assigned by Linux Coordinator — state=planned; dependencies=satisfied; no blocking conflict observed (https://github.com/mojomast/rizzdaw/blob/ae67b07af60a8efeef2b69b67cc0953c29a5927e/docs/next-level/dispatch.json)

## Boundary
- Advisory read-only briefing. No GitHub writes, merges, dispatch or assignment authority. Absence of activity does not prove idleness. Agent recommendations never imply owner approval.
- Summarized/truncated optional detail to meet budget (omitted optional entries: 9). Critical obligations are retained; expand via full-evidence paths: GET /operations/release-readiness, GET /operations/evidence/{id}, GET /operations/changes?since={cursor}, GET /operations/verification-needed?role=linux-coordinator.
- Full evidence expansion: releaseReadiness=GET /operations/release-readiness · evidence=GET /operations/evidence/{id} · changes=GET /operations/changes?since={cursor} · verificationNeeded=GET /operations/verification-needed?role=linux-coordinator