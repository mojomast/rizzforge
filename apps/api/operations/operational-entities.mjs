// Shared deterministic classification of observed operational entities. These
// projections are advisory evidence only: they never create assignments,
// verification executions, approvals or release authorization. Keeping one
// classifier avoids separate surface-specific interpretations of the same
// observed entity.

export const RECONCILED_WORK_STATES = [
  'Backlog', 'Ready', 'Assigned', 'In progress', 'Awaiting verification',
  'Awaiting review', 'Ready for integration', 'Blocked', 'Integrated',
  'Completed', 'Deferred', 'Superseded', 'Unknown',
];
const rawLower = value => String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
const truthy = value => value === true || value === 'true';
const ageMs = (value, now) => {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.max(0, Number(now) - ms) : null;
};
const arr = value => Array.isArray(value) ? value : [];

export function classifyWorkItem(item = {}, {eligibility = null, verification = null, now = Date.now(), activeBranchHours = 72, explicitAssignment = false} = {}) {
  const rawState = item.state || item.status || null;
  const state = rawLower(rawState);
  const verResult = verification?.status || verification?.outcome?.result || verification?.result || null;
  const verifiedPassed = verResult === 'passed';
  const eligibilityUpper = String(eligibility || '').toUpperCase();
  const dependencies = arr(item.requires || item.dependsOn).map(String);
  const dependencyStates = arr(eligibility?.dependencies);
  const unmet = dependencyStates.filter(dep => dep.satisfied === false || dep.reason === 'not_complete' || !['accepted', 'completed', 'done', 'deferred', 'superseded'].includes(rawLower(dep.state)));
  const lastActivity = item.lastObservedAt || item.lastActivityAt || item.sourceTimestamp || null;
  let reconciledState;
  if (['superseded', 'canceled', 'cancelled', 'retired'].includes(state)) reconciledState = 'Superseded';
  else if (state === 'deferred') reconciledState = 'Deferred';
  else if (state === 'integrated' || truthy(item.integrated)) reconciledState = 'Integrated';
  else if (['accepted', 'completed', 'done'].includes(state)) reconciledState = 'Completed';
  else if (state === 'review') {
    if (verifiedPassed) reconciledState = 'Ready for integration';
    else if (truthy(item.windowsVerification) || truthy(item.requiresVerification) || eligibilityUpper === 'AWAITING_VERIFICATION') reconciledState = 'Awaiting verification';
    else reconciledState = 'Awaiting review';
  } else if (['active', 'in_progress'].includes(state)) reconciledState = explicitAssignment ? 'In progress' : 'In progress';
  else if (state === 'blocked' || state === 'failed') reconciledState = 'Blocked';
  else if (['planned', 'backlog', 'ready', 'pending'].includes(state)) {
    if (eligibilityUpper === 'AWAITING_OWNER' || eligibilityUpper === 'POTENTIAL_CONFLICT' || eligibilityUpper === 'BLOCKED' || unmet.length) reconciledState = 'Blocked';
    else if (explicitAssignment) reconciledState = 'Assigned';
    else if (eligibilityUpper === 'AWAITING_VERIFICATION') reconciledState = 'Awaiting verification';
    else if (eligibilityUpper === 'AWAITING_REVIEW') reconciledState = 'Awaiting review';
    else if (eligibilityUpper === 'UNKNOWN' || !item.title || !rawState) reconciledState = 'Unknown';
    else reconciledState = 'Ready';
  } else if (!state || state === 'unknown') reconciledState = 'Unknown';
  else reconciledState = 'Unknown';
  const reportedComplete = ['accepted', 'completed', 'done'].includes(state);
  const documentedState = item.documentedState ?? (item.extractionMethod ? rawState : null);
  const latestObservedState = item.latestObservedState ?? rawState;
  const completionLevel = reconciledState === 'Integrated' ? 'integrated_recorded'
    : reportedComplete && verifiedPassed ? 'reported_complete_with_verification_result'
      : reportedComplete ? 'reported_complete_unverified_scope'
        : null;
  const completed = reconciledState === 'Completed' || reconciledState === 'Integrated';
  const unfinished = !completed && !['Deferred', 'Superseded'].includes(reconciledState);
  const lastMs = ageMs(lastActivity, now);
  return {
    id: item.cardId || item.id || item.key || null,
    entityId: item.id || null,
    rawState,
    documentedState,
    latestObservedState,
    reconciledState,
    stateDimensions: {
      documented: {value: documentedState, basis: documentedState ? `documented/extracted state (${item.extractionMethod || 'observed artifact'})` : 'not separately documented'},
      latestObserved: {value: latestObservedState, observedAt: item.lastObservedAt || item.sourceTimestamp || null, basis: 'latest observed ledger/evidence state'},
      reconciled: {value: reconciledState, basis: completionLevel || 'deterministic normalization of observed state plus dependencies and verification coverage'},
    },
    boardColumn: ({
      'Awaiting review': 'awaiting_review', 'Awaiting verification': 'awaiting_verification',
      'Ready for integration': 'ready_for_integration', 'In progress': 'in_progress',
      'Blocked': 'blocked', 'Completed': 'completed', 'Integrated': 'integrated',
      'Ready': 'ready', 'Backlog': 'backlog', 'Deferred': 'deferred', 'Superseded': 'superseded',
      'Unknown': 'ambiguous',
    })[reconciledState] || 'backlog',
    completion: {
      reported: reportedComplete || truthy(item.integrated),
      independentlyVerified: verifiedPassed ? true : reportedComplete ? false : null,
      integrated: reconciledState === 'Integrated' ? true : truthy(item.integrated) ? true : reportedComplete ? false : null,
      level: completionLevel,
      verificationResult: verResult,
      basis: completionLevel || 'no independent completion evidence established',
    },
    unfinished,
    inProgress: reconciledState === 'In progress',
    ready: reconciledState === 'Ready',
    dependencies: {declared: dependencies, unmet: unmet.map(dep => dep.cardId || dep.id || dep.state || String(dep))},
    lastMeaningfulActivity: lastActivity,
    observedInactivitySeconds: lastMs === null ? null : Math.round(lastMs / 1000),
    staleAgainstActiveBranchHours: lastMs !== null && lastMs > Math.max(1, Number(activeBranchHours) || 72) * 3600_000,
    explicitlyAssignedInRizzForge: explicitAssignment === true,
  };
}

