# Browser experience redesign proof (UI lane)

Branch: `ui/redesign-browser-experience` (branched from `build/self-hosted-slice` head `368ab1b2ed2cdf237b703fef68a76f166442bb30`).
Owned paths: `apps/web/`, `test/ui/`, `test/screenshots/capture.mjs`, `docs/research/ui-redesign.md`, `docs/screenshots/`, and this proof, plus strictly additive non-contract internal projections in `apps/api/studio.mjs` and `apps/api/mission.mjs` coordinated with Astra (documented in [ui-redesign.md](../research/ui-redesign.md#4-backend-projections--dependencies-coordination-with-astra)).

## Verified flows in the shipped Docker app

Built and executed against the production `Dockerfile` image (`--cap-drop ALL --security-opt no-new-privileges`, loopback `127.0.0.1`):

1. **New project from scratch (`Flow A`)**: Clean-volume `/setup` (skip link keyboard focus, setup credential read into memory and never logged) → inline Studio creation of Requirement, Acceptance criterion, Work package, and typed `verifies`/`implements` edges → Specification approval & unambiguous approved baseline → Plan compile & Wave 1 release.
2. **Full redesigned operational journey (`Flow B`)**:
   - **Separate enrollment**: Owner creates separate **Human browser** (`reviewer`) and **Agent CLI** (`implementer`) invitations in `#people`; browser enrolls via `/connect.html` with Ed25519 key; agent completes Ed25519 enrollment and authenticates `/api/v1/me`; credentials never appear in lists or screenshots.
   - **Studio & Pi proposal**: Loads Night garden synthetic demo, checks `Escape` dialog dismissal & focus restoration, selects `field_note` via keyboard (`Enter` → `#inspector-heading`), requests deterministic Pi fixture proposal, inspects literal plain-text content and source citation, applies proposal, approves specification.
   - **Plan & board**: Verifies parallel Wave 1 guidance and blocked Wave 2 explanation (no premature `Release wave 2` button), releases Wave 1, and later retires an active superseded reservation with an audit reason using server-projected `cardMeta[id].canRetire`.
   - **Parked-card decision & draft preservation**: Enrolled agent claims `marker`, writes checkpoint, creates blocking decision, and parks. Owner opens Mission Control (`#mission`), verifies the strict 5-stage order (`1 · Decision` → `2 · Affected work` → `3 · Options` → `4 · Evidence` → `5 · Consequences & response`), types a draft response, encounters a `409` conflict after a concurrent revision bump, verifies the draft survives intact, refreshes, confirms fresh-review checkbox requirement, and records the decision.
   - **Stale review recovery**: Agent resumes and submits exact head #1; owner assigns distinct enrolled human reviewer (`Maya Chen`); reviewer drafts findings; a rework/resubmission moves the card to head #2; submitting stale head #1 returns `409`, preserves findings text, and enforces fresh-review confirmation after refresh before recording local acceptance (with the 3-stage verification ladder keeping local evidence, GitHub merge authorization, and provider merge distinct).
   - **Pause & handover**: Owner opens a bounded local window in Mission Control → Work windows & handover; agent claims `guide` (`1 / 2` claims used in Mode Bar); owner pauses new claims while in-flight work remains preserved and verified in the Handover report.
3. **Accessibility & responsive matrix**:
   - `axe-core@4.10.3` WCAG 2.2 AA (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) across Setup, Studio (empty, from scratch, and Night garden + Pi), Specification, Plan & Board, Mission Control (Inbox, Reviews, Windows & Handover), People & Devices, and Connect (`/connect.html`).
   - **Resolved baseline incomplete Studio check**: Studio now reports **0 violations and 0 incomplete checks** (eliminated dot radial-gradient and split multi-column SVG connectors into inter-column gap `<line>` segments so zero SVG bounding boxes intersect artifact cards).
   - **Native `<textarea>` contrast check**: Chromium 145+ UA shadow-DOM triggers `elmPartiallyObscured` on bare `<textarea>` elements in `axe-core@4.10.3`; automated tests verify computed foreground/background contrast directly (`#14171a` on `#ffffff` = `17.9:1`, exceeding WCAG AAA) and reject any non-textarea incomplete finding.
   - **Layouts & interaction**: Verified zero horizontal overflow at wide (`1600×1100`), narrow (`360×800`), and 200% zoom (`640×360` CSS px); visible focus (`>= 2px` outline) unobstructed by headers (WCAG 2.4.11); Chromium `Accessibility.getFullAXTree` landmarks (`main`, `status`) and `0` unnamed visible buttons; `prefers-reduced-motion: reduce`.

## Reproduction commands

Environment: Windows 11, Docker Engine 28.4.0 (Linux containers), Node v26.8.1 (host runner), Chromium 145 (`ms-playwright/chromium-1243`), `playwright-core@1.53.2`, `axe-core@4.10.3`.

```sh
# 1. Backend contract, board, decision, graph, mission, window & github suites
node packages/contracts/generate.mjs --check
node --test test/contracts/*.test.mjs test/board/*.test.mjs test/decisions/*.test.mjs test/graph/*.test.mjs test/mission/mission.test.mjs test/windows/*.test.mjs test/github/*.test.mjs

# 2. Fixture browser tests (Studio/Mission Control + standalone Review & Windows)
CHROMIUM_BIN=/path/to/chrome-headless-shell node --test test/ui/browser.test.mjs
MISSION_PLAYWRIGHT=/path/to/playwright-core/index.mjs MISSION_CHROMIUM=/path/to/chrome node --test test/mission/browser.test.mjs

# 3. Shipped Docker E2E + WCAG 2.2 AA + responsive/zoom + screenshot suite
docker build -t rizzforge-redesign:local .
REDESIGN_PLAYWRIGHT=/path/to/playwright-core/index.mjs \
REDESIGN_CHROMIUM=/path/to/chrome \
REDESIGN_AXE_JS=/path/to/axe-core/axe.min.js \
REDESIGN_IMAGE=rizzforge-redesign:local \
  node --test test/ui/redesign-e2e.test.mjs

# 4. Public documentation image & link verification
node test/docs.mjs
```

## Remaining gaps (marked honestly)

- Real-provider Pi invocation, live GitHub App / merge broker dispatch, and Tailcat multi-host remote enrollment remain disabled/fixture in the backend and are labeled visibly as such in the UI.
- Moderated usability sessions with external representative developers were not run in this automated environment and remain open for human user testing before promotion.
- Manual screen-reader speech verification (NVDA/VoiceOver) supplements, and is not fully replaced by, Chromium's Accessibility Tree assertions.
