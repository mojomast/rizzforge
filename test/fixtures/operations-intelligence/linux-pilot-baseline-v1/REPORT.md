# RizzDAW operational intelligence pilot — ten live pairs

2026-12-18 UTC, 01:15–01:29. **Recommendation B: use rizzforge as a supplement.** Test C for recovery. Keep direct GitHub and actual source checks for release, ownership, identity, redirects and high-risk assignments. The quicker path omitted completed QA and new requests. No evidence of higher engineering throughput, reduced billing or permission to expand to five other agents yet.

## Scorecard

Values are median / nearest-rank P90 across ten pairs unless marked. A = direct GitHub CLI/export investigation; B = read-only CLI investigation; C = replay of targeted subset using the already captured responses. Timing is summed subprocess wall time, not elapsed human reasoning. Accuracy below measures the **separate fresh recovery exercise** at the initial cutoff, not all API content and not ten independent accuracy trials.

|Metric|GitHub A|rizzforge B|Hybrid C|
|---|---:|---:|---:|
|Collection s|3.565 / 4.030|0.985 / 1.648|2.394 / 2.645|
|Cold collection s|8.377|1.664|3.010|
|CLI invocations|7 / 8|6.5 / 8|6.5 / 7|
|Direct GitHub REST commands|7 / 8|0|3.5 / 4|
|Agent-side rizzforge requests|0|8.5 / 12|5 / 5|
|Foreground requests, all pairs|80|90|77 replay (23 GitHub + 54 local)|
|Total system requests attributable to this role|unknown|unknown|unknown|
|Output bytes to collector|11,787 / 45,851|305,885 / 510,951|105,930 / 114,990|
|All collector output bytes|882,132|3,203,869|1,372,091|
|Input tokens, actual|unavailable|unavailable|unavailable|
|Full stdout bytes ÷ 4, median proxy only|2,947|76,471|26,482|
|Output / cached tokens, actual|unknown|unknown|unknown|
|Model calls inside deterministic collectors|0|0|0|
|Model calls in overall assessment|unknown|unknown|unknown|
|Recovery critical recall|13/15|8/15|15/15|
|Recovery precision, closed facts|24/25|11/11|26/26|
|Recall|24/28 (85.7%)|11/28 (39.3%)|26/28 (92.9%)|
|F1|90.6%|56.4%|96.3%|
|False positives / missed facts|1 / 4|0 / 17|0 / 2|
|FNR|14.3%|60.7%|7.1%|
|FPR|no true-negative population|same|same|
|Stale conclusions and incorrect attribution|see incidents; rate unavailable|see incidents; rate unavailable|see incidents; rate unavailable|
|Fresh recovery time, first read to answer|~34 s|not instrumented|24.824 s|
|Time to confident action|not timed independently|insufficient for QA routing|not timed independently|
|Questions still open, self-reported|1 policy|≥6 mixed|3 mixed|
|Operating cost / subscription consumption|unknown|unknown|unknown|

Median differences are not median paired savings. Summed cold+incremental A/B/C times were 41.15/10.73/17.49 seconds. Full GitHub collection includes four branch-list pages on cold start. Incremental A used four comment feeds and three scoped refs, changed commit histories and changed ownership/readiness docs. B used doctor, brief, changes and health; cold also handoffs, ready, verify, conflicts, decisions and readiness. Conditional one-shot watch from pair 03; extra verification, handoffs and readiness on events from pair 03. C uses doctor, brief and changes; expands PR2 and release heads on activity, #6/#8 for Forge and #9 for licensing/package flags. Cold C used brief and four threads. Replayed calls are not additional traffic. C is exploratory: chosen after first five observations, uses an early editor signal, thin risk routing and no independent scheduler. The word “Forge” in an unrelated PR title caused unnecessary #6/#8 expansions. The same-window replays can miss events across sync boundaries. Never sum all three methods as independent network traffic.

