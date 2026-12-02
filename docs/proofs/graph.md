# Graph authoring (T03/T05)

Base: `a0e56913b64f9270a133d8f1b66f5dab0ded956a`. Lane: `lane/graph`. Scope: A03 and A05 portions of R-STU-01/02, R-SPEC-01, R-PLAN-01. Evidence: the lane commit containing this file and [graph tests](../../test/graph/graph.test.mjs).

## Internal integration

Serve `/graph.html` and `/graph.js` from `apps/web/`. Link to `/graph.html` from Studio. The page reads the authenticated `/internal/session` and `/internal/projects/:id/view` and posts to `/internal/projects/:id/graph`. Route the POST to `studioGraph`; dispatch to `graph(ctx)` and combine `authorizeGraph(ctx)` with the existing transaction authorization hook so authorizations also run before receipt replay. Existing identity, origin/CSRF, body size, idempotency, and project row locking apply. No public v1 contract changes.

The write boundary is human owner or director with `workspace:read` and `plan:edit`. Every payload includes `action` and integer `expectedRevision` (the latest view revision):

| Action | Other fields | Effect |
| --- | --- | --- |
| `createArtifact` | `type`, `title`, `text`, `work` only for `work_package` | Create a note, requirement, acceptance criterion or package with a server-issued ID. |
| `updateArtifact` | `artifactId`, `title`, `text`, `work` only for `work_package` | Update content and bump the artifact revision without changing type, ID or provenance. |
| `addEdge` / `removeEdge` | `type`, `from`, `to` | Add/remove a typed link between two artifacts in the same project. |

Package `work` fields: `priority`, `verification`, `handoff`, `ownedPaths`, `resources`, `capabilities`, `effortMinutes`, `gate`. A package `implements` a requirement and an acceptance criterion `verifies` a requirement; newly authored packages derive compiler requirement IDs and the union of matching acceptance IDs from those links. Add at least one of each before compiling. `depends_on` goes from dependent package to prerequisite. `derived_from` goes from requirement to note and updates requirement provenance. `decorative` may connect two distinct artifacts of any type and does not affect trace references or waves. Any accepted edit changes the graph revision and draft digest (including decorative edits); historical approved bytes remain unchanged. Older fixture packages keep their explicit requirement and acceptance metadata. Gate keys are compiler labels, not artifact IDs.

## Verification and gaps

Node `22.22.0`, Linux, lockfile dependencies: `npx --yes node@22.22.0 --test test/graph/*.test.mjs` (3 passed). Domain path starts from an empty project, never seeds a sample, authors linked requirements and packages, approves a digest, compiles with the real planner, releases idempotently at the board reducer, and verifies that the next wave is blocked. The tests check stale revisions, invalid types and bounds, project/scope/role isolation, mutation-free rejection, multi-hop cycles, decorative links, and immutable approved bytes.

Lane scope is revision-controlled graph authoring. Full A03 convergence/restart, workshop dissent, visual drag proposals, impact diffs, and assistive-technology testing are not covered here. Domain tests do not prove HTTP wiring, browser UI, durable replay, or simultaneous release; run those acceptance portions from the integrated entry point. Independent integration/security review pending.
