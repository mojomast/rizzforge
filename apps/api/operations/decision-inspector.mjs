// Deterministic read-only decision inspection (RizzForge development v2.5).
// Pure projection: no LLM inference, no mutation, no write authority. Accepts
// materialized operational inputs and returns an owner-readable audit trail for
// a recommendation, obligation, blocker, package/artifact or finding.

const arr = value => Array.isArray(value) ? value : [];
const text = value => value === null || value === undefined ? null : String(value);
const lower = value => String(value || '').trim().toLowerCase();
const sortedUnique = values => [...new Set(values.filter(Boolean).map(String))].sort();
const compactRef = value => value && typeof value === 'object' ? {
  commentId: value.commentId || null, sourceUrl: value.sourceUrl || null,
  occurredAt: value.occurredAt || null, observedAt: value.observedAt || null,
  label: value.label || value.title || value.summary || value.excerpt || null,
} : value ? {url: String(value)} : null;

function obligationBuckets(prioritization = {}) {
  return {
    recommended: arr(prioritization.recommendedActions).map(item => ({...item, queue: 'recommended'})),
    actionable: arr(prioritization.actionableObligations).map(item => ({...item, queue: 'actionable'})),
    unresolved: arr(prioritization.unresolvedObligations).map(item => ({...item, queue: 'unresolved'})),
    excluded: arr(prioritization.excludedObligations).map(item => ({...item, queue: 'excluded'})),
    auditOnly: arr(prioritization.auditOnly).map(item => ({...item, queue: 'audit_only'})),
    monitoring: arr(prioritization.monitoringObligations).map(item => ({...item, queue: 'monitoring'})),
    blocked: arr(prioritization.blockedObligations).map(item => ({...item, queue: 'blocked'})),
    releaseGates: arr(prioritization.releaseGates).map(item => ({...item, queue: 'release_gate'})),
    confirmedBlockers: arr(prioritization.confirmedBlockers).map(item => ({...item, queue: 'confirmed_blocker'})),
    uncertainties: arr(prioritization.uncertainties).map(item => ({...item, queue: 'uncertainty'})),
    awaiting: arr(prioritization.awaitingVerificationObligations).map(item => ({...item, queue: 'awaiting_verification'})),
    informational: arr(prioritization.informationalFindings).map(item => ({...item, queue: 'informational'})),
  };
}

function matchesTarget(item, target, fields = []) {
  if (!item || !target) return false;
  const t = lower(target);
  const candidates = [];
  for (const field of ['id', 'obligationId', 'commentId', 'requestId', 'rawId', 'artifactSha256', 'artifactName', 'name', 'title', 'sourceUrl', 'subjectId', 'findingId', ...fields]) {
    if (item[field] !== undefined && item[field] !== null) candidates.push(item[field]);
  }
  if (item.obligation && typeof item.obligation === 'object') candidates.push(item.obligation.id, item.obligation.commentId);
  if (item.recommendation) for (const ref of arr(item.recommendation.supportingEvidence)) candidates.push(ref.commentId, ref.sourceUrl, ref.artifactSha256);
  return candidates.some(value => {
    const v = lower(value);
    if (!v) return false;
    if (v === t) return true;
    if (t.length >= 6 && v.includes(t)) return true;
    if (/^[0-9a-f]{7,64}$/.test(t) && /^[0-9a-f]{7,64}$/.test(v) && (v.startsWith(t) || t.startsWith(v))) return true;
    return false;
  });
}

