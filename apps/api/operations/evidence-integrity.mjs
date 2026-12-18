// Optional typed evidence/claim envelope + reconciliation adapter (v2.3).
// Pure module: unstructured GitHub comments remain first-class; envelopes are
// additive machine-readable annotations reduced through the same exact-identity
// and scoped-verification model as prose evidence. No envelope can silently
// grant verification or transfer verification across artifact relationships.

export const EVIDENCE_SCHEMA_VERSION = 'rizzforge-evidence-v1';
export const EVIDENCE_ENVELOPE_KINDS = Object.freeze([
  'artifact_declaration', 'artifact_transfer', 'handoff_acknowledgement',
  'verification_result', 'verification_request', 'verification_claim',
  'obligation_update', 'owner_decision', 'negative_control',
  'defect_report', 'correction_or_closeout', 'release_gate', 'decision',
]);
export const STATEMENT_KINDS = Object.freeze([
  'requirement', 'expectation', 'instruction', 'observed_outcome',
  'negative_control', 'hypothesis', 'confirmed_defect', 'corrected_defect',
  'historical_defect', 'limitation', 'decision', 'uncertainty',
]);
export const ARTIFACT_RELATIONSHIP_TYPES = Object.freeze([
  'supersedes', 'replacement_for', 'rebuilt_from', 'transferred_copy_of', 'payload_equivalent_to',
]);
export const VERIFICATION_CHECK_STATUSES = Object.freeze(['passed', 'failed', 'skipped', 'unavailable', 'not_run', 'unknown']);

const SHA256_RE = /^[0-9a-f]{64}$/i;
const REVISION_RE = /^[0-9a-f]{7,64}$/i;
const asArray = value => Array.isArray(value) ? value : [];
const asString = value => value === null || value === undefined ? '' : String(value);
const lower = value => asString(value).trim().toLowerCase();

export function normalizeArtifactDigest(value) {
  if (value && typeof value === 'object') value = value.sha256 ?? value.digest ?? null;
  const digest = asString(value).trim().replace(/^sha256:/i, '');
  return SHA256_RE.test(digest) ? digest.toLowerCase() : null;
}

function normalizeRelationship(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = lower(raw.type);
  if (!ARTIFACT_RELATIONSHIP_TYPES.includes(type)) return null;
  const target = raw.target && typeof raw.target === 'object' ? raw.target : {};
  const source = raw.source && typeof raw.source === 'object' ? raw.source : {};
  return {
    type,
    targetSha256: normalizeArtifactDigest(raw.targetSha256 ?? raw.targetDigest ?? target.sha256 ?? target.digest),
    targetName: asString(raw.targetName ?? target.name).trim() || null,
    targetRevision: asString(raw.targetRevision ?? target.revision).trim() || null,
    targetTreeSha: asString(raw.targetTreeSha ?? target.treeSha).trim() || null,
    source: asString(raw.source || raw.sourceUrl || source.url).trim() || 'explicit_declaration',
    provenance: raw.provenance || null,
    transfersVerification: false,
  };
}

export function parseTypedEvidenceEnvelope(text) {
  const source = asString(text);
  const candidates = [];
  for (const match of source.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) candidates.push(match[1].trim());
  if (!candidates.length) {
    const start = source.indexOf('{');
    const end = source.lastIndexOf('}');
    if (start >= 0 && end > start) candidates.push(source.slice(start, end + 1));
  }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && /^rizzforge-evidence-v\d+$/.test(asString(parsed.schemaVersion))) return parsed;
    } catch { /* ignore non-JSON fenced blocks; unstructured evidence remains usable */ }
  }
  return null;
}

