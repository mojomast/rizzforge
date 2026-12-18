// Deterministic historical reconstruction and change explanation (read-only).
// Verification application/scope reduction reuses the canonical production
// reconcile (`summarizeObservedPackages`) rather than maintaining a simplified
// second interpretation engine. Occurrence and observation times are filtered
// independently; incomplete/truncated history is explicit and marks conclusions
// unresolved instead of appearing complete.
import {summarizeObservedPackages} from './operational-state.mjs';

const arr = value => Array.isArray(value) ? value : [];
const lower = value => String(value || '').toLowerCase();
const timeOf = value => { const t = Date.parse(value || ''); return Number.isFinite(t) ? t : null; };
const sortedKeys = obj => Object.fromEntries(Object.keys(obj || {}).sort().map(key => [key, obj[key]]));
const scopeSignature = scope => {
  if (!scope || typeof scope !== 'object') return 'generic';
  const normalized = {};
  for (const dim of ['product','platform','hardware','execution','profile','capability']) normalized[dim] = arr(scope[dim]).map(v => String(v)).filter(v => v && v !== 'standard').sort();
  if (!Object.values(normalized).some(v => v.length)) return 'generic';
  return Object.entries(normalized).filter(([, v]) => v.length).map(([k, v]) => `${k}=${v.join('+')}`).join(';');
};
const revisionMatches = (record, requested) => {
  if (!requested) return true;
  const r = lower(requested);
  const candidates = [record.sourceRevision, record.revision, record.sourceRevisionSha, record.data?.sourceRevision, record.data?.artifactRevision, record.data?.targetRevision].filter(Boolean).map(lower);
  if (!candidates.length) return false;
  return candidates.some(value => value === r || (r.length >= 7 && value.startsWith(r)) || (value.length >= 7 && r.startsWith(value)));
};
const ref = record => ({
  id: record.id || record.sourceId || record.commentId || record.kind || null,
  kind: record.kind || record.action || null,
  commentId: record.commentId || record.sourceCommentId || record.data?.commentId || null,
  sourceUrl: record.sourceUrl || record.data?.sourceUrl || null,
  occurredAt: record.occurredAt || record.sourceTimestamp || record.data?.occurredAt || null,
  observedAt: record.observedAt || record.firstObservedAt || null,
  lifecycleStatus: record.lifecycleStatus || (record.deletedAt ? 'deleted' : record.supersededAt ? 'superseded' : record.correctedAt ? 'corrected' : 'active'),
  deletedAt: record.deletedAt || null, supersededAt: record.supersededAt || null, correctedAt: record.correctedAt || null,
  ...(record.provenanceOnly ? {provenanceOnly: true} : {}),
});
const lifecycleInactiveAt = (record, observedMs) => {
  if (record.provenanceOnly === true) return true;
  const check = value => { if (!value) return false; const t = timeOf(value); if (t === null) return false; return observedMs === null || t <= observedMs; };
  if (check(record.deletedAt)) return true;
  if (check(record.supersededAt)) return true;
  if (check(record.correctedAt)) return true;
  if (['deleted', 'superseded', 'corrected'].includes(lower(record.lifecycleStatus))) return true;
  return false;
};

