# A08 / R-API-01 — agent cursor recovery

This is the local, authenticated CLI recovery slice of A08. Client base: `368ab1b2ed2cdf237b703fef68a76f166442bb30`; verified with the integrator's snapshot endpoint and bindings at `1f1a98c7f20c2b4937cd6e38e6dcd44dca4f23d0` plus this lane's client and tests. The tracked endpoint is `GET /api/v1/projects/{projectId}/event-snapshot` (`workspace:read`). Its watermark is a canonical decimal **string**, including `"0"`, so the CLI can preserve sequences beyond JavaScript's safe integer range.

After a 410, `events resync` prints the validated snapshot and stages an acceptance digest privately without changing the cursor. The caller must replace cached cards and decisions, invalidate other cached project resources, and persist any required downstream state; only then should it pass that digest to `events resync --accept`. Acceptance checks the caller's current project access and saves the watermark of the applied snapshot, not the newer watermark it may see during reauthorization. Watch resumes without an override. Use one consumer per scoped cursor directory; stdout delivery by itself is not a durable application acknowledgement. See the [agent workflow](../../agent-skill/rizzforge/references/collaboration.md).

## Verification

Run from an integrated checkout using Node.js 22.19+:

```sh
node --test test/client/*.test.mjs
bash test/interop/run.sh
```

Local environment: Debian 13 Linux x86_64, Node.js 22.23.5 and Docker Engine 26.1.5, using the repository's pinned Node 22 and PostgreSQL 17 production-image bases. The image runner builds the production target, enrolls disposable agents in a loopback-only workspace, and captures and scans CLI output and container logs for fixture secrets without printing them.

- **Synthetic (10 tests):** plain watch gives 410 without fetching a snapshot or changing the cursor. Fetch or acknowledgement output failure, invalid snapshot content/scope, denied access, stale acknowledgement, and attempts from another project or principal leave the cursor unchanged. A valid acknowledgement seeds the exact watermark; the next invocation emits only the next new event. Empty-history `"0"` also resumes.
- **Production image (1 test):** an enrolled agent encounters HTTP 410 with a future stored cursor; no owner-only snapshot is used for recovery. The agent fetches the public Card and Decision projections, accepts the checked state while a new event is pending, and resumes through the normal watch cursor. The read-only agent can fetch its own snapshot but cannot accept another principal's receipt. Anonymous, revoked, and out-of-project snapshot access are denied. The [image fixture](../../test/interop/interop.test.mjs) uses only synthetic project data.

The live fixture induces 410 with a future cursor; retention-age expiry was not separately induced. This is not a published companion, two-host Tailcat, independently reviewed release candidate, or full A08 release proof. No remote providers, publication, or provider writes were used.
