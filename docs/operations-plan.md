# Rizzforge operations — living implementation plan and status

Last updated: 2026-12-17 (CI green for `2ba83d3`; intelligence layer at `f911920`; post-review additions for explicit role bindings, licensing approval provenance and tailnet onboarding in final validation)

## Goal

Make Rizzforge the read-only operational coordination, verification and human-decision surface for the RizzDAW development operation, exercised against real public RizzDAW history with the existing agents unchanged.

## Milestone status

| Milestone | Status | Evidence / notes |
| --- | --- | --- |
| **M0 — Operational baseline** | Complete for single-container deployment | Docker profile `rizzforge:operations-perf` running privately on tailnet proxy; resource/database/backup measurements in `docs/operations-access-and-backup.md`; scoped backup/restore verified |
| **M1 — GitHub observation** | Live | Strict GET-only client + standalone worker; per-page conditional cache, immutable-doc reuse, bounded referenced-commit hydration; 50–61 requests/run incremental live (~70% below 190–201 pre-optimization); read-only boundary intact |
| **M2 — Operational reconstruction** | Live + regression-covered | Six persistent roles + human owner/advisory + temporary workers, products (Desktop/Forge independent), 98 work packages, verification/packaging/candidate tools, ownership/decisions; candidate scenarios covered by tests |
| **M3 — Drift detection** | Live + historical/synthetic/regression tests | D01–D14 with lifecycle; D07 doc-handoff false positives removed, D08 same-comment claim/request false positive fixed, attribution weights corrected; 39 operations tests passing |
| **M4 — Dashboard** | Live, optimized and browser-verified | Lightweight overview + lazy tabs + pagination + conditional refresh; overview 193 KB JSON / 33 KB gzip, initial useful 114–214 ms, cached tab navigation 7–27 ms, zero DOM mutations on unchanged poll; graph rebuilt (Team/Product/Release/Investigation) with ELK-like hierarchical crossing-minimized layout, explicit aggregation, keyboard/accessibility and inspector; live screenshots captured (`/home/mojo/rizz-operations/screenshots/`) |
| **M5 — Sustained shadow operation** | Active / validated scenarios | Live observation followed candidate evolution `3bfdf0a5 → c02b61eb → f539c377 → 15b7afc7 → 8e4e63ce → ade89114`, private RC2/RC3, confirmed `--snap` defect resolution, Rune package-version resolution, accepted Forge combinations and BSL-1.0 owner decision pending; applicability separates observed/claimed/verified/integrated/packaged/superseded/released and full-gate vs focused/doc-only evidence |
| **M6 — Production deployment proposal** | Documentation complete | `docs/operations-access-and-backup.md` covers private access, backup/restore, resource usage and VPS assessment; `docs/operations-agent-api.md`, `docs/operations-linux-pilot.md` and `agent/` provide deterministic read-only agent API, enrollment/renewal, CLI, prompts and secure connectivity fallback |
| **M7 — Linux coordinator shadow pilot** | Ready for owner to initiate | Live briefing validated (Markdown ~8.4 KB / 2,094 estimated tokens / 15–57 ms; JSON ~38.9 KB / 10.9 ms cached); restart/cursor/role/revocation/expired-cursor proofs passed; owner provisioning + prompt in `docs/operations-linux-pilot.md`; RizzForge never contacts the agent |
| **M8 — Future active coordination proposal** | Deferred | Intentionally not started; RizzForge remains strictly read-only toward RizzDAW/GitHub |


## Core verification record

- `node --test test/operations/*.test.mjs`: **39 tests, 39 passed** (existing 32 + 7 candidate/packaging/interpretation/D08/aggregation scenarios).
- `npm run check`: ran clean locally earlier in the session (227 passed/0 failed/1 skipped before the 7 new operations tests; rerun before push).
- Live RizzDAW state at 21:26 UTC reconciliation: 595 entities, 751 timeline events, 44 findings total / 26 open / 18 resolved, visibility healthy. Current open findings are individually classified in `docs/operations-findings-accuracy.md`; corrected false positives include D08 same-comment duplicate job and removed D07 doc-derived handoffs.
- Performance/graph/sync evidence: `docs/operations-performance.md` (before/after, 5×/10× synthetic scale, browser timings, sync request reduction, target attainment/limitations).

## Live scenarios verified and regression-covered

1. Candidate `3bfdf0a5`/`f539c377` declared/version-bumped while readiness manifest still reports no candidate/outstanding gates — covered in `candidate-scenarios.test.mjs` and live dashboard document/observed/reconciled states.
2. Save-integrity fix `04789fa5` passed focused Windows verification but was absent from candidate `3bfdf0a5` — surfaced as outstanding integration decision (not mandatory), then recorded included by respin `f539c377`; earlier focused pass remains historical, not current-candidate evidence.
3. Stale independent `Cargo.lock` files in candidate `3bfdf0a5` failed locked checks — classified `candidate_defect` attached to exact candidate/tree and distinguished from infrastructure/environment failures; resolved as superseded on the respin with lockfile fix reported.
4. Packaging review `c02b61eb`: Studio line 59/65 stale executable risk validated; source fix at `15b7afc7` pending declared-candidate package verification. Independent Rune workspace notices gap confirmed; BSL-1.0 policy remains a derived pending owner decision (Release Engineering inventories/recommendations are not parsed as owner approval).

## Read-only boundary

- No RizzDAW writes, comments, dispatch, leases, branch changes, merges, settings or App installation.
- Synchronization worker receives only the GET-only observation client; no repository write method exists in its module graph.
- Live validation uses a dedicated read-only token file (not committed, not logged) or public unauthenticated reads.

## Decisions requiring owner input

- None blocking initial implementation. Future decisions: production VPS deployment authorization, retention window, token rotation ownership, whether observed product configuration for additional repositories should live in DB UI vs config file.
