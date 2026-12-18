# Five paired observations · 2026-12-18 01:24 UTC

**Supplementary use only.** Same release hold and baseline, different actions. Median CLI collection 3.57 s GitHub / 1.25 s rizzforge. These times exclude thinking. No claim of savings in staff time or money.

|Pair|GitHub|rizzforge|Adjudication|
|---|---|---|---|
|01 cold|RC3 privately verified in scope; extracted notices fail; QA already has both ZIPs|RC3 private, hold, exact gate not verified; transfer unresolved|Hold correct; full clean gate indeed absent. Execution and transfer missed. Source #2 7823450157, 7826331272, 7826387504, 7826478883, 7826499950. Exclude sprint branch committed after service cutoff.|
|02 active|f86f7ba6 explicit QA request|Three generic timeline/packaging events, no target or request|Missed in briefing after sync; #2 7826673737. Do not dispatch from the brief.|
|03 quiet|No comments or tracked head changes|587-char compact response and 304|Both quiet over observed scope, conditional cursor stable.|
|04 active|#8 7826762849 closes three transaction controls, #2 7826775621 changes evaluation target|Replay PASS identified; service watermark precedes pin amendment|Both found replay. Pin amendment is lag, not counted as a miss. Replay was a real engineering handback by evaluator, not an independent external event.|
|05 recovery|No new change beyond amendment|2b926ee5 arrives on next sync, two PR metadata events|Recoverable after restart. Deduplicate against pair 04 by comment ID.|

First five pairs alternate BA/AB. First two assessment summaries were extracted retrospectively from sealed input copies, pairs 03+ generated in separate processes' collection steps before cross-reading. One operator has prior knowledge. Pair 01 fresh recovery used separate isolated contexts fed only sanitized source exports or briefing markdown. The operator checked key evidence separately; no credential, owner authorization or instruction came from imported text. No role was considered idle on this basis.

GitHub calls: 44 explicit REST commands. CLI made 49 foreground HTTP requests. The synchronization counter independently increased 6429→6755 (326 shared background requests, not attributable to a single role). The first run reported 45 requests per sync, 12 conditional. Not zero-cost polling. No provider billing telemetry.
