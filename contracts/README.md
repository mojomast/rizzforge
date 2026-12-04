# rizzforge interoperability contracts

These proposed v1 contracts establish the first client and service boundary. C0 reviews and freezes them before downstream work. [OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html)

- [HTTP operations and schemas](openapi.json)
- [Project event envelope](event.schema.json) and [event fixture](examples/event.json)
- [Compiler input](compiler-input.schema.json), [output](compiler-output.schema.json), [sample input](examples/compiler-input.json), [expected output](examples/compiler-output.json) and [negative examples](examples/compiler-invalid.json)
- Domain behavior in [onboarding](../docs/connect.md), [the Studio](../docs/studio.md) and [execution](../docs/execution.md)

The API transmits UTF-8 JSON and RFC 3339 UTC timestamps. IDs are opaque case-sensitive tokens. Decimal sequence, repository ID and fence strings are compared as integers with arbitrary precision. List cursors are opaque and scoped to actor, filter and collection. Unknown optional response fields may be ignored by consumers. Additive changes and deprecation periods are allowed within v1. Removal, changed meaning, newly required fields and changed progression rules require a new version. The authenticated OpenAPI route serves a bundled description with all schema references resolvable. The checked-in file uses relative schema references for review. Status codes follow HTTP. Report stable machine codes with a sanitized explanation in RFC 9457 format. [Problem Details](https://www.rfc-editor.org/rfc/rfc9457)

## HTTP and authorization

Use a scoped bearer agent credential or human session cookie. Browser writes require a valid CSRF proof. Server policy evaluates exact actor, workspace, project and target before lookup and again before protected async effects. The enrollment namespace is available on isolated ingress with proof validation. The activation route is available on the workspace ingress to authorized network peers and validates its own grant and cryptographic proof. First browser pairing and credential exchange complete the application login under the rules in [connect.md](../docs/connect.md). Browser login, internal worker administration, draft synchronization, UI-specific operations and credential broker internals are outside this public interop baseline. C0 establishes separate contracts for those internals before dependent tickets build them.

| Status | Reason and client action |
| --- | --- |
| 400 | Malformed request. Correct or reserialize. |
| 401 | Invalid or expired credentials. Re-establish identity. |
| 403 | Known operation requires additional grant or eligibility policy. |
| 404 | Missing or foreign-scoped object. Same response prevents enumeration. |
| 409 | Revision, fence, state or idempotency conflict. Refresh and check current state. |
| 410 | Authorized event resume point outside retention. Reload a snapshot. |
| 422 | Valid JSON fails domain rules. Read field codes or conflict details. |
| 429 / 503 | Rate limit or temporary failure. Honor Retry-After and back off with jitter. |

Each POST requires a client-supplied Idempotency-Key. Scope it to workspace, principal or enrollment attempt, operation and normalized target. Bind to the canonical request digest and reject reuse with changed inputs. Successful safe responses may replay for a proposed 24 hours. Reauthorize every replay. Enrollment and credential responses must not be persisted in a general dedup cache. Use encrypted bounded delivery state or same-device recovery. Terminal durable identities such as materialized card IDs retain their own uniqueness independently of HTTP retention. First-time lease expiry, selected versions and evidence references are server responses. Heartbeat cannot renew a stale fence and a replay cannot extend a lease twice.

## Card checkpoints, decisions and submissions

`POST /api/v1/projects/{projectId}/cards/{cardId}/checkpoint` uses `card:claim` and requires the caller's live attempt, exact fence, current revision and current plan. It returns an opaque checkpoint ID without returning its text or changing the lease or revision. Use the ID with `park` under the same fence or attach a verification checkpoint as submission evidence. A same-body receipt replay does not create a checkpoint even if the original lease has since advanced.

`GET /api/v1/projects/{projectId}/decisions/{decisionId}` uses the same project read permission as `listDecisions`. For an answered decision it projects only the selected option ID, the answering human's actor ID and the UTC time in `answer`. The original answer write body and internal inbox metadata are not part of the public projection. Lists and event snapshots may omit this summary; fetch decision detail before acting. Input problems on checkpoint, decision request/answer and submit can include `fields` with a `$`-rooted path, stable code and sanitized correction hint. Unknown input keys and submitted values are not reflected.

Submit without `evidence.mode` to use exact commit evidence. Repository submissions require the full repository tuple and exact lowercase 40-hex head SHA, with unchanged review and merge requirements. Explicit `evidence.mode: "local-only"` excludes commit and repository fields. It closes that attempt in `local_submitted`, an evidence-only state that is not reviewed or settled for prerequisites and cannot be merged or upgraded in place. Detail reads return frozen `requirementIds` for use in either mode.

## Batch input and output

Input arrays for packages, dependencies, resources, ownership paths, requirements, acceptance and capabilities represent sets. IDs and set keys are ASCII, restricted to documented path or token policy. Resource keys and POSIX relative paths must be validated for aliases, traversal and overlap, and the compiler consumes preapproved resource normalization. Unknown durations use null. A gate ID controls the release of following waves. Normalize packages by ID and each set lexicographically, serialize according to RFC 8785, and hash the exact input including titles, verification and handoff. Mutable display overlays and runtime status never enter this input. Output packages follow selection order, wave index starts at 1, and gate IDs are distinct and sorted. Test that lexical traversal from each unvisited package and each dependency finds a stable cycle witness. Successful compile has no runtime side effects. [Canonical JSON](https://www.rfc-editor.org/rfc/rfc8785)

## Resumable project events

In the single-process HTTP profile, successful snapshots and event streams carry `Rizzforge-Event-History` (UUID). Bind a stored cursor or staged snapshot to this identifier; send it on resume/acknowledgement. An authorized mismatch returns `410 resync_required` even if the numeric watermark still appears in range. Restarting the process rotates the history conservatively, including when booting a restored volume. This header is not an authorization credential. An unbound legacy cursor cannot prove continuity across restart.

On `410 resync_required`, `GET /api/v1/projects/{projectId}/event-snapshot` with the same authenticated client. The [snapshot](examples/event-snapshot.json) contains all public board card and decision projections and the decimal `sequence` from the same project row. `"0"` is valid for an empty history. Replace the board cache, invalidate any other cached project resources and only then save the watermark and resume. Re-read other resources through their normal authorized endpoints. An error or incomplete snapshot does not advance the cursor.

Project event sequence increases in commit order. SSE id is the decimal sequence, event is the envelope type, and data contains one JSON envelope. Filter events by authorized project and actor at send time. Gaps due to scope filtering are permitted. HTTP Last-Event-ID resumes after the last consumed sequence, with per-project scope and bounded retention. Send keepalive comments and have the client save cursor only after processing. Duplicate delivery is safe by event ID. Return 410 for an authorized old cursor or produce a supported resync instruction after stream establishment, with no messages once access is revoked. Snapshot resync returns an atomic snapshot watermark to seed stream resumption. Use separate connections or multiplexed cursor protocol only when explicitly versioned. An event signals that current state should be re-read, rather than conveying permission or embedding private content. [WHATWG EventSource](https://html.spec.whatwg.org/multipage/server-sent-events.html)

| Event | Producer and expected consumer behavior |
| --- | --- |
| artifact.updated / spec.approved | Studio or specification commit → update authorized views and impact notices |
| graph.plan.applied | Human application of a reviewed graph plan → reload the committed graph. Subject: proposal ID. The same transaction emits `artifact.updated` for changed artifacts. |
| batch.released | Planning release → refresh eligible card list |
| card.changed | Board lease, park, submit or integration change → refresh ready or active card details |
| decision.changed | Decision transition → update inbox and reevaluate linked parked work |
| authorization.changed | Window or project policy transition → turn off unauthorized wake/claim and refresh |
| merge.changed | Merge service/provider reconciliation → refresh verified outcome and downstream state |

## CLI mapping

The [loopback client](../docs/client.md) maps `whoami`, `projects`, `briefing current`, `cards ready`, `card show|claim|heartbeat|comment|checkpoint|park|submit`, `decision request|show`, `decisions list`, and `events watch|resync` to v1. Mutations use JSON via stdin or approved file. `--json` prints results on stdout and puts redacted diagnostics on stderr. Exit codes are 0 success, 2 usage, 3 auth/access, 4 domain/conflict and 5 transport/service issue. `connect` and `doctor` remain draft interfaces outside this client.
