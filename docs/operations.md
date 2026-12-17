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
  - Full initial import and periodic full reconciliation; conditional incremental polling.
  - Repositories, branches, pull requests + files/commits, issues, issue comments, review comments, reviews, checks/statuses, releases, tags, relevant documents at resolved refs, and referenced commit history.
  - Durable source state/cursors in PostgreSQL; partial failure isolation; manual sync request queue; restart-safe advisory-locked cycle.
  - `RIZZFORGE_OPERATIONS_SYNC=1` optionally launches it as a child process from the API; it can also run standalone as `node apps/workers/operations/sync.mjs`.
- **Shadow storage** (`apps/api/operations/schema.sql`, `store.mjs`, `persist.mjs`)
  - Workspace/project-scoped tables with RLS matching project tables.
  - Raw evidence (`ops_records`, `ops_documents`, `ops_comments`, `ops_pull_requests`, `ops_commits`, ...), derived shadow entities, timeline events, findings lifecycle and human identity corrections.
  - Every imported fact keeps source type/id/URL, revision/tree, source timestamp, observation timestamp, extraction method and confidence where inferred.
- **Deterministic reconstruction** (`extract.mjs`, `extract-docs.mjs`, `extract-observations.mjs`, `parsing.mjs`, `finalize.mjs`)
  - Six logical roles, temporary workers, products, milestones, 98-card ledger/dispatch work items, ownership boundaries, assignments, handoffs, decisions, release blockers/requirements/known defects, verification requests/results and source-linked timeline.
  - Explicit attribution confidence (confirmed, strongly inferred, tentative, unknown, conflicting). Shared GitHub accounts (`mojomast`, `devin-ai-integration[bot]`) are disambiguated with signatures, branch conventions, Devin session links and human overrides.
  - Verification evidence preserves exact revisions, merge parents, disposable integration commits, trees, artifact hashes, OS/hardware/toolchain, commands, counts, limitations and applicability. Linux evidence never satisfies Windows requirements; isolated/fake-backend verification never satisfies physical hardware checks.
- **Drift reconciliation** (`drift.mjs`, `drift-coordination.mjs`, `drift-operations.mjs`)
  - D01 stale verification status; D02 stale release blocker/requirement/defect with closure-candidate vs gate-satisfied distinction; D03 verification scope/revision mismatch; D04 unverified production changes; D05 ownership conflict; D06 orphaned work; D07 unacknowledged handoff; D08 duplicate verification; D09 stale development documentation (historical pins excluded); D10 shared Forge interface drift with revert cancellation and consumer evidence; D11 conflicting decisions; D12 release candidate drift; D13 stalled work investigation candidate; D14 coordination visibility failure.
  - Stable finding IDs, dedupe, acknowledge, dismiss with reason, automatic resolution only with complete fresh sources, reopening when evidence changes, occurrence/reopened counters and lifecycle history.
  - When required sources are stale/failing/missing, D14 is emitted and other findings are never falsely resolved.
- **Operational dashboard** (`apps/web/operations.js`, `operations.css`, `apps/web/app.js`)
  - New **Operations** view: executive overview and separate product readiness, milestones, agents/identity corrections, chronological timeline, verification matrix/backlog, drift findings with evidence and lifecycle actions, release blockers/requirements, filterable dependency graph, decision register and freshness/completeness panel.
- **HTTP endpoints** (`/internal/projects/{projectId}/operations/...`, authenticated + CSRF for mutations)
  - `GET dashboard`, `GET findings/{id}`, `POST findings/{id}/{acknowledge|dismiss|reopen|resolve}`, `POST identities/correct`, `POST identities/{id}/revoke`, `POST sync`, `GET records/{sourceType}/{sourceId}`.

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

## Known limitations

- Polling only; GitHub webhooks are a future extension and are intentionally not configured (read-only boundary, no repository settings changes).
- Natural-language extraction is deterministic and pattern-based; ambiguous shared-account comments remain unattributed until a human correction is recorded.
- Per-project config supports multiple repositories structurally, but the first deployment config observes one repository (`mojomast/rizzdaw`).
- Database startup/upgrade/backup operations remain the existing Rizzforge single-container profile; see `infra/README.md` and the living operations plan (`docs/operations-plan.md`).
