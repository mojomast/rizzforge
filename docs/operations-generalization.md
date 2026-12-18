# Generalization architecture, configuration and anti-overfitting

RizzForge's production intelligence layer is project-neutral. RizzDAW is one configured project; historical RizzDAW commit/comment IDs, hashes, candidate orderings, expected answers and accepted combinations live only in fixtures, tests, docs and this repository's declarative config—not in generic extraction/reconciliation logic.

## What changed

- **Candidate succession** (`apps/api/operations/candidates.mjs`): removed hardcoded branch-label maps, release version defaults (`0.9.1`), historical known-order hashes and integration branch names. Formal declarations, explicit `supersedes`, timestamps/order, evidence-resolved SHAs and intermediate pins are parsed generically. Branch labels/revisions come from declaration content/tables; candidate order is derived from source timestamps/order and supersession, not a hardcoded hash list.
- **Artifacts/defects/version discrepancies/combinations** (`artifacts.mjs`): private packages are parsed from generic fields (filename, SHA-256, source pin, tree, manifest consistency); package-version discrepancies parse manifest/version declarations from evidence and configured workspace conventions; corrective comments resolve defects and version discrepancies by revision/kind/package matching rather than literal SHA prefixes; cross-platform independent-product combinations are recognized from structured adapter/host/clock/joint pins and product config terms, not a fixed triple of historical SHAs.
- **Licensing/packaging validation** (`packaging.mjs`): license tokens, shared-account status, owner/human roles, workspace manifests/about paths, package script path and notice artifacts are derived from evidence/config conventions; recorded approval shows explicit provenance uncertainty and `authenticatedOwnerAuthorization:false`; configuration/notices/packaged-verification stages are separate.
- **Intelligence/briefings** (`agent-intelligence.mjs`, `dashboard-model.mjs`, `dashboard-interpret.mjs`, `dashboard.mjs`, `dashboard-graph.mjs`, `drift-*.mjs`): roles, products, relevance categories, budgets, work visibility, owner/integration authority, branch scope, full-gate platform and incident taxonomy are config/evidence driven; removed hardcoded candidate arrays, focus revision arrays, accepted-combination pins, product-key literals, fixed PR numbers/decision-thread assumptions and fixed full-gate platform checks. Revision applicability anchors are derived from candidate included revisions, verification records, claims/requests, artifacts and defects.
- **Extraction vocabulary** (`parsing.mjs`, `extract-docs.mjs`, `extract-observations.mjs`, `finalize.mjs`): role aliases derive from role names/keys; product matching uses `products[].aliases`/`matchTerms`/`branchPatterns`; verification coverage groups, report detectors, command patterns, decision topics, document kinds, milestones, builder labels/workers and drift heuristics are declarative config. Config validation can be exercised with any project config.
- **Agent authorization/briefings** (`agent-intelligence.mjs`, `operations/http.mjs`, `store.mjs`): roles come from config (temporary roles included); all agent operations endpoints require an explicit active device role binding; change-log routing uses configured role/product mappings and human roles; initial briefing returns a head cursor, subsequent no-change briefings return compact deterministic output; role budgets are config-driven and worker briefings are smaller.

## Config reference (schemaVersion 1)

Existing top-level fields remain: `projectKey`, `displayName`, `description`, freshness/stall/reconcile policies, `repositories[]`, `roles[]`, `products[]`, `sharedSurfaces[]`, `release`, `topics`, `briefing`, `milestones`, `conventions`.

Role fields now consumed:
- `productKeys`, `briefing: {maxTokens, maxChars}`, `aliases`, `dependencies`, `ownerRole` (temporary roles)
- capability flags: `dispatchAuthority`, `seesAllWork`, `seesAllVerification`, `seesOwnerDecisions`, `seesAllConflicts`, `canVerify`, `canActOnRelease`, `canDecideIntegration`, `releaseAssemblyAuthority`, `manifestReconciliation`, `requestTriage`, `reportsProgress`
- scoping: `workVisibility: { all | products[] | windowsVerification | ownerOnly }`, `relevantCategories[]`

Product fields now consumed:
- `aliases`, `matchTerms` (and `keywords`), `branchPatterns`, `productionPaths`, `excludeProductionPaths`, `platforms`, `primaryPlatform`, `independent`, `repo`.

Repository document entries may carry `kind`: `readiness-json`, `ownership-markdown`, `dispatch-json`, `ledger-markdown`, `consumer-gate-markdown`; `release.readinessDocument`/`ownershipDocument`/`integrationBranch` are used for document/role semantics.

