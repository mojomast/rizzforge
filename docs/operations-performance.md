# Operations dashboard performance, graph and sync measurements

Measured 2026-12-17 on the private deployment container `rizzforge-ops-rizzdaw` against live `mojomast/rizzdaw` shadow data, plus synthetic 5×/10× PostgreSQL datasets. All measurements are read-only; no GitHub writes were made.

## 1. Before vs after

The "before" column is the previous single all-tab projection at commit `4d559fd` (`apps/api/operations/dashboard.mjs`) executed against the same live database snapshot. It built every tab, up to 1,200 timeline events, finding histories and the full graph before responding. The "after" column uses the lazy revisioned endpoints, served with gzip, from the current implementation.

| Metric | Before (`4d559fd` full `/dashboard`) | After (live deployment) |
| --- | ---: | ---: |
| Overview response payload | 2,192,280 B JSON (306 KB gzip) | **193,449 B JSON → 33,130 B gzip transfer** |
| Overview server build | 161 ms (18 queries, concurrent) | 202 ms cold miss; **~47 ms cached hit**; ~114–214 ms browser initial useful view |
| Overview client JSON parse | 12.6 ms (`JSON.parse` of full payload) | **0.8–1.0 ms** |
| Timeline events sent on first screen | 738 all events with payloads | 0 on overview; 30 per `/timeline` page (~20 KB JSON / 3.5 KB gzip) |
| Findings data sent on first screen | 44 findings + histories | 8 compact incidents + summary counts; full detail only on `/findings` (25/page) or `/findings/{id}` |
| Graph sent on first screen | 102 nodes / 155 edges, fixed columns, caps 24/12/36 | 0 — no graph on overview; lazy `/graph?view=…`: Team 26/30, Product 6/4, Release 43/42, Investigation 22/21 (nodes/edges) |
| Cached tab navigation | n/a (single full rebuild) | **2.6–40.4 ms** across all 8 views across observed runs (target <100 ms) |
| Uncached tab navigation | full build every time | 26–119 ms across tabs (graph 119 ms in final run; 302 ms worst earlier run; target <500 ms where practical) |
| Initial DOM nodes | not instrumented | 957 overview; max 1,359 verification view |
| JS heap (headless Chromium) | not instrumented | ~5.1 MB used after overview |
| Unchanged refresh DOM mutations | full repaint | **0 mutations** over a 17 s idle snapshot poll (same revision; no active-tab refetch) |

Server conditionals: `GET /overview` and `GET /snapshot` with matching `If-None-Match` return `304` with zero body (7–8 ms server/client overhead) and no DOM update.

### Live endpoint measurements

Wall clock from an authenticated HTTP client with `Accept-Encoding: gzip`; payload bytes are uncompressed JSON (`X-Payload-Bytes`), transfer bytes are compressed wire size.

| Endpoint | Status | Wall ms | Payload JSON | Gzip transfer |
| --- | ---: | ---: | ---: | ---: |
| `/snapshot` | 200 | 147 (first, cold) | 14,929 B | 1,896 B |
| `/overview` | 200 | 202 (cold) / 47 cached | 193,449 B | 33,130 B |
| `/agents` | 200 | 59 | 133,092 B | 17,537 B |
| `/verifications` | 200 | 63 | 172,920 B | 38,543 B |
| `/releases` | 200 | 98 | 206,345 B | 36,923 B |
| `/decisions` | 200 | 56 | 94,865 B | 24,426 B |
| `/graph?view=team` | 200 | 41 | 38,325 B | 6,344 B |
| `/graph?view=product` | 200 | 37 | 65,013 B | 13,876 B |
| `/graph?view=release` | 200 | 45 | 83,673 B | 15,965 B |
| `/graph?view=investigation` | 200 | 46 | 43,974 B | 6,379 B |
| `/timeline?limit=30` | 200 | 41 | 19,920 B | 3,537 B |
| `/findings?limit=25` | 200 | 40 | 108,223 B | 19,251 B |
| `/findings/{id}` detail + history | 200 | 35 | 53,546 B | 6,974 B |

