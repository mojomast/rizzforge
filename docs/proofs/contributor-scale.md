# S5: Project map performance on the shipped image

This proof covers [S5 · Fit at scale](../graph-canvas-plan.md) for `rizzforge:contrib-map-edge-s5-v1`, source `4140a0edb17052b580dec6ffeed97bb59dcfad8b`, image `sha256:b4e7b97152929d444b73b4bbc7473b5b05945194fff9cd9f339bb5fd908d7262` (linux/amd64). It does not qualify Sketch performance: each project has **zero sketch elements**, and Sketch is not opened during the runs.

## Setup and measurement

- Reference VM: Debian GNU/Linux 13.8 (trixie), Linux `6.12.113+deb13-cloud-amd64`, x86-64 KVM guest, 4 vCPUs exposed as AMD EPYC 7742 (1 thread/core), 16,383,852 KiB RAM. Docker Engine `26.1.5+dfsg1`; the runner uses Node `22.23.5`. Docker and both browsers share this machine; it is not an isolated lab host. No network or CPU throttling was applied by the harness.
- Playwright Core `1.57.0`, Google Chrome for Testing Chromium Headless Shell `143.0.7499.4`, headless, `1440×1000` CSS pixels at DPR 1; `--no-sandbox --disable-dev-shm-usage` on the disposable machine. Two independent Chromium processes operate as two real authorized human principals (setup owner and enrolled contributor with separate session cookies). Loopback-only Docker port. No resource interception, mocked responses, in-app timing hooks, or remote provider writes.
- Each fixture is provisioned in its own UUID-named container and volume. Real setup, enrollment, sample, approval, compiler, board, decision, and scope-checked graph writes create a synthetic project with one open decision blocking a released card. Additional work packages and an acyclic set of `depends_on` edges pad the **rendered projection** to the exact node/edge count, inclusive of synthetic root, brief, and real approval/board nodes. No DB bypass. Authenticated GETs must return the exact projection size and the `blocked` card / `open` decision statuses.
- **First interactive view** measures navigation time origin until the default branch has a viewport transform, a zoom control, the exact expected node count, and the exact projected edge ID set with SVG path data. Readiness must still hold after two `requestAnimationFrame` callbacks. A real click then verifies the view responds by expanding to the same edge-qualified readiness for Show all. The row for Show all from navigation includes the automation click between views; the separate expansion row starts at the trusted click event. Five simultaneous cold-context pairs per size, no browser HTTP cache or storage from previous samples (apart from reinjecting the session cookie); browser processes and server remain warm. This is an operational TTI proxy, not Lighthouse TTI or an exact presentation timestamp. Completeness is for mounted SVG paths; the viewport can clip offscreen paths by design.
- **Pan and zoom** are trusted mouse drags on the pane and trusted zoom control clicks in the full view. The timer starts from the browser input timestamp and ends after the viewport transform first changes and a subsequent frame callback fires. This includes input dispatch/renderer work, but not completion of the zoom animation. 20 per gesture per browser, measured serially with both sessions open.
- **Affected update** starts immediately before a real same-origin graph re-title POST in the owner browser and ends after the changed title appears and the full graph reaches the same edge-qualified readiness, independently in the owner and contributor browsers. The browser clocks are based on `performance.timeOrigin + performance.now()` from the same machine. Twenty serial edits per size via the live event path; no explicit refresh or route reload. Captured POST RTT is a separate diagnostic. Node coordinates must stay byte-for-byte equal.
- **API read** is authenticated loopback canvas GET wall time including reading and parsing the complete response body. 20 reads per size after seeding, prior to opening the browsers. All p95 values are nearest rank (`ceil(0.95 × n)`); for 10 cold loads this is the maximum. Timings are wall-clock milliseconds, not trimmed or normalized.

## Results

