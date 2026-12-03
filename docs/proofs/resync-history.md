# A08 / R-API-01 — event history continuity across restart

Client lane base: `475743d6552aea9b26acf9c3afc31dae0704895d`. The API dependency is `4d04648` (single-process `Rizzforge-Event-History` on the authenticated snapshot and SSE responses). A watermark identifies a position **within** a history, not the history itself. After a restart, the same authorized workspace and project can have an equal or higher watermark even if their restored contents differ.

- A fresh snapshot fetch stages the history UUID together with the snapshot watermark. Acceptance rechecks access and that exact history, then writes the applied watermark and UUID together in one private atomic cursor update. It does not advance to the recheck's watermark.
- Watch sends both `Last-Event-ID` and the saved history UUID. If the history changed, the CLI requires explicit snapshot recovery and leaves the cursor intact. Missing or malformed history on a successful response is an error before the CLI delivers snapshot or event data. Legacy plain cursors and acknowledgements cannot be reused; fetch and apply a fresh snapshot to migrate. See the [agent recovery workflow](../../agent-skill/rizzforge/references/collaboration.md).

## Verification

Debian 13 Linux, Node.js 22.19.0, Docker Engine 26.1.5. The production target uses the [Dockerfile's pinned Node 22 and PostgreSQL 17 image digests](../../Dockerfile).

```sh
node --test test/client/cli.test.mjs
bash test/interop/run.sh
```

- **Synthetic CLI (12 passed):** equal and higher replacement watermarks cannot validate a stale receipt or resume a saved cursor; even erroneous 200 responses with a different, absent, malformed, or repeated history header are refused without delivery or writes. Plain legacy files cannot start a stream (including with `--after`), and a new explicit acknowledgement migrates the cursor. Existing access, cursor isolation, and output failure cases still pass.
- **Production Docker fixture (1 passed with `4d04648`):** the [interop test](../../test/interop/interop.test.mjs) restarts the container using the same volume, project, and agent. The pre-restart receipt and cursor have the same sequence as the post-restart snapshot. Both fail with HTTP 410 at that sequence and again after a new event advances history. Neither file changes. The stale UUID yields `resync_required` only after authorization (anonymous and out-of-project requests get 401 and 404 without history headers). Applying a fresh snapshot after restart lets the CLI resume at its first following event.

This deliberately exercises a real process restart with preserved data, not a database rollback. The process UUID is conservative on every supported API restart; this fixture does not prove live replacement of storage while an API process remains running, multi-process operation, or full A08 release readiness. The runner uses only disposable synthetic data and scans CLI output and container logs for fixture secrets; no provider, browser, or published agent distribution was used.
