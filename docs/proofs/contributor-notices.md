# Contributor Studio third-party notices (G0 / A12 / R-OPS-01)

**Public distribution remains blocked.** This is an evidence inventory for the browser assets built by `apps/studio-client`, not an all-image SBOM, a license determination, or approval to distribute. See the separate [distribution disposition](distribution-disposition.md) for the wider release.

## Build and verification

From the directory of `apps/studio-client/build.mjs`, build with the esbuild metafile and retained legal comments (`legalComments: 'eof'`). After the offline plugin completes and the fonts have been copied into `dist/fonts`, but before scanning `dist` for the embedded `files.json`, invoke:

```js
import {collectNotices} from './collect-notices.mjs';
// ... esbuild, then copies ...
await collectNotices({metafile: bundle.metafile, outdir: out});
```

The collector checks that the esbuild outputs exist and reports the npm inputs contributing positive bytes to those outputs, resolved to the most deeply nested installed package and its exact npm lock entry. It excludes build-only installs, inputs with no positive output bytes, and first-party inputs. It includes full installed UTF-8 legal texts by conventional filename and from designated notice directories, and explicitly reviewed nonstandard files such as `fastdom`'s tarball README. It records artifact URLs, lock integrity, input/output paths, asset SHA-256 hashes, and text origin and SHA-256; it neither trusts package `license` declarations nor independently reverifies tarball SRI at build time. Identical text bytes share a payload with all origins intact. The `dist/notices.txt` header reports missing and review-required records. Bad/missing pinned bytes or a mismatch with the lock fail the build; known unresolved legal questions are recorded without preventing a private build. The collection is offline.

Validation used Linux x86-64, Node 20.19.6, npm 10.8.2, esbuild 0.28.2, with Studio lock SHA-256 `81c06dee117ee7e559025f0f8552762e9082ab3650e866c2190b8c00da561973` and `excalidraw-build.mjs` SHA-256 `06ab6cd41aa9401e5a66cbbe98942b9cb1675d887e5271a7618d38298027b35d` (integrator worktree at `56aa9105fbd1205bcefe4365c5fd77d9c75d5fc5`). Synthetic collector tests passed (three tests). Two scratch builds using the integrator build recipe and installed lock tree produced byte-identical notice files (SHA-256 `ffa34c317035dbe261d5c707617c0ecdb85605ea89207080b37ef98f19d09a9b`). The scratch tree reused `node_modules` via a symlink with esbuild's `preserveSymlinks: true`; a separate scratch `npm ci --offline` attempt failed due to temporary filesystem space. Observed: 164 contributing installed package paths, 234 WOFF2 files across nine families, four SVGs, 97 unique notice payloads, 40 missing records and seven review-required records. Final integrated clean build, embed and served notice verification belong to the integrator; not claimed here.

```sh
node --test test/contributor-notices/*.test.mjs
# On the integrated candidate, start with an empty dist:
npm ci --prefix apps/studio-client --include=dev --ignore-scripts --no-audit --no-fund
npm run build --prefix apps/studio-client
sha256sum apps/studio-client/dist/notices.txt
grep -E '^(Publication review|missing:|review-required:)' apps/studio-client/dist/notices.txt
# Also verify the exact candidate serves/embeds the generated notices.txt.
```

## Source and asset evidence

- **Excalidraw:** The locked `@excalidraw/excalidraw@0.18.1` tarball lacks a standalone `LICENSE`. The [v0.18.1 release commit](https://github.com/excalidraw/excalidraw/tree/a2ec2889babf7d2295469c6d90ebe77fae57df84) supplies the root license; all 234 npm production font files matched the corresponding release source WOFF2 bytes. The four SVGs come from the release's `renderer/renderElement.ts` and `components/hyperlink/helpers.ts` literals, via the pinned npm chunk and its offline build transformation. The registry did not report `gitHead` or signed provenance, so the source match is corroboration, not a signed artifact-to-source link.
- **Fonts:** The release and npm font directories lack standalone notices. `apps/studio-client/notices/pins.json` links each family to exact source evidence and to a canonical digest of sorted `SHA-256  dist-relative-path` rows (LF between rows, no trailing LF). The collector also compares copied font bytes to the installed npm source. Full Virgil and Comic Shanns terms are in the shipped OpenType name tables (read with fontTools 4.57.0 during enrollment); Excalifont's full OFL is in the release source's font metadata. Xiaolai carries copyright in the WOFF2; full text is from the v3.110 font release. Assistant, Lilita and Nunito include copyright from the shipped binaries and upstream Google Fonts OFL files at the pinned source revision; this corroborates the families, not exact font build revisions. Lilita's reserved font name spelling differs between sources. Cascadia's WOFF2 name table includes product-use wording before the embedded OFL; both that wording and the v2005.15 release OFL are retained for review. Liberation Sans identifies itself as **1.05**; the GPLv2 and Red Hat exception text from the adjacent 1.05.2 source archival tarball are context, not exact correspondence. Do not substitute the later Liberation 2.x OFL.
- **SVGs:** Match source paths rather than assigning the package-root license to the artwork. The Feather and Tabler path geometries match pinned reference releases (size/colors differ). Font Awesome's `image` path is exact for `image.svg`; `image-unavailable.svg` adapts/composes `image` and `ban` geometry. Font Awesome release attribution/terms, the full CC BY 4.0 legal code and explicit rizzforge attribution/modification notices are collected. These geometry comparisons do not establish the original dependency release or the sufficiency of public attribution placement.

## Publication gate

1. Retrieve exact upstream notice evidence or remove the affected inputs: 38 missing Radix package installations (actually bundled, some nested/versioned separately), plus `react-remove-scroll-bar` and `use-composed-ref`. A license label or another installation's notice does not close a record.
2. Close the Excalidraw source/provenance review and review the opaque contents of upstream dist modules (in particular Excalidraw, Mermaid, embedded JS/WASM, and inline artwork outside the extracted four); esbuild's view ends at its inputs and retained legal comments do not prove complete upstream coverage.
3. Resolve the Cascadia and Lilita wording questions. Establish the exact Liberation source/terms and any corresponding-source and trademark obligations, or remove/replace the font. Verify Font Awesome's attribution and modification indications are served where required.
4. Rebuild and review the complete exact candidate, including embedding/serving this output and the broader image/license and publication gates. Keep `missing` and `review-required` records visible until the evidence or shipped assets change.
