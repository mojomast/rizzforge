# Linux Coordinator pilot readiness: live validation, proofs and value measurement

Validated 2026-12-17 against the private deployment (`http://127.0.0.1:18080` loopback; tailnet-only proxy externally). Temporary validation credentials were used only for this validation and revoked afterward; no owner session was given to any agent. Live evidence evolves; the briefing always follows newer authoritative GitHub evidence when synchronized.

## 1. Actual Linux coordinator briefing (live)

Raw generated samples (snapshot of this validation run):

- Markdown: `docs/operations-linux-briefing-sample.md`
- Structured JSON: `docs/operations-linux-briefing-sample.json`

Measured retrieval (agent observer credential with `workspace:read` only, role bound to `linux-coordinator`):

| Measure | Measured result |
| --- | --- |
| Markdown response | 10,186 bytes raw / **3,412 bytes gzip** (3.4 KB), HTTP 200, `text/markdown; charset=utf-8`, **63.7 ms** in latest review (15.6–79.4 ms across runs), **~2,448 estimated tokens** (chars/4; under 2,500 coordinator target with licensing provenance section), not truncated on default brief (budget marks optional truncation while retaining critical obligations) |
| Structured JSON non-cached / cached | 39,239 bytes raw / **9,449 bytes gzip**, **150.6 ms** cold in latest review (49.6–159.9 ms across runs); cached ~11 ms in prior runs |
| Structured JSON cached | **10.9 ms** (server cache hit) |
| Token/character budget | Linux coordinator default 2,500 tokens; current sample `budget.estimatedTokens=2448` (<2,500), `truncated=false`, `criticalObligationsRetained=true` (2,443 tokens current; earlier sample 2,094) |
| No-change brief | 133 estimated tokens (under 150 target), compact count summary, structured JSON retains full details |

### Live facts correctly represented in the generated briefing

| Required fact | Live briefing result |
| --- | --- |
| Current RizzDAW candidate and tree | Active formal candidate `ade891149c697030cdfde09803f814e01df3aea9`, tree `0791f229611c7080d7b42bb38e301d26bf5cb711`, branch `task/091-integration`, frontend Rune, **manifest matches: yes**. Sequence distinguishes formal `3bfdf0a5`, `f539c377`, `8e4e63ce`, `ade89114` from intermediate `c02b61eb`, `15b7afc7`; superseded candidates marked superseded. |
| Private RC2 delivery vs release readiness | RC2 (`rizzdaw-0.9.1-rc2-windows-x64.zip`, SHA-256 `2A4A4639…7E67DE0`) recorded as private owner delivery with manifest checked (515 entries), `releaseReady:false`, **superseded** by `ade89114`; not current package. |
| Current private package (newer evidence) | RC3 (`rizzdaw-0.9.1-rc3-windows-x64.zip`, SHA-256 `A26624F1…AC20EF3`) recorded as current private package for `ade89114`, manifest consistent (515 entries), **releaseReady:false**, `publicReleaseReady:false`. |
| Confirmed positional CLI regression | Confirmed defect on `8e4e63ce` (`--snap` parsed as project path) captured and then **resolved/superseded** by the corrective respin `ade89114`; no stale active defect blocks the new candidate. |
| Independent Rune package version discrepancy | Initial discrepancy at `8e4e63ce` (`rizzdaw-rune` 0.0.1 vs root 0.9.1) captured separately; later source-version evidence shows 0.0.1 → 0.9.1 aligned and blocker passed; discrepancy marked resolved and excluded from active blockers/findings. |
| Focused verification vs incomplete full gates | Documentation-only verification rows and focused passes are excluded from the full gate. Live active candidate full gate is `not_verified`; briefing lists `Windows full/exact-candidate gate for ade891149c69` as REQUIRED with source evidence and keeps public release blocked. |
| Current vs superseded verification evidence | 11 historical passes marked not applicable to current candidate; 12 superseded claims excluded from active verification obligations (counts shown). |
| Forge Windows and Linux joint automation | Two accepted independent combinations: Linux and Windows, adapter `2085d9b4`, host `58f087c9`, clock `3056b1c0`, actual compiled plugin modules, passed, sample-accurate true; joint revisions `c5a63428` (Linux) and `89f561df` (Windows); explicitly independent of Desktop readiness and exact pins only. |
| Licensing approval provenance (updated) | Comment **7822021886** records owner approval for BSL-1.0 (`clipboard-win 5.5.0`, `error-code 3.4.0`), but via shared GitHub account `@mojomast` with relayed wording (“Owner decision received… Kyle confirmed…”), attribution tentative — **recorded approval, NOT independently authenticated owner authorization**. Comment 7822078573 (Release Engineering bot) recognizes it and states the owner-decision blocker is cleared while implementation/verification remains. Briefing removes the pending owner decision and explicitly reports: authenticated owner authorization not established; configuration implementation `not_observed`; Rune notices `not_observed`; packaged-notice verification `not_observed`; recommended action = implement config, generate notices, verify packaged notices. |
| Integrated vs independently verified corrections | Revision states for `04789fa5` (save integrity, focused verified), `da4e9cb5` (recovery origin), `5a270386` (Rune guarded saving), `4a528778` (open-origin correction), `deac64e3` (stream fixture stability) with explicit `independentlyVerified`, `integratedInActiveCandidate` and integration basis; candidate-level verification remains separate. |

