# G0/G2 — Contributor Sketch fit

Base: `98ad04620acb110946d61764e4b30b7061b7bf0c`. Related acceptance: [S3 and S4](../graph-canvas-plan.md). Inputs were synthetic notes and shapes; no provider account or live repository was used.

## Baseline: neither unmodified build passes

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

The Excalidraw production font resolver appends the esm.sh fallback even with a local asset path configured. The image violations came from package placeholder/link icons, not from fixture data, and also occurred without mounting the editor or importing its CSS. Same-origin font hosting is not sufficient. Neither stock build is suitable as-is. The first G2 implementation used a native SVG preview; the follow-up below retains it only for explicit renderer failure.

## Bounded alternative

The island reads `canvas` and writes only `canvas/command` with a typed human action and the last read/returned presentation revision. It accepts no scene patches. Accessible forms add notes, rectangles, and ellipses, update label or absolute coordinates, and inspect item type/text/geometry; arrows from other typed clients are viewable and labelable, but the UI does not offer arrow creation or motion. Removal is explicit, undo uses the actor-scoped `undoable` flag when it identifies a Sketch edit, and a facilitator previews the saved label before staging a proposal for separate review. No command directly modifies the approved spec. Refresh and shared invalidations reconcile from the server; command conflicts are not replayed. “Offline” here means no internet/vendor services required; editing still needs the authorized rizzforge server.

```
node --test test/contributor-sketch-unit/*.test.mjs
```

Result: 5 passing tests: closed commands, normalized rendering fields, deterministic bounds/placement, stale/duplicate/reordered response handling, conflict/no replay, capabilities and destruction. A separate fixture-browser smoke used the real bundled island and a synthetic bridge under the unchanged header; an external request guard allowed only loopback. Browser exercised add → label → move → preview/stage proposal → confirm remove → undo. Observed `add,update,update,promote,remove,undo`, visible restored SVG, **0** foreign requests, **0** CSP events and **0** uncaught exceptions. This is not the shipped entry point or server persistence evidence. Two authenticated sessions with disconnect/reordered delivery, promotion review, approved digest/compiler invariance, and Pi parity remain integrated S3/S4 gates.

## Follow-up: ship the pinned Excalidraw renderer, not its editor

Follow-up base: `e28c45293565c6498d174f1d9e6328c5dc0bca9f`. Sketch lazily imports Excalidraw 0.18.1 when there is a scene to paint. The adapter constructs only bounded shape/arrow skeletons and plain labels from the normalized projection, passes `files: null`, and displays `exportToCanvas` output. The editor chrome, image input, clipboard, link handling, scene imports, arbitrary embeds and public export are not exposed. Editing remains through the same typed, keyboard-accessible forms. A renderer failure is labeled and falls back to the basic SVG preview without affecting typed commands or the text inspector.

`excalidrawOfflinePlugin()` is an audited, build-time source adaptation, not a browser override or an in-place package patch. The exact production chunk must match SHA-256 `72b54e8e9b3c17c69f1dd5e40203bfaed62313bc611b86ecb8a1625a12562e51` or the build fails. The transformation replaces the entire font URL resolver with a same-origin `/studio-ui/fonts/` resolver for bounded relative WOFF2 paths (no CDN fallback, absolute URL, data URL, or global base override). It extracts the exact four shipped image literals as static `/studio-ui/excalidraw-icons/*.svg` and replaces their module-initialization URLs. Static files contain only the reviewed upstream icon markup; no label or other user input enters the transformation. No CSP or endpoint change is required. The integrator must register the plugin in the shared build, preserve the pinned package and font tree/notices, and generate the exact asset manifest after esbuild has emitted the icons. Do not use `unsafe-inline`, a CSP exception for `data:`, or runtime network interception in the app.

