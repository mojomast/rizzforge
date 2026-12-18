# Deterministic Operations Intelligence API & agent integration

Authenticated, workspace/project-scoped, strictly read-only capabilities under `/internal/projects/{projectId}/operations/...`. No LLM call is needed to build any response. JSON is the default; request `?format=markdown` or `Accept: text/markdown` for agent-friendly Markdown. Responses support `ETag`/`If-None-Match` (`304`), gzip, revision headers and snapshot-revisioned caching.

## Credentials and least privilege

- Agents use separate revocable `agent_device` credentials with role `observer` (only `workspace:read`; no mutation scopes). Do not give agents owner sessions.
- All agent operations endpoints require an active device role binding; unbound agents receive `403 role_binding_required` (changes/conflicts/readiness/health/evidence included), and role-specific endpoints reject mismatched roles with `403 role_forbidden`. Invite agents through the existing People & devices enrollment flow. After agent device confirmation, the owner/director explicitly assigns the logical operations role to that individual **device credential** via `POST /operations/agent-bindings` `{deviceId, logicalRoleKey}` (or Operations → Agents → Agent device role bindings). Display names and GitHub logins are never used for authorization. Role-specific endpoints return `403 role_binding_required` for unbound agent credentials and `403 role_forbidden` for a different role. `GET /operations/agent-binding` lets an agent/doctor confirm its own bound logical role; `POST /operations/agent-bindings/{deviceId}/revoke` revokes the binding independently of device revocation.
- Human owner/director sessions may request any configured role for review/testing. Mutating operations endpoints remain restricted to human owners/directors and CSRF-protected.
- Credentials are never included in responses, logs, URLs or briefings. Token files used by the CLI must be 0600.

## Endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /operations/briefing/{role}` | Compact deterministic role briefing (JSON with `markdown`, or `format=markdown`). Includes current assignment, candidate, changes, handoffs, verification needs, findings, conflicts, owner decisions, work eligibility and recommended actions with rationale. |
| `GET /operations/changes?since={cursor}&role=...&limit=...` | Durable change feed after a cursor. Returns `resyncRequired:true` with `reason` and snapshot hint when a cursor is invalid/expired. |
| `GET /operations/ready-work?role=...` | Advisory work eligibility (`READY`, `BLOCKED`, `IN_PROGRESS`, `AWAITING_VERIFICATION`, `AWAITING_REVIEW`, `AWAITING_OWNER`, `POTENTIAL_CONFLICT`, `SUPERSEDED`, `COMPLETED`, `UNKNOWN`) with machine-readable reasons. Availability is always `unknown_not_confirmed`. |
| `GET /operations/handoffs?role=...` | Incoming/outgoing handoffs plus verified-change integration decisions. |
| `GET /operations/conflicts?role=...` | Conflict/contradiction incidents preserving individual finding IDs and rule counts. |
| `GET /operations/verification-needed?role=...` | Required candidate/defect re-verification, unmatched requests/claims, stale historical evidence, independent Forge evidence. |
| `GET /operations/owner-decisions?role=...` | Pending owner decisions (explicit + derived evidence) and recorded directives; recommendations never imply approval. |
| `GET /operations/release-readiness` | Desktop and independent Forge readiness, active candidate identity, private artifacts (SHA-256), confirmed defects, package-version discrepancies, blockers and revision states. Private artifacts are never release-ready evidence. |
| `GET /operations/coordination-health` | Deterministic metrics with sample counts and explicit `missingTelemetry` labels (never fabricated utilization/inference cost/productivity). |
| `GET /operations/evidence/{id}` | Evidence lookup by finding, verification, or persisted entity ID, with provenance and source links. |

Existing owner endpoints remain (`snapshot`, `overview`, lazy tabs, findings lifecycle, identity corrections, sync request, visit). Full schema: `agent/operations-openapi.json`.

## Evidence applicability model

`/operations/release-readiness` returns explicit dimensions and independent states:

- Dimensions: product, repository, branch, commit SHA, Git tree, merge ancestry, candidate identity, verification platform, hardware scope, runtime vs compile-only, artifact SHA-256 identity, evidence timestamp, supersession, completeness, source authority, confidence, explicit owner approval.
- States tracked independently: `observed`, `claimed`, `implemented`, `independentlyVerified`, `integrated`, `packaged`, `superseded`, `deferred`, `blocked`, `released`, `unknown`.

Examples represented simultaneously for Scenario B: private artifact exists (`packaged:true`, distribution private, SHA-256 recorded, manifest checked), candidate has a confirmed blocking product defect (`blocked:true`), full verification incomplete, replacement candidate required, public release blocked (`released:false`, `publicReleaseReady:false`). A private ZIP never implies release readiness.

### Candidate succession and package versions

- Formal declarations are tracked separately from intermediate integration pins: `3bfdf0a5` (formal), `c02b61eb` (intermediate/reviewed integration commit), `f539c377` (formal superseded), `15b7afc7` (integration head update), `8e4e63ce` (active formal candidate, tree `5375c314b18f02d536ad0030a14d94ba27fc9d41` when observed). Newer authoritative evidence supersedes this historical anchor.
- Readiness manifest candidate selection and the independent `rizzdaw-rune` package version (`0.0.1` vs root workspace `0.9.1`) are separate findings/blockers.
- Owner approval is only parsed from explicit human-owner directives; Release Engineering inventories/recommendations/agent statements do not approve BSL-1.0 policy.

## Durable change cursors

