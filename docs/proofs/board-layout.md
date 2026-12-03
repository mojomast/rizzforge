# Superseded reservation action: Flow B browser proof

Scope: execution board (R-BOARD-01), local accessibility evidence for A12. Base: `ea7ba6ad821dfa1210119957d839662151feeded`. Both images were built from the production Dockerfile. Each run used synthetic data, a UUID-named container and volume, and a fresh published loopback port. No screenshots or page dumps were collected.

## Finding and fix

On the live Plan & board page at 1600 × 1100 CSS px, a disposable diagnostic copy of Flow B logged axe `relatedNodes` and browser bounding boxes immediately before retirement. The base image (`sha256:06a31d2d7f0c706a2399d364d433697b867220c0d8d1189f0045e9c764ade9a4`) failed `board-with-superseded`: `color-contrast` was incomplete (`elmPartiallyObscured`), with `.btn-danger` as both the target and its related node. The button spanned x=305–497, but its single text line spanned x=297.8–504.2. The label overflowed **its own** painted background; this was not a header overlay or a failing foreground/background ratio. The holder span from the earlier report was contained in this baseline capture (its longest line ended at x=496 within a span ending at x=497).

Allow action labels to wrap inside `.work-card`, retaining the board's bounded tracks and leaving button colors and the axe assertions unchanged.

## Reproduction

Docker 26.1.5, Node 22.23.5 (host runner copied from the image), Chrome Headless Shell 152.0.7977.30, Playwright Core 1.53.2, axe-core 4.10.3. Use the browser and axe paths documented in [Flow C](flow-c.md) and a writable `TMPDIR`.

```sh
docker build -t rizzforge:layout-fix-ea7ba6a .
REDESIGN_IMAGE=rizzforge:layout-fix-ea7ba6a \
  node --test --test-name-pattern='Flow B' test/ui/redesign-e2e.test.mjs
```

## Results

- Fixed image `sha256:6d9bf888bb097cadf94ac9e002ce906e16c9c2f377e27510293d01c188097d84`: unmodified Flow B passed (1 pass, 0 failures, 0 skips). This includes retirement, desktop focus, narrow and zoom-proxy reflow, reduced motion and no page runtime errors.
- The repeated desktop diagnostic returned zero violations and zero incomplete checks at `board-with-superseded`. The button was still x=305–497; its two text lines were x=338.8–463.2 and x=362.1–439.9, both inside the painted box.
- The diagnostic reflow matrix measured 0 px document-level horizontal overflow on Mission Control Inbox, Studio, Specification, Plan & board and People at both 360 × 800 and 640 × 360. A separate geometry check on Plan & board **before** retirement also measured 0 px overflow at both sizes, confirmed that every label rectangle fit its button, and hit-tested the button at each label rectangle's center.

The 640 × 360 viewport is a reflow proxy, not a manual 200% browser zoom or screen-reader test. No full release or live-provider gate was run here.
