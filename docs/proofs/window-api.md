# T07 — public window API adapter

Lane `lane/window-api`, base `bb1ed8f77f482b99ef7a460e0b9b5d588f58c4d3`. Scope: local implementation portion of R-MC-02 / A11. Changed paths: `apps/api/windows/http.mjs`, `test/windows/http.test.mjs`, and this proof. Reducer details: [T07](t07.md).

## Host integration

Import `{ resolveWindowHttp, authorizeWindowHttp, windowHttp }` from `./windows/http.mjs` in the local server. The public POST routes already resolve through the tracked OpenAPI. Match `resolveWindowHttp(req, url) ?? resolve(req, url)` to also serve these authenticated GETs (human owner/director with `workspace:read`):

- `/internal/projects/{projectId}/windows/{windowId}/preview` — stored scope, policy status, current blockers and low-confidence forecast.
- `/internal/projects/{projectId}/windows/{windowId}/handover` — stored scope, counted attempt/fence links and evidence, blockers and event watermark.

After the host authenticates the live credential, enforces project/scope/CSRF, and starts its C0 transaction, compose the hooks with existing ones:

```js
const value = await runDomain(c, async ctx => {
  verifyRelease(ctx);
  const result = await windowHttp(ctx) ?? await handleDraft(ctx) ?? await work(ctx)
    ?? await studio(ctx) ?? board(ctx);
  if (result === undefined) fail(501, 'capability_unavailable');
  return result;
}, ctx => {
  authorizeWork(ctx);
  authorizeWindowHttp(ctx);
});
```

Do not add a second board claim hook. `windowHttp` owns agent `claimCard` first execution (admit → board → count). Authorize on every call, including replay. C0 looks up the receipt before the handler; a replay returns the original response without granting a lease, spending budget, or staging events again. The project lock, DB clock, mutations, events and receipt remain in the same transaction. Keep host response validation inside that transaction. The shared router and server wiring are integrator-owned.

## Local policy and mapping

- Create/pause implement the OpenAPI `AuthorizationWindow` shape and require a human owner/director with `workspace:read`, `window:authorize` and `batch:release`. Create allocates the ID on first execution. Pause uses the current revision, including increments from counted claims. Requests are validated before dispatch; the adapter also validates the mapped public responses.
- The built-in local profile supplies policy version `1` for the board-selected plan for the current approved specification. A supplied `policyVersion` must match live server policy; the request cannot install it. An explicit operator policy takes precedence and must bind every selected package to `null` and allow local work through the requested end. Replacing the policy source does not reauthorize prior grants. Create selects only materialized batches from that plan, freezes their package scope and derives the concurrency cap from plan slots, selected agent count and claim budget.
- The adapter selects live eligible identities with a transaction-local joined PostgreSQL query: same workspace/project, agent role `implementer` or `contributor`, non-revoked actor and activated, non-revoked device. The device can refresh its short-lived credential later; each claim requires host authentication again. Empty agent scope is a manual window. All repository selections and `conditional` merge mode are rejected in this profile. `none` and `manual` are stored and echoed; neither grants a provider effect.
- Legacy supervised agent claims are available in the local board profile only while no window history, explicit window policy or provider projection has been configured. There is no caller override. Once configured, missing current authority, inactive windows, non-local scope, stale policy, unselected agents/batches, and exhausted budgets deny first-execution claims. Pause and expiry preserve existing board leases and evidence.

## Evidence and limits

Linux, Node v22.19.0: `node --test test/windows/*.test.mjs` — 11 passed (five adapter tests and six reducer tests). The adapter tests exercise the tracked route validators, real board and reducer handlers, `runDomain` with a simulated SQL client, identity query scope/filtering, post-mutation rollback, C0 receipt replay, and paused handover. They do not certify a running PostgreSQL instance, concurrent lock behavior, or the shipped server entry point. A11 therefore remains partial: run shipped HTTP/live identity, race and event-history checks after wiring; provider reconciliation, UI, and public stop/resume remain outside this proof. No provider effects were performed.
