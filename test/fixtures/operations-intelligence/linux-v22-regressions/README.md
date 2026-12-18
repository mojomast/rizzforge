# Independent offline regressions — operations v2.2

Run `node replay.mjs /path/to/trusted/rizzforge` (Node, Git, pinned objects; no network, project, credentials, or database). Optional second argument is the trusted revision under test. Exit 1 is the expected failure on `d22bb872cf4a90f7c731cf3b19e0fd6be20f318c`; a fix should exit 0. `inputs.json` is self-contained input, including timestamps, revisions, original shuffled assessments and expected outputs. `actual.json` is the pinned observed result. Replay uses only the isolated production package reducer (unrelated classifier import omitted) and production wording extractor (exported for this test). It verifies ZIP digests, not ZIP safety; inspect central records without extracting. Never replace the observed file on rerun.

## Same basename, distinct immutable identities

Original abstract holdout: `edition-0.zip`, A `9e4b5f54238d38ab98f116588b1c40ae5414ee75c276ce6d918ee2c2d9687096`, B `1cb795cb114d71b5f8b21d03434c9ca2854702f124e9e68b26c8f1dbea60df46`. These are generated identifiers, not the digests of the later byte fixtures. Both exact evidence streams are preserved.

Byte-backed reproduction (both 136 bytes, stored payload `credits` plus LF, fixed timestamp):

|file|SHA-256|raw central name|expected after all events|
|---|---|---|---|
|bad/edition-0.zip|`c09bbd922c6fd6fcb7514fbdd8488d0fc10b2d959132937f6f14f5ba1b530f9a`|`app\credits.txt`|failed_or_partial, compliant=false|
|replacement/edition-0.zip|`61ac2df99364fcd54ce87cb005704cf98ea6ef40eee6e88c5ec16b702522e3c1`|`app/credits.txt`|passed, compliant=true|

The application receives assessments, not ZIPs. Synthetic 88001 passes credits and archive for A; 88002 rechecks A, credits pass but raw archive fails. 88003 passes credits and archive on B only. Supplied as [88003,88001,88002] with distinct times. Actual: one record for **A**, marked compliant and passed with winning evidence **88003**, no failed scopes; B absent. `summarizeObservedPackages` in `apps/api/operations/operational-state.mjs` falls back from a missed SHA lookup to filename even when both nonempty digests disagree, retaining the old hash. Different filename control passes. Never fall back to a filename across conflicting digests; for missing identity, retain ambiguous evidence separately.

`narrow-rerun` isolates a second bug: keep the same A throughout and make 88003 pass only credits. Actual: compliant=true, no archive failure. Expected: retain 88002's archive blocker. Scope answers must survive until an applicable equivalent or stronger check supersedes them. Neither synthetic result is an observed live release.

## Wording and work ranking

`negative-control.json` preserves the actual declaration, provenance and parsed scope. `cancel/failure mutate nothing.` yields failed check `mutate` in `extractVerificationRunDetails` (unanchored Failure + word). Semantically equivalent wording with no failure noun yields no failure. `Failed check: archive-integrity` remains a genuine positive control. Require an explicit check/result relationship and respect negation.

`completed-work.json` contains direct source extracts, the simultaneous completed result and open amendment, scope and wrong receiver. Treat the exact native PASS as terminal for that revision. Its historical supersession clause is not a new request. Test that no recommendation or open request retargets this work, including after cursor replay. This is a frozen ranking example, not a standalone database-backed ranking simulation.
