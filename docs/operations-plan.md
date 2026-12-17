# Rizzforge operations — living implementation plan and status

Last updated: 2026-12-17 (session in progress)

## Goal

Make Rizzforge the read-only operational coordination, verification and human-decision surface for the RizzDAW development operation, exercised against real public RizzDAW history with the existing agents unchanged.

## Milestone status

| Milestone | Status | Evidence / notes |
| --- | --- | --- |
| **M0 — Operational baseline** | In progress | Audited Rizzforge main `5944a7a`; Docker deployment, live measurements, backup/restore evidence pending |
| **M1 — GitHub observation** | Implemented, live deployment pending | GET-only client + worker + provenance/cursors/partial failure; tests pass against mock + fixture; live import pending |
| **M2 — Operational reconstruction** | Implemented in fixture, live verification pending | 6 permanent roles, temp workers, products, 98 work packages, milestones, verification requests/results, blockers, handoffs, decisions; live reconstruction pending |
| **M3 — Drift detection** | Implemented; historical + synthetic tests passing | D01–D14, lifecycle, duplicate/out-of-order/missing/restart replay; live observation of new 0.9.1 events pending |
| **M4 — Dashboard** | Implemented; browser/real-data verification pending | Operations view with overview, agents, timeline, verification, drift, releases, graph, decisions; screenshots pending |
| **M5 — Sustained shadow operation** | Pending | Will observe candidate `3bfdf0a5` / save-integrity `04789fa5` / Cargo.lock verification cycles and measure detection latency, false positives, duplicate suppression, resolution accuracy |
| **M6 — Production deployment proposal** | Pending | Deployment/upgrade docs, backup/restore, VPS resource assessment, security limits, migration/rollback |
| **M7 — Future active coordination proposal** | Deferred | Only after successful shadow operation; none activated against RizzDAW |

## Core verification record

- `node --test test/operations/*.test.mjs`: 31 tests, 31 passed (GitHub read-only client 5; final fixture reconciliation 6; lifecycle 3; historical scenarios 1–8; synthetic D05/D06/D08/D09/D11/D12/D13/D14/D04 classification 9).
- Real RizzDAW final fixture findings: 13 active findings at captured snapshot (D01 ×1, D02 ×5, D04 ×1, D06 ×1, D09 ×2, D10 ×1, D13 ×2), with parity-reporting D03 active at 18:43 and resolved by correction/retest, D07 five unacknowledged handoffs at 18:24 resolved after acknowledgements, saw-wave D10 active at 18:35 resolved after revert.

## New live scenarios to observe (requested after fixture capture)

1. Candidate `3bfdf0a5` declared/version-bumped while regenerated readiness manifest still lists both actions outstanding.
2. Save-integrity fix `04789fa5` passes focused Windows verification but is absent from candidate `3bfdf0a5` — flag as an outstanding integration decision, not mandatory inclusion.
3. Windows verification finds stale independent `Cargo.lock` files in the candidate, failing mandatory locked checks — associate failure with exact candidate and distinguish from infrastructure failures.

These will be added to live validation and regression coverage; existing fixture stays as captured historical baseline.

## Read-only boundary

- No RizzDAW writes, comments, dispatch, leases, branch changes, merges, settings or App installation.
- Synchronization worker receives only the GET-only observation client; no repository write method exists in its module graph.
- Live validation uses a dedicated read-only token file (not committed, not logged) or public unauthenticated reads.

## Decisions requiring owner input

- None blocking initial implementation. Future decisions: production VPS deployment authorization, retention window, token rotation ownership, whether observed product configuration for additional repositories should live in DB UI vs config file.