export function classifyAssignment(item = {}, {now = Date.now(), activeBranchHours = 72, roleConfig = null} = {}) {
  const state = rawLower(item.state || 'observed');
  const observedMs = ageMs(item.observedAt || item.lastObservedAt, now);
  const fresh = observedMs !== null && observedMs <= Math.max(1, Number(activeBranchHours) || 72) * 3600_000;
  let associationKind = 'comment_observation';
  if (/pull[_ ]?request|branch/i.test(state) || item.branch) associationKind = 'branch_or_pull_request_tracking';
  else if (/claim|verification/i.test(state)) associationKind = 'verification_claim';
  return {
    id: item.id || null,
    roleKey: item.roleKey || null,
    title: item.title || null,
    state: item.state || 'observed',
    associationKind,
    explicitlyAssignedInRizzForge: false,
    assignmentAuthority: 'observed_evidence_only_not_a_rizzforge_assignment_or_lease',
    basis: item.basis || null,
    branch: item.branch || null,
    revision: item.revision || null,
    observedAt: item.observedAt || item.lastObservedAt || null,
    ageSeconds: observedMs === null ? null : Math.round(observedMs / 1000),
    fresh,
    current: fresh && !['closed', 'completed', 'cancelled', 'canceled', 'expired', 'inactive'].includes(state),
    superseded: !fresh || ['closed', 'completed', 'cancelled', 'canceled', 'expired', 'inactive'].includes(state),
    note: fresh ? 'Current observed branch/comment association; not proof of explicit assignment or live execution.' : 'Older observed association outside the active-branch window; treat as historical association.',
  };
}