**Costs.** `gh api` commands count as one explicit REST request each, excluding opaque retries. Local HTTP measured passively via Node diagnostics channels, including status codes. No keys, URLs, headers or authorization values in counters. Body-size hook not available for this Node version; bytes above are CLI stdout, including JSON formatting; wire and compression totals unknown. Model-visible excerpts are smaller. Scope excludes extra adjudication (19 REST commands), standalone evidence expansion, separate git fetches and normal engineering. Shared synch counter moved 6,429→6,942 over the observations (**513** GitHub calls); first last-run 45 requests including 12 conditional, 12 not modified, projected 2,700/h at that rate. The service was running already. Not a measured marginal cost of adopting a role. Counter window + paired agent traffic = 593 observed/commanded GitHub requests plus 90 foreground service requests, with slightly different boundaries and no claim to full system utilization. CPU/RSS, server cost, caching, subscription limits and actual inference tokens unavailable. No price conversions.

## Reproducibility and confidence

BA/AB alternating; distinct local input directories, timestamps and SHA-256 for each sanitized input. Pairs 01–02 summarized retrospectively, 03+ one method frozen before collecting the other. Cold A/B fresh contexts did not see each other's work. The original operator had prior project knowledge; follow-ups are bounded event investigations with a shared prior baseline, not repeated blind start-overs. Candidate-critical conclusions checked against git commit, tree, ancestry and primary QA/Release comments after recovery. Separate fresh C used only the initial markdown and four selected PR exports. Its wall interval differs from CLI collection; one sample per method, no matched inference clocks. One real editor verification handback was by the evaluator; no events were generated for scoring. A restart separated 04/05. No reset, tampering, stale credential injection, synthetic outage or write to rizzforge.

Use `cycles.json` and each `lNN/{A,B}/calls.jsonl` for raw timing and request/status data. `assessment.json` files preserve inputs, fingerprints, timestamps, decisions' evidence and event IDs. `decisions.json` gives scoped assessments and decisions. `recovery.csv` codes 14 historical problems × two facts, with links; `recovery-scores.json` contains measures. These are **historical question replays against the frozen initial snapshot**, not claims to have run rizzforge in December 17 states. Count only the ten real pairs as live observations. Cases selected to match owner questions, adjudicated post hoc by coordinator using anchored primary records, no independent second adjudicator. A wrong substitution counts one wrong assertion and one missing fact, abstention only a miss. Critical labels are judgment calls. Approximate Wilson 95% recall intervals 69–94%, 24–58%, 77–98%; correlated facts violate independence, so treat these as sensitivity guides. Precision ignores other claims and rewards silence. Counts are too small for agent-wide efficacy claims. No defensible population for overall attribution, duplicate obligations, false positives on non-obligations or stale-rate estimates. On the two specific old ZIPs, 0/2 needed another verification, both already covered. No duplicate execution issued. One verified provenance error in one sampled license pointer, not an estimate of general incidence.

## High-consequence findings and primary sources

