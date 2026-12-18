# Unified project hydration — progress report

Branch: `feat/project-hydration` based on merged `origin/main` (`ec693f2`).

## Current milestones

| Item | Status | Notes |
| --- | --- | --- |
| Pre-migration backup | Complete | Scoped RLS dump at `/data/backups/pre-hydration-20261218T011740Z.dump` (4,117,903 bytes, mode 0600, inside container `/data` volume) |
| Merged-main CI deterministic sheets failure | Fixed locally | Root race: initial event-sync render can replace `/#chat` island after test clicks deterministic sheet; added lazy-mount retry and test waits for live sync before opening sheet. Local `test/graph-authoring/manual.sh` 5/5 pass. |
| Audit Board / Map / Sketch / Studio / Specification / DB models | In progress | Parallel read-only audits running |
| Hydration projection model + schema + API | Pending | Preserve existing Operations snapshot as sole evidence source; no new GitHub sync |
| Project Map integration | Pending | Observed perspectives, layout, evidence, user layout preservation |
| Sketch integration | Pending | Generated observed canvases separated from user-authored/positions; freeze/reset/duplicate |
| Board integration | Pending | Observed Work mode beside managed board; no executable cards/leases |
| Proposed specification generation | Pending | Draft only; selective owner adoption through existing managed workflows |
| Hydration preview/controls | Pending | Counts, source mappings, conflicts, adopt/reset |
| Tests / screenshots / live deploy / PR | Pending | Generalization, concurrency, empty/incomplete, docs |

## Constraints

- Read-only GitHub boundary unchanged; hydrate only from existing reconciled Operations state.
- Observed/proposed/managed separation; observed data never auto-creates executable jobs, waves, leases, permissions, approvals or merges.
- Preserve real owner device, Linux coordinator device/role binding/cursors, all managed project data and user-authored canvas/board work.
- No RizzDAW modifications, no public exposure, no merge of new PR without owner.
