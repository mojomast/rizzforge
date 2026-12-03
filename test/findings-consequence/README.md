# N3 decision consequence verification

Run with Node 22 and local Playwright and Chromium installations:

```sh
CONSEQUENCE_PLAYWRIGHT=/absolute/path/to/playwright/index.mjs \
CONSEQUENCE_CHROMIUM=/absolute/path/to/chrome-headless-shell \
node --test test/findings-consequence/browser.test.mjs
```

Verified with Node 22.23.5, Playwright 1.57.0, and Chromium 143.0.7499.4. The browser loads the shipped `apps/web` entry point on loopback with synthetic HTTP projections and a live change stream. This covers the decision UI portion of R-MC-01 / A06, not the full database, session, or park/resume acceptance gate.

On base `27729be85957faeb70818b9c6134611570d71530`, native clicks and keyboard navigation updated the preview, but `Record decision` posted immediately instead of opening an exact-answer confirmation. The new cases check both decision data sources, colliding labels and IDs across decisions, checked DOM state and keyboard operation, a named radio group and live preview, clearing stale selection on reload or option removal, invalidating an open confirmation on live changes, and unchanged read-only controls for contributors. They capture answer requests to verify that selection and cancellation never write, and confirmation writes the shown option ID, revision, scope, and direction to the existing endpoint.
