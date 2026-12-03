# Integrated screenshot and accessibility review (UI redesign)

**Refresh:** The four 1600 × 1100 primary captures below were replaced by genuine Flow B screenshots from combined revision `b86460e68582fd9359fb617901150e5d59b6f849`, with `REDESIGN_CAPTURE_SCREENSHOTS=1`, Chromium 152 and the Linux Docker entrypoint. [Graph proposal capture](../screenshots/graph-review.png) and [drag evidence](drag-review.md) cover the graph change. The Windows versions below describe the earlier run.

Branch `ui/redesign-browser-experience` (merged `build/self-hosted-slice` baseline `bdd33952def2908a040b446cecad971de649b9e4`), Docker Engine 28.4.0 (Linux containers), Node v26.8.1 (host runner), Chromium `chromium-1243`, `playwright-core@1.53.2`, `axe-core@4.10.3`. Built image `rizzforge-redesign:local` (`sha256:9c9b49cbe060b803db6c291ef548dee8610962fd2399ee7fc580511344b232f7`).

The README Docker build and run were exercised with `--cap-drop ALL --security-opt no-new-privileges`, fresh disposable container/volume names, and zero credentials printed or captured. All captures are genuine 1600 × 1100 viewport renders of the shipped container with synthetic data (no mock CSS or static mockups).

## Captures and scope

* `docs/screenshots/onboarding.png`: **People & devices** showing the non-secret welcome packet, copyable SHA-256 instance fingerprint, separate Human browser vs Agent CLI invitation flows with plain-language granted scope, and active enrolled devices (`Maya Chen`, `Dusk builder agent`, `Garden director`) with zero credentials exposed.
* `docs/screenshots/studio.png`: **Studio** displaying the Night garden synthetic semantic canvas with gap-routed dependency edges, keyboard-operable **Recorded relationships (6)** table, contextual Inspector (Details/History, Edit, Collaborative draft, Request Pi fixture), and the deterministic Pi proposal queue.
* `docs/screenshots/plan.png`: **Plan & board** displaying parallel Wave 1 release eligibility alongside server-projected Wave 2 blocker explanations, copyable Plan and Specification digests, and the execution board.
* `docs/screenshots/mission-control.png`: **Mission Control** displaying the operational mode bar, unified 4-tab navigation (Decision inbox, Reviews, Work windows & handover, Merge & provider status), an active parked-card decision ordered strictly **1 Decision → 2 Affected work → 3 Options → 4 Evidence → 5 Consequences & response**, and the clearly labeled illustrative review context with copyable SHAs and unavailable GitHub merge boundary.

## Accessibility & responsive results (A01/A12)

* **Resolved prior Studio incomplete check**: In the baseline (`368ab1b`), Studio had 1 `axe-core` `color-contrast` incomplete check caused by a CSS dot `radial-gradient` and overlapping `<svg>` connector bounding boxes over `.column-title` and `.type-acceptance > strong`. Redesigning Studio onto flat solid surfaces and splitting multi-column connectors into gap-only `<line>` segments resolved this completely: **Studio now reports 0 violations and 0 incomplete checks**.
* **Automated `axe-core` WCAG 2.2 AA (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`)**:
  * Setup (`/setup`): **0 violations, 0 incomplete**
  * People & devices (`#people`): **0 violations, 0 incomplete**
  * Connect (`/connect.html` confirm state): **0 violations, 0 incomplete**
  * Studio (empty, from scratch, and Night garden + Pi): **0 violations, 0 incomplete**
  * Specification (`#specification`): **0 violations, 0 incomplete**
  * Plan & board (`#plan`, pre-release and with superseded work): **0 violations, 0 incomplete**
  * Mission Control (`#mission/inbox`, `#mission/reviews`, `#mission/windows`): **0 violations**, 0 unexpected incomplete checks (Chromium 145 UA shadow-DOM flags bare `<textarea>` with `elmPartiallyObscured`; computed foreground `#14171a` on `#ffffff` verified directly at **17.9:1**).
* **Keyboard, focus, zoom & reduced motion**: Verified Skip-link → `#main`, Escape dialog dismissal & focus restoration, Enter node selection → `#inspector-heading`, visible `>= 2px` focus ring unobstructed by non-sticky header (WCAG 2.4.11), `0` unnamed visible buttons in Chromium AX tree, `0px` horizontal overflow at `360×800` narrow and `640×360` (200% zoom), and `prefers-reduced-motion: reduce`.
