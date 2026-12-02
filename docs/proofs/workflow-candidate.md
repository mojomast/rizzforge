# Bounded local workflow candidate

Base `368ab1b2ed2cdf237b703fef68a76f166442bb30`. Scope: A03/R-STU-01/02, A06/R-BOARD-01 and R-MC-01, A09/R-SEC-01 and R-OPS-01, A11/R-MC-02. These are partial acceptance proofs, not release-gate passes.

## Change

Handover used the bare board runway, so it showed untouched cards as `ready` after the window had expired, even though the same window's preview and HTTP claim handler denied new work. Handover now uses the preview's authorization/capacity-aware availability. Response shape, authorization rules, historical claim/fence links, and external-action projection are unchanged. The expiry acceptance case failed with `ready` before the fix and passed with `authorization-gated` after it.

## Shipped HTTP entry point and real PostgreSQL

All four cases launch `apps/api/server.mjs` on loopback with a fresh schema; no HTTP or SQL doubles. The database role is a schema/table owner subject to `FORCE ROW LEVEL SECURITY`, not a superuser and not `BYPASSRLS`. The fixture tests do not represent production migration/runtime privilege separation. Each selected agent is enrolled and activated using the shipped local protocol. Test credentials and per-case setup directories are disposable and not logged; teardown checks captured server output for known fixture credentials.

| Case | Verified | Limits |
| --- | --- | --- |
| [Promotion and semantic graph](../../test/workflow/promotion.test.mjs) | Deterministic fixture proposal needs an authorized apply; the promoted requirement retains the exact source/semantic edge, applies once, and survives server restart with historical receipts. Reverse dependency creation fails without changing state or watermark; a decorative arrow in the same direction does not change compiler waves and the first approved snapshot remains byte-equivalent as parsed JSON. Artifact-scoped answer does not edit the artifact or automatically publish knowledge; separate proposal, ACL, approval and linked supersession are durable. | No browser drag or assistive-technology exercise; no offline CRDT reorder/duplicate proof in this case. Knowledge is project reference guidance, not executable policy. |
| [Grouped blockers and reservation](../../test/workflow/window.test.mjs) | Two enrolled claimants race; one wins. A foreign actor cannot renew the lease or take the parked reservation. Durable checkpoint park frees the same agent to take independent work. Two grouped cases keep distinct blockers. Live DB time exposes a due snooze without mutating; reopen, answer and their retries produce one transition apiece. Implicit project promotion is denied. Restart preserves lease reservation and receipt; resume retains the attempt and advances fence. Stale renewal/submit are denied, even if revision is current. Revoked device cannot replay its successful claim receipt. | The independent lease is aged in SQL to exercise the production expiry comparison without waiting two minutes; window/snooze expiry are not SQL-aged. No provider calls or inference configured; not an independent provider-network monitoring proof. |
| [Tenant switch](../../test/workflow/tenancy.test.mjs) | Alternating sessions on one observed server-side PostgreSQL backend isolate overlapping fixture IDs, project inboxes, note receipts and foreign targets. SSE replay envelopes match the authenticated project. Mismatched Host/Origin and absent CSRF are rejected, including a request carrying a previously valid idempotency key. Unfiltered SQL under a separate max-one pool sees only the current tenant in all three RLS tables, sees nothing with no scope/mismatched scope after a rollback, and uses the same backend PID. | Single-use setup means the second identity is inserted with the production credential writer, not through provisioning. No WebSocket/worker/token issuance/backup audit or full diagnostics review; no production split-role claim. |
| [Windows and handover](../../test/workflow/window.test.mjs) | Real two-wave DAG, overlapping blockers, wave-two denial, known one-minute effort vs unknown-effort item and low-confidence forecast. Three claims including resumed fence consume the budget exactly once. Pause and actual DB-clock expiry deny new work without preventing fenced submission or renewal of already-admitted local work. Handover distinguishes previous fence, expired lease and submission evidence; persisted SSE revisions match the handover watermark, and the expired unclaimed card is authorization-gated. | Local-only profile. Empty external/in-flight lists do not demonstrate provider reconciliation; no registered providers used. Wave two remains blocked without downstream review/settlement; this is not a complete authorization-to-provider-delivery run. |

## Verification

Linux, Node `22.19.0`, lockfile dependencies (`pg` `8.23.1`), PostgreSQL `17.12` on isolated loopback Docker fixture (`postgres:17-bookworm` digest `sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7`). Install both root and planner dependencies for the fixture proposal route. Set the two test variables to the disposable test DB URL (nonprivileged role with schema creation permission) without printing credentials:

```sh
npm ci --no-audit --no-fund
npm ci --prefix apps/planner --omit=dev --no-audit --no-fund
RF_WORKFLOW_TEST_DB="$TEST_DB" RF_DECISIONS_TEST_DB="$TEST_DB" \
  node --test test/workflow/*.test.mjs test/decisions/*.test.mjs test/windows/*.test.mjs test/board/*.test.mjs
```

30 passed, none skipped with both DB options set. `npm run check`: 103 passed, none skipped. Without `RF_WORKFLOW_TEST_DB`, the four workflow tests skip; existing decision SQL tests use `RF_DECISIONS_TEST_DB`. Independent integration/security review and full release gates remain outside this run.