export function decisionInspectionTargets({subjects = [], prioritization = {}, findings = [], canonicalPackages = [], completeness = null} = {}) {
  const targets = new Map();
  const add = item => {
    if (!item) return;
    const key = item.id || item.commentId || item.artifactSha256 || item.name || item.title;
    if (!key || targets.has(String(key))) return;
    targets.set(String(key), {
      id: String(key), commentId: item.commentId || null, title: item.title || item.action || item.name || item.name || String(key),
      artifactSha256: item.artifactSha256 || item.sha256 || null, category: item.category || item.kind || null,
      queue: item.queue || item.classification || null,
    });
  };
  for (const bucket of Object.values(obligationBuckets(prioritization))) for (const item of bucket) add(item);
  for (const subject of arr(subjects)) add({id: subject.id || subject.commentId, commentId: subject.commentId, title: subject.whatChanged || subject.action, category: subject.action, queue: 'evidence_subject', artifactSha256: subject.artifactSha256});
  for (const finding of arr(findings)) add({id: finding.id, title: finding.title, category: finding.category, queue: finding.state || 'finding'});
  for (const pkg of arr(canonicalPackages)) add({id: pkg.sha256 || pkg.name, title: pkg.name || pkg.sha256, artifactSha256: pkg.sha256, category: 'package', queue: pkg.packageFullyCompliant === false ? 'non_compliant_package' : 'package'});
  for (const omission of arr(completeness?.criticalOmissions)) add({id: omission.subjectId || omission.code, commentId: omission.commentId, title: omission.title, category: omission.code, queue: 'critical_omission', artifactSha256: null});
  return [...targets.values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

function determineEligibility(item, queue, prioritization) {
  if (!item) return {eligible: false, queue: 'not_found', reasons: ['Target was not found in the current materialized state.']};
  const classification = item.classification || null;
  const category = item.category || null;
  const monitoring = arr(prioritization?.monitoringObligations).some(x => x.id === item.id);
  const blocked = arr(prioritization?.blockedObligations).some(x => x.id === item.id);
  const gate = arr(prioritization?.releaseGates).some(x => x.id === item.id);
  const excluded = queue === 'excluded' || queue === 'audit_only' || ['historical', 'superseded', 'duplicate', 'ambiguous', 'false_positive'].includes(classification);
  const awaiting = queue === 'awaiting_verification' || item.awaitingVerification === true;
  const reasons = [];
  if (excluded) reasons.push(item.reason || `Excluded before ranking: classification=${classification || 'unknown'}${category ? `, category=${category}` : ''}.`);
  if (monitoring) reasons.push(item.reason || 'Monitoring/conflicting evidence only; not an executable assignment.');
  if (blocked || gate) reasons.push(item.reason || 'Blocked by prerequisites or release gate; reported separately from executable actions.');
  if (awaiting) reasons.push(item.reason || 'Verification work is claimed and awaiting an observed result.');
  if (queue === 'recommended') reasons.push('Eligible executable recommendation after identity, applicability, lifecycle and dependency checks.');
  if (queue === 'actionable' || queue === 'unresolved') reasons.push(item.reason || 'Current unresolved obligation with receiver and concrete scope.');
  if (!reasons.length) reasons.push(item.reason || 'Current observation retained for inspection.');
  return {
    eligible: queue === 'recommended' || (!excluded && !monitoring && !blocked && !gate && !awaiting && ['actionable', 'legitimately_unresolved'].includes(classification)),
    classification, category, queue, monitoring: monitoring || /monitoring|missing_transfer_receipt|conflicting_evidence_requires_review/.test(category || ''),
    blocked: blocked || gate, awaitingVerification: awaiting, historicalOrExcluded: excluded,
    reasons: sortedUnique(reasons), stale: item.stale === true || classification === 'ambiguous' && /stale/i.test(category || ''),
  };
}

export function explainOperationalItem({target, role = null, revision = null, now = Date.now(), subjects = [], completeness = null, prioritization = null, canonicalPackages = [], findings = [], freshness = null, recentChanges = [], inspectionHistory = null} = {}) {
  const targetKey = text(target) || '';
  const buckets = obligationBuckets(prioritization || {});
  const allBuckets = Object.entries(buckets);
  let matched = null;
  for (const [queue, items] of allBuckets) {
    const hit = items.find(item => matchesTarget(item, targetKey));
    if (hit) { matched = {...hit, queue}; break; }
  }
  let pkg = null;
  let subject = null;
  let finding = null;
  if (!matched) {
    pkg = arr(canonicalPackages).find(item => matchesTarget(item, targetKey, ['sha256', 'name'])) || null;
    subject = arr(subjects).find(item => matchesTarget(item, targetKey, ['commentId', 'artifactSha256', 'targetRevision', 'targetTree'])) || null;
    finding = arr(findings).find(item => matchesTarget(item, targetKey, ['id', 'subjectKey'])) || null;
  }
  if (!matched && !pkg && !subject && !finding) {
    return {
      schemaVersion: 1, generatedAt: new Date(now).toISOString(), revision, role, target: targetKey || null,
      found: false, error: 'target_not_found',
      message: 'No recommendation, obligation, package, evidence subject or finding matched this target in the current materialized snapshot.',
      availableTargets: decisionInspectionTargets({subjects, prioritization, findings, canonicalPackages, completeness}).slice(0, 40),
      readOnly: true, authority: 'advisory_only_no_write_dispatch_or_approval',
    };
  }
  const obligation = matched || null;
  const refCommentId = obligation?.commentId || subject?.commentId || pkg?.sourceCommentIds?.[0] || finding?.commentId || null;
  const refUrl = obligation?.sourceUrl || subject?.sourceUrl || pkg?.sourceUrl || finding?.sourceEvidence?.[0]?.url || finding?.evidence?.[0]?.url || null;
  if (!subject && refCommentId) subject = arr(subjects).find(s => String(s.commentId) === String(refCommentId)) || null;
  if (!pkg && obligation?.artifactSha256) pkg = arr(canonicalPackages).find(p => lower(p.sha256) === lower(obligation.artifactSha256)) || null;
  if (!pkg && subject?.artifactSha256) pkg = arr(canonicalPackages).find(p => lower(p.sha256) === lower(subject.artifactSha256)) || null;
  if (!pkg && obligation?.artifactName) pkg = arr(canonicalPackages).find(p => p.name === obligation.artifactName && p.sha256) || null;
  const originalEvidence = [];
  const pushEvidence = (ref, kind = 'source') => {
    if (!ref) return;
    const item = {kind, commentId: ref.commentId || refCommentId || null, sourceUrl: ref.sourceUrl || ref.url || refUrl || null, occurredAt: ref.occurredAt || ref.sourceOccurredAt || subject?.occurredAt || null, observedAt: ref.observedAt || subject?.observedAt || null, excerpt: ref.excerpt || ref.whatChanged || subject?.whatChanged || null, title: ref.title || ref.summary || null};
    if (!item.commentId && !item.sourceUrl && !item.excerpt) return;
    const key = `${item.commentId || ''}|${item.sourceUrl || ''}|${item.title || ''}`;
    if (!originalEvidence.some(existing => existing._key === key)) originalEvidence.push({...item, _key: key});
  };
  if (subject) { pushEvidence(subject, 'actionable_subject'); for (const ev of arr(subject.sourceEvidence)) pushEvidence(ev, 'source_excerpt'); }
  if (obligation) for (const ev of arr(obligation.recommendation?.supportingEvidence)) pushEvidence(ev, 'recommendation_evidence');
  if (finding) { for (const ev of arr(finding.evidence)) pushEvidence(ev, 'finding_evidence'); for (const ev of arr(finding.sourceEvidence)) pushEvidence(ev, 'finding_evidence'); }
  if (pkg) { for (const id of arr(pkg.sourceCommentIds)) pushEvidence({commentId: id}, 'package_verification_run'); if (pkg.sourceUrl) pushEvidence({sourceUrl: pkg.sourceUrl}, 'package_source'); }
  if (!originalEvidence.length && refUrl) pushEvidence({sourceUrl: refUrl, commentId: refCommentId, title: obligation?.title || finding?.title || pkg?.name || targetKey}, 'target_reference');
  const cleanEvidence = originalEvidence.map(({_key, ...rest}) => rest).sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')) || String(a.commentId || '').localeCompare(String(b.commentId || '')));
  const latestRun = pkg?.currentVerificationRun || subject?.verificationRun || null;
  const applicability = latestRun?.applicability || subject?.applicability || null;
  const dimensions = {
    productKey: applicability?.product?.[0] || pkg?.productKey || subject?.productKey || obligation?.productKey || null,
    platform: applicability ? (applicability.platform?.length ? applicability.platform : 'unresolved_or_unspecified') : (latestRun?.platform || 'unresolved'),
    hardware: applicability ? (applicability.hardware?.length ? applicability.hardware : 'unresolved_or_unspecified') : 'unresolved',
    executionScope: applicability ? (applicability.execution?.length ? applicability.execution : 'unresolved_or_unspecified') : (latestRun?.executionScope || 'unresolved'),
    profile: applicability ? (applicability.profile?.length ? applicability.profile : 'unresolved_or_unspecified') : (latestRun?.profile || 'unresolved'),
    verifierCapability: applicability?.capability || (latestRun?.verifierRevision ? [`verifier:${latestRun.verifierRevision}`] : ['unresolved']),
    verificationScope: {
      requested: arr(latestRun?.requestedChecks), executed: arr(latestRun?.executedChecks || latestRun?.passedChecks || latestRun?.failedChecks),
      passed: arr(latestRun?.passedChecks), failed: arr(latestRun?.failedChecks), skipped: arr(latestRun?.skippedChecks), unavailable: arr(latestRun?.unavailableChecks),
    },
    missingDimensions: [
      !(applicability?.platform?.length || latestRun?.platform) ? 'platform' : null,
      !(applicability?.hardware?.length) ? 'hardware/backend' : null,
      !(applicability?.execution?.length || latestRun?.executionScope) ? 'executionScope/host' : null,
      !(applicability?.profile?.length || latestRun?.profile) ? 'buildProfile' : null,
      !(pkg?.sha256 || subject?.artifactSha256 || obligation?.artifactSha256) && /package|artifact/.test(obligation?.kind || pkg?.name || '') ? 'artifactSha256' : null,
    ].filter(Boolean),
  };
  const lifecycleTransitions = [];
  if (subject?.occurredAt) lifecycleTransitions.push({at: subject.occurredAt, observedAt: subject.observedAt || null, from: null, to: subject.action || 'observed', reason: 'Evidence comment extracted into normalized subject.', evidenceCommentId: subject.commentId || null, sourceUrl: subject.sourceUrl || null});
  if (obligation?.closure) lifecycleTransitions.push({at: obligation.closure.subject?.occurredAt || obligation.occuredAt || null, observedAt: obligation.closure.subject?.observedAt || null, from: 'open', to: 'completed', reason: obligation.reason, evidenceCommentId: obligation.closure.commentId || obligation.closure.subject?.commentId || null, sourceUrl: obligation.closure.subject?.sourceUrl || null});
  if (obligation?.closureClaim) lifecycleTransitions.push({at: obligation.closureClaim.claimedAt || null, observedAt: null, from: 'requested', to: 'claimed', reason: obligation.reason, evidenceCommentId: obligation.closureClaim.commentId || null, sourceUrl: obligation.closureClaim.sourceUrl || null});
  if (pkg?.receiptLifecycle) for (const stage of arr(pkg.receiptLifecycle.stages)) lifecycleTransitions.push({at: stage.occurredAt || null, observedAt: null, from: null, to: stage.stage, reason: `Artifact receipt stage ${stage.stage}`, evidenceCommentId: stage.commentId || null, sourceUrl: stage.sourceUrl || null, actors: stage.actors || null});
  if (obligation?.replacement) lifecycleTransitions.push({at: null, observedAt: null, from: 'failed_or_open', to: 'superseded', reason: 'Newer verified artifact has the same source revision; original failure retained as historical provenance.', evidence: obligation.replacement});
  lifecycleTransitions.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')) || String(a.to || '').localeCompare(String(b.to || '')));
  const supersedingEvidence = [];
  if (obligation?.closure) supersedingEvidence.push({kind: obligation.closure.closure?.kind || 'closure', commentId: obligation.closure.commentId || null, sourceUrl: obligation.closure.closure?.sourceUrl || obligation.closure.subject?.sourceUrl || null, occurredAt: obligation.closure.subject?.occurredAt || null, result: obligation.closure.closure?.result || null, reason: obligation.reason});
  if (obligation?.replacement) supersedingEvidence.push({kind: 'replacement_artifact', artifactName: obligation.replacement.name, artifactSha256: obligation.replacement.sha256, sourceRevision: obligation.replacement.sourceRevision, reason: 'Newer verified replacement artifact; does not erase original failure provenance.'});
  if (pkg?.historicalVerificationRuns?.length) for (const run of pkg.historicalVerificationRuns) supersedingEvidence.push({kind: 'historical_verification_run', commentId: run.commentId || null, sourceUrl: run.sourceUrl || null, verifierRevision: run.verifierRevision || null, result: run.result, reason: run.status || 'Superseded by a newer verifier run/capability'});
  if (pkg?.receiptLifecycle?.receiverHashVerified) supersedingEvidence.push({kind: 'receiver_hash_verified_receipt', [pkg.receiptLifecycle.latestAt ? 'occurredAt' : 'kind']: pkg.receiptLifecycle.latestAt, reason: 'Receiver independently verified package hash; transfer receipt obligation satisfied.', stages: pkg.receiptLifecycle.stages});
  const rejectedEvidence = [];
  if (obligation && obligation.queue === 'excluded') rejectedEvidence.push({kind: obligation.category || obligation.classification, reason: obligation.reason || 'Excluded before ranking.', evidenceCommentId: obligation.commentId || null, sourceUrl: obligation.sourceUrl || null});
  if (pkg?.identityUnresolvedEvidence) rejectedEvidence.push({kind: 'unresolved_identity_failure_evidence', reason: 'Conflicting failure evidence lacked complete identity; retained as fail-closed provenance, not treated as verified pass.', scopes: pkg.unresolvedFailureScopes || [], provenance: (pkg.unresolvedEvidence || []).map(item => ({commentId: item.commentId, sourceUrl: item.sourceUrl, occurredAt: item.occurredAt, names: item.names}))});
  if (pkg?.unresolvedEvidence?.length) for (const item of pkg.unresolvedEvidence) rejectedEvidence.push({kind: 'unresolved_observation', commentId: item.commentId || null, sourceUrl: item.sourceUrl || null, result: item.result || null, reason: 'Missing digest/identity; observation retained but cannot grant or transfer a verification verdict.'});
  if (subject) for (const check of arr(subject.rejectedEvidence || [])) rejectedEvidence.push(check);
  if (subject?.statementClaims) for (const claim of arr(subject.statementClaims)) if (!claim.activeFailure) rejectedEvidence.push({kind: claim.kind || 'non_failure_statement', reason: 'Classified as requirement, negative control, hypothesis, historical or quoted statement; not an active observed failure.', excerpt: claim.text});
  const explanationEvidence = [];
  if (pkg?.receiptLifecycle?.note) explanationEvidence.push({kind: 'delivery_state', reason: pkg.receiptLifecycle.note});
  const decisionItem = matched || {
    id: pkg?.sha256 || pkg?.name || subject?.commentId || finding?.id || targetKey,
    title: pkg?.name || subject?.whatChanged || finding?.title || targetKey,
    category: pkg ? 'package' : subject ? subject.action : finding?.category || 'finding',
    artifactName: pkg?.name || subject?.artifactNames?.[0] || null, artifactSha256: pkg?.sha256 || subject?.artifactSha256 || null,
    productKey: pkg?.productKey || subject?.productKey || null,
    targetRevision: subject?.targetRevision || pkg?.sourceRevision || null, targetTree: subject?.targetTree || pkg?.sourceTree || null,
    receiverRoleKey: pkg ? 'release-assembly/verification per obligation' : subject?.requestedReceiverRoleKey || subject?.responsibleRoleKey || null,
    receiverCandidates: [], receiverConfidence: 'not_applicable', lifecycleState: pkg ? (pkg.packageFullyCompliant === false ? 'non_compliant' : pkg.receiptLifecycle?.currentStage || 'observed') : subject ? 'observed' : finding?.state || 'observed',
    reason: pkg?.identityUnresolvedEvidence ? 'Unresolved identity-conflicting failure evidence blocks compliant conclusion.' : pkg?.receiptLifecycle?.deliveryBlocked || finding?.summary || 'Current observation.',
  };
  const queue = obligation?.queue || (pkg ? 'package' : subject ? 'evidence_subject' : 'finding');
  const eligibility = determineEligibility(obligation || pkg || subject || finding, queue, prioritization);
  const priorityScore = obligation?.priorityScore ?? obligation?.rank ?? null;
  const priorityCalculation = {
    score: priorityScore, rank: obligation?.rank ?? null,
    components: obligation ? {classification: obligation.classification, category: obligation.category, primaryScope: obligation.primaryScope === true, independentProduct: obligation.independentProduct === true, stalenessAgeHours: obligation.ageHours ?? null, lifecycleState: obligation.lifecycleState || null, receiverConfidence: obligation.receiverConfidence || null, actionType: obligation.actionType || null} : null,
    explanation: obligation?.rank ? `Ranked #${obligation.rank} with priority ${priorityScore ?? 'n/a'} after identity/applicability/lifecycle/dependency eligibility filtering.` : obligation?.classification === 'historical' || queue === 'excluded' ? 'Not ranked because the item was retired/excluded before ranking.' : 'Not ranked as an executable recommendation in the current snapshot.',
  };
  const dependencyState = {
    blocked: eligibility.blocked, blockedReasons: eligibility.blocked ? eligibility.reasons : [],
    awaitingVerification: eligibility.awaitingVerification,
    prerequisites: obligation?.gapKey === 'transfer_receipt' ? ['artifact attachment/receipt', 'receiver hash verification'] : arr(obligation?.dependencies),
    deliveryBlocked: pkg?.receiptLifecycle?.deliveryBlocked || null,
    closureClaim: obligation?.closureClaim || null,
  };
  const priorObservation = inspectionHistory?.previous || null;
  const changedSincePrevious = arr(recentChanges).length ? arr(recentChanges).map(change => ({at: change.at || change.occurredAt || null, kind: change.kind || change.action || null, title: change.title || change.whatChanged || null, sourceUrl: change.sourceUrl || null, commentId: change.commentId || null})) : (priorObservation ? [{at: priorObservation.observedAt || null, kind: 'previous_observation', title: `Previous inspected state: ${priorObservation.lifecycleState || priorObservation.queue || 'observed'}`, sourceUrl: null, commentId: null}] : lifecycleTransitions.slice(-5).map(t => ({at: t.at, kind: t.to, title: t.reason, sourceUrl: t.sourceUrl, commentId: t.evidenceCommentId})));
  const whyStillOpen = eligibility.historicalOrExcluded ? 'It is not open in the actionable queue: ' + eligibility.reasons.join(' ') : (obligation?.reason || eligibility.reasons.join(' ') || determinationWhy(decisionItem));
  const whyRecommended = queue === 'recommended' ? (obligation?.recommendation?.whyNow || obligation?.reason || 'Eligible after identity/applicability/lifecycle/dependency checks.') : `Not currently a recommended executable action (${queue}). ${eligibility.reasons.join(' ')}`;
  const insufficient = [];
  if (pkg) {
    if (pkg.packageFullyCompliant === false) insufficient.push(`package is not fully compliant${arr(pkg.failedScopes).length ? `; failed/incompatible scopes: ${arr(pkg.failedScopes).join(', ')}` : ''}`);
    if (pkg.identityUnresolvedEvidence) insufficient.push('unresolved identity-conflicting failure evidence keeps the package fail-closed');
    if (pkg.receiptLifecycle?.deliveryBlocked) insufficient.push(`delivery is blocked at ${pkg.receiptLifecycle.deliveryBlocked}`);
    if (pkg.receiptLifecycle && !pkg.receiptLifecycle.receiverHashVerified) insufficient.push('receiver hash verification receipt is absent');
    if (pkg.receiptLifecycle && !pkg.receiptLifecycle.verificationComplete) insufficient.push('independent verification completion is not observed');
    if (pkg.transferMismatch) insufficient.push('transfer/re-hash identity mismatch observed');
  }
  if (subject?.verificationRun) {
    if (arr(subject.verificationRun.failedChecks).length) insufficient.push(`reported failed scopes: ${arr(subject.verificationRun.failedChecks).join(', ')}`);
    if (subject.verificationRun.scopeComplete !== true && !arr(subject.verificationRun.executedChecks).length) insufficient.push('execution scope metadata is incomplete or unscoped');
    if (subject.negativeControl || (subject.statementKind || '').includes('negative')) insufficient.push('negative-control/hypothesis statement is not an observed failure');
  }
  if (obligation?.category === 'claimed_awaiting_verification') insufficient.push('verification work is claimed but no result is observed yet');
  if (obligation?.category === 'missing_transfer_receipt') insufficient.push('receiver hash/attachment receipt is missing; this is delivery state, not a product defect');
  if (!insufficient.length) insufficient.push(eligibility.eligible ? 'No known evidence insufficiency remains in the current snapshot; closure still requires the documented completion event.' : 'Evidence supports the current non-actionable classification; see eligibility reasons.');
  const whatCloses = obligation?.recommendation?.completionCriteria || obligation?.completionCriteria || obligation?.criteria || (() => {
    if (obligation?.category === 'missing_transfer_receipt' || pkg?.receiptLifecycle?.deliveryBlocked) return 'An explicit receiver hash verification / available-to-receiver receipt (or explicit acceptance/rejection) referencing the exact artifact digest; missing receipt alone never requires a replacement build.';
    if (pkg) return 'Exact-digest applicable verification evidence covering required scopes and receiver/verification completion stages; no unrelated or narrower rerun clears an active failure.';
    if (subject) return 'Later evidence explicitly referencing or matching the exact subject/revision/scope and recording closure, corrected scope result or supersession.';
    if (finding) return 'Source evidence resolving the finding condition on the current revision, with state transition recorded by reconciliation.';
    return 'Explicit source evidence satisfying the obligation on the exact normalized identity and applicability scope.';
  })();
  return {
    schemaVersion: 1, generatedAt: new Date(now).toISOString(), revision: revision || null, role: role || null,
    target: targetKey, found: true, readOnly: true, advisoryOnly: true, authority: 'advisory_only_no_write_dispatch_or_approval',
    summary: {id: decisionItem.id, title: decisionItem.title, kind: obligation?.kind || (pkg ? 'package' : subject ? 'evidence_subject' : 'finding'), queue, lifecycleState: decisionItem.lifecycleState || obligation?.lifecycleState || null, foundIn: obligation?.queue || queue, productKey: decisionItem.productKey || null, receiverRoleKey: decisionItem.receiverRoleKey || null, recipientConfidence: obligation?.receiverConfidence || decisionItem.receiverConfidence || null},
    originalEvidence: cleanEvidence.slice(0, 30),
    extractedFacts: subject ? {
      commentId: subject.commentId || null, action: subject.action || null, result: subject.result ?? null, executionCompleted: subject.executionCompleted === true,
      failedChecks: arr(subject.failedChecks), passedChecks: arr(subject.passedChecks), testOutcomes: arr(subject.testOutcomes), exitCodes: arr(subject.exitCodes),
      verificationRun: subject.verificationRun || null, transfer: subject.transfer || null, receiptSignals: subject.receiptSignals || null,
      statementClaims: subject.statementClaims || null, nonFinal: subject.nonFinal === true, closedAssessment: subject.closedAssessment === true, doNotRepeat: subject.doNotRepeat === true,
      requestedAction: subject.requestedAction || null, sourceEvidence: arr(subject.sourceEvidence).slice(0, 5),
    } : obligation ? {
      kind: obligation.kind, rawSource: obligation.rawSource || null, rawId: obligation.rawId || null, gapKey: obligation.gapKey || null, title: obligation.title || null,
      requestedAction: obligation.requestedAction || null, rationale: obligation.reason || null, evidenceAuthorRoleKey: obligation.evidenceAuthorRoleKey || null,
      recipientBasis: obligation.recipientBasis || null, closure: obligation.closure || null, replacement: obligation.replacement || null,
      confirmedBlocker: obligation.confirmedBlocker || null, priorities: obligation.priorities || null,
    } : {title: decisionItem.title, category: decisionItem.category || null, reason: decisionItem.reason || null},
    normalizedIdentities: {
      artifact: {name: pkg?.name || subject?.artifactNames?.[0] || obligation?.artifactName || null, sha256: pkg?.sha256 || subject?.artifactSha256 || obligation?.artifactSha256 || null, digestAlgorithm: pkg?.digestAlgorithm || null, filenameIsDescriptiveOnly: true, identityResolution: pkg?.identityResolution || null, identityUnresolvedEvidence: pkg?.identityUnresolvedEvidence === true},
      targetCommit: obligation?.targetRevision || subject?.targetRevision || pkg?.sourceRevision || null,
      targetTree: subject?.targetTree || pkg?.sourceTree || null,
      productKey: dimensions.productKey, repository: pkg?.repository || null,
      sourceComments: sortedUnique([...(pkg?.sourceCommentIds || []), refCommentId]),
      normalizedAt: new Date(now).toISOString(),
    },
    applicableVerificationDimensions: dimensions,
    lifecycleTransitions,
    supersedingEvidence,
    rejectedEvidence,
    eligibilityDetermination: eligibility,
    dependencyState,
    priorityCalculation,
    finalRecipient: {receiverRoleKey: decisionItem.receiverRoleKey || obligation?.receiverRoleKey || null, receiverCandidates: arr(obligation?.receiverCandidates || decisionItem.receiverCandidates), confidence: obligation?.receiverConfidence || decisionItem.receiverConfidence || 'unresolved'},
    suggestedAction: obligation?.action || obligation?.requestedAction || obligation?.recommendation?.completionCriteria || (eligibility.eligible ? decisionItem.title : 'No executable assignment; inspect evidence or apply documented eligibility reason.'),
    recommendationExplanation: obligation?.recommendation || null,
    answers: {
      whyStillOpen, whyRecommended,
      whyVerificationInsufficient: sortedUnique(insufficient),
      whatChangedSincePreviousObservation: {
        previousObservationAt: priorObservation?.observedAt || priorObservation?.at || null,
        currentObservedAt: subject?.observedAt || null, evidenceOccurredAt: subject?.occurredAt || cleanEvidence.at(-1)?.occurredAt || null,
        changes: changedSincePrevious.slice(0, 20),
        note: 'Evidence occurrence time is distinct from observation/reconciliation time; missing changes mean no matching materialized change was found in this bounded view, not upstream quietness.',
      },
      whatEvidenceWouldCloseIt: whatCloses,
    },
    inspectionHistory: inspectionHistory || null,
    readOnlyProvenance: {sourcePolicy: 'materialized observed state only; no remote fetch in this request', noWrites: true, noLlm: true},
  };
}

function determinationWhy(decisionItem) {
  if (decisionItem.packageFullyCompliant === false) return 'Package is not fully compliant under current evidence.';
  return 'Retained as observed evidence or finding in the current materialized snapshot.';
}

export function explanationMarkdown(explanation) {
  if (!explanation?.found) return `# Decision explanation\n\nTarget: ${explanation?.target || 'n/a'}\n\nNot found: ${explanation?.message || 'target_not_found'}`;
  const e = explanation;
  const lines = [
    `# Decision explanation — ${e.summary.title}`,
    '',
    `Target: \`${e.target}\` · kind=${e.summary.kind} · queue=${e.summary.queue} · lifecycle=${e.summary.lifecycleState || 'unknown'} · revision=${String(e.revision || '').slice(0, 12)}`,
    '',
    '## Answers',
    `- Why open / current state: ${e.answers.whyStillOpen}`,
    `- Why recommended / not executable: ${e.answers.whyRecommended}`,
    `- Why verification is insufficient: ${e.answers.whyVerificationInsufficient.join('; ')}`,
    `- What changed since previous observation: ${e.answers.whatChangedSincePreviousObservation.changes.map(c => `${c.at || 'unknown time'} ${c.kind || ''} ${c.title || ''}`).join(' | ') || 'none recorded in bounded view'}`,
    `- What evidence would close it: ${e.answers.whatEvidenceWouldCloseIt}`,
    '',
    `## Eligibility (${e.eligibilityDetermination.queue})`,
    ...e.eligibilityDetermination.reasons.map(r => `- ${r}`),
    '',
    `## Recipient and action`,
    `- Recipient: ${e.finalRecipient.receiverRoleKey || (e.finalRecipient.receiverCandidates || []).join(', ') || 'unresolved'} (${e.finalRecipient.confidence})`,
    `- Suggested action: ${e.suggestedAction}`,
    '',
    `## Normalized identity and scope`,
    `- Artifact: ${e.normalizedIdentities.artifact.name || 'unknown'} · SHA-256=${e.normalizedIdentities.artifact.sha256 || 'unresolved'} · resolution=${e.normalizedIdentities.artifact.identityResolution || 'unresolved'}`,
    `- Target commit=${e.normalizedIdentities.targetCommit || 'unresolved'} · tree=${e.normalizedIdentities.targetTree || 'unresolved'} · product=${e.normalizedIdentities.productKey || 'unresolved'}`,
    `- Dimensions: platform=${JSON.stringify(e.applicableVerificationDimensions.platform)} hardware=${JSON.stringify(e.applicableVerificationDimensions.hardware)} execution=${JSON.stringify(e.applicableVerificationDimensions.executionScope)} profile=${JSON.stringify(e.applicableVerificationDimensions.profile)} capability=${JSON.stringify(e.applicableVerificationDimensions.verifierCapability)} missing=${e.applicableVerificationDimensions.missingDimensions.join(', ') || 'none recorded'}`,
    `- Scope: requested=${e.applicableVerificationDimensions.verificationScope.requested.join(',') || '—'} passed=${e.applicableVerificationDimensions.verificationScope.passed.join(',') || '—'} failed=${e.applicableVerificationDimensions.verificationScope.failed.join(',') || '—'} skipped=${e.applicableVerificationDimensions.verificationScope.skipped.join(',') || '—'} unavailable=${e.applicableVerificationDimensions.verificationScope.unavailable.join(',') || '—'}`,
    '',
    `## Lifecycle transitions (${e.lifecycleTransitions.length})`,
    ...e.lifecycleTransitions.slice(0, 20).map(t => `- ${t.at || 'time unknown'} ${t.from || '∅'} → ${t.to}${t.evidenceCommentId ? ` (#${t.evidenceCommentId})` : ''}${t.sourceUrl ? ` ${t.sourceUrl}` : ''}: ${t.reason || ''}`),
    '',
    `## Priority calculation`,
    `- ${e.priorityCalculation.explanation}`,
    ...(e.priorityCalculation.components ? Object.entries(e.priorityCalculation.components).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `- ${k}: ${v}`) : []),
    '',
    `## Dependencies`,
    `- blocked=${e.dependencyState.blocked} awaitingVerification=${e.dependencyState.awaitingVerification} deliveryBlocked=${e.dependencyState.deliveryBlocked || 'none'}`,
    ...(e.dependencyState.prerequisites || []).map(p => `- prerequisite: ${p}`),
    '',
    `## Original evidence (${e.originalEvidence.length})`,
    ...e.originalEvidence.slice(0, 12).map(ev => `- [${ev.kind}]${ev.commentId ? ` #${ev.commentId}` : ''}${ev.occurredAt ? ` ${ev.occurredAt}` : ''}${ev.sourceUrl ? ` ${ev.sourceUrl}` : ''}: ${String(ev.excerpt || ev.title || '').replace(/\s+/g, ' ').slice(0, 180)}`),
    '',
    `## Superseding evidence (${e.supersedingEvidence.length})`,
    ...e.supersedingEvidence.slice(0, 10).map(s => `- [${s.kind}]${s.commentId ? ` #${s.commentId}` : ''}: ${s.reason || s.result || ''}`),
    '',
    `## Rejected / non-transferable evidence (${e.rejectedEvidence.length})`,
    ...e.rejectedEvidence.slice(0, 10).map(r => `- [${r.kind}]${r.commentId ? ` #${r.commentId}` : ''}: ${r.reason || ''}${r.scopes?.length ? ` (${r.scopes.join(',')})` : ''}`),
    '',
    'Read-only advisory inspection. No dispatch, assignment, approval or write authority.',
  ];
  return lines.join('\n');
}
