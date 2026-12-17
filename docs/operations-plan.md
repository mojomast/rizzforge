# Rizzforge operations — living implementation plan and status

Last updated: 2026-12-17 (autonomous continuation: generic evidence-driven engine + explicit role bindings + recorded-approval provenance + tailnet direct onboarding + full onboarding E2E and generalization/anti-overfitting suite; live deployment updated through latest verified runtime build; CI checked for prior milestones)

## Goal

Make Rizzforge the read-only operational coordination, verification and human-decision surface for the RizzDAW development operation, exercised against real public RizzDAW history with the existing agents unchanged.

## Milestone status

| Milestone | Status | Evidence / notes |
| --- | --- | --- |
| **M0 — Operational baseline** | Complete for single-container deployment | Docker profile `rizzforge:operations-perf` running privately on tailnet proxy; resource/database/backup measurements in `docs/operations-access-and-backup.md`; scoped backup/restore verified |
| **M1 — GitHub observation** | Live | Strict GET-only client + standalone worker; per-page conditional cache, immutable-doc reuse, bounded referenced-commit hydration; 50–61 requests/run incremental live (~70% below 190–201 pre-optimization); read-only boundary intact |
| **M2 — Operational reconstruction** | Live + regression-covered | Six persistent roles + human owner/advisory + temporary workers, products (Desktop/Forge independent), 98 work packages, verification/packaging/candidate tools, ownership/decisions; candidate scenarios covered by tests |
| **M3 — Drift detection** | Live + historical/synthetic/regression tests | D01–D14 with lifecycle; D07 doc-handoff false positives removed, D08 same-comment claim/request false positive fixed, attribution weights corrected; 52 operations tests passing |
| **M4 — Dashboard** | Live, optimized and browser-verified | Lightweight overview + lazy tabs + pagination + conditional refresh; overview 193 KB JSON / 33 KB gzip, initial useful 114–214 ms, cached tab navigation 7–27 ms, zero DOM mutations on unchanged poll; graph rebuilt (Team/Product/Release/Investigation) with ELK-like hierarchical crossing-minimized layout, explicit aggregation, keyboard/accessibility and inspector; live screenshots captured (`/home/mojo/rizz-operations/screenshots/`) |
| **M5 — Sustained shadow operation** | Active / validated scenarios | Live observation followed candidate evolution `3bfdf0a5 → c02b61eb → f539c377 → 15b7afc7 → 8e4e63ce → ade89114`, private RC2/RC3, confirmed `--snap` defect resolution, Rune package-version resolution, accepted Forge combinations; BSL-1.0 owner approval in comment 7822021886 is **recorded but relayed via shared @mojomast and not independently authenticated owner authorization**, with Release Engineering recognition comment 7822078573 and configuration/notices/packaged-notice stages still `not_observed`; applicability separates observed/claimed/recorded-approval/authenticated/configured/generated/packaged/superseded/released and full-gate vs focused/doc-only evidence |
| **M6 — Production deployment proposal** | Complete + generic config docs | `docs/operations-access-and-backup.md` covers private access, backup/restore, resource usage and VPS assessment; `docs/operations-agent-api.md`, `docs/operations-linux-pilot.md` and `agent/` provide deterministic read-only agent API, Ed25519 device enrollment/renewal, CLI, prompts, explicit owner-assigned per-device logical role bindings, and direct tailnet connectivity (all agents on tailnet; proxy listens only on `100.72.41.9:18084`; `/healthz` and `/enroll/v1/protocol` verify 200) |
| **M7 — Linux coordinator shadow pilot** | Ready for owner to initiate | Latest live briefing Markdown 10,186 B raw / 3,412 B gzip / ~2,448 tokens / 63.7 ms; JSON 39,239 B / 9,449 B gzip / 150.6 ms cold. Full fresh-device E2E passed through tailnet origin (invite → approval → receipt → confirm → explicit binding → diagnose/doctor → brief/changes/evidence/watch/renewal → container restart → binding/device revocation), all temporary validation identities removed. Owner steps, quick checklist, one-command diagnostic, troubleshooting, rollback/revocation, first-ten-cycles protocol and prompts in `docs/operations-linux-pilot.md` / `agent/onboarding/linux-coordinator{,-short}.md`. RizzForge never contacts the agent. |
| **M8 — Future active coordination proposal** | Deferred | Intentionally not started; RizzForge remains strictly read-only toward RizzDAW/GitHub |


## Core verification record

- `node --test test/operations/*.test.mjs`: **56 tests, 56 passed** including generalization suite (randomized replay, unseen Orbit simulation, independent Docs Portal fixture, anti-overfitting guard), recorded-approval provenance/stages, explicit device bindings, device-auth tailnet guard.
- `npm run check`: **255 tests, 254 passed / 1 skipped / 0 failed** locally after generalization/security/briefing changes.
- Live RizzDAW state at 22:05 UTC reconciliation: 674 entities, 48 findings total / 24 open / 24 resolved, visibility healthy. Current open findings are individually classified in `docs/operations-findings-accuracy.md`; corrected false positives include D08 same-comment duplicate job and removed D07 doc-derived handoffs.
- Performance/graph/sync evidence: `docs/operations-performance.md` (before/after, 5×/10× synthetic scale, browser timings, sync request reduction, target attainment/limitations).

## Live scenarios verified and regression-covered

1. Candidate `3bfdf0a5`/`f539c377` declared/version-bumped while readiness manifest still reports no candidate/outstanding gates — covered in `candidate-scenarios.test.mjs` and live dashboard document/observed/reconciled states.
2. Save-integrity fix `04789fa5` passed focused Windows verification but was absent from candidate `3bfdf0a5` — surfaced as outstanding integration decision (not mandatory), then recorded included by respin `f539c377`; earlier focused pass remains historical, not current-candidate evidence.
3. Stale independent `Cargo.lock` files in candidate `3bfdf0a5` failed locked checks — classified `candidate_defect` attached to exact candidate/tree and distinguished from infrastructure/environment failures; resolved as superseded on the respin with lockfile fix reported.
4. Packaging review `c02b61eb`: Studio line 59/65 stale executable risk validated; source fix at `15b7afc7` pending declared-candidate package verification. Independent Rune workspace notices gap confirmed. Comment 7822021886 records owner approval for BSL-1.0 via shared GitHub identifier `@mojomast` with relayed wording and tentative attribution; comment 7822078573 recognizes it. The API marks this as recorded approval with `authenticatedOwnerAuthorization:false` and explicit provenance uncertainty, no longer lists an owner policy decision as pending, and keeps the D12 notice finding open for pending configuration implementation, Rune notice generation and packaged-notice verification (all `not_observed`).

## Read-only boundary

- No RizzDAW writes, comments, dispatch, leases, branch changes, merges, settings or App installation.
- Synchronization worker receives only the GET-only observation client; no repository write method exists in its module graph.
- Live validation uses a dedicated read-only token file (not committed, not logged) or public unauthenticated reads.

## Decisions requiring owner input

- None blocking the initial read-only Linux coordinator shadow pilot. Remaining licensing implementation stages (license-policy configuration, Rune notice generation, packaged-notice verification) are tracked for release readiness; if governance requires authenticated owner authorization rather than a recorded shared-account comment, the owner must provide that explicitly. Future decisions: production VPS deployment authorization, retention window, token rotation ownership, whether observed product configuration for additional repositories should live in DB UI vs config file.