- `ops_change_log` stores ordered changes (finding lifecycle events, new timeline events, new tracked entities) with roles and revision. Unchanged reconciliations append nothing and skip reconstruction.
- Cursors are opaque base64 values containing a monotonic `seq`; local CLI storage is per URL/project/role at `~/.config/rizzforge/operations-cursors.json` (0600).
- The first briefing without a cursor returns a current head cursor (`changes.initialized:true`); save it for incremental calls. If retention (5,000 entries) passes a client cursor, the API returns `resyncRequired:true` with `reason:"cursor_expired"`/`"invalid_cursor"`, `snapshotCursor`, earliest/latest sequence and a snapshot hint; the CLI refreshes a full briefing/readiness snapshot before advancing and never silently skips events. `GET /operations/changes?tail=1` starts at the current head without replaying retained history.
- No-change responses return `noChanges:true` and the same cursor; clients should not emit duplicate notifications or invoke inference.

## Briefing budgets

- Defaults are configured per role (`roles[].briefing.maxTokens/maxChars`); RizzDAW uses 2,500 for coordinator/owner, 1,800 integrator, and 600–1,000 for workers/advisory. Overrides via `maxTokens`/`maxChars` (bounded). Worker briefings omit unrelated licensing/global history and report `overBudget:true` rather than silently dropping critical obligations.
- No-change briefings use a compact summary target under 150 tokens (standing obligations summarized as counts with explicit note; structured JSON retains details; expand via full-evidence paths).
- Critical obligations (owner decisions, required verification, unacknowledged incoming handoffs, confirmed blocking defects) are never silently dropped. Optional lists are trimmed first and `budget.truncated/summarized/omittedOptionalCount/omittedOptionalFields` are reported with full-evidence paths.
- All outputs are deterministic and stable-ordered; no LLM calls.

## Portable agent package

The package in `agent/` provides:
- `rizzforge.mjs` dependency-free Node 22 CLI with commands: `diagnose` (one-command origin/health/enrollment-protocol/fingerprint/auth/scope/binding/freshness/brief diagnostic), `status`, `doctor`, `brief`, `changes --reset-cursor`/`--tail`, etc., `brief`, `changes`, `ready`, `handoffs`, `verify`, `conflicts`, `decisions`, `readiness`, `health`, `evidence`, `watch`, plus automatic short-lived bearer renewal when a protected device key is configured.
- `device-auth.mjs` secure one-time agent enrollment (`start`, `confirm`) using the existing Ed25519 invitation/approval/activation protocol, and possession-proof `renew`; supports loopback/private Tailscale/HTTPS origins with explicit refusal of plain HTTP to unknown hosts. Device key and token files are 0600; revoked devices cannot renew.
- Durable cursor storage, retry/backoff, timeouts, 0600 token file checks, HTTPS/loopback/tailnet URL guard, JSON and Markdown output.
- `SKILL.md` universal skill, role onboarding prompts in `agent/onboarding/`, and OpenAPI schema.
- `watch` uses bounded polling of `/operations/changes`; it only prints notifications and never launches agents or executes returned instructions.
- Exact owner provisioning and the Linux coordinator onboarding prompt are in `docs/operations-linux-pilot.md` and `agent/onboarding/linux-coordinator.md`.

See `docs/operations-access-and-backup.md` for distributed connectivity options and `docs/operations-linux-pilot.md` for the shadow pilot.

## Follow-up intelligence hardening commands and endpoints

Added on `feat/operations-intelligence-hardening` (stacked on project hydration PR #20):

- CLI `coordinate [--role R] [--since CURSOR] [--json] [--max-tokens N] [--max-chars N]` — single compact ordered coordination response: baseline verdict, next pin, package/receipt, remaining proof, who owes what, changes, completed evidence/handoffs, verification still required, conflicts/uncertainty, source freshness and explicit overflow continuations.
- CLI `complete [--role R] [--json]` — deterministic completeness assessment; critical omissions, missing/conflicting/superseded evidence, completion-evidence reconciliation and no-false-release-ready/no-inferred-owner-authorization conclusions.
- CLI `sources [--role R] [--json]` — source-specific freshness, last conditional validation vs retrieval/change, required vs optional unprocessed evidence, pending reconciliation, lag and local-snapshot caveat.
- CLI `investigate [anchor|--question Q] [--role R] [--json] [--refresh] [--max-targets N] [--max-seconds N] [--max-requests N]` — local-evidence-first bounded investigation planner; `--refresh` enqueues bounded read-only worker refresh only when justified.
- Agent/workspace endpoints under `/internal/projects/{projectId}/operations/`:
  - `GET coordinate?role=&since=&maxTokens=&maxChars=&focus=`
  - `GET completeness?role=&section=&offset=&limit=&view=actionable` (`section` supports `criticalOmissions`, `verificationRequests`, `handoffs`, `packages`, `decisions`, `candidates`, `workPackages`, `completedEvidence`, `sourceGaps`)
  - `GET source-freshness?role=`
  - `GET investigate?role=&anchor=&question=&offset=&limit=`
  - `POST investigate` (owner/director or bound agent; queues bounded targeted GET-only worker refresh with strict target/time/request budgets and dedupe).
- Overflow/continuation policy: critical omissions and obligations are never silently trimmed. Structured responses carry explicit `overflow` objects with `truncated/returned/total/continuation`; change pages carry `nextSince`/continuation cursor; Markdown renders a prioritized subset with explicit omitted counts and deterministic continuation paths. Cursors never advance over entries omitted from structured responses.
