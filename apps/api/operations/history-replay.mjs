// Deterministic historical reconstruction and change explanation (read-only).
// Distinguishes evidence occurrence time from observation/reconciliation time
// and filters future evidence before deriving any state.
import {summarizeObservedPackages} from './operational-state.mjs';

const arr = value => Array.isArray(value) ? value : [];
const lower = value => String(value || '').toLowerCase();
const timeOf = value => { const t = Date.parse(value || ''); return Number.isFinite(t) ? t : null; };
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
});

export function reconstructOperationalHistory({records = [], at = null, observedBefore = null, sourceRevision = null, traceId = null} = {}) {
  const atMs = at ? timeOf(at) : null;
  const observedMs = observedBefore ? timeOf(observedBefore) : null;
  if (at && atMs === null) throw Object.assign(new Error('invalid historical occurrence cutoff'), {code: 'invalid_parameter'});
  if (observedBefore && observedMs === null) throw Object.assign(new Error('invalid historical observation cutoff'), {code: 'invalid_parameter'});
  const included = [];
  let futureOccurrence = 0, futureObservation = 0, wrongRevision = 0;
  for (const record of arr(records)) {
    if (!record || typeof record !== 'object') continue;
    if (atMs !== null) {
      const occurred = timeOf(record.occurredAt || record.sourceTimestamp || record.data?.occurredAt);
      if (occurred !== null && occurred > atMs) { futureOccurrence += 1; continue; }
    }
    if (observedMs !== null) {
      const observed = timeOf(record.observedAt || record.firstObservedAt);
      // If observation time is missing, fail closed for a historical point-in-time reconstruction when an observation cutoff is requested.
      if (observed === null || observed > observedMs) { futureObservation += 1; continue; }
    }
    if (!revisionMatches(record, sourceRevision)) { wrongRevision += 1; continue; }
    included.push(record);
  }
  included.sort((a, b) => {
    const ac = timeOf(a.occurredAt || a.sourceTimestamp) ?? 0, bc = timeOf(b.occurredAt || b.sourceTimestamp) ?? 0;
    if (ac !== bc) return ac - bc;
    const ao = timeOf(a.observedAt) ?? 0, bo = timeOf(b.observedAt) ?? 0;
    if (ao !== bo) return ao - bo;
    return String(a.id || a.commentId || a.kind || '').localeCompare(String(b.id || b.commentId || b.kind || ''));
  });
  const subjects = included.filter(r => ['subject', 'actionable_subject'].includes(r.kind) || r.data?.action).map(r => ({...(r.data || {}), commentId: r.commentId || r.data?.commentId || r.sourceCommentId || null, occurredAt: r.occurredAt || r.data?.occurredAt || null, observedAt: r.observedAt || r.data?.observedAt || null, sourceUrl: r.sourceUrl || r.data?.sourceUrl || null}));
  const packages = summarizeObservedPackages({actionable_subject: subjects});
  const blockers = new Map();
  const defects = new Map();
  const candidates = new Map();
  const ownership = new Map();
  const requests = new Map();
  const verifications = new Map();
  const decisions = new Map();
  const closures = [];
  const addScope = (scope, status, record, artifactKey) => {
    if (!scope) return;
    const key = `${artifactKey || 'generic'}|${scope}`;
    const existing = verifications.get(key);
    const occurred = record.occurredAt || record.sourceTimestamp || record.data?.occurredAt || null;
    if (!existing || String(occurred || '') >= String(existing.occurredAt || '')) verifications.set(key, {key, scope, artifactKey: artifactKey || null, status, occurredAt: occurred, observedAt: record.observedAt || null, evidence: ref(record)});
  };
  for (const record of included) {
    const r = ref(record);
    const data = record.data || {};
    if (record.kind === 'defect' || record.kind === 'product_defect' || data.kind === 'defect') {
      const key = data.key || record.subjectId || record.id || r.id;
      const state = data.status || record.status || 'open';
      defects.set(String(key), {key: String(key), state, title: data.title || record.title || String(key), artifactSha256: data.artifactSha256 || null, occurredAt: r.occurredAt, observedAt: r.observedAt, evidence: r});
    }
    if (record.kind === 'candidate' || data.candidateRevision || data.revision && (data.status === 'active' || data.status === 'superseded' || data.status === 'promoted')) {
      const revision = data.candidateRevision || data.revision || record.subjectId;
      const key = data.candidateKey || data.branch || 'primary';
      candidates.set(String(key), {key: String(key), revision, status: data.status || record.status || 'observed', evidence: r, occurredAt: r.occurredAt, observedAt: r.observedAt});
    }
    if (record.kind === 'ownership' || record.kind === 'handoff' || data.ownerRoleKey || data.owner) {
      const target = data.target || record.subjectId || data.candidateKey || data.artifactSha256 || record.id;
      const owner = data.ownerRoleKey || data.owner || data.receiverRoleKey || data.toRoleKey || null;
      if (target && owner) ownership.set(String(target), {target: String(target), ownerRoleKey: owner, evidence: r, occurredAt: r.occurredAt, observedAt: r.observedAt});
    }
    if (record.kind === 'request' || data.action === 'verification_request' || data.requestId) {
      const id = data.requestId || record.subjectId || record.id || r.id;
      requests.set(String(id), {id: String(id), title: data.title || record.title || String(id), status: data.status || 'open', receiverRoleKey: data.receiverRoleKey || data.targetRoleKey || null, artifactSha256: data.artifactSha256 || null, evidence: r, occurredAt: r.occurredAt});
    }
    if (record.kind === 'closure' || data.closesRequestId || data.status === 'closed' || data.status === 'cancelled' || data.status === 'rejected') {
      closures.push({record, data, ref: r});
      if (data.closesRequestId) {
        const req = requests.get(String(data.closesRequestId));
        if (req) req.status = data.status === 'rejected' ? 'rejected' : data.status === 'cancelled' ? 'cancelled' : 'closed';
      }
    }
    if (data.result && (record.kind === 'verification' || data.failedChecks || data.passedChecks)) {
      const artifactKey = data.artifactSha256 || data.artifactId || data.artifactName || 'generic';
      for (const scope of arr(data.failedChecks)) addScope(scope, 'failed', record, artifactKey);
      for (const scope of arr(data.passedChecks)) if (!arr(data.failedChecks).includes(scope)) addScope(scope, 'passed', record, artifactKey);
      if (arr(data.failedChecks).length || data.result === 'failed' || data.result === 'failed_or_partial') {
        const key = data.key || data.artifactSha256 || data.artifactName || data.blockerId || `${productKeyFor(data)}:${data.revision || record.revision || ''}:${arr(data.failedChecks).join(',') || 'failure'}`;
        blockers.set(String(key), {key: String(key), title: data.title || data.artifactName || `Failure ${key}`, failedScopes: arr(data.failedChecks), artifactSha256: data.artifactSha256 || null, artifactName: data.artifactName || null, productKey: productKeyFor(data), occurredAt: r.occurredAt, observedAt: r.observedAt, evidence: r});
      }
      if (data.lifecycleStage || data.stage) {
        // receipt/verification stages are preserved as evidence events, not blockers.
      }
    }
    if (data.decisionId || record.kind === 'decision') {
      const id = data.decisionId || record.subjectId || record.id || r.id;
      decisions.set(String(id), {id: String(id), status: data.status || 'recorded', summary: data.summary || record.title || null, evidence: r});
    }
    if (record.kind === 'resolve_blocker' || data.resolvesBlockerKey || data.resolves) {
      const key = data.resolvesBlockerKey || data.resolves;
      if (key) blockers.delete(String(key));
      const defectKey = data.resolvesDefectKey || data.resolvesDefect;
      if (defectKey && defects.has(String(defectKey))) defects.set(String(defectKey), {...defects.get(String(defectKey)), state: 'resolved', resolvedAt: r.occurredAt, resolvedBy: r});
    }
  }
  // Package-derived blockers/verification scopes are normalized alongside event-derived facts.
  for (const pkg of packages) {
    const key = pkg.sha256 || pkg.name || 'package';
    if (pkg.failedScopes?.length || pkg.packageFullyCompliant === false) {
      blockers.set(`package:${key}`, {key: `package:${key}`, title: `${pkg.name || key}: ${pkg.failedScopes?.join(', ') || 'not compliant'}`, failedScopes: arr(pkg.failedScopes), artifactSha256: pkg.sha256 || null, artifactName: pkg.name || null, productKey: pkg.productKey || null, occurredAt: pkg.currentVerificationRun?.occurredAt || null, observedAt: null, evidence: pkg.currentVerificationRun?.provenance || {commentId: pkg.currentVerificationRun?.commentId || null, sourceUrl: pkg.currentVerificationRun?.sourceUrl || null}});
    }
    for (const check of arr(pkg.failedScopes)) addScope(check, 'failed', {commentId: pkg.currentVerificationRun?.commentId, sourceUrl: pkg.currentVerificationRun?.sourceUrl, occurredAt: pkg.currentVerificationRun?.occurredAt, observedAt: null, data: {}}, key);
    for (const check of arr(pkg.unaffectedScopedChecks)) addScope(check, 'passed', {commentId: pkg.currentVerificationRun?.commentId, sourceUrl: pkg.currentVerificationRun?.sourceUrl, occurredAt: pkg.currentVerificationRun?.occurredAt, observedAt: null, data: {}}, key);
  }
  const recommendations = [];
  for (const req of requests.values()) if (['open', 'pending'].includes(lower(req.status))) recommendations.push({key: `request:${req.id}`, action: req.title, recipientRoleKey: req.receiverRoleKey || null, source: req.evidence});
  for (const blocker of blockers.values()) recommendations.push({key: `blocker:${blocker.key}`, action: `Resolve blocker: ${blocker.title}`, recipientRoleKey: blocker.productKey ? null : null, source: blocker.evidence, category: 'confirmed_blocker'});
  const mergedBlockers = [];
  for (const blocker of blockers.values()) {
    // A package-derived blocker and an event-derived blocker with same artifact + scopes are merged deterministically.
    const existing = mergedBlockers.find(b => (blocker.artifactSha256 && b.artifactSha256 === blocker.artifactSha256) && JSON.stringify(arr(b.failedScopes).slice().sort()) === JSON.stringify(arr(blocker.failedScopes).slice().sort()));
    if (!existing) mergedBlockers.push(blocker);
    else if (String(blocker.observedAt || blocker.occurredAt || '') > String(existing.observedAt || existing.occurredAt || '')) Object.assign(existing, blocker);
  }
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
  };
  const includedRefs = included.map(ref);
  return {
    schemaVersion: 1, traceId: traceId || null,
    occurrenceCutoff: at || null, observationCutoff: observedBefore || null, sourceRevision: sourceRevision || null,
    includedEvidenceCount: included.length, includedEvidence: includedRefs.slice(-200),
    excludedForLeakage: {futureOccurrence, futureObservation, wrongSourceRevision: wrongRevision, totalExcluded: futureOccurrence + futureObservation + wrongRevision},
    timingDistinction: 'occurredAt/sourceTimestamp is when upstream evidence occurred; observedAt/firstObservedAt is when RizzForge observed/reconciled it. Historical reconstruction filters both independently; missing observation time fails closed when observation cutoff is requested.',
    state,
    readOnly: true, noLlm: true,
  };
}