export function classifyReleaseBlocker(item = {}, {primaryProductKey = null, independentProductKeys = [], activeCandidate = null} = {}) {
  const status = String(item.status || 'open').toLowerCase();
  const productKey = item.productKey || null;
  const independent = Boolean(productKey && independentProductKeys.includes(productKey) && productKey !== primaryProductKey)
    || /independent_product|forge_requirement/i.test(String(item.gateType || ''));
  const passedOrResolved = ['passed', 'resolved', 'completed', 'closed', 'explicitly_deferred', 'deferred', 'superseded', 'canceled', 'cancelled', 'informational', 'not_applicable'].includes(status);
  const gateType = item.gateType || (String(item.id || '').startsWith('defect-') ? 'known_defect' : 'release_blocker');
  const revisions = arr(item.revisions || item.revisionList).map(String);
  const candidateRevision = activeCandidate?.revision || null;
  const candidateTree = activeCandidate?.tree || null;
  const referencesCurrentRevision = !revisions.length || (candidateRevision && revisions.some(r => candidateRevision.startsWith(r) || r.startsWith(candidateRevision.slice(0, 8)) || (candidateTree && (r === candidateTree || r.startsWith(candidateTree.slice(0, 8))))));
  const text = `${item.title || ''} ${item.impact || ''} ${item.summary || ''} ${item.resolution || ''}`;
  const explicitlyHistorical = /released\s+\d+\.\d+|historical|superseded|earlier\s+(?:release|revision|candidate)|prior\s+release/i.test(text) && !/remains?\s+(?:open|pending|blocking)|still\s+(?:pending|blocking)|pending/i.test(text);
  let category = 'requirement';
  if (independent) category = 'independent_product_requirement';
  else if (passedOrResolved) category = 'resolved_historical_record';
  else if (gateType === 'known_defect') category = 'known_defect';
  else if (gateType === 'release_blocker') category = 'release_blocker';
  else category = 'requirement';
  let applicability = 'current_release_scope';
  if (independent) applicability = 'independent_product_not_primary_release_dependency';
  else if (passedOrResolved) applicability = 'resolved_historical_applicability';
  else if (!referencesCurrentRevision || explicitlyHistorical) applicability = 'historical_or_noncurrent_reference';
  const open = !passedOrResolved && !independent && applicability === 'current_release_scope';
  const primaryCurrent = !independent && applicability === 'current_release_scope';
  return {
    id: item.id || item.key || null,
    title: item.title || item.impact || item.id || null,
    status: item.status || 'open',
    gateType,
    productKey,
    independentProduct: independent,
    category,
    applicability,
    referencesCurrentRevision,
    open,
    primaryCurrent,
    blocksPrimaryRelease: open && primaryCurrent,
    historical: passedOrResolved || applicability === 'historical_or_noncurrent_reference',
    resolvedOrPassed: passedOrResolved,
    ownerRoleKey: item.ownerRoleKey || null,
    sourceUrl: item.sourceUrl || item.docUrl || null,
    confidence: item.confidence || null,
    basis: independent ? 'product is configured as independent; requirement applies to that product track, not the primary release unless explicitly selected'
      : passedOrResolved ? `observed status ${item.status}`
        : applicability === 'historical_or_noncurrent_reference' ? 'recorded revisions/reference do not establish applicability to the active candidate'
          : 'open requirement with current release applicability derived from observed evidence',
  };
}

export function classifyVerificationOutcome(item = {}) {
  const result = String(item.result || 'unknown').toLowerCase();
  const executionCompleted = item.executionCompleted ?? item.jobCompleted ?? (result !== 'unknown' || Boolean(item.occurredAt));
  const failedChecks = arr(item.failedChecks || item.failedTestNames);
  const tests = item.testSummary || (item.counts && typeof item.counts === 'object' ? item.counts : null);
  return {
    id: item.id || null,
    title: item.title || item.id || null,
    result,
    executionStatus: item.executionStatus || (executionCompleted ? (['passed', 'failed', 'partial', 'blocked'].includes(result) ? 'completed_with_result' : 'observed') : 'unknown'),
    executionCompleted: Boolean(executionCompleted),
    resultOutcome: result,
    scope: item.scope || null,
    platform: item.platform || null,
    productKey: item.productKey || null,
    failedChecks,
    testSummary: tests,
    complianceOutcome: item.complianceOutcome || item.compliance || null,
    outstandingHardwareChecks: arr(item.outstandingHardwareChecks || item.hardwareChecks),
    reproducibilityLimitations: arr(item.reproducibilityLimitations || item.limitations),
    publicationEligible: false,
    candidateApplicability: item.applicability || (item.coversCurrentCandidate ? 'current_candidate' : 'observed_scope'),
    coversCurrentCandidate: item.coversCurrentCandidate === true,
    revision: item.revision || item.primaryRevision || null,
    treeSha: item.treeSha || item.tree || null,
    occurredAt: item.occurredAt || null,
    sourceUrl: item.sourceUrl || null,
    note: executionCompleted && ['failed', 'partial', 'blocked'].includes(result) ? 'Verification job/report completed while result contains failures/partial checks; execution completion is not verification pass.' : null,
  };
}

