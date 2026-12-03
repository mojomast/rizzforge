# G0/G2 — Contributor Sketch fit

Base: `98ad04620acb110946d61764e4b30b7061b7bf0c`. Related acceptance: [S3 and S4](../graph-canvas-plan.md). Inputs were synthetic notes and shapes; no provider account or live repository was used.

## Excalidraw decision: do not ship either tested build

Tested npm `@excalidraw/excalidraw` **0.18.1** (`sha512-6i5Gt7IDTOH//qa0Z315Ly5iVRhjWpu2whrlQFqkuwrkKUWgRsMk0P5qdE7bpyDpai7jeLeWYkyj1eVAfni1lw==`) and **0.18.0** (`sha512-QkIiS+5qdy8lmDWTKsuy0sK/fen/LRDtbhm2lc2xcFcqhv2/zdg95bYnl+wnwwXGHo7kEmP65BSiMHE7PJ3Zpw==`). Environment: x86_64 GNU/Linux, Node 22.23.5, esbuild 0.25.12 production, React/React DOM 18.3.1, Playwright 1.56.1 driving Chromium Headless Shell 153.0.8010.12. Browser received the unchanged header from `apps/api/server.mjs`:

```
default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
```

Each package's unmodified `dist/prod/fonts/` was served at `/fonts/` on the fixture origin with `font/woff2`; `EXCALIDRAW_ASSET_PATH` was set to that origin's root before dynamically importing the entry. The minimized probe used the following body with no editor stylesheet and no embeds:

```js
globalThis.EXCALIDRAW_ASSET_PATH = new URL('/', location.href).href;
const {convertToExcalidrawElements, exportToCanvas} = await import('@excalidraw/excalidraw');
const elements = convertToExcalidrawElements([
  {type:'text', id:'text-1', text:'Notes sketch é漢', x:20, y:20},
  {type:'rectangle', id:'rect-1', x:20, y:70, width:150, height:60}
], {regenerateIds:false});
document.querySelector('main').append(await exportToCanvas({
  elements, appState:{viewBackgroundColor:'#ffffff'}, files:null, maxWidthOrHeight:900,
}));
```

Build with `esbuild entry.js --bundle --minify --conditions=production --format=esm --target=es2022 --define:process.env.NODE_ENV='"production"' --outfile=public/check.js`. Serve it as an external `type=module` script over loopback and collect `securitypolicyviolation` events from before the navigation. A separate 0.18.1 probe mounted `<Excalidraw initialData={{elements}} viewModeEnabled validateEmbeddable={() => false}/>` with `@excalidraw/excalidraw/index.css` and `--loader:.woff2=file`; it also failed the policy checks. Results for the minimized renderer:

| Pin | Render output | Policy events |
| --- | --- | --- |
| 0.18.1 | 178 × 130 canvas | 230 `font-src` (esm.sh), 4 `img-src` (`data:image/svg+xml`) |
| 0.18.0 | 178 × 130 canvas | 230 `font-src` (esm.sh), 4 `img-src` (`data:image/svg+xml`) |

The Excalidraw production font resolver appends the esm.sh fallback even with a local asset path configured. The image violations came from package placeholder/link icons, not from fixture data, and also occurred without mounting the editor or importing its CSS. Same-origin font hosting is not sufficient. Do not relax CSP, patch vendor code, or rely on CSP to silently block attempted third-party requests. Leave Excalidraw and its fonts out of the release bundle; use the native SVG preview and existing system-font tokens instead. This is a limited Sketch, not Excalidraw compatibility: no arbitrary imports, embeds, canvas drag, freehand, upload, vendor export, or writable offline queue.

## Bounded alternative

The island reads `canvas` and writes only `canvas/command` with a typed human action and the last read/returned presentation revision. It accepts no scene patches. Accessible forms add notes, rectangles, and ellipses, update label or absolute coordinates, and inspect item type/text/geometry; arrows from other typed clients are viewable and labelable, but the UI does not offer arrow creation or motion. Removal is explicit, undo uses the actor-scoped `undoable` flag when it identifies a Sketch edit, and a facilitator previews the saved label before staging a proposal for separate review. No command directly modifies the approved spec. Refresh and shared invalidations reconcile from the server; command conflicts are not replayed. “Offline” here means no internet/vendor services required; editing still needs the authorized rizzforge server.

```
node --test test/contributor-sketch-unit/*.test.mjs
```

Result: 5 passing tests: closed commands, normalized rendering fields, deterministic bounds/placement, stale/duplicate/reordered response handling, conflict/no replay, capabilities and destruction. A separate fixture-browser smoke used the real bundled island and a synthetic bridge under the unchanged header; an external request guard allowed only loopback. Browser exercised add → label → move → preview/stage proposal → confirm remove → undo. Observed `add,update,update,promote,remove,undo`, visible restored SVG, **0** foreign requests, **0** CSP events and **0** uncaught exceptions. This is not the shipped entry point or server persistence evidence. Two authenticated sessions with disconnect/reordered delivery, promotion review, approved digest/compiler invariance, and Pi parity remain integrated S3/S4 gates. Shared build/manifest removal of the unshipped dependency/assets belongs to the integrator.
