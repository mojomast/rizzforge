# A03 Graph: review a dragged dependency before submitting

Scope: the graph gesture and revision-controlled semantic edit portion of [A03](../acceptance.md), R-STU-01. Base: `c6d514e4c54cd47ecf6fba414a5c6945871e016d`. Evidence: the commit containing this document, the [browser test](../../test/graph-browser/browser.test.mjs), and the [redacted screenshot](../screenshots/graph-review.png). The screenshot is cropped to Links and contains only the built-in synthetic garden, including its synthetic approval digest. It does not include browser chrome, project or actor identifiers, or credentials.

## Reproduce

```sh
docker build --target production --tag rizzforge:graph-local .
npm ci --prefix test/graph-browser --no-audit --no-fund
RIZZFORGE_TEST_IMAGE=rizzforge:graph-local CHROMIUM_BIN=/path/to/chrome-headless-shell \
  bash test/graph-browser/run.sh
docker run --rm --network none --entrypoint node \
  --mount "type=bind,src=$PWD/test/graph,dst=/app/test/graph,readonly" \
  rizzforge:graph-local --test test/graph/graph.test.mjs
```

To capture the synthetic screenshot, add `GRAPH_REVIEW_SCREENSHOT=docs/screenshots/graph-review.png` to the browser run. The runner uses a disposable loopback-only container and named volume and removes both at exit. The Graph test opens the actual `/graph.html` route from the production image; it does not intercept requests or substitute assets. The app's native Graph request, schema, authorization and separate Studio approval flow are unchanged.

Observed two passing browser runs on fresh volumes, plus 3/3 existing graph tests. Environment: x86_64 Linux `6.12.113+deb13-cloud-amd64`, Docker `26.1.5+dfsg1`, Node `22.23.5`, PostgreSQL `17.12`, Chrome for Testing headless shell `152.0.7977.30`, Playwright Core `1.53.2`. Production image ID `sha256:4970aba17634ee5cdadb57cd1af6f030fa1ddfa3b9211a82b0a8e217d7c49482`.

## Observed

- Pointer input produced trusted `dragstart` and `drop` events in Chromium for both gestures. Dragging `marker` onto `guide` with **Depends on** selected previewed `marker → guide` and made no Graph POST. Changing the type and endpoint selectors after the preview did not alter the review or its pinned payload. **Submit proposal** sent the reviewed tuple at its original revision, received `201`, and saved a draft. The preceding approved digest and snapshot bytes were unchanged.
- After a separate approval, dragging `marker` onto `pilot` previewed a reverse dependency to the existing `pilot → marker`. The drop itself made no write. Submit received `422 dependency_cycle`. The browser showed a rejected proposal with the reason, pinned endpoints and revision, separately from the saved links and last approved snapshot. The full project view (including revision, links, watermark, approvals and durable proposals) was unchanged; both approved snapshots were byte-for-byte identical and the last approved compiler result was the same.
- Using Home/ArrowDown on the labeled relation and endpoint selectors, Tab to **Preview link**, Enter, then Tab and Enter on **Submit proposal** produced the same preview and rejection. Chromium's accessibility tree exposed the labeled selects and the submit button's description including the proposed edge. Manual screen-reader output and touch drag were not verified.
- When a separate client advanced the graph after preview, submit still sent the frozen revision and received `409 stale_revision` without rebasing or mutating the graph. Dismiss or reload clears the local proposal. There is no persisted rejected proposal or new approval action.

## Integration

This proves the shipped standalone Graph route. The combined base's Studio view had removed its link to that route in favor of inline editing; expose Graph from Studio and re-run the integrated journey to verify discovery. The older [`a03-workshop`](../../test/a03-workshop/workshop.test.mjs) runner expects that old Studio link and direct **Add link** submission; it needs a follow-up to exercise the new preview/submit flow. This proof is not full A03 acceptance or an independent review.