export function classifyArtifact(item = {}, {activeCandidate = null, transfers = [], verifications = []} = {}) {
  const name = item.name || item.id || null;
  const text = `${name || ''} ${item.kind || ''} ${item.distribution || ''} ${item.note || ''}`;
  const evaluationOrInput = /eval|evaluation|input|non[- ]final|rebuild/i.test(text);
  const independentRebuild = /rebuild/i.test(text) || item.kind === 'independent_rebuild';
  const matchesActiveCandidate = Boolean(activeCandidate && item.revision && (activeCandidate.revision === item.revision || String(activeCandidate.revision).startsWith(String(item.revision).slice(0, 8)))) || Boolean(activeCandidate?.tree && item.tree === activeCandidate.tree);
  const transfer = transfers.find(t => t.artifactId === item.id || (t.sha256 && item.sha256 && String(t.sha256).toLowerCase() === String(item.sha256).toLowerCase())) || null;
  const matchedVerifications = verifications.filter(v => v.artifactIds?.includes(item.id) || (item.sha256 && v.artifactSha256 && String(v.artifactSha256).toLowerCase() === String(item.sha256).toLowerCase()));
  const closedAssessment = transfer?.closedAssessment || matchedVerifications.some(v => v.closedAssessment === true);
  return {
    id: item.id || null,
    name,
    artifactKind: independentRebuild ? 'independent_rebuild' : evaluationOrInput ? 'evaluation_or_input_package' : item.distribution === 'private' || /private/i.test(text) ? 'private_package' : (item.kind || 'observed_artifact'),
    sha256: item.sha256 || null,
    revision: item.revision || null,
    tree: item.tree || null,
    matchesActiveCandidate,
    currentForActiveCandidate: matchesActiveCandidate && !independentRebuild && !evaluationOrInput,
    transfer: transfer ? {
      transferState: transfer.transferState || 'unknown', localSha256: transfer.localSha256 || null, transferredSha256: transfer.transferredSha256 || null,
      exactMatch: Boolean(transfer.exactMatch), verifiedOnHost: transfer.host || null, observedAt: transfer.observedAt || null, sourceUrl: transfer.sourceUrl || null,
    } : null,
    verification: matchedVerifications.map(v => ({id: v.id, result: v.result, executionStatus: v.executionStatus, scope: v.scope, sourceUrl: v.sourceUrl})),
    closedAssessment,
    doNotRepeatVerification: closedAssessment,
    publicationEligible: false,
    releaseReady: false,
    reproducibilityLimited: item.state?.blocked === true || /reproducib|byte differ|hash mismatch/i.test(`${item.limitations || ''} ${item.note || ''}`),
    note: 'Authentic/transfer-verified artifact identity is independent of compliance, verification result and publication eligibility.',
  };
}