| Metric (ms, p50 / p95) | 30 nodes / 50 edges | 150 nodes / 250 edges | n per size |
|---|---:|---:|---:|
| First interactive branch proxy | 519.4 / 732.6 | 476.4 / 636.0 | 10 |
| Navigation to Show all proxy | 752.9 / 1017.8 | 831.7 / 1174.8 | 10 |
| Show all click to full view proxy | 123.3 / 204.1 | 244.3 / 452.0 | 10 |
| Pan (full view) | 27.3 / 32.3 | 21.7 / 30.7 | 40 |
| Zoom (full view) | 28.6 / 31.2 | 29.4 / 37.0 | 40 |
| Affected title, author browser | 691.9 / 726.0 | 694.0 / 784.0 | 20 |
| Affected title, contributor browser | 691.9 / 738.5 | 498.1 / 545.7 | 20 |
| Graph mutation POST RTT | 11.5 / 19.6 | 17.7 / 34.3 | 20 |
| Canvas GET + parse | 5.7 / 6.6 | 9.3 / 12.7 | 20 |

Uncompressed canvas JSON sizes: 11,395 bytes and 55,253 bytes, respectively. Production runtime: Node `22.23.5`, PostgreSQL `17.12` (`17.12-1.pgdg12+1`). Both sizes in the completed run recorded zero CSP events, CSP console messages, page exceptions, and external page requests. The CSP header was checked on every sampled page. No geometry changed during the metadata edits. Full sample arrays are in [reference-results.json](../../test/contributor-scale/reference-results.json).

At 150/250, pan `30.7 ms` and zoom `37.0 ms` p95 were below the proposed `100 ms` target. The edge-qualified default first-view proxy (`636.0 ms` p95) and navigation to full view (`1,174.8 ms` p95) were below the proposed `2,000 ms` target in this completed run. S5 does not set an affected-update latency target. The update includes the production SSE polling loop (700 ms) and client refresh debounce (120 ms); it is not equivalent to isolated renderer time. Earlier attempts on this same image did not finish: readiness timed out at the unopened lazy island (`island: true`, no rendered map or canvas response, document/session/project/view and requested assets HTTP 200). The cause of that intermittent startup failure is not established; it is distinct from the pre-fix case of a mounted map missing some or all edges. No timeout was relaxed and no samples were retried within the final measured run.

### Relationship completeness and finding blockers

The pre-fix image `sha256:52cd2f88583973b728f7076d07a3c009355e0156e74006adb678a51252168555` intermittently rendered 0/4 default edges, 41/50 small full-view edges, or 241/250 large full-view edges even though API counts were correct. Its earlier timings were node/control-ready only. In pinned React Flow `12.12.1`, explicit node dimensions alone do not initialize edges: handle bounds are a separate gate. The map now supplies the public `Node.handles` metadata in node-local coordinates alongside the fixed dimensions, names the endpoints on the edges, and keeps matching real DOM `Handle` elements and built-in attribution. Every adoption (including after lens changes and metadata refresh) can initialize edges without a ResizeObserver delivery.

- **30/50:** 4/4 default and 50/50 full-view SVG paths in all ten cold loads.
- **150/250:** 4/4 default and 250/250 full-view SVG paths in all ten cold loads.
- At each size the blocker lens held exactly 3 nodes and its 2 projected paths. Both actors switched back through Focus branch to Show all with the exact edge ID sets. Both full views then retained every projected edge through all 20 successful backend edits and event-driven refreshes.

In both full graphs the inspector listed the real blocking decision after selecting the labeled blocked card in the artifact outline. **Show why this is blocked** then reduced the visual graph to the decision, blocked card, and prerequisite package, leaving unrelated nodes out. This compares candidate counts and confirms a repeatable navigation path; it is not a human user study or a before/after product-version comparison. No Sketch latency, mobile/reduced-hardware, or remote-network result is claimed.

## Reproduce

```sh
npm ci --prefix test/contributor-scale --ignore-scripts --no-audit --no-fund
# Supply the Chromium Headless Shell executable from Playwright 1.57.0.
# Use Node 22 and set TMPDIR to a filesystem with room for two Chromium profiles.
export TMPDIR="$HOME/.cache/rizzforge-contrib/tmp"
docker build --target production -t rizzforge:contrib-map-edge-s5-v1 .
RIZZFORGE_TEST_IMAGE=rizzforge:contrib-map-edge-s5-v1 \
  CHROMIUM_BIN=/absolute/path/to/chrome-headless-shell \
  test/contributor-scale/run.sh
```

The runner prints only structured metrics, sample arrays, versions and fault counts, not credentials or URLs; fresh containers and volumes are removed on exit. Run against a disposable Docker host. Keep the shipped CSP unchanged during the run.
