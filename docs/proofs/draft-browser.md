# T03 collaborative draft browser

Base: `659ed4ca86556bf3e7b4be8d85a901addd5970a4`. Evidence: the `lane/draft-ui` commit containing this file. Scope: the plain-text draft portion of R-STU-01/A03 and its boundary with semantic approval. Implementation and self-review were separate passes; independent integration review is pending.

## Release wiring for the lead

Extend the static allowlist in `apps/api/http.mjs` with `'/draft':'draft.html'` and `'/draft.js':'draft.js'` (GET, HTML and JavaScript respectively, existing CSP/no-store headers). Serve neither `draft-src.js` nor the package dependency trees. In the Studio artifact inspector add an **Open collaborative draft** link to `/draft?projectId=${encodeURIComponent(projectId)}&artifactId=${encodeURIComponent(artifactId)}` using the selected artifact. The draft page links back to `/#studio/{artifactId}`. Both readers and editors can open the page; the server authorizes every read, write and stream. The browser uses the existing internal draft GET/POST, `/internal/session` and authenticated public project event stream; no new API contract is needed.

Add this to `app-build` in the Dockerfile around the existing `COPY apps/ apps/`:

```dockerfile
COPY apps/draft-client/package*.json apps/draft-client/
RUN npm ci --prefix apps/draft-client --include=dev --no-audit --no-fund
COPY apps/ apps/
RUN npm run build --prefix apps/draft-client \
    && cp apps/draft-client/dist/draft.js apps/web/draft.js \
    && rm -rf apps/draft-client
```

The build asserts the pinned server and browser Yjs match (`13.6.33`), bundles with `esbuild@0.28.2`, and enforces a 110 KiB raw bundle ceiling. `apps/draft-client/dist/draft.js` is generated, not tracked; `apps/web/draft.js` is the installed static asset. Keep `apps/planner/node_modules` for the server.

## Behavior and limits

- The native labeled textarea edits `Y.Text('text')`; local text edits are range operations and remote diffs preserve selection using relative positions. Composition defers remote rendering until it ends. Draft text renders only as a textarea value. There is no publication or approval action here.
- Each queue belongs to one page, project, artifact and verified human session. The browser compares workspace/project/actor/device and session-derived CSRF across reads; POST uses the pinned, server-verified CSRF and keeps the same body/key after any attempted send until a durable receipt. Revocation or cookie replacement clears the in-page Yjs doc, textarea and queue as soon as detected. Offline clients cannot detect revocation until they reconnect. No browser persistence is used; reload/close loses edits that have not reached the server.
- A successful reconnect requests a state-vector diff before flushing; matching `artifact.updated` events invalidate the current draft independently of subject revision. Stream errors trigger a diff, throttled resubscription and periodic diff fallback (including when replay returns 410). After initial sync, editing continues during a network interruption; transport failures retry with backoff.
- Bounds: 65,536 UTF-16 units for local input, 64 updates and 128 KiB of raw queued updates, 32 KiB/update, 8 KiB state vector (otherwise fetch a full diff). Large edits use bounded Yjs transactions and are rejected locally if the complete edit would overrun the queue. Unsent updates can coalesce; attempted updates are immutable. Server log and project quotas remain authoritative; a definitive write rejection stops dependent writes and leaves the local text read-only for copying until reopened or access is lost.

## Verification

```sh
npm ci --prefix apps/draft-client
npm run build --prefix apps/draft-client
node --test test/draft-browser/model.test.mjs
npm ci --prefix test/draft-browser
RIZZFORGE_TEST_IMAGE=rizzforge:draft-ui-proof CHROMIUM_BIN=/path/to/chromium \
  bash test/draft-browser/run.sh
```

The browser runner requires an image with the wiring above. It creates a fresh local volume, captures setup material only to a mode-0700 workspace directory, enrolls synthetic participants via the real identity endpoints and keeps cookies and enrollment material in memory without logging them. Use only disposable deployments for this fixture.

- Model tests passed (2): repeated-text edit targeting, UTF-16 and CRLF boundaries, paste budgeting, and duplicate/reversed update replay. Bundle measured 101,406 raw bytes (32,358 gzip bytes).
- Containerized browser case passed on Chrome for Testing headless shell 151.0.7922.34, Playwright Core 1.53.2, host Node 22.19.0, and the image's Node 22.23.5/PostgreSQL 17. The image used the actual runtime entrypoint, server, assets, and data volume; only the two static allowlist entries and Docker build snippet were added in a disposable build staging tree. The two independent Chromium contexts had distinct actors and devices. The case checked keyboard focus and the Chromium accessibility tree, an event-driven state-vector read, concurrent insertions with one peer offline, an ACK dropped after commit and exact retry, recovery after a clean container restart, draft document isolation, unchanged approved snapshot and semantic graph, revocation, and read-only access under a replacement session.
- An available Chromium 138.0.7204.0 binary did not insert text through Playwright, even on an isolated native textarea; no pass claimed for that binary. Manual screen-reader/IME testing, abrupt crash recovery, live stream retention overflow, and deliberate reversal of browser POSTs were not run. Reordered updates are exercised in the model test and [server sync proof](sync.md). This is evidence for draft editing and isolation, not all of A03's semantic graph requirements.