function mapVerificationSubject(record) {
  const data = record.data || {};
  const runSrc = data.verificationRun && typeof data.verificationRun === 'object' ? data.verificationRun : {};
  const scopeSrc = data.scope && typeof data.scope === 'object' ? data.scope : {};
  const commentId = record.commentId || data.commentId || record.sourceCommentId || null;
  const sha = data.artifactSha256 || record.artifactSha256 || data.sha256 || null;
  const names = arr(data.artifactNames).length ? arr(data.artifactNames) : (data.artifactName ? [data.artifactName] : (data.name ? [data.name] : (sha ? [`sha256:${String(sha).slice(0, 16)}`] : [])));
  const first = (...values) => values.find(v => v !== undefined && v !== null && v !== '') ?? null;
  const verificationRun = {
    ...runSrc,
    commentId,
    verifierRevision: first(runSrc.verifierRevision, data.verifierRevision, scopeSrc.verifierRevision, record.verifierRevision),
    result: first(runSrc.result, data.result, record.result),
    passedChecks: runSrc.passedChecks ?? data.passedChecks ?? scopeSrc.passedChecks ?? [],
    failedChecks: runSrc.failedChecks ?? data.failedChecks ?? scopeSrc.failedChecks ?? [],
    requestedChecks: runSrc.requestedChecks ?? data.requestedChecks ?? scopeSrc.requestedChecks ?? [],
    executedChecks: runSrc.executedChecks ?? data.executedChecks ?? scopeSrc.executedChecks ?? [],
    skippedChecks: runSrc.skippedChecks ?? data.skippedChecks ?? scopeSrc.skippedChecks ?? [],
    unavailableChecks: runSrc.unavailableChecks ?? data.unavailableChecks ?? scopeSrc.unavailableChecks ?? [],
    platform: first(runSrc.platform, data.platform, scopeSrc.platform, record.platform),
    environment: first(runSrc.environment, data.environment, scopeSrc.environment, record.environment),
    profile: first(runSrc.profile, data.profile, scopeSrc.profile, scopeSrc.buildProfile, record.profile),
    buildProfile: first(runSrc.buildProfile, data.buildProfile, scopeSrc.buildProfile),
    executionScope: first(runSrc.executionScope, data.executionScope, scopeSrc.executionScope, data.host, scopeSrc.host),
    host: first(runSrc.host, data.host, scopeSrc.host),
    integration: first(runSrc.integration, data.integration, scopeSrc.integration),
    backend: first(runSrc.backend, data.backend, scopeSrc.backend),
    hardwareRequirements: runSrc.hardwareRequirements ?? data.hardwareRequirements ?? scopeSrc.hardwareRequirements ?? data.hardware ?? scopeSrc.hardware ?? [],
    hardware: runSrc.hardware ?? data.hardware ?? scopeSrc.hardware ?? [],
    capability: runSrc.capability ?? data.capability ?? scopeSrc.capability ?? scopeSrc.capabilities ?? null,
    capabilities: runSrc.capabilities ?? data.capabilities ?? scopeSrc.capabilities ?? null,
    productKey: first(runSrc.productKey, data.productKey, scopeSrc.productKey, record.productKey),
    rawCentralDirectoryCheck: (runSrc.rawCentralDirectoryCheck ?? data.rawCentralDirectoryCheck) === true,
    containerDefect: (runSrc.containerDefect ?? data.containerDefect) === true,
    scopeComplete: (runSrc.scopeComplete ?? data.scopeComplete) === true,
    applicableScope: first(runSrc.applicableScope, data.applicableScope, scopeSrc.applicableScope),
    evidenceApplicability: runSrc.evidenceApplicability || scopeSrc.evidenceApplicability || data.evidenceApplicability || null,
    applicability: runSrc.applicability || scopeSrc.applicability || data.applicability || null,
    provenance: runSrc.provenance || data.provenance || {commentId, sourceUrl: record.sourceUrl || data.sourceUrl || null, occurredAt: record.occurredAt || data.occurredAt || null, observedAt: record.observedAt || data.observedAt || null},
  };
  return {
    action: 'verification_assessment', actionable: true, commentId,
    artifactNames: names, artifactSha256: sha, artifactRevision: first(data.artifactRevision, data.revision, record.revision, record.sourceRevision),
    targetRevision: first(data.targetRevision, data.revision, record.revision, record.sourceRevision), targetTree: first(data.targetTree, data.tree, record.tree),
    productKey: first(data.productKey, record.productKey, runSrc.productKey, scopeSrc.productKey),
    occurredAt: record.occurredAt || data.occurredAt || record.sourceTimestamp || null,
    observedAt: record.observedAt || data.observedAt || null,
    sourceUrl: record.sourceUrl || data.sourceUrl || null,
    result: first(data.result, record.result), executionCompleted: data.executionCompleted === true,
    nonFinal: data.nonFinal === true, closedAssessment: data.closedAssessment === true, doNotRepeat: data.doNotRepeat === true,
    transfer: data.transfer || null, verificationRun, sourceEvidence: arr(data.sourceEvidence).length ? data.sourceEvidence : [{commentId, sourceUrl: record.sourceUrl || data.sourceUrl || null, excerpt: data.summary || data.title || null}],
  };
}

function mapHistorySubject(record) {
  const data = record.data || {};
  if (data.verificationRun || data.action === 'verification_assessment' || data.action === 'verification_claim' || data.action === 'artifact_transfer') {
    // Preserve the raw subject but fill missing provenance/timestamps without rewriting its verificationRun dimensions.
    const subject = {...data, commentId: data.commentId || record.commentId || record.sourceCommentId || null, occurredAt: data.occurredAt || record.occurredAt || record.sourceTimestamp || null, observedAt: data.observedAt || record.observedAt || null, sourceUrl: data.sourceUrl || record.sourceUrl || null};
    if (subject.artifactSha256 && !arr(subject.artifactNames).length && !subject.artifactName && !subject.name) subject.artifactNames = [`sha256:${String(subject.artifactSha256).slice(0, 16)}`];
    return subject;
  }
  return mapVerificationSubject(record);
}