function normalizeScope(rawScope = {}) {
  const checksRaw = rawScope.checks ?? rawScope.checksRequested ?? [];
  const checks = asArray(checksRaw).map(item => {
    if (typeof item === 'string') return {name: item.trim(), status: 'unknown', required: true};
    const status = lower(item?.status);
    return {
      name: asString(item?.name ?? item?.check ?? item?.id).trim(),
      status: VERIFICATION_CHECK_STATUSES.includes(status) ? status : 'unknown',
      required: item?.required !== false,
      hardware: asString(item?.hardware).trim() || null,
      notes: asString(item?.notes).trim() || null,
    };
  }).filter(item => item.name);
  return {
    subject: rawScope.subject || null,
    checks,
    requestedChecks: asArray(rawScope.requestedChecks).map(x => asString(x).trim()).filter(Boolean),
    executedChecks: asArray(rawScope.executedChecks).map(x => asString(x).trim()).filter(Boolean),
    passedChecks: asArray(rawScope.passedChecks ?? checks.filter(c => c.status === 'passed').map(c => c.name)).map(x => asString(x).trim()).filter(Boolean),
    failedChecks: asArray(rawScope.failedChecks ?? checks.filter(c => c.status === 'failed').map(c => c.name)).map(x => asString(x).trim()).filter(Boolean),
    skippedChecks: asArray(rawScope.skippedChecks ?? checks.filter(c => c.status === 'skipped').map(c => c.name)).map(x => asString(x).trim()).filter(Boolean),
    unavailableChecks: asArray(rawScope.unavailableChecks ?? checks.filter(c => c.status === 'unavailable' || c.status === 'not_run').map(c => c.name)).map(x => asString(x).trim()).filter(Boolean),
    platform: asString(rawScope.platform ?? rawScope.environment?.platform).trim() || null,
    environment: asString(rawScope.environment?.name ?? (typeof rawScope.environment === 'string' ? rawScope.environment : null) ?? rawScope.os).trim() || null,
    profile: asString(rawScope.profile ?? rawScope.buildProfile ?? rawScope.environment?.profile ?? rawScope.environment?.buildProfile).trim() || null,
    executionScope: asString(rawScope.executionScope ?? rawScope.host ?? rawScope.integration ?? rawScope.environment?.executionScope).trim() || null,
    backend: asString(rawScope.backend ?? rawScope.environment?.backend).trim() || null,
    hardware: asArray(rawScope.hardware ?? rawScope.environment?.hardware).map(x => asString(x).trim()).filter(Boolean),
    hardwareRequirements: asArray(rawScope.hardwareRequirements ?? rawScope.environment?.hardwareRequirements).map(x => asString(x).trim()).filter(Boolean),
    productKey: asString(rawScope.productKey).trim() || null,
    verifierRevision: asString(rawScope.verifierRevision ?? rawScope.verifier?.revision).trim() || null,
    capability: rawScope.capability ?? rawScope.capabilities ?? null,
    applicableScope: rawScope.applicableScope || null,
    scopeComplete: rawScope.scopeComplete === true,
    timestamps: rawScope.timestamps || rawScope.timestamp || null,
  };
}

