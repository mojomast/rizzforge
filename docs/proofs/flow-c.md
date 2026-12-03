# Mission Control live-event resilience: shipped Docker browser proof

**Resolution:** All three flows passed on the combined Docker app at `b86460e68582fd9359fb617901150e5d59b6f849`. A disconnect preserves unsent input. On a real revoked-credential 401 the integrated regression instead requires the entire private workspace, text and write controls to be cleared, per the backend handoff. The remaining text records the baseline diagnosis and preliminary results.

Base: `c6d514e4c54cd47ecf6fba414a5c6945871e016d`. Build from the local worktree's production Dockerfile, not a dev server. Baseline image `rizzforge:flow-c6d514e` (`sha256:52c1ffd377154ac7ad21d62466c1629bd63ab9cfa891ab5e6771d905210d3bba`), Docker 26.1.5, Node 22.23.5 (copied from the image for the host test runner), Chrome Headless Shell 152.0.7977.30, Playwright Core 1.53.2, axe-core 4.10.3. Fresh loopback port, UUID-named container and volume per journey; restart reuses that journey's volume. No screenshots, response bodies containing credentials, or page dumps were collected.

```sh
docker build -t rizzforge:flow-c6d514e .
export REDESIGN_IMAGE=rizzforge:flow-c6d514e
export REDESIGN_PLAYWRIGHT="$HOME/.cache/rizzforge-round3/check/test/a03-workshop/node_modules/playwright-core/index.mjs"
export REDESIGN_CHROMIUM="$HOME/.cache/hyperframes/chrome/chrome-headless-shell/linux-152.0.7977.30/chrome-headless-shell-linux64/chrome-headless-shell"
export REDESIGN_AXE_JS=/tmp/opencode/rizzforge-axe-final/node_modules/axe-core/axe.min.js
export TMPDIR="$HOME/.cache/rizzforge-round4/tmp"
node --test --test-name-pattern='Flow C' test/ui/redesign-e2e.test.mjs
node --test test/ui/redesign-e2e.test.mjs
```

## Baseline and fixture repairs

- Host Node 20.19.6 did not complete an early readiness `fetch`; the unchanged run cancelled. With the image's Node 22 and after checking the fixed name, volume and loopback port were unused, the unchanged test ran through to `sub1 failed: 409` when the enrollment race did not trigger.
- In a redacted live diagnostic of the race, `GET /internal/enrollment-attempts` was HTTP 200 with `{ items: array }`, zero rows, and a zero-length string in the browser fingerprint element. A visible confirmation form is not evidence that the asynchronous enrollment finished. The test now waits for the browser's 64-hex fingerprint and finds the pending attempt by invitation ID and independently displayed fingerprint.
- The blocking decision advances the marker card revision. The agent now reads the current revision before its initial submission rather than reusing the earlier claim's revision. The same attempt and fence are still required.

## Coverage and limits

- Real local HTTP authenticates the distinct owner and reviewer browser sessions and the agent. The test verifies distinct actor IDs, matching workspace/project grants, and role/scope differences; it checks the reviewer's 403 on the owner's decision mutation and a successful owner mutation against the same revision. Maya's own cookie and CSRF perform changes while the owner browser is offline; a second tab sharing the owner cookie would not satisfy this proof.
- Chromium offline emulation and a browser route abort simulate interruption; actual reconnect reads the shipped API and restores the view without reloading. `docker restart` triggers a real HTTP 410 from changed history. Overriding the request's cursor to `999999` is synthetic input, but the 410 response is real. Retention is separate: 1,001 authorized HTTP comments advance the same-history stream beyond the unmodified browser cursor, yielding a real `410 resync_required`, a fresh snapshot and an intact unsent draft. Neither server responses nor persisted state are manufactured for retention.
- The test preserves an unsent decision direction across offline/reconnect/restart; a changed revision disables submission pending fresh review. A real agent resubmission updates a distinct reviewer's displayed head without reload and preserves unsent findings until fresh confirmation. Local acceptance, merge authorization and provider observation are checked separately.
- The missing merge-intent lookup is a real 404 with a request ID. The `merge.changed` frame and the reconciling intent response are **both** Playwright fixtures; this checks the browser's lookup and non-terminal rendering, not live GitHub, broker reconciliation or provider writes. CSS viewport widths are reflow proxies for zoom, not manual browser zoom or screen-reader testing.
- The authority-loss regression revokes the exact reviewer's device from the still-authorized owner session, expects a real reconnect 401 and revoked-session banner, and requires the unsent findings to remain copyable without an enabled submission control.

## Results

On the baseline image before adding the final revocation assertion, the all-flow run passed A and C; B failed its existing `board-with-superseded` axe assertion (partially obscured `.muted:nth-child(4)` span). No a11y exceptions were added. This is scoped local browser evidence, not the complete release gate or a live-provider test.

With the revocation regression enabled, baseline Flow C reached the real 401, confirmed that the owner remained authenticated, displayed the reviewer session-expired banner and preserved the draft. It failed the final authority assertion: **Record local review was still enabled**. The server denied the revoked session, but the browser continued offering an action the user was no longer authorized to take. The regression remains enabled for the UI fix.