export function reconstructOperationalHistory({records = [], at = null, observedBefore = null, sourceRevision = null, traceId = null, retrievalLimit = null, totalAvailable = null, truncated = false, pagination = null, completeness: suppliedCompleteness = null} = {}) {
  const atMs = at ? timeOf(at) : null;
  const observedMs = observedBefore ? timeOf(observedBefore) : null;
  if (at && atMs === null) throw Object.assign(new Error('invalid historical occurrence cutoff'), {code: 'invalid_parameter'});
  if (observedBefore && observedMs === null) throw Object.assign(new Error('invalid historical observation cutoff'), {code: 'invalid_parameter'});
  const filtered = [];
  let futureOccurrence = 0, futureObservation = 0, wrongRevision = 0;
  for (const record of arr(records)) {
    if (!record || typeof record !== 'object') continue;
    if (atMs !== null) {
      const occurred = timeOf(record.occurredAt || record.sourceTimestamp || record.data?.occurredAt);
      if (occurred !== null && occurred > atMs) { futureOccurrence += 1; continue; }
      if (occurred === null && timeOf(record.observedAt || record.firstObservedAt) !== null && timeOf(record.observedAt || record.firstObservedAt) > atMs) { futureOccurrence += 1; continue; }
    }
    if (observedMs !== null) {
      const observed = timeOf(record.observedAt || record.firstObservedAt);
      // Missing observation time fails closed when an observation cutoff is requested.
      if (observed === null || observed > observedMs) { futureObservation += 1; continue; }
    }
    if (!revisionMatches(record, sourceRevision)) { wrongRevision += 1; continue; }
    filtered.push(record);
  }
  filtered.sort((a, b) => {
    const ac = timeOf(a.occurredAt || a.sourceTimestamp) ?? 0, bc = timeOf(b.occurredAt || b.sourceTimestamp) ?? 0;
    if (ac !== bc) return ac - bc;
    const ao = timeOf(a.observedAt) ?? 0, bo = timeOf(b.observedAt) ?? 0;
    if (ao !== bo) return ao - bo;
    return String(a.id || a.commentId || a.kind || '').localeCompare(String(b.id || b.commentId || b.kind || ''));
  });
  const limit = Number.isFinite(Number(retrievalLimit)) && Number(retrievalLimit) > 0 ? Math.floor(Number(retrievalLimit)) : null;
  const omittedByRetrievalLimit = limit && filtered.length > limit ? filtered.length - limit : 0;
  const selected = omittedByRetrievalLimit ? filtered.slice(0, limit) : filtered;
  const included = selected;
  const provenanceOnly = included.filter(record => lifecycleInactiveAt(record, observedMs));
  const active = included.filter(record => !lifecycleInactiveAt(record, observedMs));
  // Canonical production verification reduction. All applicability dimensions supported by operational-state.mjs flow through here.
  const historySubjects = [];
  for (const record of active) {
    const kind = lower(record.kind || record.data?.kind);
    if (['subject', 'actionable_subject'].includes(kind) || record.data?.action) historySubjects.push(mapHistorySubject(record));
    else if (['verification', 'verification_result', 'verification_assessment'].includes(kind) || (record.data?.result && (record.data?.failedChecks || record.data?.passedChecks || record.data?.verificationRun))) historySubjects.push(mapVerificationSubject(record));
  }
  const packages = summarizeObservedPackages({actionable_subject: historySubjects});
  // Preserve verification records that had no resolvable package identity; they remain explicit unresolved evidence.
  const attachedEvidenceIds = new Set(historySubjects.map(s => s.commentId).filter(Boolean));
  const unresolvedVerificationEvidence = included.filter(r => ['verification','verification_result'].includes(lower(r.kind)) && r.commentId && !attachedEvidenceIds.has(String(r.commentId))).map(ref);
  const blockers = new Map();
  const defects = new Map();
  const candidates = new Map();
  const ownership = new Map();
  const requests = new Map();
  const decisions = new Map();
  const resolvedBlockerKeys = new Set();
  for (const record of active) {
    const r = ref(record);
    const data = record.data || {};
    if (record.kind === 'defect' || record.kind === 'product_defect' || data.kind === 'defect') {
      const key = data.key || record.subjectId || record.id || r.id;
      const state = data.status || record.status || 'open';
      defects.set(String(key), {key: String(key), state, title: data.title || record.title || String(key), artifactSha256: data.artifactSha256 || null, occurredAt: r.occurredAt, observedAt: r.observedAt, evidence: r});
    }
    if (record.kind === 'candidate' || data.candidateRevision || (data.revision && ['active','superseded','promoted'].includes(data.status))) {
      const revision = data.candidateRevision || data.revision || record.subjectId;
      const key = data.candidateKey || data.branch || 'primary';
      candidates.set(String(key), {key: String(key), revision, status: data.status || record.status || 'observed', evidence: r, occurredAt: r.occurredAt, observedAt: r.observedAt});
    }
    if (record.kind === 'ownership' || record.kind === 'handoff' || data.ownerRoleKey || data.owner) {
      const target = data.target || record.subjectId || data.candidateKey || data.artifactSha256 || record.id;
      const owner = data.ownerRoleKey || data.owner || data.receiverRoleKey || data.toRoleKey || null;
      if (target && owner) ownership.set(String(target), {target: String(target), ownerRoleKey: owner, evidence: r, occurredAt: r.occurredAt, observedAt: r.observedAt});
    }
    if (record.kind === 'request' || data.requestId || data.action === 'verification_request') {
      const id = data.requestId || record.subjectId || record.id || r.id;
      const existing = requests.get(String(id));
      requests.set(String(id), {id: String(id), title: data.title || record.title || String(id), status: data.status || existing?.status || 'open', receiverRoleKey: data.receiverRoleKey || data.targetRoleKey || existing?.receiverRoleKey || null, artifactSha256: data.artifactSha256 || existing?.artifactSha256 || null, evidence: r, occurredAt: r.occurredAt, observedAt: r.observedAt});
    }
    if (record.kind === 'closure' || data.closesRequestId || ['closed','cancelled','rejected'].includes(lower(data.status))) {
      if (data.closesRequestId) {
        const req = requests.get(String(data.closesRequestId));
        if (req) req.status = lower(data.status) === 'rejected' ? 'rejected' : lower(data.status) === 'cancelled' ? 'cancelled' : 'closed';
      }
    }
    if (data.decisionId || record.kind === 'decision') {
      const id = data.decisionId || record.subjectId || record.id || r.id;
      decisions.set(String(id), {id: String(id), status: data.status || 'recorded', summary: data.summary || record.title || null, evidence: r});
    }
    if (record.kind === 'resolve_blocker' || data.resolvesBlockerKey || data.resolves) {
      const key = data.resolvesBlockerKey || data.resolves;
      if (key) { blockers.delete(String(key)); resolvedBlockerKeys.add(String(key)); }
      const defectKey = data.resolvesDefectKey || data.resolvesDefect;
      if (defectKey && defects.has(String(defectKey))) defects.set(String(defectKey), {...defects.get(String(defectKey)), state: 'resolved', resolvedAt: r.occurredAt, resolvedBy: r});
    }
    if (record.kind === 'defect_resolved' || data.resolvesDefectKey) {
      const key = data.resolvesDefectKey || data.defectKey || record.subjectId;
      if (key && defects.has(String(key))) defects.set(String(key), {...defects.get(String(key)), state: 'resolved', resolvedAt: r.occurredAt, resolvedBy: r});
      if (key) resolvedBlockerKeys.add(`defect:${String(key)}`);
    }
  }
  // Observe-time lookup by comment id for canonical verification scope details.
  const observationByComment = new Map();
  for (const record of included) {
    const cid = record.commentId || record.data?.commentId || null;
    if (cid) observationByComment.set(String(cid), {observedAt: record.observedAt || null, sourceUrl: record.sourceUrl || record.data?.sourceUrl || null, occurredAt: record.occurredAt || null});
  }
  const verifications = new Map();
  for (const pkg of packages) {
    const artifactKey = pkg.sha256 || pkg.name || 'package';
    if (pkg.failedScopes?.length || pkg.packageFullyCompliant === false) {
      const blockerKey = `package:${artifactKey}`;
      if (!resolvedBlockerKeys.has(blockerKey) && !resolvedBlockerKeys.has(artifactKey)) {
        const failureScopes = pkg.activeFailureScopes?.length ? pkg.activeFailureScopes : (pkg.failedScopes || []).map(check => ({check, scope: null, commentId: pkg.currentVerificationRun?.commentId || null}));
        blockers.set(blockerKey, {key: blockerKey, title: `${pkg.name || artifactKey}: ${pkg.failedScopes?.join(', ') || 'not compliant'}`, failedScopes: arr(pkg.failedScopes), artifactSha256: pkg.sha256 || null, artifactName: pkg.name || null, productKey: pkg.productKey || null, occurredAt: pkg.currentVerificationRun?.occurredAt || null, observedAt: null, evidence: pkg.currentVerificationRun?.provenance || {commentId: pkg.currentVerificationRun?.commentId || null, sourceUrl: pkg.currentVerificationRun?.sourceUrl || null}, application: {failedScopeDetails: failureScopes, identityUnresolvedEvidence: pkg.identityUnresolvedEvidence === true, failedScopeProvenance: pkg.failedScopeProvenance || null}, scopeSignature: scopeSignature(pkg.currentVerificationRun?.applicability), remainingScopes: arr(pkg.failedScopes)});
      }
    }
  }
  // Canonical verification scope details carry all production applicability dimensions.
  const addVerification = (pkg, check, status, scope, detail = {}) => {
    if (!check) return;
    const artifactKey = pkg.sha256 || pkg.name || 'package';
    const sig = scopeSignature(scope);
    const key = `${artifactKey}|${check}|${sig}`;
    const observation = detail.commentId ? observationByComment.get(String(detail.commentId)) : null;
    const existing = verifications.get(key);
    const occurredAt = detail.occurredAt || pkg.currentVerificationRun?.occurredAt || null;
    if (!existing || String(occurredAt || '') >= String(existing.occurredAt || '')) {
      verifications.set(key, {
        key, scope: check, artifactKey, artifactSha256: pkg.sha256 || null, artifactName: pkg.name || null, productKey: pkg.productKey || null,
        status, applicability: scope || null, applicabilitySignature: sig,
        verifierRevision: detail.verifierRevision || pkg.verifierRevision || null,
        occurredAt, observedAt: observation?.observedAt || null,
        evidence: {commentId: detail.commentId || null, sourceUrl: detail.sourceUrl || observation?.sourceUrl || pkg.currentVerificationRun?.sourceUrl || null, occurredAt, observedAt: observation?.observedAt || null},
        remainingBlockers: arr(pkg.failedScopes), packageFullyCompliant: pkg.packageFullyCompliant,
      });
    }
  };
  for (const pkg of packages) {
    if (arr(pkg.verificationScopeDetails).length) {
      for (const detail of pkg.verificationScopeDetails) addVerification(pkg, detail.check, detail.status, detail.scope, detail);
    } else {
      for (const check of arr(pkg.failedScopes)) addVerification(pkg, check, 'failed', pkg.currentVerificationRun?.applicability || null, {commentId: pkg.currentVerificationRun?.commentId, occurredAt: pkg.currentVerificationRun?.occurredAt, verifierRevision: pkg.verifierRevision});
      for (const check of arr(pkg.unaffectedScopedChecks)) addVerification(pkg, check, 'passed', pkg.currentVerificationRun?.applicability || null, {commentId: pkg.currentVerificationRun?.commentId, occurredAt: pkg.currentVerificationRun?.occurredAt, verifierRevision: pkg.verifierRevision});
    }
    for (const failure of arr(pkg.activeFailureScopes)) addVerification(pkg, failure.check, 'failed', failure.scope, failure);
  }
  for (const blockedKey of resolvedBlockerKeys) blockers.delete(blockedKey);
  const mergedBlockers = [];
  for (const blocker of blockers.values()) {
    const existing = mergedBlockers.find(b => (blocker.artifactSha256 && b.artifactSha256 === blocker.artifactSha256) && JSON.stringify(arr(b.failedScopes).slice().sort()) === JSON.stringify(arr(blocker.failedScopes).slice().sort()));
    if (!existing) mergedBlockers.push(blocker);
    else if (String(blocker.observedAt || blocker.occurredAt || '') > String(existing.observedAt || existing.occurredAt || '')) Object.assign(existing, blocker);
  }
  const recommendations = [];
  for (const req of requests.values()) if (['open','pending'].includes(lower(req.status))) recommendations.push({key: `request:${req.id}`, action: req.title, recipientRoleKey: req.receiverRoleKey || null, source: req.evidence});
  for (const blocker of mergedBlockers) recommendations.push({key: `blocker:${blocker.key}`, action: `Resolve blocker: ${blocker.title}`, recipientRoleKey: null, source: blocker.evidence, category: 'confirmed_blocker'});
  const includedRefs = included.map(ref);
  const retrievedTotal = totalAvailable === null || totalAvailable === undefined ? records.length : Number(totalAvailable);
  const truncatedByLimit = Boolean(truncated || omittedByRetrievalLimit > 0 || (limit !== null && retrievedTotal > limit));
  const completeness = suppliedCompleteness ? {...suppliedCompleteness, truncated: Boolean(suppliedCompleteness.truncated || truncatedByLimit), complete: suppliedCompleteness.complete === true && !truncatedByLimit} : {
    complete: !truncatedByLimit,
    truncated: truncatedByLimit,
    reason: truncatedByLimit ? 'retrieval_limit_exceeded' : null,
    retrievalLimit: limit,
    returnedEvidenceCount: included.length,
    returnedRecordCount: records.length,
    totalAvailable: retrievedTotal,
    omittedByRetrievalLimit,
    pagination: pagination || null,
    continuation: pagination?.continuation || null,
    retention: {policy: 'Bounded read from existing ops_events/ops_records; no new unbounded history store. Continuation/retention follow existing sync/database backup policies.'},
  };
  completeness.returnedEvidenceCount = included.length;
  completeness.returnedRecordCount = records.length;
  completeness.totalAvailable = retrievedTotal;
  completeness.omittedByRetrievalLimit = omittedByRetrievalLimit;
  completeness.retrievalLimit = completeness.retrievalLimit ?? limit;
  if (!completeness.retention) completeness.retention = {policy: 'Bounded read from existing ops_events/ops_records; no new unbounded history store.'};
  if (completeness.complete === false) completeness.reason = completeness.reason || 'retrieval_limit_exceeded';
  const state = {
    blockers: mergedBlockers.sort((a, b) => a.key.localeCompare(b.key)),
    defects: [...defects.values()].sort((a, b) => a.key.localeCompare(b.key)),
    candidates: [...candidates.values()].sort((a, b) => a.key.localeCompare(b.key)),
    ownership: [...ownership.values()].sort((a, b) => a.target.localeCompare(b.target)),
    requests: [...requests.values()].sort((a, b) => a.id.localeCompare(b.id)),
    verifications: [...verifications.values()].sort((a, b) => a.key.localeCompare(b.key)),
    decisions: [...decisions.values()].sort((a, b) => a.id.localeCompare(b.id)),
    recommendations: recommendations.sort((a, b) => a.key.localeCompare(b.key)),
    packages,
    unresolvedVerificationEvidence,
    conclusionsStatus: completeness.complete ? 'complete_evidence' : 'unresolved_incomplete_history',
    conclusionsUnresolved: completeness.complete === false,
  };
  return {
    schemaVersion: 2, traceId: traceId || null,
    occurrenceCutoff: at || null, observationCutoff: observedBefore || null, sourceRevision: sourceRevision || null,
    completeness,
    includedEvidenceCount: included.length, includedEvidence: includedRefs.slice(-200),
    provenanceOnlyEvidenceCount: provenanceOnly.length, provenanceOnlyEvidence: provenanceOnly.map(ref).slice(-100),
    excludedForLeakage: {futureOccurrence, futureObservation, wrongSourceRevision: wrongRevision, totalExcluded: futureOccurrence + futureObservation + wrongRevision},
    timingDistinction: 'occurredAt/sourceTimestamp is when upstream evidence occurred; observedAt/firstObservedAt is when RizzForge observed/reconciled it. Filters are independent; missing observation time fails closed when an observation cutoff is requested. Verification applicability/scope is reduced by the canonical production operational-state reconciler.',
    state,
    readOnly: true, noLlm: true,
  };
}

