# Optional typed evidence and reconciliation format (v2.3)

RizzForge v2.3 keeps unstructured GitHub comments as first-class evidence. The
optional `rizzforge-evidence-v1` envelope adds machine-readable identity, scope,
provenance and relationship fields when an author chooses to include a fenced
JSON block. No agent is required to adopt it, and an envelope never grants more
authority than an equivalent prose comment.

## Envelope

```json
{
  "schemaVersion": "rizzforge-evidence-v1",
  "claimId": "claim-2026-12-18-001",
  "kind": "verification_result",
  "statementKind": "observed_outcome",
  "statement": "Exact package passed the archive-integrity and credits checks on Linux.",
  "result": "passed",
  "artifact": {
    "name": "candidate.zip",
    "sha256": "64-hex-sha256",
    "artifactType": "zip",
    "variant": "notices",
    "repository": "owner/repo",
    "productKey": "product-key",
    "sourceRevision": "7-64-hex-revision",
    "sourceTreeSha": "40-hex-tree"
  },
  "candidate": {
    "revision": "7-64-hex-revision",
    "treeSha": "40-hex-tree",
    "branch": "task/example",
    "formal": false
  },
  "scope": {
    "checks": [
      {"name": "archive-integrity", "status": "passed", "required": true},
      {"name": "credits", "status": "passed", "required": true}
    ],
    "requestedChecks": ["archive-integrity", "credits"],
    "executedChecks": ["archive-integrity", "credits"],
    "platform": "linux",
    "environment": {"name": "debian-12", "hardwareRequirements": ["x64"]},
    "verifierRevision": "40-hex-verifier-revision",
    "capability": ["raw-cd"],
    "hardwareRequirements": [],
    "timestamps": {"executedAt": "2026-12-18T00:00:00Z"}
  },
  "relationships": [
    {"type": "replacement_for", "target": {"name": "old.zip", "sha256": "64-hex-old-sha256"}}
  ],
  "provenance": {
    "sourceUrl": "https://github.com/owner/repo/pull/1#issuecomment-123",
    "commentId": "123",
    "authorRoleKey": "verifier-role",
    "observedAt": "2026-12-18T00:00:00Z"
  }
}
```

## Validation rules

Implemented in `apps/api/operations/evidence-integrity.mjs`:

- `schemaVersion` must match `rizzforge-evidence-vN`.
- `kind` must be one of `artifact_declaration`, `artifact_transfer`,
  `handoff_acknowledgement`, `verification_result`, `verification_request`,
  `verification_claim`, `obligation_update`, `owner_decision`,
  `negative_control`, `defect_report`, `correction_or_closeout`, `release_gate`,
  `decision`.
- `statementKind` must be one of `requirement`, `expectation`, `instruction`,
  `observed_outcome`, `negative_control`, `hypothesis`, `confirmed_defect`,
  `corrected_defect`, `historical_defect`, `limitation`, `decision`, `uncertainty`.
- A digest is a complete 64-hex SHA-256. Truncated/prefixed digests remain
  unresolved (`identityComplete: false`) and cannot grant a verification verdict.
- A `verification_result` must declare its result and requested/executed/passed/
  failed/skipped/unavailable checks or a checks envelope.
- Relationships are limited to `supersedes`, `replacement_for`, `rebuilt_from`,
  `transferred_copy_of`, `payload_equivalent_to`. Every normalized relationship
  carries `transfersVerification: false`; unsupported types are validation errors.
- Provenance (source URL, comment ID, author role, repository, observed time) is
  preserved and never inferred from display name or shared-account authorship.
- Negative controls and hypotheses are marked non-actionable and cannot become a
  failed verification scope.

## Compatibility and reconciliation

`extractTypedClaimsFromText` only parses fenced JSON or a top-level JSON object.
Prose remains usable without an envelope. `typedClaimToActionableSubject` adapts
typed claims into the same internal subject shape used by the prose extractor, and
`reconcileTypedEvidence` concatenates typed and unstructured subjects without
overwriting either. Both feed the self-contained
`summarizeObservedPackages` reducer, so exact digest identity, fail-closed
unresolved identity, scoped applicability dimensions (product, platform, hardware,
execution scope/host, profile, capability), and explicit relationship provenance
are enforced identically for typed and prose evidence.

## Authority boundary

Typed claims are observed evidence only. They never create owner authorization,
release readiness, assignment authority, dispatch, merge or write permission.
