# A08 — local CLI interoperability proof

**Pass: local source CLI on a real production image. Blocked: released companion and two physical hosts.** Scope: A08, R-API-01 and the local agent-enrollment portion of R-ONB-02. Base: `3e32608acae7b6ca058a41001fca42fe9b86ef81`. Evidence: the `lane/interop` commit containing this proof. The lane author implemented and reviewed the fixture; independent review is pending.

## Reproduce

From the checkout on a POSIX host with Node.js 22.19+, Bash, curl and Docker:

```sh
bash test/interop/run.sh
# Or supply a production image built from the matching source:
RIZZFORGE_TEST_IMAGE=rizzforge:interop-3e32608 bash test/interop/run.sh
node --test test/client/*.test.mjs
```

The [runner](../../test/interop/run.sh) builds the Dockerfile's `production` target by default, binds the service to loopback, and creates a disposable container and data volume. It removes those resources and the private temporary directory on exit. The [integration test](../../test/interop/interop.test.mjs) launches `packages/enroll/agent.mjs` and `packages/client/rizzforge.mjs` as host processes, against the image's actual HTTP server and PostgreSQL. It needs neither rizzstack nor host npm dependencies and uses no provider credentials. Setup and enrollment material stay in process memory or private files. Child output and Docker logs are captured without printing them; the test checks them for known fixture secrets.

Observed on Linux x86_64, Docker Engine 26.1.5, host and image Node.js 22.23.5, and image PostgreSQL 17.12. Local production image ID: `sha256:fd0502403879f36e64527265c1477320b7ac2d58218317ffc5371f654e0245b9`. The default-build and supplied-image runs both passed (one live integration test each). The separate synthetic CLI suite passed 8/8.

## Verified against the image

| Check | Expected and observed |
| --- | --- |
| Source enrollment and file bearer | The owner issues an invitation and a separate approval receipt bound to the pending device fingerprint. Both a scoped implementer and a read-only observer complete local agent enrollment. The source helper writes owned mode-`0600` bearer files. The CLI reads the path; changing the implementer file to `0644` yields exit 3. |
| Authenticated discovery | `whoami` reports v1 and distinct agent principals and devices in the fixture workspace, with role-appropriate scopes. `projects` returns the permitted project. The authenticated OpenAPI 3.1.1 document matches the tracked C0 contract with three referenced schemas bundled inline; unauthenticated retrieval returns 401. `briefing current` and `cards ready` match the approved and released fixture. |
| Claim, comment, and replay | The observer receives 403/exit 3 for claim and comment. The implementer receives a fenced attempt and an attributed comment. Retrying each exact input with its original key returns the original JSON and does not advance the event watermark. Changing a comment under that key returns 409/exit 4. The card still has the original active attempt. |
| Scoped SSE and reconnect | The first CLI watch prints and stores the claim event; a new process resumes without `--after`, prints the next committed event (the comment), and advances the private cursor. Both event envelopes match the workspace, project, card, and actor. A second principal sharing the cursor directory gets a separate cursor. |
| Invalid cursor and resync | Malformed raw `Last-Event-ID` is rejected by C0 with 400. A malformed CLI `--after` yields exit 2; an out-of-range numeric value yields 400/exit 4; an in-range but future cursor yields 410/exit 4. None advances the stored cursor. A fresh authorized **internal owner Studio** snapshot supplies the fixture watermark: `--after` skips an intervening event and saves the next event after the snapshot. |
| Access denial | Anonymous SSE and revoked bearer SSE are denied with 401. The CLI maps an out-of-scope project path to 404/exit 3 without saving a cursor. Revoked CLI reconnect and access to an existing write receipt fail with 401/exit 3; the prior cursor is unchanged and the observer remains authorized. |

## Release gaps

- **No released companion and no physical two-host run.** This is source enrollment and source CLI on one host with local transport; published skill/package onboarding, signed distribution, and Tailcat direct/relay admission are unverified. Full A08 stays blocked pending that evidence.
- The fixture denies a different project path, not a second provisioned workspace or project. It checks revoked reconnect, not cutoff of an already-open stream.
- The live 410 is triggered by a future cursor, not by aging past server retention. The public v1 API has no snapshot/watermark endpoint for an agent to recover independently; the owner Studio snapshot used here is fixture-only. Unsupported server version and exact resume-header forwarding are covered by the separate synthetic CLI suite, not independently induced or captured on the live image.