`conventions` reference:
- Structural packaging/workspace: `packageScriptPath`, `workspaceManifestPath`, `workspaceAboutPath`, `independentWorkspaces[]` (`path`, `packageName`, `manifestPath`, `aboutPath`), `lockfilePatterns`.
- Workflow/terminology: `builderLabels`, `builderWorkers`, `decisionBranchPatterns`, `decisionTopics[]` (patterns/valueGroup/value/requirement/includePatterns), `milestones` (top-level).
- Verification profile: `verification.coverageGroups[]` (`key`, `requirementPatterns`, `satisfiedPatterns`, `negativePatterns`, `countAllPassed`), `reportDetectors[]`, `commandPatterns[]`, `reportingDefect` (defect/scope/resolved patterns), `fullGatePatterns`.
- Drift heuristics: `driftRules` (`enabled`, `severityOverrides`, `criticalCategories`), `driftHeuristics` (`ambiguousCategories`, `ambiguousFindingSubtypes`).

## Examples

- `infra/operations/example.generic.config.json` — minimal generic single-product project.
- `infra/operations/example.second.config.json` — second independent example (`docs-portal`) with different role/product keys and terminology.
- `infra/operations/rizzdaw.config.json` — RizzDAW operation configuration (the only project-specific production configuration).

## Unsupported / intentionally convention-bound areas

- GitHub is currently the only observation provider (GET-only protocol/pinned API behavior); other providers would need an adapter.
- The packaging script analyzer recognizes Cargo/PowerShell/CI-style build/copy patterns and configured workspace manifests; completely different packaging tools need a declared convention/adapter/profile.
- Some cross-tool ecosystem vocabulary (MSVC/Windows/Linux, Cargo.lock, Cargo about, package manifests) remains in specialized parsers or configured verification profiles. RizzDAW's exact historical values are not embedded in production logic.
- Legacy response fields (`runeAbout*`, `forgeCombinations`, `rizzdawDesktop`/`forgeVst3` camel-case legacy aliases) are retained only as backwards-compatible API aliases; new consumers should use `products`, `primaryProductKey`, `independentProductKeys`, `workspaces`/`workspaceAbout`, and config keys.

## Generalization proof tests (`test/operations/generalization.test.mjs`)

1. **Randomized historical replay**: consistently remaps commit/tree/artifact hashes, comment IDs, PR numbers, repository/owner, product/role/project terminology and branch tokens in the extended RizzDAW corpus/config; production extraction, reconciliation, candidate/artifact/defect/version/combination semantics, findings counts and readiness outputs match before/after at two snapshots.
2. **Unseen future-event simulation**: synthetic Orbit project with three consecutive candidate declarations (including intermediate pin), focused/docs-only verification, private packages, confirmed defect/version discrepancy corrected by final candidate, full gate pass, revert commit, ambiguous shared-account attribution, conflicting owner decisions, out-of-order duplicate delivery and worker briefing checks.
3. **Independent project validation**: synthetic Docs Portal repository (different keys, roles, product, branch/version) processed by the same engine without source changes; readiness/briefing generic outputs verified.
4. **Anti-overfitting guard**: scans production Operations/Web/agent files for historical RizzDAW hashes/comment IDs/known arrays/specific literals and literal 7–40 hex tokens; historical identifiers are only allowed in fixtures/docs/tests/config.

## Config validation

Run any local test importing `validateConfig` (see `test/operations/generalization.test.mjs`) or:
`node --input-type=module -e "import {validateConfig} from './apps/api/operations/config.mjs'; import {readFileSync} from 'fs'; console.log(validateConfig(JSON.parse(readFileSync('infra/operations/rizzdaw.config.json','utf8'))).projectKey)"`

## Unified project hydration configuration (observed projections)

Hydration consumes the existing reconciled Operations snapshot; it never adds another GitHub synchronization path. Generic projection logic is independent of repository names, historical commits, known answers or counts.

Repository-specific architecture richness is declarative via an optional `architecture` block in the Operations config:

- `architecture.components[]`: `key`, `name`, `kind`, optional `layer`, `group`, `productKeys`, `paths`, `summary`, `evidence` (`{path}` or `{url}`), `status`.
- `architecture.relationships[]`: `from`, `to`, `type`, optional `label`, `evidenceType: "inferred"` where not documented, `evidence`.

The builder merges configured components with observed ownership records, role component definitions and shared technology surfaces. Components with a matching key enrich one another rather than duplicating. Documents stored by Operations provide provenance links; entries without document evidence are labelled `configured` and inferred relationships are explicitly marked. Relationships and components remain evidence for read-only Map/Sketch/Specification projections and never become managed authority on their own.

See `docs/project-hydration.md` for API, UI, state separation, reconciliation, verification and remaining limitations. RizzDAW's declarative examples live in `infra/operations/rizzdaw.config.json`; generic examples are in `infra/operations/example.generic.config.json` and `example.second.config.json`.