const ALLOWED_TOP_FIELDS = new Set(['schemaVersion','claimId','kind','statementKind','statement','summary','result','verificationRun','artifact','artifactSha256','artifactName','artifactType','variant','candidate','candidateFormal','scope','relationships','provenance','receiverRoleKey','toRoleKey','authorRoleKey','observedAt','occurredAt','sourceUrl','commentId','repository','productKey','revision','treeSha','branch','negativeControl']);
const ALLOWED_SCOPE_FIELDS = new Set(['checks','checksRequested','requestedChecks','executedChecks','passedChecks','failedChecks','skippedChecks','unavailableChecks','platform','environment','hardware','hardwareRequirements','backend','executionScope','host','integration','profile','buildProfile','verifierRevision','verifier','capability','capabilities','checkScope','timestamps','timestamp','subject','productKey','applicableScope','scopeComplete']);
const ALLOWED_ARTIFACT_FIELDS = new Set(['name','sha256','digest','digestAlgorithm','artifactType','variant','sourceRevision','sourceTreeSha','repository','productKey','metadata']);
const ALLOWED_CANDIDATE_FIELDS = new Set(['revision','treeSha','branch','productKey','formal','metadata']);
export function validateTypedEvidenceEnvelope(envelope) {
  const errors = [];
  if (!envelope || typeof envelope !== 'object') return {valid: false, errors: ['envelope must be an object'], normalized: null};
  for (const key of Object.keys(envelope)) if (!ALLOWED_TOP_FIELDS.has(key)) errors.push(`unsupported typed evidence field: ${key}`);
  if (envelope.scope && typeof envelope.scope === 'object') for (const key of Object.keys(envelope.scope)) if (!ALLOWED_SCOPE_FIELDS.has(key)) errors.push(`unsupported typed scope field: ${key}`);
  if (envelope.artifact && typeof envelope.artifact === 'object') for (const key of Object.keys(envelope.artifact)) if (!ALLOWED_ARTIFACT_FIELDS.has(key)) errors.push(`unsupported typed artifact field: ${key}`);
  if (envelope.candidate && typeof envelope.candidate === 'object') for (const key of Object.keys(envelope.candidate)) if (!ALLOWED_CANDIDATE_FIELDS.has(key)) errors.push(`unsupported typed candidate field: ${key}`);
  if (!/^rizzforge-evidence-v\d+$/.test(asString(envelope.schemaVersion))) errors.push('schemaVersion must match rizzforge-evidence-vN');
  const kind = lower(envelope.kind);
  if (!EVIDENCE_ENVELOPE_KINDS.includes(kind)) errors.push(`kind must be one of: ${EVIDENCE_ENVELOPE_KINDS.join(', ')}`);
  const statementKind = envelope.statementKind ? lower(envelope.statementKind) : null;
  if (statementKind && !STATEMENT_KINDS.includes(statementKind)) errors.push(`statementKind must be one of: ${STATEMENT_KINDS.join(', ')}`);
  const artifactRaw = envelope.artifact && typeof envelope.artifact === 'object' ? envelope.artifact : {};
  const candidateRaw = envelope.candidate && typeof envelope.candidate === 'object' ? envelope.candidate : {};
  const digestInput = artifactRaw.sha256 ?? artifactRaw.digest ?? envelope.artifactSha256 ?? null;
  const digestRaw = asString(digestInput).trim();
  const sha256 = normalizeArtifactDigest(digestInput);
  if (digestRaw && !sha256) errors.push('artifact digest must be a complete 64-hex SHA-256; truncated/unknown digests remain unresolved');
  const revisionRaw = asString(artifactRaw.sourceRevision ?? candidateRaw.revision ?? envelope.revision ?? '').trim();
  if (revisionRaw && !REVISION_RE.test(revisionRaw)) errors.push('revision must be 7-64 hex characters when provided');
  const relationshipsRaw = asArray(envelope.relationships);
  const relationships = [];
  for (const raw of relationshipsRaw) {
    const rel = normalizeRelationship(raw);
    if (!rel) errors.push(`unsupported artifact relationship type: ${raw?.type ?? 'missing'}`);
    else relationships.push(rel);
  }
  const scope = normalizeScope(envelope.scope || {});
  if (kind === 'verification_result' && !scope.checks.length && !scope.requestedChecks.length && !scope.executedChecks.length && !scope.passedChecks.length && !scope.failedChecks.length && !scope.skippedChecks.length && !scope.unavailableChecks.length) {
    errors.push('verification_result requires explicit requested/executed/passed/failed/skipped/unavailable checks or checks envelope');
  }
  if (kind === 'verification_result' && !asString(envelope.result).trim() && !asString(envelope.verificationRun?.result).trim()) errors.push('verification_result requires an explicit result');
  const provenance = {
    sourceUrl: asString(envelope.provenance?.sourceUrl ?? envelope.sourceUrl).trim() || null,
    commentId: asString(envelope.provenance?.commentId ?? envelope.commentId).trim() || null,
    authorRoleKey: asString(envelope.provenance?.authorRoleKey ?? envelope.authorRoleKey).trim() || null,
    repository: asString(envelope.provenance?.repository ?? artifactRaw.repository ?? envelope.repository).trim() || null,
    observedAt: asString(envelope.provenance?.observedAt ?? envelope.observedAt ?? envelope.occurredAt).trim() || null,
  };
  const normalized = {
    schemaVersion: asString(envelope.schemaVersion), kind, claimId: asString(envelope.claimId).trim() || null,
    statementKind: statementKind || (kind === 'negative_control' ? 'negative_control' : (kind === 'verification_result' ? 'observed_outcome' : 'uncertainty')),
    statement: asString(envelope.statement ?? envelope.summary ?? '').trim() || null,
    result: lower(envelope.result ?? envelope.verificationRun?.result) || null,
    artifact: {
      name: asString(artifactRaw.name ?? envelope.artifactName).trim() || null,
      sha256, digestAlgorithm: sha256 ? 'sha256' : (asString(artifactRaw.digestAlgorithm).trim() || null),
      digestComplete: Boolean(sha256), rawDigest: digestRaw || null,
      artifactType: asString(artifactRaw.artifactType ?? envelope.artifactType).trim() || null,
      variant: asString(artifactRaw.variant ?? envelope.variant).trim() || null,
      sourceRevision: revisionRaw || null,
      sourceTreeSha: asString(artifactRaw.sourceTreeSha ?? candidateRaw.treeSha ?? envelope.treeSha).trim() || null,
      repository: provenance.repository, productKey: asString(artifactRaw.productKey ?? envelope.productKey).trim() || null,
    },
    candidate: {
      revision: asString(candidateRaw.revision ?? envelope.revision).trim() || null,
      treeSha: asString(candidateRaw.treeSha ?? envelope.treeSha).trim() || null,
      branch: asString(candidateRaw.branch ?? envelope.branch).trim() || null,
      productKey: asString(candidateRaw.productKey ?? envelope.productKey).trim() || null,
      formal: envelope.candidateFormal === true || candidateRaw.formal === true,
    },
    identityComplete: Boolean(sha256),
    scope, relationships, provenance,
    receiverRoleKey: asString(envelope.receiverRoleKey ?? envelope.toRoleKey).trim() || null,
    authorRoleKey: provenance.authorRoleKey,
    evidenceAuthorRoleKey: provenance.authorRoleKey,
    observedAt: provenance.observedAt,
    negativeControl: envelope.negativeControl === true || kind === 'negative_control' || statementKind === 'negative_control' || statementKind === 'expectation',
    hypothesis: statementKind === 'hypothesis',
  };
  return {valid: errors.length === 0, errors, normalized};
}