The actual bundled `sketch.js` with its generated manifest was tested against a loopback fixture using the production CSP and asset URL prefix. Environment: Linux x86-64, Node 22.23.5, esbuild 0.28.2, React/React DOM 19.3.1, Playwright 1.56.1, Chromium Headless Shell 153.0.8010.12. The package painted nonblank canvas pixels; four same-origin icons and Latin/CJK fonts loaded. All six typed UI commands were observed. There were zero external requests, bad HTTP responses, CSP events, or uncaught exceptions. Aborting only the lazy renderer entry displayed the labeled SVG fallback. This uses the built entry, not a mock Excalidraw package; the fixture bridge does not exercise the live API, sessions, or collaboration gates. The package also increases the distributable asset size: the isolated split Sketch build measured approximately 22 MiB on disk including complete fonts and package chunks; this is not a measured browser download size. Full-shell build and integrated S3/S4 are separate gates.

Reproduce with the integrated production Studio build and a local Playwright install:

```sh
npm --prefix apps/studio-client ci
npm --prefix apps/studio-client run build
# PLAYWRIGHT_ENTRY may point to a local Playwright index.mjs when not installed at the repo root.
# CHROMIUM_EXECUTABLE may point to a compatible installed Chromium/Headless Shell.
node test/contributor-sketch-unit/excalidraw-browser.mjs
node --test test/contributor-sketch-unit/*.test.mjs
```

## Shipped production r2 and placement regression

Base: `59c1dc505ffcecb89ec176da5c62e1b14a9b2058`. The original `rizzforge:contrib-r2` image (`sha256:dca2ccc3b94745c71b942d96211bbac2d4c20cabd309b150b573df78aefe6085`) reproduced the overlap: a user moved a 208 × 96 note to `(44, 46)` and another user's new rectangle reused `(32, 32)`. The old equality check treated the nearby origins as unrelated. The production rebuild with the fix, `rizzforge:contrib-sketch-placement` (`sha256:5d87771053987474bfe16de53030f453c81a53fe2139340e9629d6ae95594c03`), picked `(496, 32)`, the first free compact-grid slot with 24 units of clearance using the actual typed rectangle size (168 × 96). The search checks both axes against the existing elements' stored bounds, stays within the coordinate limit, and widens beyond three columns only if needed. The server contract and manual Move behavior are unchanged; this is automatic placement for new items only.

Both image runs used the production Docker entry point, an isolated loopback instance and two independently enrolled contributor devices and browser contexts. The browsers used the real Studio Sketch route and API, with neither request/response interception nor a stub bridge. Each contributor saw the other user's changes; both saw the same normalized elements and presentation revision after reloading. History contained both actors; the approved digest and recompiled plan digest remained unchanged. Chromium verified nonblank Excalidraw canvas pixels, all four local icon responses, loaded Excalifont and Xiaolai font responses, the exact original CSP, and no foreign requests, CSP violations, Studio asset errors, or uncaught page errors. Chromium Headless Shell 153.0.8010.12 / Playwright 1.56.1; browser runner Node 20.19.6 and unit runner Node 22.23.5 on Linux x86-64. No remote providers were used. The fresh [Excalidraw screenshot](../screenshots/contributor-excalidraw.png) is from the fixed production rebuild, after reload; the prior SVG screenshot is historical and was not overwritten.

```sh
export CONTRIBUTOR_PLAYWRIGHT=/path/to/playwright/index.mjs
export CONTRIBUTOR_CHROMIUM=/path/to/chrome-headless-shell
RIZZFORGE_TEST_IMAGE=rizzforge:contrib-r2 SKETCH_EXPECT_R2_OVERLAP=1 bash test/contributor-sketch-shipped/run.sh
docker build --target production -t rizzforge:contrib-sketch-placement .
RIZZFORGE_TEST_IMAGE=rizzforge:contrib-sketch-placement SKETCH_CAPTURE=1 bash test/contributor-sketch-shipped/run.sh
node --test test/contributor-sketch-shipped/placement.test.mjs test/contributor-sketch-unit/*.test.mjs
```

Result: both production journeys passed and eight unit cases passed. The shipped test exercises reload and cross-user invalidation, not the full disconnect/reordered-delivery, proposal review or live Pi/provider gates.
