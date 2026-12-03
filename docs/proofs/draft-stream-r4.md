# A03 / R-STU-01 — draft event recovery

Base: `c6d514e4c54cd47ecf6fba414a5c6945871e016d`. Evidence applies to the lane commit containing this document. This fixes the [round-three retention finding](terra-round3.md) for the collaborative text draft only; it is not all of A03 or release approval. Implementation and local verification were separate passes; independent integration review is pending.

The draft page takes an authenticated project event snapshot, then re-reads the draft via its existing Yjs GET before adopting the snapshot watermark. The snapshot's board payload never hydrates the draft. The fetch stream sends both `Last-Event-ID` and `Rizzforge-Event-History`, tracks all consumed project events, and uses matching artifact events to invalidate the draft even if the artifact's semantic revision did not change. A 410 or changed history invalidates only the stream checkpoint. Catch-up merges into the existing doc and leaves the queue and any attempted POST body/idempotency key intact. A retired stream cannot mutate the current checkpoint or clear access. Stream EOF prompts an immediate session recheck; explicit access denials and a changed pinned session clear draft data. Polling remains a fallback, not the primary update path.

## Reproduce

```sh
npm ci --prefix apps/draft-client --no-audit --no-fund
npm ci --prefix test/draft-browser --no-audit --no-fund
node --test test/draft-browser/model.test.mjs
docker build --target production -t rizzforge:draft-stream-r4 .
mkdir -p "$HOME/.cache/rizzforge-round4/tmp"
TMPDIR="$HOME/.cache/rizzforge-round4/tmp" CHROMIUM_BIN=/path/to/chrome-headless-shell \
  RIZZFORGE_TEST_IMAGE=rizzforge:draft-stream-r4 bash test/draft-browser/run.sh
```

The test uses the production image and entrypoint, a disposable container and dedicated volume, a random loopback port, and a private temporary directory (including Chromium profiles). It uses two separate Chromium contexts and synthetic identities. No credentials, browser traces, screenshots or provider writes are evidence artifacts. Versions: Linux x86-64 `6.12.113+deb13-cloud-amd64`, Docker Engine `26.1.5+dfsg1`, host Node `20.19.6`, image Node `22.23.5` and PostgreSQL `17.12`, Chrome for Testing headless shell `152.0.7977.30`, Playwright Core `1.53.2`, Yjs `13.6.33`.

## Results

- Production image `sha256:8306d1d20e7593ed5599e4cb43203702277c5effd31a3e3ccb998277384ac11c`; bundled draft asset **103,559 bytes**, below the 110 KiB ceiling. Model tests **2/2**; browser journey **1/1** (~30 seconds).
- Both browsers opened at a real snapshot watermark. An unrelated note advanced the resume cursor, and “Sync now” replaced the active reader and resumed on that cursor without taking another snapshot. After 1,001 further authorized note commits, the unbound HTTP request and the offline browser's bound expired cursor both received real 410 responses. A fresh page above retention and the existing offline editor both subscribed at the new snapshot watermark; the editor's queued edit remained visible and committed only after writes resumed.
- A clean container restart on the same volume preserved the numeric watermark but changed its history. The browser received 410 on the pre-restart binding and reopened against the new history without reloading. Peer updates before, after retention recovery, and after restart each caused an incremental draft GET and rendered before the next unmodified 12-second fallback tick.
- Concurrent edits converged, a deliberately dropped ACK retried the exact key/body, and the approved snapshot did not change. Offline editor revocation and cookie replacement cleared unsent text without writing it. Revoking the online read-only observer cleared the page before its next poll. The browser also checked native focus order and Chromium accessibility labels.

No manual screen-reader/IME run, abrupt-crash recovery, remote deployment or hosted CI run is claimed. The two-context test is separate from `test/ui/redesign-e2e`.
