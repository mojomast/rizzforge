# Observed operations: read-only GitHub synchronization, reconciliation and dashboard

Rizzforge can observe an existing development operation without becoming its work authority. The first configured operation is RizzDAW (`mojomast/rizzdaw`) with independent products **RizzDAW Desktop** and **Forge VST3**.

> **Read-only boundary.** Synchronization uses a strictly GET-only GitHub observation client (`apps/api/operations/github-read.mjs`). The worker has no comment, merge, push, dispatch, lease or repository-settings capability. Imported issues, PRs, comments and diffs are untrusted data; they are stored and rendered as text and never executed. Observed assignments are shadow state and never authorize work.

## What is implemented

- **Configuration** (`infra/operations/rizzdaw.config.json`)
  - Repositories, documentation sources and branch patterns.
  - Logical roles independent of GitHub accounts: six persistent roles, human owner, advisory layer and temporary workers.
  - Products (RizzDAW Desktop; independent Forge VST3), shared Forge surfaces, ownership paths and freshness/stall thresholds.
- **Strict read-only GitHub adapter** (`apps/api/operations/github-read.mjs`)
  - GET-only API, endpoint allowlist, redirect refusal, pagination with truncation/loop rejection, ETag/Last-Modified support, bounded retry/backoff, rate-limit awareness, 0600 token-file support, no token logging.
- **Incremental synchronization worker** (`apps/workers/operations/sync.mjs`, `apps/api/operations/sync.mjs`)
  - Full initial import and periodic full reconciliation (default every 6 hours); conditional incremental polling.
  - Durable per-page ETag/Last-Modified cache (`ops_sync_pages`); non-final pages revalidate conditionally while the last page is always checked so appended changes cannot hide behind an unchanged page 1. Immutable documents at an unchanged resolved SHA are reused with zero GitHub requests; referenced commit hydration is bounded (20/run with pending count).
  - Repositories, branches, pull requests + files/commits, issues, issue comments, review comments, reviews, checks/statuses, releases, tags, relevant documents at resolved refs, review source files and referenced commit history.
  - Per-run delta telemetry (requests, conditional/304, retries, rate-limit budget/reset, projected hourly use) stored separately from the process-lifetime cumulative counter; unchanged incremental runs skip reconciliation reconstruction.
  - Durable source state/cursors in PostgreSQL; partial failure isolation; manual sync request queue; restart-safe advisory-locked cycle.
  - `RIZZFORGE_OPERATIONS_SYNC=1` optionally launches it as a child process from the API; it can also run standalone as `node apps/workers/operations/sync.mjs`.
- **Shadow storage** (`apps/api/operations/schema.sql`, `store.mjs`, `persist.mjs`)
  - Workspace/project-scoped tables with RLS matching project tables.
  - Raw evidence (`ops_records`, `ops_documents`, `ops_comments`, `ops_pull_requests`, `ops_commits`, ...), derived shadow entities, timeline events, findings lifecycle, human identity corrections, materialized snapshot revisions (`ops_snapshots`), sync page caches (`ops_sync_pages`) and per-actor last-visit state (`ops_view_state`).
  - Every imported fact keeps source type/id/URL, revision/tree, source timestamp, observation timestamp, extraction method and confidence where inferred.
- **Deterministic reconstruction** (`extract.mjs`, `extract-docs.mjs`, `extract-observations.mjs`, `parsing.mjs`, `finalize.mjs`)
  - Six logical roles, temporary workers, products, milestones, 98-card ledger/dispatch work items, ownership boundaries, assignments, handoffs, decisions, release blockers/requirements/known defects, verification requests/results and source-linked timeline.
  - Explicit attribution confidence (confirmed, strongly inferred, tentative, unknown, conflicting). Shared GitHub accounts (`mojomast`, `devin-ai-integration[bot]`) are disambiguated with signatures, branch conventions, Devin session links and human overrides.
  - Verification evidence preserves exact revisions, merge parents, disposable integration commits, trees, artifact hashes, OS/hardware/toolchain, commands, counts, limitations and applicability. Linux evidence never satisfies Windows requirements; isolated/fake-backend verification never satisfies physical hardware checks.
- **Drift reconciliation** (`drift.mjs`, `drift-coordination.mjs`, `drift-operations.mjs`)
  - D01 stale verification status; D02 stale release blocker/requirement/defect with closure-candidate vs gate-satisfied distinction; D03 verification scope/revision mismatch; D04 unverified production changes; D05 ownership conflict; D06 orphaned work; D07 unacknowledged handoff; D08 duplicate verification; D09 stale development documentation (historical pins excluded); D10 shared Forge interface drift with revert cancellation and consumer evidence; D11 conflicting decisions; D12 release candidate drift; D13 stalled work investigation candidate; D14 coordination visibility failure.
  - Stable finding IDs, dedupe, acknowledge, dismiss with reason, automatic resolution only with complete fresh sources, reopening when evidence changes, occurrence/reopened counters and lifecycle history.
  - When required sources are stale/failing/missing, D14 is emitted and other findings are never falsely resolved.
