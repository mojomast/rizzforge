# Contributor Studio chat: C0 fit and C3 island

Scope: client portion of the internal Contributor Studio v1 contract; supports A03 (accessible collaborative interaction) and A04 (explicit Pi and reviewable, sourced proposals). Base `98ad04620acb110946d61764e4b30b7061b7bf0c`. No full acceptance or real-provider claim.

| Check | Expected | Observed |
| --- | --- | --- |
| C0 assistant-ui spike | `useExternalStoreRuntime` with a package message list and composer under the app's exact CSP, no external requests, ordinary keyboard operation | Pass: native textarea via `asChild` avoids autoresize dependency usage; Tab, Shift+Enter, Enter and Space; messages re-rendered, no page errors, zero CSP violations and two same-origin document/module requests. |
| C3 browser with synthetic bridge | Real island, native input, exact closed action bodies, staged recap only, no cross-origin assets | Pass: team vs. Pi, failed-draft preservation, older GET ignored after POST, literal markup, explicit answer choice and revision, team-only while interview active, sourced correction/staging, read-only, 320px reflow and destroy. No CSP violations, page errors or storage; three same-origin document/JS/CSS requests. |
| Shipped browser integration | Browser drives real `#chat` and internal endpoints from the container | See `test/chat-fit/shipped.test.mjs`; separately record production-entry-point run, not inferred from the fixture. |

Fit run: Linux x86_64, Node 22.23.5, assistant-ui 0.15.38, React/React DOM 19.3.1, esbuild 0.28.2 (production, minified ESM), Playwright 1.57.0 and Chromium Headless Shell 143.0.7499.4. Standalone fit: spike 606,977 JS bytes, island 627,079 JS bytes before gzip; shared production splitting changes entry and reachable sizes. No request interception. Evidence is assertion-based with synthetic content; no credentials or browser traces.

```sh
export TMPDIR="$HOME/.cache/rizzforge-contrib/tmp"
npm ci --prefix apps/studio-client --ignore-scripts --no-audit --no-fund
# CHAT_FIT_PLAYWRIGHT: absolute path to Playwright's index.mjs
# CHROMIUM_BIN: absolute path to installed Chromium or headless shell
node --test test/chat-fit/spike.test.mjs
```

Set `CHAT_FIT_NODE_MODULES` only if consuming the integrator's pinned studio-client installation from another worktree. Manual screen-reader checks, real provider credential/availability tests and multi-user deployment evidence are separate release work.