Server timing headers (`Server-Timing: db;dur=…;desc="N queries", app;dur=…, serialize;dur=…`) and `X-DB-Queries`/`X-Payload-Bytes` metrics are emitted for each response. Cached responses reuse the serialized JSON and gzip buffer; only snapshot/revision lookup queries run.

### Browser interaction measurements (1440×1000 Chromium)

- Initial useful overview: **114 ms** from Operations view mount to usable overview on a server cache hit (35.6 ms fetch, 0.8 ms parse, 54.9 ms render), 957 DOM nodes.
- Cached revisits (final run): Overview 40.4 ms, Agents 15.8 ms, Timeline 2.6 ms, Verification 15.8 ms, Drift 28.0 ms, Releases 13.7 ms, Graph 7.4 ms, Decisions 8.5 ms (earlier run 7.1–26.8 ms; all under 100 ms).
- Refresh with changed data preserved scroll position and expanded details; graph pan/selection is deferred while the pointer is down and refresh runs after interaction ends.
- One 17 s idle window with no new revision: snapshot poll took 16.8 ms, DOM mutation count **0**, no active-tab data refetch.
- All tabs render with zero `undefined` values and no runtime exceptions; literal `null` values are sanitized/removed from UI display.

## 2. Synthetic 5× and 10× datasets

Method: inside a PostgreSQL transaction (rolled back after each run), the live project's config, repository, sync states, entities, findings and events were replicated 5× and 10× under a synthetic workspace/project; builder functions were timed and JSON measured. Findings/timeline responses remain paginated.

| Dataset | Overview build / gzip | Findings page 1 | Timeline page 1 | Release graph build / nodes | Findings total |
| --- | --- | --- | --- | --- | ---: |
| 1× (live) | 71 ms / 32.5 KB | 27 ms, 109 KB JSON | 31 ms, 20 KB JSON | 40 ms / 42 nodes | 27 |
| 5× | 166 ms / **76.4 KB gzip** (940 KB JSON) | 110 ms, 25 items | 95 ms, 30 items | 144 ms / 63 nodes (explicit aggregation) | 135 |
| 10× | 282 ms / **136.6 KB gzip** (2.81 MB JSON) | 267 ms, 25 items | 176 ms, 30 items | 268 ms / 59 nodes (explicit aggregation) | 270 |

At 10× the overview stays under the 150 KB compressed target because overview duplicates are trimmed and top incidents are explicitly labelled ("Top 8 of N"); full per-tab data remains one click away. Findings/timeline remain bounded (~12–20 KB gzip) because of server pagination. Large graph groups are aggregated explicitly by the server with total counts and an expand action; no data is silently dropped.

## 3. Graph rebuild

- Four selectable views: **Team**, **Product**, **Release**, **Investigation**.
- Deterministic hierarchical layered layout with barycentric crossing minimization, wrapped layer grids, layer guides and fit-to-screen for the available viewport.
- Pan, wheel/button zoom, fit-to-screen, reset, text search + Focus, full-screen, edge-label toggle, keyboard navigation (arrows, Enter, +/−, F, Escape) and aria labels.
- Selecting a node highlights connected edges, dims unrelated nodes/edges, and opens an inspector with provenance, metadata, evidence links and actions (open finding, investigate, inspect raw record, expand aggregation).
- Collapse/expand related entities hides/reveals direct neighbors with explicit hidden counts; aggregated groups carry counts and totals and can be expanded through the API.
- Relationship provenance is visually distinct: observed (solid), inferred (dashed), configured (dotted), plus edge-type colors and a legend.
- Layout + zoom/selection state is retained across refreshes when the graph layout key is unchanged; graph data is cached per `(revision, view, findingId, expand)`.
- Live graph sizes: Team 26 nodes/30 edges, Product 6/4, Release 43/42, Investigation 22/21 — no view renders hundreds of edges by default.