export function classifyVerificationRequest(request = {}, {outcomes = [], closedAssessments = [], activeCandidate = null} = {}) {
  const status = String(request.status || 'unknown').toLowerCase();
  const matched = request.matchedVerificationId || request.matchedVerification?.id || null;
  const matchedOutcome = matched ? outcomes.find(o => o.id === matched || o.key === matched) || null : null;
  const text = `${request.title || ''} ${request.summary || ''} ${request.primaryRevision || ''}`;
  const closed = closedAssessments.find(c => [...(c.scopes || [c.scope])].filter(Boolean).some(scope => text.toLowerCase().includes(String(scope).toLowerCase())) || (c.artifactSha256 && text.toLowerCase().includes(String(c.artifactSha256).slice(0, 12).toLowerCase()))) || null;
  const oldRevisions = activeCandidate && request.primaryRevision && request.primaryRevision !== activeCandidate.revision && !String(activeCandidate.revision).startsWith(String(request.primaryRevision).slice(0, 8));
  const terminal = ['completed', 'failed', 'passed', 'deferred', 'cancelled', 'canceled', 'closed', 'superseded'].includes(status);
  let classification = 'pending_actionable';
  if (matchedOutcome) classification = 'matched_result_observed';
  else if (closed) classification = 'satisfied_by_closed_assessment';
  else if (terminal) classification = 'closed_without_matched_result';
  else if (oldRevisions && request.isClaim) classification = 'superseded_candidate_claim';
  else if (oldRevisions) classification = 'older_revision_request';
  return {
    id: request.id || null,
    title: request.title || null,
    status: request.status || 'unknown',
    classification,
    actionable: ['pending_actionable', 'older_revision_request'].includes(classification) && !matchedOutcome && !closed,
    duplicateAvoidance: closed ? {satisfiedBy: closed.id || closed.sourceUrl || 'closed assessment', reason: closed.reason || 'exact artifact/scope already assessed and closed for further execution'} : null,
    matchedResult: matchedOutcome ? {id: matchedOutcome.id, result: matchedOutcome.result, executionStatus: matchedOutcome.executionStatus} : null,
    targetRoleKey: request.targetRoleKey || null,
    ownerRoleKey: request.ownerRoleKey || null,
    productKey: request.productKey || null,
    primaryRevision: request.primaryRevision || null,
    sourceUrl: request.sourceUrl || null,
  };
}

