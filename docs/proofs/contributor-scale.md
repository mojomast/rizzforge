# S5: Project map performance on the shipped image

This proof covers [S5 · Fit at scale](../graph-canvas-plan.md) for `rizzforge:contrib-r1`, source `54621265f26ce3a37d1e5e77ce18f2a61dbf2598`, image `sha256:52cd2f88583973b728f7076d07a3c009355e0156e74006adb678a51252168555` (linux/amd64). It does not qualify Sketch performance: each project has **zero sketch elements**, and Sketch is not opened during the runs.

## Setup and measurement

- Reference VM: Debian GNU/Linux 13.8 (trixie), Linux `6.12.113+deb13-cloud-amd64`, x86-64 KVM guest, 4 vCPUs exposed as AMD EPYC 7742 (1 thread/core), 16,383,852 KiB RAM. Docker Engine `26.1.5+dfsg1`; the runner uses Node `22.23.5`. Docker and both browsers share this machine; it is not an isolated lab host. No network or CPU throttling was applied by the harness.
- Playwright Core `1.57.0`, Google Chrome for Testing Chromium Headless Shell `143.0.7499.4`, headless, `1440×1000` CSS pixels at DPR 1; `--no-sandbox --disable-dev-shm-usage` on the disposable machine. Two independent Chromium processes operate as two real authorized human principals (setup owner and enrolled contributor with separate session cookies). Loopback-only Docker port. No resource interception, mocked responses, in-app timing hooks, or remote provider writes.
- Each fixture is provisioned in its own UUID-named container and volume. Real setup, enrollment, sample, approval, compiler, board, decision, and scope-checked graph writes create a synthetic project with one open decision blocking a released card. Additional work packages and an acyclic set of `depends_on` edges pad the **rendered projection** to the exact node/edge count, inclusive of synthetic root, brief, and real approval/board nodes. No DB bypass. The harness asserts the actual API count and the number of React Flow DOM nodes in Show all; it records SVG edge counts separately.
- **First interactive view** measures navigation time origin until the default branch has a viewport transform, the expected nodes and a zoom control, plus two `requestAnimationFrame` callbacks. A real click then verifies the view responds by expanding to all nodes/edges. The harness records SVG edge counts separately at both timing markers. The row for Show all from navigation therefore includes the automation click between the two views; the separate expansion row starts at the trusted click event. Five simultaneous cold-context pairs per size, no browser HTTP cache or storage from previous samples (apart from reinjecting the session cookie); browser processes and server remain warm. This is an operational TTI proxy, not Lighthouse TTI or an exact presentation timestamp.
- **Pan and zoom** are trusted mouse drags on the pane and trusted zoom control clicks in the full view. The timer starts from the browser input timestamp and ends after the viewport transform first changes and a subsequent frame callback fires. This includes input dispatch/renderer work, but not completion of the zoom animation. 20 per gesture per browser, measured serially with both sessions open.
- **Affected update** starts immediately before a real same-origin graph re-title POST in the owner browser, ends after the changed title appears in its actual React Flow node and gets a paint opportunity, and independently ends on the same change in the contributor browser. The browser clocks are based on `performance.timeOrigin + performance.now()` from the same machine. Twenty serial edits per size via the live event path; no explicit refresh or route reload. Captured POST RTT is a separate diagnostic. Unrelated node coordinates must stay byte-for-byte equal.
- **API read** is authenticated loopback canvas GET wall time including reading and parsing the complete response body. 20 reads per size after seeding, prior to opening the browsers. All p95 values are nearest rank (`ceil(0.95 × n)`); for 10 cold loads this is the maximum. Timings are wall-clock milliseconds, not trimmed or normalized.

## Results

