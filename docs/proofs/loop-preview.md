# Go planning and canvas loop — blocked baseline

**Not accepted.** No integrated Go planning-to-review-to-approval and canvas browser loop has been demonstrated. No live provider, account or provider credential was used; no screenshot was taken. This is not evidence of real-provider operation, no-egress for the entire installation, or release readiness.

## Reproduction

From this worktree, build the actual candidate's production image and use the same image for both existing baseline scenarios:

```sh
docker build --target production -t rizzforge:loop-candidate .
RIZZFORGE_TEST_IMAGE=rizzforge:loop-candidate \
  CONTRIBUTOR_PLAYWRIGHT=/absolute/path/to/playwright-core/index.mjs \
  CONTRIBUTOR_CHROMIUM=/absolute/path/to/chromium \
  bash test/loop-e2e/run.sh
```

The runner resolves the image to an immutable image ID once, then runs the existing synthetic Go integration and the existing browser test in **separate disposable installations**. It does not claim that their outcomes combine into one workspace or one acceptance result. The runner stops on failure. The integration harness isolates its worker and synthetic broker with `--network none`; this is not proof that all containers or the browser have no egress. The browser test counts foreign browser requests, but that is not a network firewall.

## Actual baseline run

Tested source base `b8bb8418660c8f1ae00c94b08ec79a6c8a3117d9`, Linux x86-64 `6.12.113+deb13-cloud-amd64`, Docker server `26.1.5+dfsg1`, host Node `22.19.0`. The locally cached image was `sha256:52ab539056d8d35b725d20b63357af59990ae2de9698f7f0f082300a7fbd8e88`, **not built from this base**; do not use this run to attest the current candidate image. Playwright module `/tmp/opencode/rf-map-fit/node_modules/playwright-core/index.mjs` and Chromium `/tmp/opencode/rizzforge-lanes/ui/.tmp/chromium/chromium` were supplied locally.

A subsequent `docker build --target production -t rizzforge:loop-verify-b8bb841 .` succeeded, producing `sha256:488a66b91d3809b7b9908c5e7c2b986c1aea8455367ce4a3dd866859308cdcd6`. Running the same command with that image **failed** at the first baseline: saving the Go profile returned HTTP 422 rather than the existing test's expected 200 (`integrated.test.mjs:41`). The browser scenario therefore did not run for this image. This is a test/implementation integration gap; the cause was not established. No acceptance result is inferred from the earlier cached-image pass.

* `bash test/loop-e2e/run.sh` with those environment variables: **failed**. The first existing Go integration scenario passed: a real shipped API, socket worker and broker used a synthetic in-process upstream and human confirmation was simulated by an HTTP call. Its fixtures and limitations are detailed in [opencode-go-integrated.md](opencode-go-integrated.md).
* The subsequent existing browser scenario failed waiting for `/conversation/action` after clicking Send to Pi (`test/opencode-go-browser/browser.test.mjs:119`). The cached image predates the source under test, so this observation does not identify whether the current candidate has that failure. It did not reach canvas authorization. No successful browser confirmation is claimed here.

## Missing acceptance evidence

The planning seam `test/loop-planning/SEAM.md` appeared in the sibling planner worktree after this baseline run. It specifies a `kind: plan` conversation action selecting artifact IDs and revisions and a separately applied staged proposal. Neither that unintegrated work nor its seam was included in the tested base/image; the requested integrated acceptance test remains unwritten. Do not infer a passed feature from the seam. Once candidate integration exists, the release owner must run a new test against that exact image and a single disposable workspace, with a synthetic Go SSE response through the real adapter and broker, exercising owner selection and Ask, staged-only plan, explicit review/apply followed by approval, canvas preview and explicit confirmation, separately reviewed graph changes, and protected digest immutability. Verify no writes at each preview boundary and prove network controls independently. Record exact commands, image ID, fixture inputs, results and any remaining blocks. The two baseline scenarios do not supply that evidence.