export function extractTypedClaimsFromText(text, provenance = {}) {
  const envelope = parseTypedEvidenceEnvelope(text);
  if (!envelope) return [];
  const checked = validateTypedEvidenceEnvelope(envelope);
  if (!checked.normalized) return [];
  const normalized = checked.normalized;
  normalized.provenance = {
    ...normalized.provenance,
    sourceUrl: normalized.provenance.sourceUrl || asString(provenance.sourceUrl).trim() || null,
    commentId: normalized.provenance.commentId || asString(provenance.commentId).trim() || null,
    authorRoleKey: normalized.provenance.authorRoleKey || asString(provenance.authorRoleKey).trim() || normalized.authorRoleKey || null,
    repository: normalized.provenance.repository || asString(provenance.repository).trim() || null,
    observedAt: normalized.provenance.observedAt || asString(provenance.observedAt).trim() || null,
  };
  normalized.authorRoleKey = normalized.provenance.authorRoleKey;
  normalized.evidenceAuthorRoleKey = normalized.provenance.authorRoleKey;
  normalized.observedAt = normalized.provenance.observedAt;
  return [{...normalized, validationErrors: checked.errors, valid: checked.valid, schema: EVIDENCE_SCHEMA_VERSION}];
}

// Adapter to the existing self-contained evidence reducer. Typed verification
// results retain exact identity/scope semantics; incomplete identity remains
// unresolved and relationships never copy verification.
export function typedClaimToActionableSubject(claim) {
  const kind = claim.kind;
  const suppressed = claim.negativeControl === true || claim.hypothesis === true || claim.statementKind === 'negative_control' || claim.statementKind === 'hypothesis' || kind === 'negative_control';
  const action = suppressed ? 'negative_control'
    : kind === 'verification_result' ? 'verification_assessment'
    : kind === 'verification_request' ? 'verification_request'
      : kind === 'verification_claim' ? 'verification_claim'
        : kind === 'artifact_declaration' ? 'artifact_transfer'
          : kind === 'artifact_transfer' ? 'artifact_transfer'
            : kind === 'handoff_acknowledgement' ? 'handoff_acknowledgement'
              : kind === 'correction_or_closeout' ? 'completion_or_closeout'
                : kind === 'owner_decision' ? 'owner_decision'
                  : 'assessment_or_report';
  const scope = claim.scope || {};
  const failed = asArray(scope.failedChecks);
  const passed = asArray(scope.passedChecks);
  const requested = asArray(scope.requestedChecks);
  const executed = asArray(scope.executedChecks);
  const skipped = asArray(scope.skippedChecks);
  const unavailable = asArray(scope.unavailableChecks);
  const result = claim.negativeControl || claim.hypothesis ? null : (claim.result || null);
  const verifierRevision = scope.verifierRevision || null;
  const verificationRun = kind === 'verification_result' && !suppressed ? {
    verifierRevision, result: claim.negativeControl ? null : (claim.result || null),
    requestedChecks: requested, executedChecks: executed.length ? executed : [...new Set([...passed, ...failed, ...skipped, ...unavailable])],
    passedChecks: passed, failedChecks: failed, skippedChecks: skipped, unavailableChecks: unavailable,
    counts: claim.result ? {passed: passed.length, failed: failed.length, skipped: skipped.length, unavailable: unavailable.length} : null,
    platform: scope.platform || null, environment: scope.environment || null,
    profile: scope.profile || null, executionScope: scope.executionScope || null, host: scope.executionScope || null,
    backend: scope.backend || null,
    hardware: scope.hardware || [], hardwareRequirements: [...asArray(scope.hardwareRequirements), ...asArray(scope.hardware)],
    productKey: scope.productKey || claim.artifact?.productKey || claim.candidate?.productKey || null,
    capability: scope.capability || null, applicableScope: scope.applicableScope || null, scopeComplete: scope.scopeComplete === true,
    timestamps: scope.timestamps || null, schemaVersion: claim.schemaVersion,
  } : null;
  return {
    productKey: claim.artifact?.productKey || claim.candidate?.productKey || claim.scope?.productKey || null,
    platform: scope.platform || null, environment: scope.environment || null, profile: scope.profile || null,
    executionScope: scope.executionScope || null, backend: scope.backend || null,
    hardwareRequirements: [...asArray(scope.hardwareRequirements), ...asArray(scope.hardware)], capability: scope.capability || null,
    action, actionable: !suppressed,
    commentId: claim.provenance?.commentId || null, occurredAt: claim.observedAt || claim.provenance?.observedAt || null,
    sourceUrl: claim.provenance?.sourceUrl || null,
    authorRoleKey: claim.authorRoleKey || claim.provenance?.authorRoleKey || null,
    evidenceAuthorRoleKey: claim.evidenceAuthorRoleKey || claim.provenance?.authorRoleKey || null,
    responsibleRoleKey: claim.receiverRoleKey || null, requestedReceiverRoleKey: claim.receiverRoleKey || null,
    artifactNames: claim.artifact?.name ? [claim.artifact.name] : [],
    artifactSha256: claim.artifact?.sha256 || null,
    artifactRevision: claim.artifact?.sourceRevision || claim.candidate?.revision || null,
    artifactTreeSha: claim.artifact?.sourceTreeSha || claim.candidate?.treeSha || null,
    targetRevision: claim.candidate?.revision || claim.artifact?.sourceRevision || null,
    targetBranch: claim.candidate?.branch || null,
    productKey: claim.artifact?.productKey || claim.candidate?.productKey || null,
    relationships: claim.relationships || [],
    result: suppressed ? null : result, outcome: suppressed ? null : result, verificationRun,
    whatChanged: claim.statement || `${kind}${claim.artifact?.name ? ` — ${claim.artifact.name}` : ''}`,
    requestedAction: claim.statement || null,
    schemaVersion: claim.schemaVersion, typedEvidence: true,
    statementKind: claim.statementKind, negativeControl: claim.negativeControl === true, hypothesis: claim.hypothesis === true,
    identityComplete: claim.identityComplete === true, provenance: claim.provenance || null,
  };
}

export function reconcileTypedEvidence({unstructuredSubjects = [], claims = []} = {}) {
  const typedSubjects = asArray(claims).map(typedClaimToActionableSubject);
  return {
    subjects: [...asArray(unstructuredSubjects), ...typedSubjects],
    unstructuredCount: asArray(unstructuredSubjects).length,
    typedCount: typedSubjects.length,
    provenancePreserved: true,
    note: 'Typed envelopes are additive; reduction still requires exact digest identity and scoped evidence.',
  };
}