| Metric (ms, p50 / p95) | 30 nodes / 50 edges | 150 nodes / 250 edges | n per size |
|---|---:|---:|---:|
| First interactive branch proxy | 320.8 / 430.8 | 513.8 / 580.7 | 10 |
| Navigation to Show all proxy | 489.2 / 574.7 | 946.6 / 1055.4 | 10 |
| Show all click to full view proxy | 78.8 / 95.7 | 287.9 / 373.6 | 10 |
| Pan (full view) | 25.0 / 32.5 | 24.8 / 31.6 | 40 |
| Zoom (full view) | 30.0 / 30.8 | 28.7 / 38.4 | 40 |
| Affected title, author browser | 694.9 / 757.0 | 681.4 / 767.3 | 20 |
| Affected title, contributor browser | 695.6 / 748.9 | 687.1 / 737.7 | 20 |
| Graph mutation POST RTT | 11.0 / 16.3 | 14.4 / 29.5 | 20 |
| Canvas GET + parse | 7.9 / 15.6 | 8.3 / 10.5 | 20 |

Uncompressed canvas JSON sizes: 11,386 bytes and 55,242 bytes, respectively. Production runtime: Node `22.23.5`, PostgreSQL `17.12` (`17.12-1.pgdg12+1`). Both runs recorded zero CSP events, CSP console messages, page exceptions, and external page requests. The CSP header was checked on every sampled page. No unrelated geometry changed during the metadata edits.

At 150/250, pan `31.6 ms` and zoom `38.4 ms` p95 were below the proposed `100 ms` target. The default first-view proxy was `580.7 ms` p95 versus the proposed `2,000 ms` target. This does **not** qualify full edge-ready first interaction: see the SVG discrepancy below. S5 does not set an affected-update latency target. The update includes the production SSE polling loop (700 ms) and client refresh debounce (120 ms); it is not equivalent to isolated renderer time.

### Relationship completeness and finding blockers

Every load contained all expected nodes for its lens. SVG relationships were not reliably present at the timing marker even though the API consistently returned every edge. Earlier strict edge-ready attempts saw 0/4 SVG edges on the default branch and 41/50 on Show all after a 15 s wait. The benchmark therefore reports **node/control-ready** timings and records SVG counts rather than declaring a complete-graph TTI pass. Treat the SVG discrepancy as an open shipped-browser issue; the cause was not established.

- **30/50:** default-branch SVG counts `[0, 0, 4, 4, 4, 0, 4, 0, 4, 4]` (expected 4) and Show all SVG counts `[50, 41, 50, 50, 50, 41, 50, 41, 50, 50]` (expected 50). The blocker lens showed 3 nodes / 2 SVG edges in the checked view.

- **150/250:** default-branch SVG counts `[4, 0, 4, 4, 4, 4, 4, 4, 4, 4]` (expected 4) and Show all SVG counts `[250, 241, 250, 250, 250, 250, 250, 250, 250, 250]` (expected 250). The blocker lens showed 3 nodes / 2 SVG edges in the checked view.

In both full graphs the inspector listed the real blocking decision after selecting the labeled blocked card in the artifact outline. **Show why this is blocked** then reduced the visual graph to the decision, blocked card, and prerequisite package, leaving unrelated nodes out. This compares candidate counts and confirms a repeatable navigation path; it is not a human user study or a before/after product-version comparison. No Sketch latency, mobile/reduced-hardware, or remote-network result is claimed.

## Reproduce

```sh
npm ci --prefix test/contributor-scale --ignore-scripts --no-audit --no-fund
# Supply the Chromium Headless Shell executable from Playwright 1.57.0.
# Use Node 22 and set TMPDIR to a filesystem with room for two Chromium profiles if needed.
RIZZFORGE_TEST_IMAGE=rizzforge:contrib-r1 \
  CHROMIUM_BIN=/absolute/path/to/chrome-headless-shell \
  test/contributor-scale/run.sh
```

The runner prints only structured metrics, sample arrays, versions and fault counts, not credentials or URLs; fresh containers and volumes are removed on exit. Run against a disposable Docker host. Keep the shipped CSP unchanged during the run.