Outstanding relevant findings in this snapshot: 20 (12 shown compactly in Markdown, 10 detailed in JSON; total shown). 24 findings are open globally across the full store; the briefing filters to role/product relevance. Known ambiguous/noisy items remain explicitly ambiguous in `docs/operations-findings-accuracy.md` (e.g. stale-readiness partial closure and 8 branch-disposition D04 findings); the briefing does not promote them to confirmed blockers.

## 2. Restart, cursor and permission proofs

Executed live with two independent agent credentials (Linux Coordinator Agent and Forge Plugin Agent, both `observer` with scope `workspace:read`) and local CLI cursor files. Raw proof log summary: `/home/mojo/rizz-operations/pilot-proof.json` (host artifact; not committed with credentials).

| Proof | Result |
| --- | --- |
| Briefing read does not silently acknowledge obligations | `ops_change_log` max seq before and after repeated briefing reads: **135 → 135**; no cursor state mutated server-side. |
| Duplicate delivery | Same `since` cursor called twice returned identical entry sequence `[6,7,8,9,10]` and same cursor; no advancement on read. |
| Two independent consumers, different cursors | Consumer A (Linux coordinator) and Consumer B (Forge plugin) persisted separate cursor files (`~/.config/rizzforge/operations-cursors.json` per consumer), started from their own state, filtered by role; A caught up to `noChanges:true`, B resumed from its stored cursor independently. |
| Interrupted briefing retrieval | CLI request to a fault-injecting socket-destroy proxy exited non-zero; local cursor file byte-identical before/after; subsequent normal CLI briefing resumed from the preserved cursor and reported `noChanges` when caught up. |
| Expired cursor recovery | Invalid cursor via API → `resyncRequired:true, reason:"invalid_cursor"` with snapshot hint and returned cursor. Rolled-back synthetic 5,002-entry retention test → `resyncRequired:true, reason:"cursor_expired", earliestSeq:168, latestSeq:5167`. |
| Database + container restart | `docker restart rizzforge-ops-rizzdaw` restarted PostgreSQL, API and worker. Change-log max seq preserved (135 → 135 at that snapshot), pre-restart cursor accepted with `resyncRequired:false`, pre-restart entries 0 (caught up), no duplicate seq delivered, candidate facts persisted, post-restart revision advanced only via fresh reconciliation. |
| Out-of-order / missing / duplicate / restart event replay | Historical replay tests (`test/operations/historical-replay.test.mjs`, `drift-synthetic.test.mjs`, `candidate-scenarios.test.mjs`) cover duplicate delivery, out-of-order evidence, missing events, reconciliation restarts and eventual correction; 45+ operations tests pass. |
| Role isolation (explicit device binding) | Newly connected agent device without binding: `/operations/agent-binding` → `boundLogicalRoleKey:null`, `roleBindingRequired:true`; role briefing → `403 role_binding_required`. Owner assigns binding via `POST /operations/agent-bindings` → 201; agent self endpoint shows `boundLogicalRoleKey:linux-coordinator`; `doctor` reports `configuredRole: linux-coordinator`, `boundLogicalRole: linux-coordinator`; briefing → 200; requesting `forge-plugin` → `403 role_forbidden`; revoking binding → `403 role_binding_required`. Display names are never used. |
| Unbound agent credential | Role-scoped endpoints return `403 role_binding_required` until the owner/director explicitly assigns a logical role to that device credential in Operations → Agents (or `POST /operations/agent-bindings`). Invitation display names are informational only. |
| Cross-workspace/project denial | Same agent token requesting another project id `/internal/projects/00000000-…/operations/release-readiness` → **404**; credential is limited to its one workspace/project. |
| Permission revocation | Revoking Forge agent device via owner API/admin immediately turned `/api/v1/me` and operations from 200 → **401**; Linux agent credential continued working. Revoked device renewal fails; tested enrollment flow revoked device → 401 and `renew` failed. |
| Secure enrollment + short-lived token renewal + explicit role binding | Live invitation → `device-auth start` → owner-approved fingerprint → separate receipt → `confirm` → tokens; explicit owner-assigned logical role binding checked separately: agent unbound gets `403 role_binding_required`, owner POST `/operations/agent-bindings` binds device `linux-coordinator` → agent `/agent-binding` shows `boundLogicalRoleKey` and briefing 200; requesting another role → `403 role_forbidden`; owner revoke binding → `403 role_binding_required`. Simulated expired/invalid bearer auto-renewed via Ed25519 device key and retried; owner revoke device → 401 and renewal failed. Display names are never used for authorization. |
| Incomplete GitHub synchronization | Required-source failure tests in the operations suite (D14) verify incomplete/stale sources produce visibility failure findings and never resolve findings or present the project as settled; live deployment snapshot reports `visibilityHealthy:true` with fresh source timestamps. |
| Tailnet reachability (intended connection) | Host `mail` is `100.72.41.9`; proxy listens only on `100.72.41.9:18084` (not public). Verified `http://100.72.41.9:18084/healthz` → 200, `http://mail.tailec998.ts.net:18084/healthz` → 200, `/enroll/v1/protocol` → 200 with instance fingerprint. All agents are on the tailnet per owner; direct tailnet URL is the intended connection, no SSH tunnel or public exposure required. |
| Full fresh-device onboarding E2E (latest) | Live temp owner session + invitation → `device-auth start` via `http://mail.tailec998.ts.net:18084` → owner fingerprint approval → separate receipt → `device-auth confirm` (Ed25519 activation) → owner explicit binding `linux-coordinator` → `diagnose`/`doctor` → `brief` (2448 tokens) → `changes` noChanges → compact no-change brief (≤150 tokens) → `evidence` → `watch --once` noChange → forced invalid token auto-renewal via device key → **container restart recovery with cursor retained** → binding revocation denial (`role_binding_required`) → rebind → device revocation denial (401/renewal fail). All temporary devices/credentials/invitations removed; only real owner active device remains. |
| Client-side connectivity caveat | Server-side tailnet reachability is verified from host `mail`; no shell exists on the Linux coordinator VPS. Client-side connection is not claimed until the coordinator runs `diagnose --fingerprint` from that VPS. Client requirements documented in `docs/operations-linux-pilot.md`. |
| Generalization proof | `test/operations/generalization.test.mjs`: randomized historical replay preserves semantics; unseen Orbit future-event simulation (succession, correction, defect/version expiry, ambiguous attribution, conflicting decisions, out-of-order); independent Docs Portal synthetic project; anti-overfitting guard catches historical identifiers/hash literals in production code. | 
| Security/reliability review | Strict agent bindings on all operations endpoints; display names never authorize; no `innerHTML`/eval; untrusted imported data; cursor initial/head/resync behavior; worker briefings smaller (778–1581 tokens vs coordinator 2448; some report `overBudget:true` rather than dropping critical obligations); review in `docs/operations-security-review.md`. |
| All eight role briefings (live review) | All 8 configured roles returned 200 live: linux-coordinator 2448 tokens (2500 target), human-owner 2308, windows-integrator 1797 (1800), release-engineering 1581, windows-verification 1304, forge-plugin 828, forge-shared-interface 778, advisory 914. Workers omit unrelated licensing/global history and expose overBudget honestly where critical obligations exceed nominal target; no-change compact returned under 150 tokens with same cursor. |
| Dashboard visual review | Live Chromium capture of all 8 tabs (`live-overview`, `live-agents`, `live-timeline`, `live-verification`, `live-drift`, `live-releases`, `live-graph`, `live-decisions`) and all 4 graph views (`live-graph-team`, `live-graph-product`, `live-graph-release`, `live-graph-investigation`) in `/home/mojo/rizz-operations/screenshots/`; no page errors, only a missing-resource 404 (favicon). Overview leads with freshness/revision, owner actions, candidate/blockers, decisions, agent work, verification/ready work and uncertainty; graph views render with direction labels/aggregation and selection preserved. |
| No-change polling without LLM inference | Two repeated change polls at caught-up cursor returned `noChanges:true` (57.6 ms cold / 7.4 ms cached); snapshot conditional `If-None-Match` returned **304**; static grep of briefing/CLI code finds no LLM/API inference calls. No-change brief uses compact summary (~133 tokens). |