function productKeyFor(data = {}) { return data.productKey || data.product || null; }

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
    if (item.status === 'passed' && (!before || before.status !== 'passed')) transitions.newlyVerifiedScopes.push({key, before: before || null, after: item, causingEvidence: [item.evidence].filter(Boolean), explanation: `Scope ${item.scope} newly passed${item.artifactKey ? ` for ${item.artifactKey}` : ''}`});
  }
  const earlierRequests = byKey(earlier.state.requests, 'id'), laterRequests = byKey(later.state.requests, 'id');
  for (const [key, item] of laterRequests) {
    const before = earlierRequests.get(key);
    if (before && ['closed', 'cancelled', 'rejected'].includes(lower(before.status)) && ['open', 'pending'].includes(lower(item.status))) transitions.reopenedObligations.push({key, before, after: item, causingEvidence: [item.evidence].filter(Boolean), explanation: `Request ${key} reopened: ${before.status} → ${item.status}`});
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
  // Evidence observed after the earlier observation cutoff (or newly present in later snapshot) explains transitions.
  const earlierEvidenceIds = new Set(arr(earlier.includedEvidence).map(e => `${e.commentId || ''}|${e.id || ''}|${e.sourceUrl || ''}`));
  const newEvidence = arr(later.includedEvidence).filter(e => !earlierEvidenceIds.has(`${e.commentId || ''}|${e.id || ''}|${e.sourceUrl || ''}`));
  transitions.newEvidence = newEvidence.slice(-100);
  return {
    schemaVersion: 1, earlier: {occurrenceCutoff: earlier.occurrenceCutoff, observationCutoff: earlier.observationCutoff, sourceRevision: earlier.sourceRevision, includedEvidenceCount: earlier.includedEvidenceCount, excludedForLeakage: earlier.excludedForLeakage},
    later: {occurrenceCutoff: later.occurrenceCutoff, observationCutoff: later.observationCutoff, sourceRevision: later.sourceRevision, includedEvidenceCount: later.includedEvidenceCount, excludedForLeakage: later.excludedForLeakage},
    transitions, transitionCounts: Object.fromEntries(Object.entries(transitions).map(([k, v]) => [k, v.length])),
    changed: Object.entries(transitions).some(([k, v]) => k !== 'newEvidence' && v.length > 0),
    readOnly: true,
  };
}