## 4. Synchronization efficiency

The synchronization request counter shown earlier (184, 188, 380, 572, 763) was the worker process-lifetime cumulative counter. The dashboard now stores and displays both:
- per-run delta (`requests`, `conditional`, `notModified`, retries),
- process-lifetime cumulative count separately, never presented as per-run cost,
- GitHub rate-limit remaining/limit/reset time, projected hourly raw requests and a conservative billable estimate (conditional 304s generally do not consume GitHub's primary budget).

Changes implemented:
- Durable per-page ETag/Last-Modified cache (`ops_sync_pages`); non-final pages with a known next page use conditional requests; the final page is always fetched to detect appended pages so an unchanged page 1 can never hide later changes.
- Git documents at an unchanged resolved commit SHA are reused locally with zero GitHub requests (content at a SHA is immutable); branch head movement resolves a new SHA and fetches only changed docs.
- Review-document targets for packaging/licensing validation are cached per commit/ref; PR reviews/commits are only refetched when PR head/updated state requires it.
- Referenced commit hydration is bounded to 20 per run (with pending count recorded) instead of up to 100 per run.
- Unchanged incremental runs skip reconciliation reconstruction entirely (persisted snapshot revision unchanged).
- Full reconciliation remains scheduled every 6 hours (bypasses conditional revalidation to detect deletions).

Measured live:
- Cold initial run: 201 requests (67 conditional/304), documents 83 requests because caches were empty.
- Before document/ref reuse: 190–201 requests per run, documents 83, referenced commits up to 63.
- After: **53–61 requests per run** during active development, conditional 12–15; documents 9 (only changed/new SHAs), referenced commits ≤20. That is roughly a **70% reduction** in per-run requests; projected raw ~3,180–3,660 req/h, conservative billable estimate ~2,400–2,800 req/h. Rate-limit budget observed: 4,896–4,897 remaining of 5,000, reset shown in the dashboard.
- A quiet repository with no upstream changes is expected to be lower still (mostly branch last-page checks + source revalidations); an active repo still sees new comments/commits each minute.

## 5. Targets and limitations

| Target | Result |
| --- | --- |
| Initial useful overview < 1 s | **Met** (live 114–214 ms Operations view; full page load includes app shell/auth) |
| Cached tab navigation < 100 ms | **Met** (7–27 ms live, Chromium) |
| Uncached tab content < 500 ms where practical | **Met** on live (26–119 ms; graph 302 ms worst observed earlier; 10× synthetic graph build ~268 ms server) |
| Initial overview payload < 150 KB compressed | **Met** live (33 KB gzip) and 10× synthetic (137 KB gzip) |
| No visible freezing during sync | **Met** in browser validation: deferred refresh during pointer/focus/modal interaction, incremental overview region updates, skeleton states |
| No unnecessary repaint on unchanged refresh | **Met**: snapshot 304 / same-revision poll produced 0 DOM mutations over 17 s |

Limitations / missed or partial items:
- 10× overview JSON is still large uncompressed (~2.8 MB), though compressed transfer is below target; parsing and browser handling at that synthetic scale are heavier (~280 ms server build) and would benefit from further field trimming if >10× scale was expected.
- Non-overview tabs replace their panel DOM on changed data (with scroll/focus/expanded state restored) rather than per-record patching; only the overview and graph have partial/incremental update paths. Unchanged refreshes skip DOM replacement by hash.
- Graph rendering is SVG in the main thread; 40+ node Release view at fit scale is dense and edge labels can overlap at default zoom. Aggregation handles larger groups, but hundreds of expanded nodes would need virtualization or a Web Worker.
- Full 6-hour reconciliation intentionally bypasses conditional caching and costs more requests; the 53–61 request figure is incremental mode during active development.
- Browser measurements are headless Chromium on the same host; real laptop latency adds tailnet/WAN time. The API also supports gzip transfer for all JSON responses.