export function compareHistoricalStates(earlier, later) {
  if (!earlier?.state || !later?.state) throw Object.assign(new Error('two reconstructed states are required'), {code: 'invalid_parameter'});
  const byKey = (items, key = 'key') => new Map(arr(items).map(item => [String(item[key]), item]));
  const transitions = {newBlockers: [], resolvedBlockers: [], supersededCandidates: [], changedOwnership: [], newlyVerifiedScopes: [], reopenedObligations: [], changedRecommendations: [], newEvidence: []};
  const earlierBlockers = byKey(earlier.state.blockers), laterBlockers = byKey(later.state.blockers);
  for (const [key, item] of laterBlockers) if (!earlierBlockers.has(key)) transitions.newBlockers.push({key, before: null, after: item, causingEvidence: [item.evidence].filter(Boolean), explanation: `New blocker introduced: ${item.title}`});
  for (const [key, item] of earlierBlockers) if (!laterBlockers.has(key)) {
    const resolvedBy = arr(later.state.defects).find(d => d.state === 'resolved' && (d.artifactSha256 && d.artifactSha256 === item.artifactSha256 || lower(d.title) === lower(item.title)))?.resolvedBy || arr(later.state.includedEvidence).at(-1) || null;
    transitions.resolvedBlockers.push({key, before: item, after: null, causingEvidence: [resolvedBy].filter(Boolean), explanation: `Blocker no longer active: ${item.title}`});
  }
  const eDef = byKey(earlier.state.defects), lDef = byKey(later.state.defects);
  for (const [key, item] of lDef) if (!eDef.has(key) || (eDef.get(key).state !== 'resolved' && item.state === 'resolved')) transitions.resolvedBlockers.push({key, before: eDef.get(key) || null, after: item, causingEvidence: [item.resolvedBy || item.evidence].filter(Boolean), explanation: `Resolved defect: ${item.title}`});
  for (const [key, item] of byKey(later.state.candidates)) {
    const before = byKey(earlier.state.candidates).get(key);
    if (before && (before.revision !== item.revision || before.status !== item.status)) transitions.supersededCandidates.push({key, before, after: item, causingEvidence: [item.evidence].filter(Boolean), explanation: before.revision !== item.revision ? `Candidate revision changed from ${before.revision || 'unknown'} to ${item.revision || 'unknown'}` : `Candidate status changed ${before.status} → ${item.status}`});
    else if (!before && item.status === 'superseded') transitions.supersededCandidates.push({key, before: null, after: item, causingEvidence: [item.evidence].filter(Boolean), explanation: `Candidate superseded: ${item.revision || key}`});
  }
  for (const [key, item] of byKey(later.state.ownership, 'target')) {
    const before = byKey(earlier.state.ownership, 'target').get(key);
    if (!before || before.ownerRoleKey !== item.ownerRoleKey) transitions.changedOwnership.push({key, before, after: item, causingEvidence: [item.evidence].filter(Boolean), explanation: `Ownership for ${key} changed from ${before?.ownerRoleKey || 'unassigned'} to ${item.ownerRoleKey}`});
  }
  const earlierScopes = byKey(earlier.state.verifications), laterScopes = byKey(later.state.verifications);
  for (const [key, item] of laterScopes) {
    const before = earlierScopes.get(key);
    if (item.status === 'passed' && (!before || before.status !== 'passed')) transitions.newlyVerifiedScopes.push({key, before: before || null, after: item, causingEvidence: [item.evidence].filter(Boolean), explanation: `Scope ${item.scope} newly passed for ${item.artifactKey} under applicability ${item.applicabilitySignature}${arr(item.remainingBlockers).length ? `; remaining active failures: ${arr(item.remainingBlockers).join(', ')}` : ''}`});
  }
  const earlierRequests = byKey(earlier.state.requests, 'id'), laterRequests = byKey(later.state.requests, 'id');
  for (const [key, item] of laterRequests) {
    const before = earlierRequests.get(key);
    if (before && ['closed','cancelled','rejected'].includes(lower(before.status)) && ['open','pending'].includes(lower(item.status))) transitions.reopenedObligations.push({key, before, after: item, causingEvidence: [item.evidence].filter(Boolean), explanation: `Request ${key} reopened: ${before.status} → ${item.status}`});
  }
  for (const [key, item] of laterBlockers) {
    const before = earlierBlockers.get(key);
    if (!before) {
      const priorDefect = eDef.get(key) || eDef.get(item.artifactSha256 || '');
      if (priorDefect?.state === 'resolved') transitions.reopenedObligations.push({key, before: priorDefect, after: item, causingEvidence: [item.evidence].filter(Boolean), explanation: `Previously resolved blocker/defect ${key} reopened`});
    }
  }
  const earlierRecs = byKey(earlier.state.recommendations), laterRecs = byKey(later.state.recommendations);
  for (const [key, item] of laterRecs) {
    const before = earlierRecs.get(key);
    if (!before || before.action !== item.action || before.recipientRoleKey !== item.recipientRoleKey) transitions.changedRecommendations.push({key, before: before || null, after: item, causingEvidence: [item.source].filter(Boolean), explanation: before ? `Recommendation changed: “${before.action}” → “${item.action}”${before.recipientRoleKey !== item.recipientRoleKey ? `; recipient ${before.recipientRoleKey || 'unassigned'} → ${item.recipientRoleKey || 'unassigned'}` : ''}` : `New recommendation: ${item.action}`});
  }
  for (const [key, item] of earlierRecs) if (!laterRecs.has(key)) transitions.changedRecommendations.push({key, before: item, after: null, causingEvidence: [], explanation: `Recommendation retired/resolved: ${item.action}`});
  const earlierEvidenceIds = new Set(arr(earlier.includedEvidence).map(e => `${e.commentId || ''}|${e.id || ''}|${e.sourceUrl || ''}`));
  const newEvidence = arr(later.includedEvidence).filter(e => !earlierEvidenceIds.has(`${e.commentId || ''}|${e.id || ''}|${e.sourceUrl || ''}`));
  transitions.newEvidence = newEvidence.slice(-100);
  const reconstructionComplete = earlier.completeness?.complete !== false && later.completeness?.complete !== false;
  const transitionKeys = ['newBlockers','resolvedBlockers','supersededCandidates','changedOwnership','newlyVerifiedScopes','reopenedObligations','changedRecommendations'];
  if (!reconstructionComplete) {
    for (const key of transitionKeys) for (const item of transitions[key]) { item.qualifiedByIncompleteEvidence = true; item.confidence = 'unresolved_incomplete_history'; }
  }
  return {
    schemaVersion: 2,
    reconstructionComplete,
    conclusionsStatus: reconstructionComplete ? 'complete_evidence' : 'unresolved_incomplete_history',
    unresolvedConclusions: reconstructionComplete ? [] : transitionKeys,
    qualificationNote: reconstructionComplete ? null : 'Historical retrieval was truncated/limited. Absence of a transition cannot be treated as absence of evidence; all transition conclusions are unresolved until the bounded history is continued/completed.',
    retrievalCompleteness: {earlier: earlier.completeness || null, later: later.completeness || null},
    earlier: {occurrenceCutoff: earlier.occurrenceCutoff, observationCutoff: earlier.observationCutoff, sourceRevision: earlier.sourceRevision, includedEvidenceCount: earlier.includedEvidenceCount, provenanceOnlyEvidenceCount: earlier.provenanceOnlyEvidenceCount, excludedForLeakage: earlier.excludedForLeakage},
    later: {occurrenceCutoff: later.occurrenceCutoff, observationCutoff: later.observationCutoff, sourceRevision: later.sourceRevision, includedEvidenceCount: later.includedEvidenceCount, provenanceOnlyEvidenceCount: later.provenanceOnlyEvidenceCount, excludedForLeakage: later.excludedForLeakage},
    transitions, transitionCounts: Object.fromEntries(Object.entries(transitions).map(([k, v]) => [k, v.length])),
    changed: Object.entries(transitions).some(([k, v]) => k !== 'newEvidence' && v.length > 0),
    readOnly: true,
  };
}