Revoked validation devices: the temporary validation human/agent devices (including the second Forge agent and enrollment proof device) are deleted/revoked at the end of validation; the owner's real session and data remain untouched.

## 3. Before/after value measurement — realistic Linux coordinator reconciliation cycle

### Measured baseline (GitHub REST read-only, same live repository)

A conservative coordinator reconstruction was executed directly against GitHub REST with the read-only token: PR list, all updated comments pages (3), branch pages (4), PR #2/#9 reviews/comments/files, and current readiness manifest (15 requests total; excludes commit/check hydration and any LLM context/tool overhead):

- 15 HTTP requests, all 200, **6,010 ms** total sequential latency
- **2,296,170 response bytes** fetched (≈574,043 tokens if all raw bytes were placed in context)

Relevant text subset from the live shadow store:

- PR #2 comments + PR #9 comments + readiness manifest: 427,923 + 11,654 + 80,702 = **520,279 chars** (~130,070 tokens at chars/4)
- More conservative candidate/RC comments + readiness manifest: 44,377 + 80,702 = **125,079 chars** (~31,270 tokens)

### After (RizzForge briefing, measured)

- One local authenticated read-only API request: Markdown **10.2 KB raw / 3.4 KB gzip**, 15.6–79.4 ms across runs, **~2,448 estimated tokens**; cached JSON ~11 ms.
- **0 GitHub requests generated by the briefing request** (the shared background worker runs separately; measured incremental worker cycles 48–61 requests/run during active development and no requests at all for a cached/briefing read).
- GitHub requests avoided per briefing vs measured manual baseline: **15 vs 0 direct** (measured); full sync amortizes observation across all agents.
- Context reduction: **~98.4%** vs full raw PR2+PR9+manifest bytes (520,279 chars → ~8.4 KB Markdown) or **~93.2%** vs conservative candidate/readiness subset (125,079 chars → 8.4 KB), measured using chars/4 token estimate; actual LLM tokenizer counts vary.
- Outstanding obligations identified: current candidate/manifest/verification state, private RC3 vs superseded RC2, full gate required, licensing decision, Forge combinations, stale claims/evidence excluded, ready work counts, ambiguous/informational findings separated.
- False positives/missed obligations: critical scenario facts above matched with zero missed in validation; known ambiguous/noisy findings remain labeled rather than dropped; full-gate vs docs/focused distinction prevents false verification pass. No release-ready conclusion was produced (`publicReleaseReady:false`).
- Human decisions correctly identified: BSL-1.0 licensing policy pending (explicit derived decision with blocking and evidence); agent recommendations/inventories not promoted to approvals.
- Stale/superseded excluded: 11 historical verification passes, 12 superseded claims, resolved 8e defect/version discrepancy excluded from active blockers; RC2 marked superseded historical alongside current RC3.

### Measurement limitations

- The 15-request GitHub baseline is a measured **lower bound** using public REST pages; deeper commit/check hydration or reading more PRs increases it. Raw bytes include full JSON payloads/diffs, not all of which a human/LLM would read; token reduction is therefore an estimate with stated denominator, not an LLM-metered measurement.
- Agent latency measured on the same host over loopback; real remote/tailnet/laptop retrieval adds network latency.
- `estimatedTokens` uses chars/4 (coordinator Markdown ~2,094 tokens); exact model tokenization differs. JSON includes structured duplication/markdown and is ~38.9 KB raw / 9.1 KB gzip, intended for tooling or `--json` consumers; Markdown is the compact LLM-context path.
- No production LLM usage/cost telemetry exists; no utilization, inference cost or agent availability metrics are fabricated.
- Live RizzDAW evidence changes rapidly (candidate sequence moved through `8e4e63ce` to `ade89114`, RC2 → RC3 during validation); snapshots in docs are timestamped and newer synchronized evidence supersedes them.
- Pilot human evaluation is still required for independent precision/recall labelling, time-to-state, and actual context consumption against normal GitHub investigation.