export function historyComparisonMarkdown(comparison) {
  const lines = ['# Historical change explanation', '', `Earlier: occurred≤${comparison.earlier.occurrenceCutoff || 'n/a'} observed≤${comparison.earlier.observationCutoff || 'n/a'} revision=${comparison.earlier.sourceRevision || 'any'} (${comparison.earlier.includedEvidenceCount} evidence records)`, `Later: occurred≤${comparison.later.occurrenceCutoff || 'n/a'} observed≤${comparison.later.observationCutoff || 'n/a'} revision=${comparison.later.sourceRevision || 'any'} (${comparison.later.includedEvidenceCount} evidence records)`, `Future evidence excluded: earlier futureOccurrence=${comparison.earlier.excludedForLeakage.futureOccurrence}, futureObservation=${comparison.earlier.excludedForLeakage.futureObservation}, wrongRevision=${comparison.earlier.excludedForLeakage.wrongSourceRevision}`, ''];
  const sections = [['newBlockers', 'Newly introduced blockers'], ['resolvedBlockers', 'Resolved blockers/defects'], ['supersededCandidates', 'Superseded candidates'], ['changedOwnership', 'Changed ownership'], ['newlyVerifiedScopes', 'Newly verified scopes'], ['reopenedObligations', 'Reopened obligations'], ['changedRecommendations', 'Changed recommendations']];
  for (const [key, title] of sections) {
    const items = comparison.transitions[key] || [];
    if (!items.length) continue;
    lines.push(`## ${title} (${items.length})`);
    for (const item of items.slice(0, 30)) lines.push(`- ${item.explanation}${item.causingEvidence?.length ? ` — evidence: ${item.causingEvidence.map(e => e.commentId ? `#${e.commentId}` : (e.sourceUrl || e.id || 'record')).join(', ')}` : ''}`);
    lines.push('');
  }
  if (!comparison.changed) lines.push('No material category transitions detected between these reconstructed states.');
  lines.push('', 'Deterministic read-only reconstruction; occurrence time and observation time are filtered separately and future evidence cannot leak into historical state.');
  return lines.join('\n');
}
