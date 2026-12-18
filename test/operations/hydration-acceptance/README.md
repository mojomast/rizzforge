# Hydration disposable API + browser acceptance

Reproducible verification of the read-only hydration boundary, managed-state isolation, explicit adoption/lineage, reconciliation conflicts and human annotation persistence.

## Run

```sh
HYDRATION_ACCEPTANCE_PLAYWRIGHT=/path/to/playwright-core/index.mjs \\
HYDRATION_ACCEPTANCE_CHROMIUM=/path/to/chromium \\
HYDRATION_ACCEPTANCE_OUTPUT=/tmp/hydration-acceptance-results.json \\
bash test/operations/hydration-acceptance/run.sh
```

`run.sh` builds the production image from the current source tree (or uses `HYDRATION_ACCEPTANCE_IMAGE` with `HYDRATION_ACCEPTANCE_SKIP_BUILD=1`), starts a disposable container on loopback, creates a synthetic owner/project, seeds a synthetic observed snapshot (`seed.mjs`), runs:

- `api.mjs` — API acceptance: deterministic populate/idempotence, Board lanes/hidden categories, five map perspectives, five sketch canvases, proposed specification, source mappings, map/sketch personal state, sketch annotations/copies/freeze/reset preservation, adoption preview non-mutation, stale-preview/apply-revision rejection, explicit staged proposal apply through the existing authorized route, managed draft lineage, unapproved specification, zero managed cards/plans, duplicate-adoption conflict, managed-edit divergence, observed-change-after-adoption conflict, and source mappings after adoption.
- `browser.mjs` — browser acceptance for Map, Sketch, Observed Board, Specification adoption UI and Operations Hydration controls, including annotation edit/reset preservation and mobile/read-only surfaces already present in the shipped UI.

The runner removes the disposable container and temporary session/result files in `finally`; it never contacts the live private deployment. Set `HYDRATION_ACCEPTANCE_API_ONLY=1` to run only API checks (UI then requires no Playwright/Chromium).

This harness is intentionally opt-in (not part of `npm run check`) because it needs Docker and browser binaries. It preserves the previously executed 51-step API / 30-step browser acceptance suite as repository code.
