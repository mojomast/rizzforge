# Mission Control review drift — independent PR2 probe

**Integrated result:** The regression below was fixed and rerun at `b86460e68582fd9359fb617901150e5d59b6f849`. Same-head stale acceptance returned 409. The user's findings survived observed unassignment and reassignment; fresh confirmation was required before submitting.

Base `c133dba5f2285c41679d18dd5ed1073b869afb1b`. **Fail**: assignment away and back loses unsent findings and does not require renewed confirmation. This is a regression test, intentionally failing until fixed. The run used a newly built production Docker image `sha256:d6fd0e7bd39f5d8a35e233aa73235dc411ddce52f2462f7202e3098110ccbd3d`, actual container entry point, PostgreSQL, loopback HTTP/SSE, separate authenticated human browser context, Chromium 138.0.7204.0, Playwright 1.61.1, Node 22.23.5, Docker 26.1.5, Linux 6.12.113+deb13-cloud-amd64 x86-64. One unique disposable container and its anonymous data volume were removed on completion. Synthetic Night garden workspace, actors, head and test evidence; real application operations, not a mocked API. No GitHub, provider review or screenshots.

## Observations

* With unsent findings and accept selected at synthetic head H, another authenticated local review requested rework and the enrolled implementer submitted changed test-command evidence at the **same H**. Both review tuples were retrieved via production HTTP: head equal, evidence digest different. The stale acceptance request was rejected HTTP 409. The browser displayed fresh-review warning, retained findings, and disabled the review button. This covers submission-evidence drift, not in-place attachment-content edits. The exact server conflict code was not asserted.
* While the same unsent draft was present, owner reassigned the review to the owner. The review card disappeared in the reviewer's live browser; the reviewer's HTTP projection returned 403 `forbidden`. Only after observing that loss, the owner reassigned to the original reviewer. At unchanged H, the card reappeared with **empty findings**, no fresh-review warning, and an enabled review button. No acceptance was submitted after return; the observation establishes missing confirmation and draft loss, not an actual erroneous acceptance. `apps/web/app.js` `reconcileDrafts` deletes review drafts when the card disappears from the projected list, consistent with the observed behavior.
* These outcomes are narrowly scoped to this synthetic local workflow. They do not establish GitHub behavior or broader role-change/restart behavior. No fake GitHub was used.

## Reproduction

From this worktree with a disposable Docker host and local Node 22, Playwright and Chromium installations (replace absolute paths as appropriate):

```sh
docker build -q --target production -t rizzforge:review-drift-c133dba .
mkdir -p "$HOME/.cache/rizzforge-round4/tmp"
TMPDIR="$HOME/.cache/rizzforge-round4/tmp" \
REDESIGN_IMAGE=rizzforge:review-drift-c133dba \
REDESIGN_PLAYWRIGHT=/home/mojo/projects/governone/node_modules/playwright/index.mjs \
REDESIGN_CHROMIUM=/tmp/opencode/rizzforge-lanes/ui/.tmp/chromium/chromium \
/tmp/opencode/terra3-node/node --test test/ui/review-drift.test.mjs
```

Observed final run: same-head case passed its checks; overall test failed with both assignment assertions. Earlier test-development runs hit an invalid invitation purpose and an ambiguous text locator; those harness issues were corrected before the reported result. The test skips if the three configuration variables are absent; a skip is not evidence of a pass. Setup and enrollment material is held in memory, never printed.
