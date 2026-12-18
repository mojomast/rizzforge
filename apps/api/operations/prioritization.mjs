// Deterministic operational prioritization. Converts observed evidence,
// completeness facts and source freshness into ranked, auditable actions and
// explicitly excluded obligations. Generic over configured roles/products;
// contains no repository-specific identities, revisions or historical answers.

const arr = value => Array.isArray(value) ? value : [];
const uniq = values => [...new Set(values.filter(Boolean))];
const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const lower = value => norm(value).toLowerCase();
const clip = (value, max = 180) => { const text = norm(value); return text.length > max ? `${text.slice(0, max - 1)}…` : text; };
const timeMs = value => { if (!value) return 0; const ms = Date.parse(value); return Number.isFinite(ms) ? ms : 0; };
const ageHours = (value, now) => { const ms = timeMs(value); return ms ? Math.max(0, (now - ms) / 3600000) : null; };
const revisionRelated = (a, b) => {
  const x = lower(a), y = lower(b);
  return Boolean(x && y && x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x)));
};
const urlCommentId = value => /(?:#issuecomment-|comment:|comments\/)(\d+)/.exec(String(value || ''))?.[1] || null;

function productForBranch(config, branch) {
  if (!branch) return null;
  for (const product of arr(config?.products)) {
    if (arr(product.branchPatterns).some(pattern => { try { return new RegExp(pattern).test(branch); } catch { return false; } })) return product;
  }
  return null;
}

function primaryProduct(config, activeCandidate = null) {
  const products = arr(config?.products);
  const activeProduct = activeCandidate?.branch ? productForBranch(config, activeCandidate.branch) : null;
  if (activeProduct && activeProduct.independent !== true) return activeProduct;
  return products.find(product => product.independent !== true) || products[0] || null;
}

function productKeyForRequest(config, request = {}, subject = null, fallbackProductKey = null) {
  if (subject?.productKey) return subject.productKey;
  if (request.productKey) return request.productKey;
  const byBranch = productForBranch(config, subject?.targetBranch || request.targetBranch);
  if (byBranch) return byBranch.key;
  const text = `${subject?.whatChanged || request.title || ''} ${subject?.requestedAction || ''}`;
  const matches = arr(config?.products).filter(product => [product.key, product.name, ...(product.aliases || [])].filter(Boolean).some(term => lower(text).includes(lower(term))));
  if (matches.length === 1) return matches[0].key;
  return fallbackProductKey;
}

function productMeta(config, key) {
  return arr(config?.products).find(product => product.key === key) || null;
}

function roleCapabilities(config, capability, productKey = null) {
  const roles = arr(config?.roles).filter(role => role.kind !== 'human' && role.kind !== 'advisory');
  const productMatch = role => !productKey || !arr(role.productKeys).length || role.productKeys.includes(productKey);
  const base = roles.filter(productMatch);
  const primaryCapability = capability === 'manifest'
    ? base.filter(role => role.manifestReconciliation === true)
    : capability === 'release_assembly'
      ? base.filter(role => role.releaseAssemblyAuthority === true)
      : capability === 'verify'
        ? base.filter(role => role.canVerify === true)
        : [];
  const fallback = capability === 'verify' || capability === 'manifest' || capability === 'release_assembly'
    ? base.filter(role => role.canActOnRelease === true)
    : [];
  return {primary: primaryCapability, fallback};
}

function routeCapability(config, capability, productKey = null, {preferNonAssembly = false} = {}) {
  if (capability === 'owner') {
    const human = arr(config?.roles).find(role => role.kind === 'human');
    return {roleKey: human?.key || null, candidates: human?.key ? [human.key] : [], basis: human ? 'human_owner_role' : 'no_human_role'};
  }
  let {primary, fallback} = roleCapabilities(config, capability, productKey);
  if (preferNonAssembly && primary.length) {
    const focused = primary.filter(role => role.releaseAssemblyAuthority !== true);
    if (focused.length) primary = focused;
  }
  const chosen = primary.length ? primary : fallback;
  const source = primary.length ? 'capability' : 'fallback_canActOnRelease';
  const sorted = chosen.slice().sort((a, b) => {
    const score = role => (capability === 'verify' ? (role.canVerify === true ? 4 : 0) : 0)
      + (capability === 'manifest' ? (role.manifestReconciliation === true ? 4 : 0) : 0)
      + (capability === 'release_assembly' ? (role.releaseAssemblyAuthority === true ? 4 : 0) : 0)
      + (role.canActOnRelease === true ? 2 : 0)
      - (role.releaseAssemblyAuthority === true && capability === 'verify' ? 1 : 0);
    return score(b) - score(a) || String(a.key).localeCompare(String(b.key));
  });
  if (sorted.length === 1) return {roleKey: sorted[0].key, candidates: [sorted[0].key], basis: `${source}:${capability}`};
  if (sorted.length > 1) return {roleKey: null, candidates: sorted.map(role => role.key), basis: `ambiguous_${source}:${capability}`};
  return {roleKey: null, candidates: [], basis: `no_role_for:${capability}`};
}

function gapRoute(config, gapKey, productKey) {
  if (gapKey === 'compliance_notices') return routeCapability(config, 'manifest', productKey);
  if (['transfer_receipt', 'package_identity', 'package_full_compliance'].includes(gapKey)) return routeCapability(config, 'release_assembly', productKey);
  return routeCapability(config, 'verify', productKey, {preferNonAssembly: true});
}

export function buildEvidenceAvailability(freshness = null) {
  if (!freshness || !freshness.configured) {
    return {
      status: 'not_supplied', confidence: 'unknown',
      requiredEvidence: {state: 'unknown', freshnessStatus: freshness?.status || 'not_configured', requiredUnprocessed: null, pendingSyncRequests: null, staleSourceCount: null, missingSourceCount: null},
      optionalEnrichment: {state: 'unknown', optionalUnprocessed: null, localOnly: true, affectsRequiredConclusions: false},
      pendingReconciliation: freshness?.pendingReconciliation === true,
      requiredPendingReconciliation: false,
      note: 'Source freshness metadata was not supplied; confidence is explicitly unknown.',
    };
  }
  const requiredUnprocessed = Number(freshness.requiredUnprocessedEvidenceCount || 0);
  const optionalUnprocessed = Number(freshness.optionalUnprocessedEvidenceCount || 0);
  const pendingSync = Number(freshness.pendingSyncRequests || 0);
  const stale = arr(freshness.staleOrUncheckedSources).length;
  const missing = arr(freshness.missingOrInaccessibleSources).length;
  const requiredPending = freshness.visibilityHealthy !== true || requiredUnprocessed > 0 || pendingSync > 0 || stale > 0 || missing > 0;
  const confidence = !requiredPending ? 'high' : (freshness.visibilityHealthy === true ? 'medium' : 'low');
  return {
    status: requiredPending ? 'required_evidence_requires_attention' : 'available_required_evidence',
    confidence,
    requiredEvidence: {
      state: requiredPending ? 'incomplete_or_unverified' : 'available_and_fresh',
      freshnessStatus: freshness.status || null,
      requiredUnprocessed, pendingSyncRequests: pendingSync, staleSourceCount: stale, missingSourceCount: missing,
      upstreamCheckedRecently: freshness.distinctions?.upstreamCheckedRecently === true,
    },
    optionalEnrichment: {
      state: optionalUnprocessed > 0 ? 'awaiting_local_processing' : 'current',
      optionalUnprocessed,
      localOnly: true,
      affectsRequiredConclusions: false,
      note: optionalUnprocessed > 0 ? 'Optional document/commit enrichment is waiting for local reconciliation; it is not unavailable required evidence and does not justify a remote refresh.' : 'No optional enrichment is waiting.',
    },
    pendingReconciliation: freshness.pendingReconciliation === true,
    requiredPendingReconciliation: requiredPending,
    note: requiredPending
      ? 'Required evidence is stale, missing or awaiting sync/reconciliation; lower confidence and keep uncertainty explicit.'
      : 'Required evidence is available and processed; optional enrichment may still await local processing without reducing required-evidence confidence.',
  };
}

function subjectClosureEvidence(subject) {
  if (!subject || !subject.commentId) return null;
  const resultPresent = ['passed', 'failed', 'partial'].includes(lower(subject.result)) || subject.testOutcomes?.length > 0 || Boolean(subject.verificationRun?.result);
  if (subject.action === 'verification_assessment' && (resultPresent || subject.executionCompleted)) {
    return {kind: 'verification_result', result: subject.verificationRun?.result || subject.result || 'observed', counts: subject.verificationRun?.counts || arr(subject.testOutcomes).at(-1) || null, commentId: subject.commentId, sourceUrl: subject.sourceUrl, occurredAt: subject.occurredAt};
  }
  if (subject.action === 'handoff_acknowledgement' || subject.action === 'completion_or_closeout') {
    return {kind: 'acknowledgement_or_closeout', result: subject.result || 'observed', commentId: subject.commentId, sourceUrl: subject.sourceUrl, occurredAt: subject.occurredAt, closed: subject.closedAssessment === true || subject.doNotRepeat === true || arr(subject.closedScopes).length > 0};
  }
  if (subject.action === 'artifact_transfer' && /\b(?:resolved|corrected|complete|completed|incorporated|fixed|published|audited)\b/i.test(`${subject.whatChanged || ''} ${subject.requestedAction || ''}`)) {
    return {kind: 'correction_or_closeout', result: subject.result || 'corrected', commentId: subject.commentId, sourceUrl: subject.sourceUrl, occurredAt: subject.occurredAt};
  }
  if (subject.closedAssessment || subject.doNotRepeat) {
    return {kind: 'closed_scope', result: subject.result || 'observed', commentId: subject.commentId, sourceUrl: subject.sourceUrl, occurredAt: subject.occurredAt, closed: true};
  }
  return null;
}

function findClosureForRequest(request, subject, closureSubjects) {
  if (!subject?.commentId) return null;
  const explicit = closureSubjects.filter(item => arr(item.subject.referencedCommentIds).map(String).includes(String(subject.commentId)))
    .filter(item => timeMs(item.subject.occurredAt) >= timeMs(subject.occurredAt))
    .sort((a, b) => timeMs(a.subject.occurredAt) - timeMs(b.subject.occurredAt) || String(a.subject.commentId).localeCompare(String(b.subject.commentId)));
  if (explicit.length) return {...explicit.at(-1), match: 'explicit_comment_reference'};
  const targetRev = subject.targetRevision || request.targetRevision || request.primaryRevision || null;
  const targetBranch = subject.targetBranch || request.targetBranch || null;
  const receiver = subject.requestedReceiverRoleKey || subject.responsibleRoleKey || request.responsibleRoleKey || request.targetRoleKey || null;
  if (!targetRev && !targetBranch) return null;
  const sameScope = closureSubjects.filter(item => {
    const s = item.subject;
    if (timeMs(s.occurredAt) < timeMs(subject.occurredAt) || String(s.commentId) === String(subject.commentId)) return false;
    if (s.action !== 'verification_assessment') return false;
    const revMatch = targetRev && revisionRelated(s.targetRevision, targetRev);
    const branchMatch = targetBranch && s.targetBranch && lower(s.targetBranch) === lower(targetBranch);
    if (!revMatch && !branchMatch) return false;
    const author = s.evidenceAuthorRoleKey || s.authorRoleKey || null;
    const requestProduct = subject.productKey || request.productKey || null;
    const resultProduct = s.productKey || null;
    if (requestProduct && resultProduct && lower(requestProduct) !== lower(resultProduct)) return false;
    // A verification result for the exact target revision is closure evidence
    // even when a different qualified role executed the validation; receiver
    // attribution is preserved separately and never inferred as assignment.
    return Boolean(author || receiver || targetBranch);
  }).sort((a, b) => timeMs(a.subject.occurredAt) - timeMs(b.subject.occurredAt));
  return sameScope.length ? {...sameScope.at(-1), match: 'same_revision_or_branch_verified_result'} : null;
}

function findClaimForRequest(request, subject, claimSubjects = []) {
  if (!subject) return null;
  const targetRev = subject.targetRevision || request.targetRevision || request.primaryRevision || null;
  const targetBranch = subject.targetBranch || request.targetBranch || null;
  if (!targetRev && !targetBranch) return null;
  const receiver = subject.requestedReceiverRoleKey || subject.responsibleRoleKey || request.targetRoleKey || null;
  const matches = claimSubjects.filter(item => {
    const claim = item.subject;
    const revMatch = targetRev && revisionRelated(claim.targetRevision, targetRev);
    const branchMatch = targetBranch && claim.targetBranch && lower(claim.targetBranch) === lower(targetBranch);
    if (!revMatch && !branchMatch) return false;
    if (String(claim.commentId) === String(subject.commentId)) return false;
    const claimReceiver = claim.requestedReceiverRoleKey || claim.responsibleRoleKey || null;
    return !receiver || !claimReceiver || claimReceiver === receiver;
  }).sort((a, b) => timeMs(a.subject.occurredAt) - timeMs(b.subject.occurredAt));
  return matches.length ? {...matches.at(-1), match: 'same_scope_verification_claim'} : null;
}

function lifecycleForObligation(item) {
  if (item.lifecycleState) return item.lifecycleState;
  if (item.awaitingVerification) return item.category === 'claimed_awaiting_verification' ? 'claimed' : 'awaiting_verification';
  if (item.classification === 'actionable') {
    if (/\\bin[ -]?progress\\b|\\bworking\\b|\\brunning\\b/i.test(`${item.title || ''} ${item.requestedAction || ''}`)) return 'in_progress';
    if (item.kind === 'handoff') return 'requested';
    return 'requested';
  }
  if (item.classification === 'historical') {
    if (/\\breject(?:ed|ion)\\b/i.test(`${item.title || ''} ${item.category || ''}`)) return 'rejected';
    if (/\\bcancel(?:led|ed)?\\b/i.test(`${item.title || ''} ${item.category || ''}`)) return 'cancelled';
    return 'completed';
  }
  if (item.classification === 'superseded' || item.classification === 'duplicate') return 'superseded';
  if (item.classification === 'ambiguous') {
    if (/\\bcancel(?:led|ed)?\\b/i.test(`${item.title || ''} ${item.category || ''}`)) return 'cancelled';
    if (/\\breject(?:ed|ion)\\b/i.test(`${item.title || ''} ${item.category || ''}`)) return 'rejected';
    return 'unknown';
  }
  if (item.classification === 'false_positive') return 'unknown';
  if (item.classification === 'legitimately_unresolved') {
    if (item.category === 'confirmed_blocker' || item.category === 'pending_hardware_checks' || item.category === 'missing_compliance_evidence') return 'awaiting_external_evidence';
    if (['unverified_required_gate', 'missing_packaged_verification', 'structured_requirement_or_gate', 'candidate_confirmed_or_conflicting_evidence'].includes(item.category)) return 'awaiting_verification';
    return 'requested';
  }
  return 'unknown';
}

function actionExplanation(item, receiver) {
  const actionType = item.category === 'confirmed_blocker' ? 'confirmed_blocker_escalation'
    : ['structured_requirement_or_gate', 'unverified_required_gate', 'missing_packaged_verification', 'pending_hardware_checks', 'candidate_confirmed_or_conflicting_evidence'].includes(item.category) ? 'release_gate'
      : 'executable_assignment';
  const supportingEvidence = [];
  if (item.sourceUrl || item.commentId) supportingEvidence.push({commentId: item.commentId || null, sourceUrl: item.sourceUrl || null, title: item.title || item.whatChanged || null, provenance: item.recipientBasis || null});
  if (item.confirmedBlocker) supportingEvidence.push({artifactSha256: item.confirmedBlocker.artifactSha256 || item.artifactSha256 || null, artifactName: item.confirmedBlocker.artifactName || item.artifactName || null, failedScopes: item.confirmedBlocker.failedScopes || item.failedScopes || []});
  let completionCriteria, invalidators;
  if (item.category === 'confirmed_blocker') {
    completionCriteria = 'Replacement/corrected artifact with a distinct exact digest is verified across the failed scope(s), and compliance/identity evidence is observed for that exact digest.';
    invalidators = ['same failed digest re-verified without new artifact identity', 'filename/revision-only match without digest', 'unresolved identity', 'scope rerun that does not cover the failed check'];
  } else if (item.category === 'unverified_required_gate' || item.category === 'pending_hardware_checks' || item.category === 'candidate_confirmed_or_conflicting_evidence') {
    completionCriteria = 'Positive exact-candidate verification evidence covers the required gate and applicable environment for the active revision/tree.';
    invalidators = ['revision/tree mismatch', 'partial scope claimed as full gate', 'historical pass for another candidate', 'conflicting execution evidence'];
  } else if (item.category === 'structured_requirement_or_gate' || item.category === 'missing_packaged_verification') {
    completionCriteria = 'A linked result/closure satisfies the structured requirement for the exact final artifact/candidate scope.';
    invalidators = ['requirement applies only to a different revision/artifact', 'source-only/probe result substituted for packaged result', 'unresolved artifact identity'];
  } else if (item.kind === 'handoff') {
    completionCriteria = 'Explicit handoff-scoped closure or acknowledgement from the intended receiving role, without inferring completion from unrelated activity.';
    invalidators = ['unrelated activity by same recipient', 'closed scope narrower than handoff', 'reassigned recipient'];
  } else {
    completionCriteria = 'A later response/result explicitly references this request or exact scope and records completion/closure; reuse of existing closed-scope evidence is linked.';
    invalidators = ['newer superseding instruction', 'cancelled/closed target', 'contradictory result', 'receiver or scope change', 'stale unconfirmed instruction'];
  }
  return {
    actionType,
    recommendation: {
      whyNow: item.reason || 'Current evidence identifies this as the highest deterministic priority.',
      whyRecipient: receiver || 'Receiver not uniquely resolved; candidate set requires dispatch review.',
      supportingEvidence,
      completionCriteria,
      invalidators,
    },
  };
}

function concreteScope(request, subject) {
  if (!subject) return Boolean(request.id && request.targetRoleKey); // structured readiness requirement has explicit id/receiver
  const action = lower(subject.requestedAction || '');
  if (/use existing request threads|await receiving agents|thanks for|please keep ownership|no repeat|not a release candidate/.test(action)) return false;
  if (subject.targetRevision || subject.targetBranch || subject.artifactSha256 || arr(subject.artifactNames).length) return true;
  if (request.primaryRevision || request.targetBranch || request.entityType === 'verification_request') return true;
  return /\b(?:run|verify|review|inventory|check|fix|probe|diagnostic|test|build|collect|capture|report|mirror|carry|confirm|resolve|complete|add|retest|retry)\b/i.test(`${subject.whatChanged || ''} ${subject.requestedAction || ''}`);
}

function entryTime(request, subject) { return request?.occurredAt || subject?.occurredAt || request?.requestedAt || request?.claimedAt || null; }
const META_ONLY = /\b(?:use existing request threads|handoffs await receiving agents|no repeat)\b/i;

export function buildOperationalPrioritization({
  config = {}, role = null, now = Date.now(), revision = null,
  subjects = [], completeness = null, freshness = null, applicability = null, canonicalPackages = [],
} = {}) {
  const activeCandidate = applicability?.activeCandidate || null;
  const primary = primaryProduct(config, activeCandidate);
  const primaryKey = primary?.key || null;
  const evidenceAvailability = buildEvidenceAvailability(freshness);
  const staleAfterHours = Math.max(1, Number(config?.prioritization?.staleObligationHours || 6));
  const subjectList = arr(subjects).slice().sort((a, b) => timeMs(a.occurredAt) - timeMs(b.occurredAt) || String(a.commentId || '').localeCompare(String(b.commentId || '')));
  const subjectByComment = new Map(subjectList.filter(item => item.commentId).map(item => [String(item.commentId), item]));
  const closureSubjects = subjectList.map(subject => ({subject, commentId: subject.commentId, closure: subjectClosureEvidence(subject)})).filter(item => item.closure);
  const claimSubjects = subjectList.filter(subject => subject.action === 'verification_claim' || subject.claimContext === true)
    .map(subject => ({subject, commentId: subject.commentId, claim: true}));
  const obligations = [];
  const omissionsAudit = [];
  const informationalFindings = [];
  const auditBySource = new Map();
  const addObligation = entry => { if (!entry || obligations.some(item => item.id === entry.id)) return entry; obligations.push(entry); return entry; };

  const packagesByKey = new Map();
  for (const pkg of arr(canonicalPackages)) {
    const key = pkg.sha256 ? `sha:${lower(pkg.sha256)}` : (pkg.name ? `name:${lower(pkg.name)}` : null);
    if (!key) continue;
    const existing = packagesByKey.get(key);
    if (!existing) packagesByKey.set(key, pkg);
    else {
      // Prefer richer canonical identity; retain later verification evidence.
      packagesByKey.set(key, {
        ...existing, ...pkg,
        name: pkg.name || existing.name, sha256: pkg.sha256 || existing.sha256,
        closedForFurtherExecution: existing.closedForFurtherExecution === true || pkg.closedForFurtherExecution === true,
      });
    }
  }
  const packages = [...packagesByKey.values()];
  const replacements = new Map();
  for (const older of packages) {
    if (!older.sourceRevision) continue;
    const newer = packages.filter(candidate => candidate !== older && candidate.sha256 && candidate.sha256 !== older.sha256
      && revisionRelated(candidate.sourceRevision, older.sourceRevision)
      && candidate.executionResult === 'passed' && candidate.packageFullyCompliant !== false
      && (candidate.currentVerificationRun?.result === 'passed' || candidate.complianceOutcome === 'passed'))
      .sort((a, b) => timeMs(b.currentVerificationRun?.occurredAt) - timeMs(a.currentVerificationRun?.occurredAt))[0] || null;
    if (newer && (older.failedScopes?.length || older.packageFullyCompliant === false || older.complianceOutcome === 'failed_or_blocker' || older.executionResult === 'failed_or_partial')) {
      replacements.set(older.sha256 || older.name, newer);
    }
  }

  // Completed verifications / target amendments / independent products are
  // classified separately from executable work.
  const amendments = [];
  for (const subject of subjectList) {
    const completedVerification = subject.action === 'verification_assessment'
      || Boolean(subject.verificationRun && ['passed', 'failed'].includes(lower(subject.verificationRun.result)))
      || (subject.executionCompleted && ['passed', 'failed'].includes(lower(subject.result)) && !['verification_request', 'target_amendment'].includes(subject.action));
    const productKey = productKeyForRequest(config, {}, subject, primaryKey);
    const meta = productMeta(config, productKey);
    const independentProduct = meta?.independent === true;
    if (subject.action === 'verification_claim' || subject.claimContext === true) {
      informationalFindings.push({
        id: `verification_claim:${subject.commentId || subject.id}`, kind: 'verification_claim',
        title: subject.whatChanged || 'Claimed verification work', result: subject.result || 'claimed',
        lifecycleState: 'claimed', productKey, independentProduct, primaryScope: !independentProduct && (!primaryKey || productKey === primaryKey),
        receiverRoleKey: subject.requestedReceiverRoleKey || subject.responsibleRoleKey || null,
        evidenceAuthorRoleKey: subject.evidenceAuthorRoleKey || subject.authorRoleKey || null,
        targetRevision: subject.targetRevision || null, targetBranch: subject.targetBranch || null,
        sourceUrl: subject.sourceUrl, commentId: subject.commentId, occurredAt: subject.occurredAt,
        note: 'Verification work is claimed; await the claimed result rather than recommending duplicate execution.',
      });
    }
    if (completedVerification) {
      informationalFindings.push({
        id: `verification:${subject.commentId || subject.id}`, kind: 'completed_verification',
        title: subject.whatChanged || 'Completed verification', result: subject.verificationRun?.result || subject.result || 'observed',
        verifierRevision: subject.verificationRun?.verifierRevision || null,
        productKey, independentProduct, primaryScope: !independentProduct && (!primaryKey || productKey === primaryKey),
        receiverRoleKey: subject.requestedReceiverRoleKey || null,
        evidenceAuthorRoleKey: subject.evidenceAuthorRoleKey || subject.authorRoleKey || null,
        sourceUrl: subject.sourceUrl, commentId: subject.commentId, occurredAt: subject.occurredAt,
        note: independentProduct ? 'Completed independent-product verification is informational for the primary release path; it is not a primary next pin or target amendment.' : 'Completed verification report; execution/result evidence is recorded separately from outstanding requests.',
      });
    }
    if (subject.action === 'target_amendment') {
      // Safeguard against legacy misclassification of a completed verification as an amendment.
      if (completedVerification || subject.verificationRun?.result || arr(subject.testOutcomes).length) {
        const entry = {id: `obligation:${subject.commentId}`, rawSource: 'verification_request', rawId: `actionable:comment:${subject.commentId}`, kind: 'verification_assessment', classification: 'false_positive', category: 'misclassified_completed_verification', title: subject.whatChanged, receiverRoleKey: subject.requestedReceiverRoleKey || null, evidenceAuthorRoleKey: subject.evidenceAuthorRoleKey || subject.authorRoleKey || null, productKey, primaryScope: !independentProduct, independentProduct, sourceUrl: subject.sourceUrl, commentId: subject.commentId, occurredAt: subject.occurredAt, reason: 'Completed verification evidence was classified as a target amendment; it is informational, not an instruction to retarget work.', auditOnly: true};
        obligations.push(entry);
        continue;
      }
      const targetRev = subject.targetRevision || null;
      const closedReplacement = packages.find(pkg => pkg.closedForFurtherExecution === true && revisionRelated(pkg.sourceRevision, targetRev));
      const superseded = Boolean(closedReplacement || replacements.get(targetRev));
      const amendment = {
        id: `amendment:${subject.commentId}`, revision: targetRev, branch: subject.targetBranch || null,
        productKey, independentProduct, primaryScope: !independentProduct && (!primaryKey || productKey === primaryKey),
        reason: subject.whatChanged || null, sourceUrl: subject.sourceUrl, commentId: subject.commentId,
        occurredAt: subject.occurredAt, status: superseded ? 'superseded' : 'pending_target_amendment',
        supersededBy: closedReplacement ? {kind: 'closed_or_rejected_input', sha256: closedReplacement.sha256 || null, sourceRevision: closedReplacement.sourceRevision || null} : null,
        note: superseded ? 'Target amendment applies to a closed/rejected or superseded input and is historical.' : 'Pending target amendment for its product scope.',
      };
      amendments.push(amendment);
      obligations.push({id: amendment.id, rawSource: 'verification_request', rawId: subject.id, kind: 'target_amendment', classification: superseded ? 'superseded' : 'actionable', category: 'target_amendment', title: subject.whatChanged, receiverRoleKey: subject.requestedReceiverRoleKey || null, evidenceAuthorRoleKey: subject.evidenceAuthorRoleKey || subject.authorRoleKey || null, productKey, primaryScope: amendment.primaryScope, independentProduct, sourceUrl: subject.sourceUrl, commentId: subject.commentId, occurredAt: subject.occurredAt, reason: amendment.note, auditOnly: true});
    }
  }
  const pendingAmendments = amendments.filter(item => item.status === 'pending_target_amendment');
  const primaryPendingAmendments = pendingAmendments.filter(item => item.primaryScope);
  const selectedAmendment = primaryPendingAmendments.sort((a, b) => timeMs(b.occurredAt) - timeMs(a.occurredAt))[0]
    || pendingAmendments.filter(item => item.primaryScope).sort((a, b) => timeMs(b.occurredAt) - timeMs(a.occurredAt))[0]
    || null;
  const independentAmendments = amendments.filter(item => item.independentProduct);

  // 1. Verification requests / readiness requirements.
  const seenSemantic = new Map();
  const rawRequests = arr(completeness?.verificationRequests).filter(request => request.actionable !== false || request.status === 'superseded_by_amendment' || request.status === 'target_amendment');
  for (const request of rawRequests) {
    const commentId = request.commentId || urlCommentId(request.sourceUrl);
    const subject = commentId ? subjectByComment.get(String(commentId)) : null;
    if (!commentId && request.entityType !== 'verification_request') continue;
    const rawId = request.id || `request:${commentId}`;
    const action = subject?.action || request.action || null;
    const status = request.status || null;
    if (subject?.action === 'target_amendment') continue; // handled above
    if (subject && subject.action === 'verification_assessment') {
      // A completed assessment subject must not surface as an executable request.
      const entry = {id: `obligation:${rawId}`, rawSource: 'verification_request', rawId, kind: 'verification_assessment', classification: 'false_positive', category: 'misclassified_completed_verification', title: request.title || subject.whatChanged, receiverRoleKey: subject.requestedReceiverRoleKey || null, evidenceAuthorRoleKey: subject.evidenceAuthorRoleKey || subject.authorRoleKey || null, productKey: productKeyForRequest(config, request, subject, primaryKey), primaryScope: true, sourceUrl: request.sourceUrl || subject.sourceUrl, commentId, occurredAt: request.occurredAt || subject.occurredAt, reason: 'Completed verification report is informational, not an outstanding request.', auditOnly: true};
      obligations.push(entry);
      continue;
    }
    const receiverRoleKey = subject
      ? (subject.requestedReceiverRoleKey || subject.responsibleRoleKey || null)
      : (request.responsibleRoleKey || request.targetRoleKey || request.ownerRoleKey || null);
    const evidenceAuthorRoleKey = subject?.evidenceAuthorRoleKey || subject?.authorRoleKey || null;
    const productKey = productKeyForRequest(config, request, subject, primaryKey);
    const meta = productMeta(config, productKey);
    const independentProduct = meta?.independent === true;
    const primaryScope = !independentProduct && (!primaryKey || productKey === primaryKey);
    const closure = findClosureForRequest(request, subject, closureSubjects);
    const claim = !closure ? findClaimForRequest(request, subject, claimSubjects) : null;
    const base = {
      id: `obligation:${rawId}`, rawSource: 'verification_request', rawId, requestId: request.id || null,
      kind: 'verification_request', title: clip(request.title || subject?.whatChanged || rawId, 220),
      whatChanged: clip(subject?.whatChanged || request.title || rawId, 260),
      requestAction: subject?.action || request.action || 'verification_request',
      requestedAction: clip(subject?.requestedAction || request.requestedAction || request.title || '', 220),
      receiverRoleKey, evidenceAuthorRoleKey, recipientBasis: subject?.recipientAttribution?.basis || (request.targetRoleKey ? 'structured_requirement_target' : null),
      targetRevision: subject?.targetRevision || request.targetRevision || request.primaryRevision || null,
      targetBranch: subject?.targetBranch || request.targetBranch || null,
      productKey, primaryScope, independentProduct,
      sourceUrl: request.sourceUrl || subject?.sourceUrl || null, commentId, occurredAt: request.occurredAt || subject?.occurredAt || null,
      status, closure, rawStatus: status,
    };
    let classification, category, reason;
    if (closure) {
      classification = 'historical'; category = 'completed_or_answered_request';
      reason = `Later ${closure.closure.kind}${closure.closure.result ? ` (${closure.closure.result})` : ''} resolves this request via ${closure.match}.`;
    } else if (claim) {
      classification = 'legitimately_unresolved'; category = 'claimed_awaiting_verification';
      reason = `Later claim by ${claim.subject.evidenceAuthorRoleKey || claim.subject.authorRoleKey || 'an observed role'} at comment ${claim.subject.commentId} covers this scope; await the claimed verification result instead of recommending duplicate execution.`;
    } else if (request.matchedResult || request.duplicateAvoidance || status === 'matched_result_observed' || status === 'satisfied_by_closed_assessment') {
      classification = 'historical'; category = 'already_satisfied_or_matched';
      reason = 'Completeness already found a matched result or closed-scope duplicate.';
    } else if (status === 'superseded_by_amendment' || request.classification === 'superseded_candidate_claim') {
      classification = 'superseded'; category = 'superseded_request';
      reason = 'Request was superseded by a later amendment or stale candidate claim.';
    } else if (status === 'older_revision_request' || request.classification === 'older_revision_request') {
      classification = 'superseded'; category = 'older_revision_request';
      reason = 'Request targets an older revision than the active candidate.';
    } else if (!subject && request.entityType === 'verification_request') {
      // Structured readiness requirement: real unresolved obligation, usually
      // gated on an exact final artifact/candidate rather than immediately runnable.
      classification = 'legitimately_unresolved'; category = 'structured_requirement_or_gate';
      reason = request.isClaim ? 'Structured verification claim has no matched result.' : 'Structured requirement remains open; keep as unresolved until exact candidate/artifact evidence exists.';
    } else if (subject && META_ONLY.test(`${subject.whatChanged || ''} ${subject.requestedAction || ''}`) && !subject.targetRevision && !subject.targetBranch) {
      const metaHandoff = /use existing request threads|await receiving agents/i.test(`${subject.whatChanged || ''} ${subject.requestedAction || ''}`);
      classification = metaHandoff ? 'duplicate' : 'ambiguous';
      category = metaHandoff ? 'meta_handoff_or_ownership_duplicate' : 'meta_or_non_actionable_instruction';
      reason = metaHandoff ? 'Meta guidance repeats the ownership/handoff dispatch already tracked separately; it is not a new executable verification obligation.' : 'Instruction lacks a concrete executable verification scope.';
    } else if (ageHours(entryTime(request, subject), now) > staleAfterHours) {
      classification = 'ambiguous'; category = 'stale_unclosed_instruction';
      reason = `Instruction is older than the ${staleAfterHours}h staleness threshold without closure, supersession or current-revision evidence; it is withheld from executable work pending explicit revalidation.`;
    } else if (!concreteScope(request, subject)) {
      classification = 'ambiguous'; category = 'meta_or_non_actionable_instruction';
      reason = 'Instruction lacks a concrete executable verification scope.';
    } else if (!receiverRoleKey) {
      classification = 'ambiguous'; category = 'unresolved_receiver';
      reason = 'No requested receiver can be resolved from explicit addressing or structured requirement target; do not route by guessing the author.';
    } else if (subject && (request.status === 'pending_actionable' || request.actionable === true)) {
      classification = 'actionable'; category = request.entityType === 'verification_request' ? 'structured_requirement' : 'explicit_request';
      reason = `Current request has explicit receiver ${receiverRoleKey} and concrete scope.`;
    } else {
      classification = 'legitimately_unresolved'; category = 'open_request';
      reason = 'Open request has concrete scope and receiver but no closure or supersession evidence.';
    }
    const age = ageHours(entryTime(request, subject), now);
    const entry = {...base, classification, category, reason, awaitingVerification: category === 'claimed_awaiting_verification', closureClaim: claim ? {commentId: claim.subject.commentId, sourceUrl: claim.subject.sourceUrl, claimedByRoleKey: claim.subject.evidenceAuthorRoleKey || claim.subject.authorRoleKey || null} : null, stale: classification === 'ambiguous' && category === 'stale_unclosed_instruction' ? true : (age !== null && age > staleAfterHours && ['historical', 'superseded', 'duplicate', 'false_positive'].includes(classification))};
    if (age !== null) entry.ageHours = Number(age.toFixed(2));
    // Semantic duplicate detection: same receiver + same concrete revision or
    // readiness id; keep the latest occurrence as canonical.
    const semantic = request.id?.startsWith('readiness:') ? `readiness:${request.id}` : (commentId
      ? `comment:${commentId}|${receiverRoleKey || 'unassigned'}|${lower(entry.targetRevision || entry.targetBranch || '')}`
      : (entry.targetRevision || entry.targetBranch ? `${receiverRoleKey || 'unassigned'}|${lower(entry.targetRevision || entry.targetBranch)}` : null));
    if (semantic && seenSemantic.has(semantic) && ['actionable', 'legitimately_unresolved'].includes(entry.classification)) {
      entry.classification = 'duplicate'; entry.category = 'semantic_duplicate_request';
      entry.reason = `Duplicate of obligation ${seenSemantic.get(semantic)}.`;
    } else if (semantic && ['actionable', 'legitimately_unresolved'].includes(entry.classification)) {
      seenSemantic.set(semantic, entry.id);
    }
    if (entry.classification === 'legitimately_unresolved' && entry.category === 'structured_requirement_or_gate' && entry.receiverRoleKey) {
      entry.receiverCandidates = [entry.receiverRoleKey];
    }
    addObligation(entry);
    auditBySource.set(`request:${rawId}`, entry);
  }

  // 2. Package/artifact facts. Collapse duplicate assessments and derived facts.
  const packageAuditByArtifact = new Map();
  for (const pkg of arr(completeness?.packages)) {
    const artifactKey = pkg.sha256 ? `sha:${lower(pkg.sha256)}` : `name:${lower(pkg.name || pkg.id)}`;
    const canonical = pkg.sha256
      ? (packages.find(item => item.sha256 && lower(item.sha256) === lower(pkg.sha256)) || null)
      : (() => {
          const named = packages.filter(item => !item.sha256 && pkg.name && item.name && lower(item.name) === lower(pkg.name));
          if (named.length === 1) return named[0];
          const anyNamed = packages.filter(item => pkg.name && item.name && lower(item.name) === lower(pkg.name));
          return named.length === 0 && anyNamed.length === 1 ? anyNamed[0] : null;
        })();
    const canonicalName = canonical?.name || pkg.name || pkg.id;
    const canonicalSha = canonical?.sha256 || pkg.sha256 || null;
    const productKey = productKeyForRequest(config, {}, {whatChanged: canonicalName, productKey: null}, primaryKey);
    const meta = productMeta(config, productKey);
    const independentProduct = meta?.independent === true;
    const primaryScope = !independentProduct && (!primaryKey || productKey === primaryKey);
    const replacement = replacements.get(pkg.sha256 || pkg.name) || null;
    const candidateStatus = arr(applicability?.candidates).find(candidate => revisionRelated(candidate.revision, pkg.sourceRevision || canonical?.sourceRevision))?.status || null;
    const olderCandidate = candidateStatus && /superseded/i.test(candidateStatus) && !/active/i.test(candidateStatus);
    const closed = canonical?.closedForFurtherExecution === true || pkg.doNotRepeatVerification === true;
    const failed = canonical?.packageFullyCompliant === false || arr(canonical?.failedScopes).length > 0 || canonical?.executionResult === 'failed_or_partial' || canonical?.complianceOutcome === 'failed_or_blocker';
    const allGaps = [
      ...arr(pkg.missingEvidence).map(gap => ({...gap, status: 'missing'})),
      ...arr(pkg.conflictingEvidence).map(gap => ({...gap, status: 'conflicting'})),
    ].filter(gap => gap.blocking !== false);
    const incidentGaps = allGaps.map(gap => gap.key || gap.code).filter(key => ['verification_execution_result', 'compliance_notices', 'transfer_receipt', 'package_full_compliance'].includes(key));
    const primaryGap = arr(canonical?.failedScopes).length > 0 ? 'verification_execution_result'
      : (canonical?.complianceOutcome === 'failed_or_blocker' ? 'compliance_notices'
        : (canonical?.transferMismatch === true ? 'transfer_receipt'
          : (incidentGaps.includes('verification_execution_result') ? 'verification_execution_result'
            : (incidentGaps.includes('compliance_notices') ? 'compliance_notices'
              : (incidentGaps.includes('transfer_receipt') ? 'transfer_receipt' : null)))));
    const seenPackageGaps = new Set();
    for (const gap of allGaps) {
      const gapKey = gap.key || gap.code || 'unknown_gap';
      const dedupeKey = `${canonicalSha || lower(canonicalName)}|${gapKey}`;
      if (seenPackageGaps.has(dedupeKey)) {
        omissionsAudit.push({rawType: 'package_gap', packageId: pkg.id, artifact: canonicalName, gapKey, label: gap.label, detail: gap.detail, classification: 'duplicate', category: 'duplicate_package_assessment_gap', reason: 'Duplicate package assessment collapsed by canonical artifact identity.'});
        continue;
      }
      seenPackageGaps.add(dedupeKey);
      const route = gapRoute(config, gapKey, productKey);
      const receiverRoleKey = route.roleKey || null;
      const entryBase = {
        id: `package:${canonicalSha || lower(canonicalName)}:${gapKey}`, rawSource: 'package_evidence', rawId: `${pkg.id}:${gapKey}`,
        kind: 'package_gap', gapKey, artifactSha256: canonicalSha, artifactName: canonicalName,
        productKey, primaryScope, independentProduct, nonFinal: canonical?.nonFinal === true || pkg.nonFinal === true,
        receiverRoleKey, receiverCandidates: route.candidates, recipientBasis: route.basis,
        title: `${canonicalName}: ${gap.label || gapKey}`, whatChanged: `${canonicalName}: ${gap.label || gapKey}`,
        requestedAction: clip(gap.detail || gap.label || gapKey, 240),
        sourceUrl: gap.sourceUrl || arr(pkg.sourceEvidence)[0] || canonical?.sourceUrl || pkg.sourceUrl || null,
        occurredAt: pkg.occurredAt || null,
        rawPackageId: pkg.id,
      };
      let classification = 'legitimately_unresolved', category = 'missing_or_conflicting_evidence', reason = 'Required artifact evidence is missing or conflicting.';
      const failedOrMismatch = failed || canonical?.transferMismatch === true || canonical?.complianceOutcome === 'failed_or_blocker';
      const derivedFailureGap = failedOrMismatch && ['compliance_notices', 'verification_execution_result', 'package_full_compliance', 'transfer_receipt'].includes(gapKey);
      if (gapKey === 'transfer_receipt' && canonical?.receiptLifecycle?.receiverHashVerified === true) {
        classification = 'historical'; category = 'receiver_hash_verified_receipt';
        reason = `Receiver hash-verification receipt observed${canonical.receiptLifecycle.latestAt ? ` at ${canonical.receiptLifecycle.latestAt}` : ''}; delivery receipt obligation is satisfied without implying verification acceptance or product failure.`;
      } else if (gapKey === 'package_identity' && canonicalName && canonicalSha) {
        classification = 'false_positive'; category = 'canonical_identity_observed_elsewhere';
        reason = 'Canonical artifact identity is observed on the consolidated package record; the missing identity fact comes from a duplicate subject-only assessment.';
      } else if (derivedFailureGap && primaryGap && gapKey !== primaryGap) {
        classification = 'duplicate'; category = 'derived_from_same_artifact_blocker';
        reason = `Derived from the same confirmed artifact blocker (${primaryGap}); combine as one blocker finding.`;
      } else if (gapKey === 'package_full_compliance' && (failed || arr(canonical?.failedScopes).length || canonical?.packageFullyCompliant === false)) {
        classification = 'duplicate'; category = 'derived_from_same_artifact_blocker';
        reason = 'Package-not-fully-compliant is derived from the same failed scopes and is not a separate executable obligation.';
      } else if ((failed || canonical?.transferMismatch === true) && replacement) {
        classification = 'superseded'; category = 'replaced_by_newer_verified_artifact';
        reason = `Newer verified artifact ${replacement.name || replacement.sha256?.slice(0, 12)} with the same source revision supersedes this failed container artifact; the failure remains preserved.`;
      } else if (closed && (failed || canonical?.transferMismatch === true)) {
        classification = 'historical'; category = 'closed_failed_artifact_evidence';
        reason = 'Confirmed failure is retained for the artifact, but the artifact is closed/rejected for further execution; historical for prioritization rather than a new replacement action.';
      } else if ((failed || canonical?.transferMismatch === true || (gapKey === 'compliance_notices' && canonical?.complianceOutcome === 'failed_or_blocker')) && activeCandidate && revisionRelated(canonical?.sourceRevision || pkg.sourceRevision, activeCandidate.revision)) {
        classification = 'legitimately_unresolved'; category = 'confirmed_blocker';
        reason = 'Confirmed failure/conflict applies to an open active-candidate artifact; closing exact-scope execution does not clear the blocker. Requires a replacement or corrected submission.';
      } else if (failed || canonical?.transferMismatch === true || (gapKey === 'compliance_notices' && canonical?.complianceOutcome === 'failed_or_blocker')) {
        classification = 'legitimately_unresolved'; category = 'confirmed_blocker';
        reason = 'Confirmed failure/conflict on this artifact requires owner action or replacement; not merely missing evidence.';
      } else if (!failed && canonical?.transferMismatch !== true && pkg.status === 'conflicting') {
        classification = 'legitimately_unresolved'; category = 'conflicting_evidence_requires_review';
        reason = 'Conflicting or incomplete evidence exists without an observed verification failure; reconcile provenance and identity instead of treating this as a product defect or replacement build.';
      } else if (!failed && canonical?.transferMismatch !== true && gapKey === 'transfer_receipt') {
        classification = 'legitimately_unresolved'; category = 'missing_transfer_receipt';
        reason = 'A missing artifact transfer receipt/acknowledgement does not establish a product defect and never independently justifies requesting a replacement build; track delivery/acknowledgement with sender, intermediary and intended receiver.';
      } else if (olderCandidate) {
        classification = 'superseded'; category = 'older_candidate_artifact';
        reason = `Artifact belongs to an older superseded candidate (${candidateStatus}); retained as historical evidence.`;
      } else if (gapKey === 'compliance_notices' && !failed) {
        classification = 'legitimately_unresolved'; category = 'missing_compliance_evidence';
      }
      // Confirmed failed artifact/respin blockers route to release assembly
      // (or manifest ownership for compliance) rather than asking a verifier
      // to repeat an exact failed artifact.
      if ((category === 'confirmed_blocker' || ['historical', 'superseded'].includes(classification)) && ['verification_execution_result', 'transfer_receipt', 'package_identity', 'package_full_compliance'].includes(gapKey)) {
        const assemblyRoute = routeCapability(config, 'release_assembly', productKey);
        entryBase.receiverRoleKey = assemblyRoute.roleKey;
        entryBase.receiverCandidates = assemblyRoute.candidates;
        entryBase.recipientBasis = assemblyRoute.basis;
      } else if (gapKey === 'compliance_notices' && receiverRoleKey) {
        entryBase.receiverRoleKey = receiverRoleKey;
      }
      const entry = {...entryBase, classification, category, reason,
        replacement: replacement ? {name: replacement.name || null, sha256: replacement.sha256 || null, sourceRevision: replacement.sourceRevision || null} : null,
        confirmedBlocker: (failed || canonical?.transferMismatch === true) && !['false_positive', 'duplicate'].includes(classification) ? {artifactSha256: canonicalSha, artifactName: canonicalName, failedScopes: arr(canonical?.failedScopes), packageFullyCompliant: canonical?.packageFullyCompliant ?? null, supersededReplacement: replacement ? {name: replacement.name, sha256: replacement.sha256} : null} : null,
      };
      if (classification === 'duplicate' || classification === 'false_positive') {
        obligations.push({...entry, auditOnly: true});
      } else {
        addObligation(entry);
      }
      packageAuditByArtifact.set(`${artifactKey}:${gapKey}`, entry);
      omissionsAudit.push({rawType: 'package_gap', packageId: pkg.id, artifact: canonicalName, sha256: canonicalSha, gapKey, label: gap.label, detail: gap.detail, classification: entry.classification, category: entry.category, reason: entry.reason, obligationId: entry.id, mappedObligationId: entry.id});
    }
  }

  // 3. Decisions: unresolved release-decision evidence.
  for (const decision of arr(completeness?.decisions).filter(item => item.entityType === 'release_decision')) {
    for (const gap of [...arr(decision.missingEvidence), ...arr(decision.conflictingEvidence)].filter(item => item.blocking !== false)) {
      const route = routeCapability(config, 'manifest', primaryKey);
      const receiverRoleKey = route.roleKey || (route.candidates.length ? null : routeCapability(config, 'owner').roleKey);
      const entry = {
        id: `decision:${decision.id}:${gap.key}`, rawSource: 'decision', rawId: `${decision.id}:${gap.key}`, kind: 'decision_gap',
        gapKey: gap.key, title: clip(`${decision.title}: ${gap.label || gap.key}`, 220), whatChanged: `${decision.title}: ${gap.label || gap.key}`,
        requestedAction: clip(gap.detail || gap.label || '', 220),
        receiverRoleKey, receiverCandidates: route.candidates, recipientBasis: route.basis,
        productKey: primaryKey, primaryScope: true, independentProduct: false,
        sourceUrl: arr(decision.sourceEvidence)[0] || null,
        classification: 'legitimately_unresolved', category: gap.key.includes('verification') ? 'missing_packaged_verification' : 'decision_uncertainty',
        reason: gap.key.includes('verification') ? 'Recorded decision evidence exists, but packaged verification/implementation evidence remains unobserved.' : 'Decision/implementation evidence is missing or conflicting.',
      };
      addObligation(entry);
      auditBySource.set(`decision:${decision.id}:${gap.key}`, entry);
    }
  }

  // 4. Candidate gates and confirmed candidate uncertainty.
  for (const candidate of arr(completeness?.candidates)) {
    const active = activeCandidate && revisionRelated(candidate.candidateRevision || candidate.revision, activeCandidate.revision);
    if (!active) continue;
    for (const gap of [...arr(candidate.missingEvidence), ...arr(candidate.conflictingEvidence)].filter(item => item.blocking !== false)) {
      const verifyRoute = routeCapability(config, 'verify', primaryKey, {preferNonAssembly: true});
      const entry = {
        id: `candidate:${candidate.id}:${gap.key}`, rawSource: 'candidate', rawId: `${candidate.id}:${gap.key}`, kind: 'candidate_gate',
        gapKey: gap.key, title: clip(`Active candidate ${String(activeCandidate.revision || '').slice(0, 12)}: ${gap.label || gap.key}`, 220),
        whatChanged: `Candidate: ${gap.label || gap.key}`, requestedAction: clip(gap.detail || gap.label || '', 240),
        receiverRoleKey: verifyRoute.roleKey || null, receiverCandidates: verifyRoute.candidates, recipientBasis: verifyRoute.basis,
        productKey: primaryKey, primaryScope: true, independentProduct: false,
        classification: 'legitimately_unresolved',
        category: gap.key === 'exact_candidate_verification' ? 'unverified_required_gate' : (gap.key === 'outstanding_hardware_or_runtime_checks' ? 'pending_hardware_checks' : 'candidate_confirmed_or_conflicting_evidence'),
        reason: gap.key === 'exact_candidate_verification' ? 'No passed exact-candidate verification is observed for the active formal candidate; this is unresolved uncertainty/gate, not a completed failure.' : 'Candidate-level evidence is missing or conflicting and must remain explicit.',
        sourceUrl: arr(candidate.sourceEvidence)[0] || null,
      };
      addObligation(entry);
      auditBySource.set(`candidate:${candidate.id}:${gap.key}`, entry);
    }
  }

  // 5. Handoffs: only truly unacknowledged/incomplete non-boundary handoffs are actionable.
  for (const handoff of arr(completeness?.handoffs)) {
    if (handoff.completed || handoff.classification === 'published_role_boundary_dispatch_acknowledged') {
      if (handoff.classification === 'published_role_boundary_dispatch_acknowledged') {
        informationalFindings.push({id: `handoff:${handoff.id}`, kind: 'acknowledged_role_boundary_dispatch', title: handoff.title, status: handoff.classification, sourceUrl: handoff.sourceUrl, note: 'Receiving acknowledgement confirms receipt, not completed work; not an executable verification obligation.'});
      }
      continue;
    }
    const receiverRoleKey = handoff.toRoleKey || null;
    const entry = {
      id: `handoff:${handoff.id}`, rawSource: 'handoff', rawId: handoff.id, kind: 'handoff',
      title: clip(handoff.title || handoff.id, 220), whatChanged: handoff.title || handoff.id,
      requestedAction: 'acknowledge or complete handoff with explicit closure evidence',
      receiverRoleKey, evidenceAuthorRoleKey: handoff.fromRoleKey || null, recipientBasis: 'handoff_recipient',
      sourceUrl: handoff.sourceUrl || null,
      classification: receiverRoleKey ? 'actionable' : 'ambiguous', category: receiverRoleKey ? 'open_handoff' : 'unresolved_handoff_receiver',
      reason: receiverRoleKey ? 'Handoff is neither completed nor an acknowledged role-boundary dispatch.' : 'Handoff has no resolved recipient role.',
    };
    addObligation(entry);
  }

  // 6. Map every raw critical omission to the canonical obligation/classification.
  for (const omission of arr(completeness?.criticalOmissions)) {
    let mapped = null;
    if (omission.subjectType === 'package') {
      mapped = obligations.find(item => item.kind === 'package_gap' && (revisionRelated(item.artifactSha256, omission.subjectId?.replace(/^package:/, '')) || lower(item.artifactName) === lower(omission.title)))
        || obligations.find(item => item.kind === 'package_gap' && (item.rawPackageId === omission.subjectId || lower(item.artifactName) === lower(omission.title)));
    } else if (omission.subjectType === 'candidate') {
      mapped = obligations.find(item => item.kind === 'candidate_gate' && item.gapKey === omission.code);
    } else if (omission.subjectType === 'release_decision') {
      mapped = obligations.find(item => item.kind === 'decision_gap' && item.gapKey === omission.code.replace(/^decision_/, ''));
    } else if (omission.subjectType === 'verification_request') {
      mapped = obligations.find(item => (item.requestId === omission.subjectId || item.rawId === omission.subjectId) && item.kind === 'verification_request');
    } else if (omission.subjectType === 'handoff') {
      mapped = obligations.find(item => item.rawId === omission.subjectId && item.kind === 'handoff');
    }
    const base = {
      code: omission.code, subjectType: omission.subjectType, subjectId: omission.subjectId, title: omission.title,
      whatMissing: clip(omission.whatMissing, 220), severity: omission.severity, sourceUrl: omission.sourceUrl || null, commentId: omission.commentId || null,
    };
    if (mapped) {
      const mappedKey = mapped.id;
      const alreadyMapped = omissionsAudit.some(item => item.mappedObligationId === mappedKey && item.classification !== 'false_positive' && item.classification !== 'duplicate');
      const projectedClassification = alreadyMapped ? 'duplicate' : mapped.classification;
      omissionsAudit.push({...base, mappedObligationId: mapped.id,
        underlyingClassification: mapped.classification,
        classification: ['duplicate', 'false_positive'].includes(mapped.classification) ? mapped.classification : projectedClassification,
        category: alreadyMapped ? 'duplicate_critical_omission_projection' : (['duplicate', 'false_positive'].includes(mapped.classification) ? mapped.category : 'critical_omission_projection_of_obligation'),
        reason: alreadyMapped ? 'Duplicate critical-omission projection of an obligation already represented in the audit.' : (['duplicate', 'false_positive'].includes(mapped.classification) ? mapped.reason : `Projection of underlying ${mapped.kind} fact (${mapped.classification}); not an additional independent obligation.`),
      });
    } else {
      const receiverRoleKey = arr(omission.roleKeys)[0] || null;
      const entry = {
        id: `omission:${omission.code}:${omission.subjectType}:${omission.subjectId}`, rawSource: 'critical_omission', rawId: `${omission.code}|${omission.subjectId}`,
        kind: 'critical_omission', title: clip(omission.title || omission.code, 220), whatChanged: omission.title || omission.code,
        requestedAction: clip(omission.whatMissing || omission.why || omission.code, 220), receiverRoleKey,
        sourceUrl: omission.sourceUrl || null, commentId: omission.commentId || null,
        classification: receiverRoleKey ? 'legitimately_unresolved' : 'ambiguous', category: 'unmatched_critical_omission',
        reason: 'Critical omission has no mapped request/package/decision record; retain explicitly.',
      };
      addObligation(entry);
      omissionsAudit.push({...base, obligationId: entry.id, classification: entry.classification, category: entry.category, reason: entry.reason});
    }
  }

  // Ensure raw audit includes each obligation source once. For a direct request
  // that also appears as a critical omission, both are represented above.
  for (const item of obligations) item.lifecycleState = lifecycleForObligation(item);
  const byClassification = classification => obligations.filter(item => item.classification === classification);
  const auditOnly = obligations.filter(item => item.auditOnly);
  const liveObligations = obligations.filter(item => !item.auditOnly);

  // Ranking: primary-scope explicit actionable work and confirmed primary
  // blockers/gates take precedence over independent-product work and
  // unresolved evidence uncertainty.
  const capabilityResolved = entry => Boolean(entry.receiverRoleKey);
  for (const item of liveObligations) {
    let score = 0;
    if (item.classification === 'actionable') score += 70;
    if (item.classification === 'legitimately_unresolved' && item.category === 'confirmed_blocker') score += 100;
    if (item.classification === 'legitimately_unresolved' && item.category === 'unverified_required_gate') score += 90;
    if (item.classification === 'legitimately_unresolved' && item.category !== 'confirmed_blocker' && item.category !== 'unverified_required_gate') score += 42;
    if (item.primaryScope) score += 30; else if (item.independentProduct) score -= 15;
    if (item.kind === 'package_gap' && item.nonFinal === true) score -= 32;
    if (capabilityResolved(item)) score += 12;
    if (item.category === 'structured_requirement_or_gate') score -= 16;
    if (item.category === 'confirmed_blocker') score += 5;
    if (item.kind === 'verification_request' && item.category === 'explicit_request') score += 4;
    if (item.rawSource === 'verification_request' && item.requestId?.startsWith?.('readiness:')) score -= 6;
    if (item.replacement) score -= 4;
    const age = ageHours(item.occurredAt, now);
    if (age !== null) {
      if (age <= 1) score += 18;
      else if (age <= 3) score += 8;
      else if (age > 6) score -= 28;
      else if (age > 4) score -= 12;
    }
    // Confirmed blockers and active-candidate gates concern current evidence
    // and do not decay merely because their source observation is older.
    if (item.kind === 'candidate_gate' || item.category === 'confirmed_blocker') score += 10;
    item.priorityScore = score;
  }
  const monitoringCategories = new Set(['missing_transfer_receipt','conflicting_evidence_requires_review','missing_compliance_evidence','missing_or_conflicting_evidence']);
  const monitoringObligations = liveObligations.filter(item => monitoringCategories.has(item.category)).map(item => ({id: item.id, title: item.title, category: item.category, classification: item.classification, lifecycleState: item.lifecycleState, receiverRoleKey: item.receiverRoleKey || null, receiverCandidates: item.receiverCandidates || [], sourceUrl: item.sourceUrl || null, commentId: item.commentId || null, reason: item.reason, executable: false}));
  const blockedObligations = liveObligations.filter(item => ['unverified_required_gate','structured_requirement_or_gate','missing_packaged_verification','pending_hardware_checks','candidate_confirmed_or_conflicting_evidence'].includes(item.category)).map(item => ({id: item.id, title: item.title, category: item.category, classification: item.classification, lifecycleState: item.lifecycleState, receiverRoleKey: item.receiverRoleKey || null, sourceUrl: item.sourceUrl || null, reason: item.reason, executable: false}));
  const gateCategories = ['unverified_required_gate','structured_requirement_or_gate','missing_packaged_verification','pending_hardware_checks','candidate_confirmed_or_conflicting_evidence'];
  const eligible = liveObligations.filter(item => ['actionable', 'legitimately_unresolved'].includes(item.classification) && item.awaitingVerification !== true && !monitoringCategories.has(item.category) && !gateCategories.includes(item.category) && (item.receiverRoleKey || arr(item.receiverCandidates).length));
  const recommended = eligible.slice().sort((a, b) => b.priorityScore - a.priorityScore
    || timeMs(b.occurredAt) - timeMs(a.occurredAt) || String(a.id).localeCompare(String(b.id))).slice(0, 8);
  const recommendedActions = recommended.map((item, index) => {
    const receiverRoleKey = item.receiverRoleKey || null;
    const receiverCandidates = item.receiverCandidates || (receiverRoleKey ? [receiverRoleKey] : []);
    const explanation = actionExplanation(item, receiverRoleKey || (receiverCandidates.length ? `candidate set: ${receiverCandidates.join(', ')}` : null));
    return {
      rank: index + 1,
      priority: item.classification === 'actionable' || item.category === 'confirmed_blocker' ? 1 : (item.category === 'unverified_required_gate' ? 2 : 3),
      ...explanation,
      action: item.kind === 'package_gap' && item.category === 'confirmed_blocker'
        ? `Resolve confirmed artifact blocker for ${item.artifactName || item.artifactSha256?.slice(0, 12)} (${item.gapKey})`
        : item.kind === 'candidate_gate' && item.category === 'unverified_required_gate'
          ? `Close the active-candidate verification gate: ${item.whatChanged}`
          : item.requestedAction || item.title,
      category: item.category,
      classification: item.classification,
      lifecycleState: item.lifecycleState,
      receiverRoleKey,
      receiverCandidates,
      receiverConfidence: receiverRoleKey ? 'resolved' : (receiverCandidates.length ? 'candidate_set' : 'unresolved'),
      evidenceAuthorRoleKey: item.evidenceAuthorRoleKey || null,
      productKey: item.productKey || primaryKey,
      primaryScope: item.primaryScope === true,
      independentProduct: item.independentProduct === true,
      sourceUrl: item.sourceUrl || null,
      commentId: item.commentId || null,
      sourceOccurredAt: item.occurredAt || null,
      obligationId: item.id,
      rationale: item.reason,
      priorityScore: item.priorityScore,
    };
  });

  const confirmedBlockers = liveObligations.filter(item => item.category === 'confirmed_blocker' || (item.kind === 'package_gap' && item.confirmedBlocker)).map(item => ({
    id: item.id, title: item.title, artifactName: item.artifactName || null, artifactSha256: item.artifactSha256 || null,
    classification: item.classification, status: item.classification === 'superseded' ? 'confirmed_failure_preserved_replacement_verified' : (item.classification === 'historical' ? 'confirmed_failure_historical_closed' : 'confirmed_failure_open'),
    failedScopes: arr(item.confirmedBlocker?.failedScopes), replacement: item.replacement || null,
    sourceUrl: item.sourceUrl || null, reason: item.reason,
  }));
  const uncertainties = liveObligations.filter(item => item.classification === 'legitimately_unresolved' && item.category !== 'confirmed_blocker' && !gateCategories.includes(item.category)).map(item => ({
    id: item.id, title: item.title, category: item.category, kind: item.kind,
    receiverRoleKey: item.receiverRoleKey || null, sourceUrl: item.sourceUrl || null, reason: item.reason,
  }));
  const releaseGates = liveObligations.filter(item => gateCategories.includes(item.category)).map(item => ({
    id: item.id, title: item.title, category: item.category, lifecycleState: item.lifecycleState,
    receiverRoleKey: item.receiverRoleKey || null, receiverCandidates: item.receiverCandidates || [],
    sourceUrl: item.sourceUrl || null, completionCriteria: actionExplanation(item, item.receiverRoleKey).recommendation.completionCriteria,
    invalidators: actionExplanation(item, item.receiverRoleKey).recommendation.invalidators, reason: item.reason,
  }));
  const awaitingVerificationObligations = liveObligations.filter(item => item.awaitingVerification === true).map(item => ({
    id: item.id, title: item.title, lifecycleState: item.lifecycleState, category: item.category,
    claimedByRoleKey: item.closureClaim?.claimedByRoleKey || null, claimCommentId: item.closureClaim?.commentId || null,
    claimSourceUrl: item.closureClaim?.sourceUrl || null, receiverRoleKey: item.receiverRoleKey || null,
    sourceUrl: item.sourceUrl || null, reason: item.reason,
  }));
  const nonExecutableLive = liveObligations.filter(item => monitoringCategories.has(item.category) || ['unverified_required_gate','structured_requirement_or_gate','missing_packaged_verification','pending_hardware_checks','candidate_confirmed_or_conflicting_evidence'].includes(item.category) || item.awaitingVerification === true);
  const executableUnresolved = liveObligations.filter(item => !nonExecutableLive.includes(item) && ['actionable','legitimately_unresolved','ambiguous'].includes(item.classification));
  const smallestInvestigation = (monitoringObligations[0] || blockedObligations[0] || releaseGates[0]) ? {
    sourceUrl: (monitoringObligations[0] || blockedObligations[0] || releaseGates[0]).sourceUrl || null,
    commentId: (monitoringObligations[0] || blockedObligations[0] || releaseGates[0]).commentId || null,
    why: (monitoringObligations[0] || blockedObligations[0] || releaseGates[0]).reason || 'Inspect the exact source evidence and current applicability before assigning work.',
  } : null;
  const recommendation = recommendedActions.length ? {
    type: 'action', count: recommendedActions.length,
    note: 'Actions are deterministic advisory proposals with explicit recipient, evidence, completion criteria and invalidators; no assignment authority.',
  } : {
    type: 'no_action',
    justified: executableUnresolved.length === 0,
    unresolvedCounts: {liveObligations: liveObligations.length, executableUnresolved: executableUnresolved.length, confirmedBlockers: confirmedBlockers.length, releaseGates: releaseGates.length, blocked: blockedObligations.length, monitoring: monitoringObligations.length, uncertainties: uncertainties.length},
    rationale: executableUnresolved.length
      ? 'No safe executable recommendation can be issued: unresolved obligations lack a uniquely resolved receiver/scope or remain awaiting external evidence.'
      : 'No genuinely executable assignment or confirmed blocker is currently supported; gates, blocked work, monitoring obligations and historical information are reported separately. Abstention is justified by the current snapshot only and identifies the smallest useful investigation.',
    smallestInvestigation,
  };
  const excluded = [...auditOnly, ...liveObligations.filter(item => ['historical', 'duplicate', 'superseded', 'ambiguous', 'false_positive'].includes(item.classification))];
  const classificationCounts = Object.fromEntries(['actionable', 'legitimately_unresolved', 'historical', 'duplicate', 'superseded', 'ambiguous', 'false_positive'].map(key => [key, obligations.filter(item => item.classification === key).length]));
  const rawCandidateCount = obligations.length;
  const liveObligationCount = classificationCounts.actionable + classificationCounts.legitimately_unresolved;
  const excludedObligationCount = rawCandidateCount - liveObligationCount;
  const lifecycleCounts = obligations.reduce((acc, item) => { const state = item.lifecycleState || 'unknown'; acc[state] = (acc[state] || 0) + 1; return acc; }, {});

  const nextPin = selectedAmendment ? {
    nextExpectedRevision: selectedAmendment.revision || null,
    targetBranch: selectedAmendment.branch || null,
    targetReason: selectedAmendment.reason || null,
    targetSource: {url: selectedAmendment.sourceUrl || null, commentId: selectedAmendment.commentId || null},
    productKey: selectedAmendment.productKey || null, primaryScope: selectedAmendment.primaryScope,
    kind: 'pending_target_amendment',
    candidateSequence: arr(applicability?.candidates).slice(-6).map(item => ({revision: item.revision, tree: item.tree, formal: item.formal, status: item.status, superseded: item.superseded === true})),
    pendingIntegrationDecisions: arr(completeness?.pendingIntegrationDecisions || []).slice(0, 5),
    note: 'Selected only from pending, non-completed target amendments in the primary product scope; completed verification and independent-product pins are separated.',
  } : {
    nextExpectedRevision: null, targetBranch: null, targetReason: null, targetSource: null,
    productKey: primaryKey, primaryScope: true, kind: 'no_pending_primary_target_amendment',
    candidateSequence: arr(applicability?.candidates).slice(-6).map(item => ({revision: item.revision, tree: item.tree, formal: item.formal, status: item.status, superseded: item.superseded === true})),
    pendingIntegrationDecisions: arr(completeness?.pendingIntegrationDecisions || []).slice(0, 5),
    note: 'No pending primary-scope target amendment is established; completed verification and independent-product pins are not promoted to the next pin.',
  };

  return {
    schemaVersion: 1, generatedAt: new Date(now).toISOString(), revision: revision || null, role: role || 'all',
    primaryProductKey: primaryKey,
    nextPin,
    recommendedActions,
    recommendation,
    releaseGates,
    blockedObligations,
    monitoringObligations,
    awaitingVerificationObligations,
    lifecycleCounts,
    actionableObligations: liveObligations.filter(item => item.classification === 'actionable'),
    unresolvedObligations: liveObligations.filter(item => item.classification === 'legitimately_unresolved'),
    confirmedBlockers,
    uncertainties,
    informationalFindings,
    excludedObligations: excluded,
    independentProductWork: [...informationalFindings.filter(item => item.independentProduct), ...independentAmendments],
    amendments,
    omissionsAudit,
    evidenceAvailability,
    counts: {
      rawObligationCandidates: rawCandidateCount,
      liveObligations: liveObligationCount,
      excludedObligations: excludedObligationCount,
      actionable: byClassification('actionable').length,
      legitimatelyUnresolved: byClassification('legitimately_unresolved').length,
      historical: byClassification('historical').length,
      duplicate: byClassification('duplicate').length,
      superseded: byClassification('superseded').length,
      ambiguous: byClassification('ambiguous').length,
      falsePositive: byClassification('false_positive').length,
      auditOnlyExcluded: auditOnly.length,
      rawCriticalOmissions: arr(completeness?.criticalOmissions).length,
      uniqueCriticalOmissions: new Set(omissionsAudit.filter(item => ['actionable', 'legitimately_unresolved', 'ambiguous'].includes(item.classification)).map(item => item.mappedObligationId || item.obligationId || `${item.subjectType}:${item.subjectId}:${item.code || item.gapKey}`)).size,
      confirmedBlockers: confirmedBlockers.length,
      uncertainties: uncertainties.length,
      informationalFindings: informationalFindings.length,
      recommendedActions: recommendedActions.length,
      releaseGates: releaseGates.length,
      blockedObligations: blockedObligations.length,
      monitoringObligations: monitoringObligations.length,
      awaitingVerification: awaitingVerificationObligations.length,
      lifecycleCounts,
      classifications: classificationCounts,
    },
    policy: 'Deterministic prioritization separates evidence author from requested receiver, completed verification from target amendments, primary release scope from independent products, historical/duplicate/superseded instructions from current obligations, confirmed blockers from missing-evidence uncertainty, and available required evidence from optional local enrichment. Read-only advisory only; no assignment, dispatch, release or approval authority.',
  };
}

// Evaluate prioritization output against independently supplied gold labels.
export function evaluatePrioritization(output, gold = {}) {
  const surfaced = [...arr(output?.actionableObligations), ...arr(output?.unresolvedObligations)];
  const allAudit = [...surfaced, ...arr(output?.excludedObligations)];
  const actionIds = arr(output?.recommendedActions).map(item => item.obligationId || item.commentId || item.sourceUrl || item.action);
  const goldTop = arr(gold.topActions);
  const matchAction = (action, expected) => {
    if (!expected) return false;
    if (typeof expected === 'string') return action.obligationId === expected || action.commentId === expected || String(action.obligationId || '').includes(expected) || String(expected).includes(String(action.obligationId || action.commentId || ''));
    if (expected.obligationId && (action.obligationId === expected.obligationId || String(action.obligationId || '').includes(expected.obligationId))) return true;
    if (expected.commentId && String(action.commentId || '') === String(expected.commentId)) return true;
    if (expected.id && (action.obligationId === expected.id || String(action.obligationId || '').includes(expected.id) || String(action.commentId || '') === String(expected.id))) return true;
    if (expected.category && action.category === expected.category && (!expected.receiverRoleKey || action.receiverRoleKey === expected.receiverRoleKey)) return true;
    return false;
  };
  const abstentionJustified = output?.recommendation?.type === 'no_action' && output.recommendation.justified === true;
  let top1Correct, top3Correct, top3HitRate;
  if (gold.expectedNoAction === true) {
    top1Correct = abstentionJustified;
    top3Correct = abstentionJustified;
    top3HitRate = abstentionJustified ? 1 : 0;
  } else {
    top1Correct = Boolean(goldTop[0] && output?.recommendedActions?.[0] && matchAction(output.recommendedActions[0], goldTop[0]));
    const topWindow = Math.min(3, Math.max(1, goldTop.length));
    const top3Matches = goldTop.slice(0, 3).filter(expected => arr(output?.recommendedActions).slice(0, 3).some(action => matchAction(action, expected))).length;
    top3Correct = goldTop.length > 0 && top3Matches === topWindow;
    top3HitRate = goldTop.length ? Number((top3Matches / Math.min(3, goldTop.length)).toFixed(4)) : null;
  }
  const goldValid = new Set(arr(gold.validObligationIds || gold.actionableIds));
  const validSurfaced = surfaced.filter(item => goldValid.size ? (goldValid.has(item.id) || goldValid.has(item.rawId) || (item.commentId && goldValid.has(String(item.commentId)))) : true).length;
  const obligationPrecision = surfaced.length ? Number((validSurfaced / surfaced.length).toFixed(4)) : (goldValid.size ? 0 : 1);
  const staleSurfaced = surfaced.filter(item => item.stale === true || ['historical', 'superseded', 'duplicate', 'false_positive'].includes(item.classification)).length;
  const staleObligationRate = surfaced.length ? Number((staleSurfaced / surfaced.length).toFixed(4)) : 0;
  const recipientChecked = arr(gold.recipientExpectations);
  const recipientAccuracy = recipientChecked.length ? Number((recipientChecked.filter(expected => allAudit.some(ob => {
    const matchesComment = String(ob.commentId || '') === String(expected.commentId) || String(ob.rawId || '') === `actionable:comment:${expected.commentId}` || String(ob.id || '').includes(String(expected.commentId));
    if (!matchesComment) return false;
    const authorOk = expected.evidenceAuthorRoleKey === undefined || (ob.evidenceAuthorRoleKey || ob.authorRoleKey || null) === expected.evidenceAuthorRoleKey;
    const receiverOk = expected.receiverRoleKey === undefined || ob.receiverRoleKey === expected.receiverRoleKey || arr(ob.receiverCandidates).includes(expected.receiverRoleKey);
    return authorOk && receiverOk;
  })).length / recipientChecked.length).toFixed(4)) : null;
  const unnecessaryInvestigations = arr(output?.unnecessaryInvestigationTargets).length;
  return {
    top1Correct, top3Correct, top3HitRate, abstentionJustified,
    actionableObligationPrecision: obligationPrecision,
    staleObligationRate,
    recipientAccuracy: recipientAccuracy === null ? null : Number(recipientAccuracy),
    unnecessaryInvestigationTargets: unnecessaryInvestigations,
    counts: output?.counts || {},
  };
}