- **Operational dashboard** (`apps/web/operations.js`, `operations-views.js`, `operations-graph.js`, `operations.css`, `apps/web/app.js`)
  - Owner-first **Operations** overview separating **documented state**, **latest observed state** and **reconciled operational state** per product, with explicit conflicts, provenance, owner decisions, current-candidate verification applicability, grouped incidents, stalled-work caveats and next steps.
  - Lazy tab endpoints with revision-keyed client/server caches, loading skeletons, conditional snapshot polling (15 s, paused while hidden), incremental overview region updates, immediate tab feedback, and preservation of scroll, focus, selection, expanded details and active graph interaction across refresh. Server responses support gzip and `304` conditional responses.
  - Agents/identity corrections, paginated timeline, verification applicability matrix (current candidate vs historical vs independent Forge), incident-grouped drift records with on-demand finding detail/history/raw evidence, full release/packaging/candidate tooling, read-only decision register.
  - Rebuilt dependency graph with **Team**, **Product**, **Release** and **Investigation** views: deterministic hierarchical layered layout with barycentric crossing minimization, fit-to-screen, pan/zoom/reset, search/focus, collapse/expand neighbors, explicit aggregation (no silent truncation), directional labelled edges, provenance legend (observed/inferred/configured), keyboard navigation, full-screen and actionable inspector.
- **HTTP endpoints** (`/internal/projects/{projectId}/operations/...`, authenticated + CSRF for mutations; GETs accept conditional `If-None-Match` and gzip)
  - `GET snapshot|overview|agents|timeline|findings|verifications|releases|graph|decisions|dashboard`, `GET findings/{id}`, `POST findings/{id}/{acknowledge|dismiss|reopen|resolve}`, `POST identities/correct`, `POST identities/{id}/revoke`, `POST sync`, `POST visit`, `GET records/{sourceType}/{sourceId}`.
  - See `docs/operations-performance.md` for dashboard before/after measurements and scale tests, `docs/operations-findings-accuracy.md` for the live findings accuracy review, `docs/operations-access-and-backup.md` for private access/backup/VPS assessment, `docs/operations-agent-api.md` for the deterministic read-only operations API, and `docs/operations-linux-pilot.md` + `docs/operations-pilot-readiness.md` for Linux coordinator provisioning, prompt, live briefing samples and validation proofs.

## Running the worker

```sh
# read-only credential file must be owned by the runtime user and mode 0600
export DATABASE_URL=postgresql://rizzforge@localhost/rizzforge
export GITHUB_READ_TOKEN_FILE=/run/secrets/github-read-token
node apps/workers/operations/sync.mjs --config infra/operations/rizzdaw.config.json --once
# continuous polling (default interval from config, or --interval-ms):
node apps/workers/operations/sync.mjs --config infra/operations/rizzdaw.config.json
```

Project selection uses `--project`, `RIZZFORGE_PROJECT_ID`, `RIZZFORGE_PROJECT_NAME`, or the single configured project once owner setup completes. Without `GITHUB_READ_TOKEN_FILE` (or `GITHUB_READ_TOKEN`), the client can read public data at unauthenticated rate limits; a read-only token is recommended for initial history import.

## Tests and historical fixtures

```sh
node --test test/operations/*.test.mjs
```

- `test/operations/fixtures/rizzdaw-history/corpus.json` is a sanitized reconstruction of public RizzDAW GitHub history captured 2026-12-17 (PRs #2/#3/#5/#6/#7/#8/#9, comments/reviews, key active-branch docs, 27 commit records, branch heads, releases/tags). Presigned media URLs, credentials and local user paths are redacted; public source links remain.
- `test/operations/replay.mjs` replays evidence at a point in time and handles duplicate/out-of-order/missing events and reconciliation restarts.
- Scenarios cover: transport 17/17 vs stale pending readiness; Rune focus-budget 25>24 → `70929f6a` 19 trees/23 stops; Forge MSVC compile failure → native pass; Linux-only parity-reporting defect → correction; saw-wave change → revert; older plugin validation vs newer adapter changes; six-agent ownership transition and acknowledgements; isolated transport verification vs physical audio hardware. Synthetic cases cover D05, D08, D11, D12, D13, D14 and human corrections.
- `test/operations/candidate-scenarios.test.mjs` covers the extended 0.9.1 candidate delta, candidate succession/respin (`ade89114`), private RC2/RC3 artifact/defect/version resolution, full-gate vs focused/doc-only verification, work eligibility, briefing budgets, and agent intelligence API pure logic: declared candidate vs stale readiness manifest, save-guard `04789fa5` verified-but-not-included then included by respin, exact-candidate Cargo.lock failure vs infrastructure classification, packaging/Rune notice policy validation, attribution fixes, no doc-derived D07 handoffs, no undated tag timeline events, incident grouping, graph aggregation/no silent truncation, and D08 same-comment request/claim false-positive suppression. Current operations suite: 39 tests passing.

## Known limitations

- Polling only; GitHub webhooks are a future extension and are intentionally not configured (read-only boundary, no repository settings changes).
- Natural-language extraction is deterministic and pattern-based; ambiguous shared-account comments remain unattributed until a human correction is recorded.
- Per-project config supports multiple repositories structurally, but the first deployment config observes one repository (`mojomast/rizzdaw`).
- Database startup/upgrade/backup operations remain the existing Rizzforge single-container profile; see `docs/operations-access-and-backup.md` and the living operations plan (`docs/operations-plan.md`).
- Full 6-hour reconciliation intentionally bypasses conditional page caching; live incremental mode averaged 50–61 requests/run while the repository was active. At synthetic 10× scale the overview remains under 150 KB gzip but is large uncompressed (~2.8 MB); non-overview tabs repaint their panel on changed data while restoring interaction state. Graph SVG rendering is main-thread and very large expanded graphs would need virtualization or a worker.
