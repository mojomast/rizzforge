# Contributor project map: package fit and island evidence

Scope: G0/G1 worktree from `98ad04620acb110946d61764e4b30b7061b7bf0c`, using the [canvas interface](../../contracts/contributor.md) frozen at contract commit `f2ddcb3`. No global UI, app build, dependency manifests or server changes in this worktree.

## Package fit

- The initial isolated probe ran on React/React DOM `19.2.7`, React Flow `@xyflow/react@12.11.1`, Dagre `@dagrejs/dagre@2.0.4`, and esbuild `0.28.1`. The final probe and component tests below reran at the integrator's pins: React/React DOM `19.3.1`, React Flow `12.12.1`, Dagre `3.1.4`, and esbuild `0.28.2`. Dagre resolves Graphlib `4.0.8`; React Flow resolves `@xyflow/system@0.0.84` in this probe. React Flow and Dagre declare MIT; final built-input notices and verified package integrity are owned by the production build / lockfile, not this standalone fixture.
- Linux `6.12.113+deb13-cloud-amd64` x86-64, AMD EPYC 7742, Node `22.23.5`, Playwright Core `1.57.0`, Chromium Headless Shell `143.0.7499.4`. Viewports: `1280×900` and `375×900`, in isolated contexts. Browser evidence is headless Chromium only.
- The runner reads and serves the exact policy from `apps/api/server.mjs`: `default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`. Two DOM nodes and a visible SVG relationship render; the viewport responds to zoom under CSP. No CSP violations, external network attempts, or page JavaScript errors. The built-in attribution is present; its external link is not a runtime fetch. No added fonts or other remote assets. Native inline styles set by the renderer via CSSOM worked without adding `unsafe-inline`.

| Standalone minified fixture bundle (includes React and React DOM) | Raw bytes | gzip bytes |
|---|---:|---:|
| Package spike JS | 460654 | 147689 |
| Package spike CSS | 15911 | 2691 |
| Map island JS, including synthetic bridge | 476279 | 152930 |
| Map island CSS | 19102 | 3587 |

These are standalone fixture totals, **not** the shipped split build, shared bundle increment, or image size. Production asset allowlist, split chunks, third-party notices, and Docker image SHA are separate G0/G4 checks.

## Behavior checked

- Layout unit tests: canonical ordered geometry and arrangement bytes after permutation/metadata edits; fixed `216×88` cards; no mutation of input, no moved pin, 4 px quantization, collision avoidance against pins, idempotent result after applying the plan, and prerequisite-first left-to-right Dagre rank. Server-projected positions are used as-is; stable ID cells are a fallback for fixtures with omitted positions, with canonical collision probing. Dagre never runs during snapshot refresh. Preview is explicit and invalidates when graph or presentation revision changes. The client limits explicit synchronous arrangement to 256 nodes and rejects out-of-bounds moves rather than submitting invalid geometry.
- Browser island fixture: click/keyboard outline and title search, Studio source jump, dependency focus, no viewport or geometry shift on metadata refresh, discarding an in-flight stale GET, arrange preview without a write followed by CAS commit with the pin excluded, typed proposal payload keeping recorded dependency endpoint direction, narrow layout without horizontal page overflow, dynamic read-only controls, wipe on denied access, and unmount subscription cleanup. Server permissions and terminal conflicts remain authoritative. The sketch's eligible undo is not exposed as a map undo.
- Not run here: shipped Docker/real-session G0, S1 authoring and cycle rejection through the graph service, S2 restart/event retention/two authenticated actors, S4 Pi orchestration, S5 performance at scale, screen-reader speech, or live-provider checks. The fixture's two contexts are not two authenticated actors. Hand off these checks to integrated verification.

## Reproduce

Use the integrator-installed `apps/studio-client/node_modules` for the unit test and isolated probe dependencies for browser verification. Use a disposable prefix and the installed Chromium Headless Shell executable as `CHROME`.

```sh
export MAP_SPIKE_DEPS=/tmp/opencode/rf-map-fit
npm install --prefix "$MAP_SPIKE_DEPS" --save-exact --no-audit --no-fund \
  @xyflow/react@12.12.1 @dagrejs/dagre@3.1.4 react@19.3.1 react-dom@19.3.1 \
  esbuild@0.28.2 playwright-core@1.57.0
# Install Chromium with playwright-core's CLI if not already installed.
# Set CHROME to the resulting chromium_headless_shell executable.
node --test test/contributor-map-unit/*.test.mjs
node test/contributor-map-unit/spike.mjs
node test/contributor-map-unit/spike.mjs --island
```