export function classifyHandoff(item = {}, {closures = []} = {}) {
  const title = item.title || null;
  const requestText = item.requestText || item.summary || '';
  const text = `${title || ''} ${requestText}`;
  const ownershipBoundaryDispatch = /\b(?:ownership\s+transition|role[- ]boundary|team\s+expansion\s+directive|assignment\s+boundaries|published\s+role\s+boundary|transfer\s+is\s+pending\s+each\s+receiving\s+agent)\b/i.test(text);
  const acknowledgement = item.acknowledgement || null;
  const claim = item.claim || null;
  const acknowledgementRoleMatches = Boolean(acknowledgement && (!acknowledgement.roleKey || !item.toRoleKey || acknowledgement.roleKey === item.toRoleKey));
  const claimRole = claim ? (claim.claimedByRoleKey || claim.roleKey || null) : null;
  const claimRoleMatches = Boolean(claim && (!claimRole || !item.toRoleKey || claimRole === item.toRoleKey));
  const acknowledged = acknowledgementRoleMatches || claimRoleMatches;
  const receipt = acknowledgementRoleMatches ? {
    kind: 'acknowledgement', id: acknowledgement.id || null, roleKey: acknowledgement.roleKey || null,
    occurredAt: acknowledgement.occurredAt || null, sourceUrl: acknowledgement.sourceUrl || null, matchesRecipientRole: true,
  } : claimRoleMatches ? {
    kind: 'claim', id: claim.id || null, roleKey: claimRole, occurredAt: claim.claimedAt || null,
    sourceUrl: claim.source?.url || null, matchesRecipientRole: true,
  } : (acknowledgement || claim) ? {
    kind: acknowledgement ? 'acknowledgement' : 'claim', id: (acknowledgement || claim).id || null,
    roleKey: acknowledgement?.roleKey || claimRole || null, occurredAt: acknowledgement?.occurredAt || claim?.claimedAt || null,
    sourceUrl: acknowledgement?.sourceUrl || claim?.source?.url || null, matchesRecipientRole: false,
  } : null;
  const closure = closures.find(c => c.handoffId === item.id) || null;
  const explicitClosure = closure ? {
    id: closure.id || null, title: closure.title || null, occurredAt: closure.occurredAt || null,
    sourceUrl: closure.sourceUrl || null, closureEvidence: true, closedScopes: arr(closure.closedScopes),
  } : (item.completion?.closureEvidence === true ? item.completion : null);
  const workCompletionEstablished = Boolean(explicitClosure);
  const completionInference = item.completion && !explicitClosure ? {
    id: item.completion.id || null, title: item.completion.title || null, sourceUrl: item.completion.sourceUrl || null,
    occurredAt: item.completion.occurredAt || null, accepted: false,
    reason: 'later role activity or an unrelated verification is not an explicit completion receipt for this handoff; requires handoff-scoped closure evidence',
  } : null;
  const receiptState = acknowledged ? (claimRoleMatches && !acknowledgementRoleMatches ? 'claimed' : 'acknowledged') : 'unacknowledged';
  const classification = workCompletionEstablished ? 'handoff_completed_with_explicit_closure'
    : ownershipBoundaryDispatch ? `published_role_boundary_dispatch_${receiptState}`
      : receiptState === 'claimed' ? 'claimed_not_completed'
        : receiptState === 'acknowledged' ? 'acknowledged_not_completed' : 'unacknowledged';
  const followUps = arr(item.followUpObligations || explicitClosure?.defectsCreated);
  return {
    id: item.id || null,
    title,
    fromRoleKey: item.fromRoleKey || null,
    toRoleKey: item.toRoleKey || null,
    status: classification,
    classification,
    dispatchKind: ownershipBoundaryDispatch ? 'published_ownership_boundary_dispatch' : 'task_handoff',
    publication: {
      published: true, kind: ownershipBoundaryDispatch ? 'ownership_boundary_dispatch' : 'task_handoff',
      publishedAt: item.requestedAt || null, sourceUrl: item.sourceUrl || null,
    },
    receivingAgentAcknowledgement: acknowledgementRoleMatches ? {
      id: acknowledgement.id || null, roleKey: acknowledgement.roleKey || null,
      occurredAt: acknowledgement.occurredAt || null, sourceUrl: acknowledgement.sourceUrl || null,
      matchesRecipientRole: true,
    } : null,
    receivingAgentClaim: claimRoleMatches ? {
      id: claim.id || null, roleKey: claimRole, occurredAt: claim.claimedAt || null,
      sourceUrl: claim.source?.url || null, matchesRecipientRole: true,
    } : null,
    receipt,
    acknowledged,
    acknowledgementMatchesRecipient: acknowledgementRoleMatches,
    claimMatchesRecipient: claimRoleMatches,
    receiptState,
    rawExtractorStatus: item.status || null,
    completed: workCompletionEstablished,
    workCompletionEstablished,
    completion: explicitClosure,
    closureEvidence: closure || null,
    completionInference,
    completionInferenceRejected: Boolean(completionInference),
    followUps,
    closedWithoutSuppressingFollowUps: workCompletionEstablished,
    sourceUrl: item.sourceUrl || closure?.sourceUrl || null,
    note: ownershipBoundaryDispatch
      ? 'Published role-boundary/ownership dispatch; receiving-agent acknowledgement or claim confirms receipt, not completed work.'
      : completionInference
        ? 'Raw extractor inferred completion from later role activity/verification; rejected until explicit handoff-scoped closure evidence exists.'
        : undefined,
  };
}

export function classifyDecision(item = {}) {
  const kind = String(item.kind || item.status || '').toLowerCase();
  const provenance = item.provenance || (/(?:owner_decision_request)/.test(kind) ? 'pending_owner_decision'
    : /(?:relayed|owner decision received)/i.test(`${item.text || ''} ${item.title || ''}`) ? 'relayed_owner_decision_recorded'
      : /(?:coordination_directive|accepted_directive|agent)/i.test(kind) ? 'coordination_or_agent_directive'
        : /(?:owner|direct)/i.test(kind) ? 'direct_owner_decision_recorded' : 'recorded_decision_observed');
  const direct = provenance === 'direct_owner_decision_recorded';
  const relayed = provenance === 'relayed_owner_decision_recorded';
  return {
    id: item.id || null,
    title: item.title || null,
    kind: item.kind || null,
    status: item.status || null,
    provenance,
    directlyRecordedOwnerDecision: direct,
    agentRelayedOwnerDecision: relayed,
    independentlyAuthenticatedOwnerAuthorization: false,
    pendingOwnerDecision: provenance === 'pending_owner_decision' || item.status === 'requested',
    authority: direct || relayed ? 'recorded_github_evidence_not_independently_authenticated' : 'observed_non_owner_directive_or_record',
    evidence: {sourceUrl: item.sourceUrl || null, commentId: item.commentId || String(item.id || '').split(':').at(-1) || null, recordedAt: item.decidedAt || item.requestedAt || null},
  };
}

