# G3 — shipped semantic graph proposals

**Result: passed for the semantic slice of S4.** This is separate from the [presentation command proof](contributor-parity.md) and does not establish provider-backed tool execution or all of S2/S4. Scope: [G3 and S4](../graph-canvas-plan.md), [Canvas and Islands](../../contracts/contributor.md), R-STU-01/02 and R-PI-01.

- Tested source: `50a16d53234ed3e91dc12943a5b820e574c5304b`; production image: `rizzforge:contrib-r4` (`sha256:e076656cbe823c63f1f046bf32b603cabe935846f8a3063dd0b01f9580c0396d`). The tag has no revision label; the image copies of `apps/web/app.js`, `apps/api/contributor/canvas.mjs`, and `apps/api/contributor/canvas-proposal.mjs` matched their source blobs by SHA-256. Chromium loaded the built semantic island from the image, not from this worktree.
- Linux x86-64, Docker server `26.1.5+dfsg1`, Node `20.19.6`, playwright-core `1.57.0`, Chromium headless shell `143.0.7499.4`. Fresh loopback-only container, dedicated `/data` volume, production entrypoint, synthetic setup/sample graph and locally enrolled devices. No browser tracing, external services, or provider calls. The runner removed the container and volume.

| Production check | Result |
|---|---|
| Actual `#chat` (`via: 'pi'`) and `#map` (`via: 'human'`) | Each created and updated a synthetic work package and added and removed a typed `depends_on` edge. Metadata included priority, verification, handoff, owned paths, resources, capabilities, effort, and gate; update also cleared the nullable fields. Only `canvas/command` was sent after explicit stage confirmation. The request matched the preview, including both revisions. Cancel sent nothing. |
| Separate `#studio` review | Every successful stage added one open proposal with stable source IDs (when applicable), base revision, and the persisted operation; it left draft artifacts and edges unchanged. Canvas history attributed staging to the signed-in human and the selected `via`. A separate Studio dialog was required to apply; apply changed only the working draft. |
| Dependency cycle, staleness, and authorization | The reverse edge had no confirmation or POST from the UI; the equivalent HTTP request was rejected with `422 dependency_cycle`. A concurrent canvas command forced a real `409` from the shipped stage request without retry. A current canvas CAS with a stale graph revision also returned `409`. An intervening draft edit fenced separately applying the open proposal from Studio (`409`, no dependency added). Enrolled contributor and observer were denied staging for both `via` values; contributor was denied apply. |
| Current approved snapshot | Approved the synthetic sample before exercising either surface. Canvas still reported the same approved digest throughout; approved snapshot response bytes were identical after stages, applies and stale cases. |

The shipped journey covers work-package create/update, not a second production round-trip for note, requirement, or acceptance create/update. The [isolated Chromium harness](../../test/contributor-semantic-tools/browser.test.mjs) covers those composer actions with a mocked bridge. It is not production evidence for their backend paths.

**Observed UX follow-up, not a write-safety failure:** Studio still offers **Apply proposal** for an already-stale `graph_operation`. The server rejects it safely. A narrow UI follow-up is to compare `change.graphRevision` and the `brief` base against `model.revision` in `renderProposalCard`, show a stale badge, and hold the apply button disabled while retaining the server CAS for races. No shared runtime files were changed for this proof.

## Reproduce

```sh
export TMPDIR="$HOME/.cache/rizzforge-contrib/tmp"
export RIZZFORGE_TEST_IMAGE=rizzforge:contrib-r4
export SEMANTIC_PLAYWRIGHT=/path/to/node_modules/playwright-core
export SEMANTIC_CHROMIUM=/path/to/chrome-headless-shell
SEMANTIC_CAPTURE=1 test/contributor-semantic-tools/shipped.sh
```

Last run: **1 passed, 0 failed**. Optional captures are clipped to the synthetic Chat preview, Map preview, and Studio review card; they stay under `TMPDIR` and are not tracked. The proof uses the real browser, HTTP handlers and storage; the stale-stage case controls request timing only and does not replace the server response.