export function historyComparisonMarkdown(comparison) {
  const lines = ['# Historical change explanation', ''];
  if (comparison.reconstructionComplete === false) lines.push(`**INCOMPLETE HISTORY — CONCLUSIONS UNRESOLVED:** ${comparison.qualificationNote || 'Historical evidence was truncated.'}`, '');
  lines.push(`Earlier: occurred≤${comparison.earlier.occurrenceCutoff || 'n/a'} observed≤${comparison.earlier.observationCutoff || 'n/a'} revision=${comparison.earlier.sourceRevision || 'any'} (${comparison.earlier.includedEvidenceCount} evidence records; provenance-only=${comparison.earlier.provenanceOnlyEvidenceCount || 0})`, `Later: occurred≤${comparison.later.occurrenceCutoff || 'n/a'} observed≤${comparison.later.observationCutoff || 'n/a'} revision=${comparison.later.sourceRevision || 'any'} (${comparison.later.includedEvidenceCount} evidence records; provenance-only=${comparison.later.provenanceOnlyEvidenceCount || 0})`, `Future evidence excluded: earlier futureOccurrence=${comparison.earlier.excludedForLeakage.futureOccurrence}, futureObservation=${comparison.earlier.excludedForLeakage.futureObservation}, wrongRevision=${comparison.earlier.excludedForLeakage.wrongSourceRevision}`, `Reconstruction: ${comparison.reconstructionComplete ? 'complete' : 'INCOMPLETE/UNRESOLVED'}`, '');
  const sections = [['newBlockers', 'Newly introduced blockers'], ['resolvedBlockers', 'Resolved blockers/defects'], ['supersededCandidates', 'Superseded candidates'], ['changedOwnership', 'Changed ownership'], ['newlyVerifiedScopes', 'Newly verified scopes'], ['reopenedObligations', 'Reopened obligations'], ['changedRecommendations', 'Changed recommendations']];
  for (const [key, title] of sections) {
    const items = comparison.transitions[key] || [];
    if (!items.length) continue;
    lines.push(`## ${title} (${items.length})`);
    for (const item of items.slice(0, 30)) lines.push(`- ${item.explanation}${item.causingEvidence?.length ? ` — evidence: ${item.causingEvidence.map(e => e.commentId ? `#${e.commentId}` : (e.sourceUrl || e.id || 'record')).join(', ')}` : ''}`);
    lines.push('');
  }
  if (!comparison.changed) lines.push(comparison.reconstructionComplete ? 'No material category transitions detected between these reconstructed states.' : 'No transitions detected in the loaded subset, but the history is incomplete so absence of transitions is unresolved.');
  lines.push('', 'Deterministic read-only reconstruction; verification scope/applicability uses the canonical production reconciler. Occurrence and observation times are filtered separately; future evidence cannot leak into historical state.');
  return lines.join('\n');
}