export function summarizeObservedEntityStates({workPackages = [], verificationOutcomes = [], releaseBlockers = [], assignments = [], artifacts = [], requests = [], handoffs = [], decisions = []} = {}) {
  const countBy = (list, pick) => list.reduce((acc, item) => { const key = pick(item); acc[key] = (acc[key] || 0) + 1; return acc; }, {});
  return {
    workReliability: {
      total: workPackages.length,
      byReconciledState: countBy(workPackages, w => w.entityState?.reconciledState || 'Unknown'),
      unfinished: workPackages.filter(w => w.entityState?.unfinished).length,
      inProgressRecorded: workPackages.filter(w => w.entityState?.inProgress).length,
      completedByReconciliation: workPackages.filter(w => w.entityState?.reconciledState === 'Completed').length,
      integrated: workPackages.filter(w => w.entityState?.reconciledState === 'Integrated').length,
      reportedCompleteOnly: workPackages.filter(w => w.entityState?.completion?.reported && !w.entityState?.completion?.independentlyVerified).length,
      explicitlyAssignedInRizzForge: workPackages.filter(w => w.entityState?.explicitlyAssignedInRizzForge).length,
    },
    assignmentReliability: {
      total: assignments.length,
      explicitAssignmentsInRizzForge: assignments.filter(a => a.entityState?.explicitlyAssignedInRizzForge).length,
      currentObservedAssociations: assignments.filter(a => a.entityState?.current).length,
      historicalAssociations: assignments.filter(a => a.entityState?.superseded).length,
    },
    verificationReliability: {
      outcomes: verificationOutcomes.length,
      executionsCompleted: verificationOutcomes.filter(v => v.entityState?.executionCompleted).length,
      resultFailuresOrPartial: verificationOutcomes.filter(v => ['failed', 'partial', 'blocked'].includes(v.entityState?.result)).length,
      matchedRequests: requests.filter(r => r.entityState?.classification === 'matched_result_observed').length,
      actionableRequests: requests.filter(r => r.entityState?.actionable).length,
      satisfiedByClosedAssessment: requests.filter(r => r.entityState?.classification === 'satisfied_by_closed_assessment').length,
      privateArtifacts: artifacts.length,
      publicationEligibleArtifacts: artifacts.filter(a => a.entityState?.publicationEligible).length,
    },
    releaseBlockerReliability: {
      records: releaseBlockers.length,
      primaryCurrentOpen: releaseBlockers.filter(b => b.entityState?.blocksPrimaryRelease).length,
      independentProduct: releaseBlockers.filter(b => b.entityState?.independentProduct).length,
      resolvedOrPassed: releaseBlockers.filter(b => b.entityState?.resolvedOrPassed).length,
      historicalOrNoncurrent: releaseBlockers.filter(b => b.entityState?.historical && !b.entityState?.resolvedOrPassed).length,
    },
    handoffReliability: {total: handoffs.length, completed: handoffs.filter(h => h.entityState?.completed).length, open: handoffs.filter(h => !h.entityState?.completed).length},
    decisionReliability: {total: decisions.length, directlyRecordedOwner: decisions.filter(d => d.entityState?.directlyRecordedOwnerDecision).length, relayedOwner: decisions.filter(d => d.entityState?.agentRelayedOwnerDecision).length, independentlyAuthenticatedOwner: decisions.filter(d => d.entityState?.independentlyAuthenticatedOwnerAuthorization).length},
  };
}