1. **Transfer and scope.** [Windows RC3 gate](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7823450157) ran: 2,136 passed, **six** WARP failures, 51 ignored, fault 88/88. Manual recovery incorrectly said five. No clean full gate. Briefing withheld completed work and did not establish receipt; [transferred archive](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7826331272), [rollback](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7826387504), [QA assessment](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7826478883) and [RE closeout](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7826499950) say not to repeat either exact artifact. Snapshot included ZIP records inside licensing notes while the active artifact said independentlyVerified=false. Represent execution, binary identity, component passes, compliance failure and full pass separately. README policy and EXE byte differences are not proof of a runtime defect.
2. **Authorship.** Brief `licensing.recordedOwnerApproval` linked the QA gate 7823450157, tentative integrator attribution, rather than [recorded decision](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7824258441). The service did preserve the unauthenticated boundary. Do not ask for BSL approval again; check [tool reproduction](https://github.com/mojomast/rizzdaw/pull/9#issuecomment-7824101659) and extracted notices independently. Logged recommendation ≠ authenticated instruction. The expanded view treated docs verification against dependency revision `be411453` as current-candidate evidence. Avoid extracting the first SHA from a narrative.
3. **Fresh but incomplete role feed.** [f86f7ba6 request](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7826673737) predates pair 02's successful sync yet the role summary provided generic PR metadata, no target. [Amendment](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7826775621) arrived as real evidence next sync (04→05). Distinguish lag from persistent omission. [RC4 notice branch and R2](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7826860057) produced a commit event and generic PR updates but not a reliable handoff. At pair 09 the active candidate was still RC3. A branch, an evaluation ZIP and a final release declaration require separate records. One-shot checks immediately following changes yielded 8/8 HTTP 304s, including active cycles. They validate conditional transport, not independent quiet samples.
4. **Scope and priorities.** Briefing found the historical [cross-platform Forge tuple](https://github.com/mojomast/rizzdaw/pull/6#issuecomment-7820971716) that A omitted. It did not establish [37346fa5 Windows](https://github.com/mojomast/rizzdaw/pull/6#issuecomment-7825579987) versus later work, [PDC](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7823661963), [64 bars](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7823786022), or [3144e821 correction](https://github.com/mojomast/rizzdaw/pull/8#issuecomment-7823626353) in the cold answer. The [independent replay](https://github.com/mojomast/rizzdaw/pull/8#issuecomment-7826762849) was correctly visible later. No fresh editor or plugin integration permission follows. Candidates, real GPU, fixes and named owners matter more than inactivity or speculative M6/U4 work.

**Cognitive load.** B cold Markdown 9,984 characters versus budget estimate 9,665 characters / 2,417 tokens, truncated, 13 optional omissions. A parsed 234,976 source characters, exact display unknown. C saw 41,386 excerpt characters, about 31,402 beyond the initial briefing (~7,851 tokens at 4 chars/token). A/B/C differed in available context. The compact 587-character reply estimated 147 tokens. `criticalObligationsRetained` does not imply the role recovered all operational facts. Give the first screen five rows: active baseline / next pin / package hash and receipt / remaining required proof / who owes what. Put obsolete cards and inactivity below the fold. Include stable comment anchors and an explicit list of critical omissions, not just counts.

## Matched live changes, separate from recovery scoring

Use a narrow test: given a new source handoff or pin after cold start, was its **subject identifiable** from the role feed by the next successful sync? This is not equivalent to making a correct engineering decision. Exclude general PR headings and the unsynchronized branch change at cold start. Count the menu amendment and its branch tip as one transition.

|Pair|New GitHub evidence|Role feed coverage|Correct action|
|---|---|---|---|
|02|[Corrected usability request](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7826673737)|No pin; generic PR title|Recognize QA scope; check latest amendment first|
|04|[Independent transaction replay](https://github.com/mojomast/rizzdaw/pull/8#issuecomment-7826762849)|Exact subject, same cycle|Clear only the scalar hold|
|04→05|[Amended respin](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7826775621)|One-cycle lag, then exact target|Supersede f86f7ba6|
|07→08|New branch 224433d1, verified parent and tree|One-cycle lag, then exact commit|Review six notice files; not a final package|
|08→09|[R2 transfer and RC4 request](https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7826860057)|Metadata only after next sync|Track two separate validation scopes|

Feed subject recall **3/5** by next sync, **2/4** excluding the evaluator's own real engineering handback. GitHub 5/5 **by construction**: these are known GitHub events; this cannot detect events both sources missed. Hybrid replay 4/5 on initial observation, missing the branch-only event until the next sync. Of 12 ordered feed entries there were six PR metadata rows in three same-PR pairs. Treat one per pair as redundant for alerting (3/12), not as three duplicated obligations. Sequence gaps can be legitimate role filtering. No repeated sequence number. In one of four compact cycles the matched GitHub view had a newer branch; service had not yet synced. Only 3/10 polls were quiet in both views. Even those include one observation sharing the previous sync watermark. Prospective **upper bound** for safely skipping new-state reasoning with independent confirmation: 30% here, not 100% of 304s. No missed event can be ruled out during the shared upstream blind interval.

Post-window checks 11 and 12 at 01:31 and 01:33 UTC: fresh syncs, unchanged tracked refs/comments, compact briefings, stable cursor, 304. Excluded from ten-pair scorecard. Further samples should cover new decisions or evidence, rather than repeatedly polling a quiet interval. No scheduler was installed.

## Velocity and sensitivity, not a capacity claim

This mix averaged ~3.04 seconds less collection per pair for B and ~2.37 seconds for C vs A. With **12 such checks/day** that is at most 36.5 or 28.4 seconds of serialized waiting, before interpretation and verification. At most 0.010/0.008 engineer-hour/day if the wait was fully blocking; plausible realized gain zero. CLI invocations would fall by 16.8 or 32.4/day on this specific mix. Ingesting all stdout instead would **add** about 697k or 147k four-byte token equivalents/day. Never equate these to billed tokens. If a conventional poll would consume 1,000 curated tokens and one inference, three corroborated quiet pairs out of ten imply an optimistic 3,600 input tokens and 3.6 calls/day avoided; **zero guaranteed**. One additional compact reply was stale relative to GitHub. For a hypothetical 100k usable context, 3,600 tokens is 0.036 windows of headroom per day, not a measured avoided reset.

Sensitivity only: calibrate quiet fraction to 0.30 at six agents. Compare perfectly shared arrivals (constant 30%) and independent Poisson arrivals with constant per-agent intensity (`0.30^(agents/6)`). At 12 checks/day, hypothetical avoidable calls/day if every quiet event could be trusted:

|Agents|Independent quiet|Independent calls/day saved|Shared calls/day saved|
|---:|---:|---:|---:|
|3|54.8%|6.57|3.60|
|6|30.0%|3.60|3.60|
|10|13.4%|1.61|3.60|
|20|1.81%|0.22|3.60|
|50|0.0044%|0.00053|3.60|

Multiply calls by 1,000 for that assumed token budget. These are scenarios, not fitted traffic models. More agent clusters, change fan-out, shared GitHub quota, CI queues, scarce hardware, review quality and owner decisions may dominate. No measured change in merges, releases or defect escape rate.

## Operational recommendation and handoff

* **No model:** unchanged healthy watermark with independent coverage assurance, duplicate event ID, matching source and payload hash. Never call incomplete/failed sync quiet. **Deterministic:** update provenance cache for metadata only, dedupe amendments, preserve last good cursor on failures. **Short brief:** acknowledged noncritical change with exact evidence. **Full investigation:** candidate, test scope, stale evidence, sync age, auth, integrity, missing hashes or conflicts. **Human:** only verified policy/authority, release or physical decisions. Keep real assignments and availability human-coordinated.
* **P0:** bind decisions to exact source and authority; separate claim, run, pass/fail and applicability. Fix late/missing #2 comment delivery and active-vs-next release reconciliation. Present both requested and received artifact SHA. Require coverage watermarks for PR comments, refs, docs, packaging and role filters. Events cannot be lost by advancing the cursor over truncated content.
* **P1:** supersede and close handoffs by revision/scope, expose changed fields and unresolved evidence on first page, separate independent Forge from desktop, collapse metadata duplicates. Narrow JSON by default; expose server-side request/byte/CPU and source completeness telemetry.
* **P2:** provide time-frozen role replay, compact critical-only output, per-source lag and adjudication feedback export. Before broader rollout: ≥20 representative pairs across multiple days with actual new changes, zero missed or misattributed release-critical obligations on a held-out set, ≥95% scoped recall and precision, no wrong target, owner inference or repeated closed handoff, successful authorized stale/offline/revocation/resync tests, affordable shared quota and demonstrably reduced human reasoning burden. No production scheduler tested or deployed.
