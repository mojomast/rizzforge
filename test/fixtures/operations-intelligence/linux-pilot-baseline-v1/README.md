# Immutable Linux pilot baseline (2026-12-18)

This directory is a byte-for-byte preservation of the independent Linux coordinator's first pilot results, supplied to RizzForge for comparison on 2026-12-18.

- Source: `/home/mojo/rizzdaw-pilot/` (held by the independent Linux coordinator; never modified by RizzForge engineering).
- Bundle: `pilot-12.zip`, SHA-256 `440c8ad716586ecc7cafd7eef03df34d416d2d1696d1d350d2eeec2c62af7488` (matches the owner-supplied bundle digest).
- Integrity: `manifest.json` records byte lengths and SHA-256 for every preserved result file; `test/operations/linux-pilot-baseline.test.mjs` asserts them.
- Immutability rule: product code and tests must never rewrite these files. Historical examples belong only in fixtures/regression tests, never generic production logic.
- Independent comparison policy: only the Linux coordinator performs the follow-up assessment. RizzForge engineering measurements are recorded separately in `docs/operations-intelligence-hardening.md` and must not overwrite this baseline.

Preserved original findings (summary; see `REPORT.md`, `scorecard.json`, `recovery.csv`, `recovery-scores.json` for authoritative detail): direct GitHub A median 11,787 output bytes, hybrid 105,930, RizzForge B 305,885; recovery recall A 85.7%, B 39.3%, hybrid 92.9%; critical recall A 86.7%, B 53.3%, hybrid 100%; recommendation at that time: keep GitHub authoritative and RizzForge as supplement until weaknesses are corrected.
