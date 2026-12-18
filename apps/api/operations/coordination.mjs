// Single compact deterministic coordination response ordered by decision need.
// Composes materialized Operations state, applicability, source freshness and
// completeness without new collection work or LLM inference.
import {buildEvidenceApplicability, projectChangeEntry} from './agent-intelligence.mjs';
import {readChangeLog, encodeChangeCursor, decodeChangeCursor} from './store.mjs';
import {buildSourceFreshness} from './source-freshness.mjs';
import {assessCompleteness} from './completeness.mjs';
import {buildOperationalStateSnapshot, formatWorkCountReconciliation, summarizeObservedPackages} from './operational-state.mjs';
import {buildOperationalPrioritization} from './prioritization.mjs';

const arr = value => Array.isArray(value) ? value : [];
const uniq = values => [...new Set(values.filter(Boolean))];
const clip = (value, max = 140) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function compactSourceFreshness(f) {
  if (!f || !f.configured) return {status: 'not_configured'};
  return {
    status: f.status, visibilityHealthy: f.visibilityHealthy, revision: f.localSnapshotRevision,
    distinctions: f.distinctions, unprocessedEvidenceCount: f.unprocessedEvidenceCount,
    requiredUnprocessedEvidenceCount: f.requiredUnprocessedEvidenceCount,
    optionalUnprocessedEvidenceCount: f.optionalUnprocessedEvidenceCount,
    pendingSyncRequests: f.pendingSyncRequests, pendingReconciliation: f.pendingReconciliation,
    knownSyncLagSeconds: f.knownSyncLagSeconds,
    staleOrUncheckedSources: f.staleOrUncheckedSources?.slice(0, 8) || [],
    missingOrInaccessibleSources: f.missingOrInaccessibleSources?.slice(0, 8) || [],
    sourceCounts: f.sourceCounts, policy: f.policy,
  };
}

function sourceRef(url, commentId = null) {
  return {url: url || null, commentId: commentId || null};
}

export function collectCompletedEvidence(ctx) {
  return arr(ctx.entities?.actionable_subject)
    .filter(s => s.actionable && (
      ['artifact_transfer', 'verification_assessment', 'verification_request_and_assembly', 'target_amendment', 'owner_decision', 'verification_report'].includes(s.action)
      || (s.action === 'handoff_acknowledgement' && (s.closedAssessment === true || arr(s.closedScopes).length > 0 || /QA artifact assessment|no further/i.test(`${s.whatChanged || ''} ${s.requestedAction || ''}`)))
    ))
    .sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')))
    .map(s => ({
      id: s.id, commentId: s.commentId, action: s.action, whatChanged: clip(s.whatChanged, 240),
      result: s.result || null, executionStatus: s.executionStatus || null, executionCompleted: s.executionCompleted === true,
      complianceOutcome: s.complianceOutcome || null, nonFinal: s.nonFinal === true,
      closedAssessment: s.closedAssessment === true, closedScopes: arr(s.closedScopes).map(scope => clip(scope, 160)).slice(0, 3),
      targetRevision: s.targetRevision || null, artifactSha256: s.artifactSha256 || null,
      artifactNames: arr(s.artifactNames).slice(0, 4),
      authorizationBoundary: s.action === 'owner_decision' ? 'recorded evidence only; not independently authenticated owner authorization' : null,
      sourceUrl: s.sourceUrl || null, occurredAt: s.occurredAt || null,
    }));
}

export async function buildCoordination(ctx, {role = null, since = null, maxTokens = null, maxChars = null, focus = null} = {}) {
  const config = ctx.config || {};
  const roleConfig = (config.roles || []).find(r => r.key === role) || ctx.roleByKey?.get(role) || null;
  const now = ctx.now || Date.now();
  const freshness = ctx.client
    ? await buildSourceFreshness(ctx.client, ctx.workspaceId, ctx.projectId, {now, config, role})
    : null;
  const applicability = buildEvidenceApplicability(ctx);
  const completeness = assessCompleteness(ctx, {applicability, freshness, role});
  const active = applicability.activeCandidate || null;
  const subjects = arr(ctx.entities?.actionable_subject).slice().sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')));
  const roleQuery = role ? `&role=${encodeURIComponent(role)}` : '';
  const completenessBase = `/operations/completeness?${role ? `role=${encodeURIComponent(role)}&` : ''}`;
  const subjectByCommentId = new Map(subjects.filter(item => item.commentId).map(item => [String(item.commentId), item]));
  const cleanExcerpt = value => clip(String(value || '').replace(/^\s*#{1,6}\s*/gm, '').replace(/[*_`>]+/g, '').replace(/\s+/g, ' ').trim(), 260);
  const materialFromComments = arr(ctx.recentComments).map(row => {
    const subject = subjectByCommentId.get(String(row.commentId || '')) || null;
    const excerpt = cleanExcerpt(row.bodyExcerpt);
    return {
      commentId: row.commentId || null, pullNumber: row.pullNumber || null, authorLogin: row.authorLogin || null,
      occurredAt: row.updatedAt || row.createdAt || null, sourceUrl: row.htmlUrl || null, excerpt,
      action: subject?.action || 'comment_update',
      evidenceAuthorRoleKey: subject?.evidenceAuthorRoleKey || subject?.authorRoleKey || null,
      receiverRoleKey: subject?.requestedReceiverRoleKey || subject?.responsibleRoleKey || null,
      lifecycleState: subject?.action === 'verification_claim' ? 'claimed' : (subject?.closedAssessment || subject?.doNotRepeat ? 'completed_or_closed' : (subject?.action === 'verification_assessment' ? 'completed_verification' : 'observed_update')),
      targeted: Boolean(subject),
    };
  });
  const materialFromSubjects = subjects.slice().reverse().map(subject => ({
    commentId: subject.commentId || null, pullNumber: subject.pullNumber || null, authorLogin: subject.authorLogin || null,
    occurredAt: subject.occurredAt || null, sourceUrl: subject.sourceUrl || null, excerpt: cleanExcerpt(subject.whatChanged || subject.requestedAction || ''),
    action: subject.action || 'actionable_subject', evidenceAuthorRoleKey: subject.evidenceAuthorRoleKey || subject.authorRoleKey || null,
    receiverRoleKey: subject.requestedReceiverRoleKey || subject.responsibleRoleKey || null,
    lifecycleState: subject.action === 'verification_claim' ? 'claimed' : (subject.closedAssessment || subject.doNotRepeat ? 'completed_or_closed' : (subject.action === 'verification_assessment' ? 'completed_verification' : (subject.claimContext ? 'claimed' : 'observed_update'))),
    targeted: true,
  }));
  const materialByKey = new Map();
  for (const item of [...materialFromComments, ...materialFromSubjects]) {
    if (!item.commentId && !item.sourceUrl) continue;
    const key = item.commentId ? `comment:${item.commentId}` : `url:${item.sourceUrl}|${item.occurredAt || ''}`;
    if (!materialByKey.has(key)) materialByKey.set(key, item);
  }
  const recentMaterialChanges = [...materialByKey.values()]
    .sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')) || String(b.commentId || '').localeCompare(String(a.commentId || '')))
    .slice(0, 10);
  const latestMaterialAt = recentMaterialChanges[0]?.occurredAt || null;

  const canonicalPackages = summarizeObservedPackages(ctx.entities, active);
  const prioritization = buildOperationalPrioritization({config, role, now, revision: ctx.revision, subjects, completeness, freshness, applicability, canonicalPackages});
  const allPackages = canonicalPackages.map(pkg => {
    const detail = completeness.packages.find(p => (pkg.sha256 && p.sha256 && String(p.sha256).toLowerCase() === String(pkg.sha256).toLowerCase()) || (pkg.name && p.name && clip(p.name, 200) === clip(pkg.name, 200)));
    return {
      ...pkg,
      transferDetail: detail?.requiredFacts?.find(f => f.key === 'transfer_receipt')?.detail || null,
      executionDetail: detail?.requiredFacts?.find(f => f.key === 'verification_execution_result')?.detail || null,
      executionStatus: detail?.executionStatus || null,
      complianceDetail: detail?.requiredFacts?.find(f => f.key === 'compliance_notices')?.detail || null,
      testOutcomes: detail?.testOutcomes || [],
      sourceEvidence: detail?.sourceEvidence || (pkg.sourceUrl ? [pkg.sourceUrl] : []),
    };
  });
  const packageLimit = 3;
  const packagePriority = pkg => {
    let score = 0;
    if (pkg.currentVerificationRun) score += 20;
    if (pkg.currentVerificationRun?.verifierRevision) score += 5;
    if (arr(pkg.failedScopes).length || pkg.packageFullyCompliant === false) score += 10;
    if (pkg.nonFinal) score += 2;
    return score;
  };
  const orderedPackages = allPackages.slice().sort((a, b) => packagePriority(b) - packagePriority(a)
    || String(a.name || '').localeCompare(String(b.name || '')) || String(a.sha256 || '').localeCompare(String(b.sha256 || '')));
  const packages = orderedPackages.slice(0, packageLimit);
  const packageOverflow = allPackages.length > packages.length ? {
    truncated: true, returned: packages.length, total: allPackages.length,
    continuation: `${completenessBase}section=packages&offset=${packages.length}&limit=20`,
  } : {truncated: false, returned: packages.length, total: allPackages.length, continuation: null};

  const baseline = {
    currentCandidate: active ? {
      revision: active.revision, tree: active.tree, branch: active.branch, version: active.version, frontend: active.frontend,
      verification: active.exactCandidateVerification, publicReleaseReady: false, publicReleaseBlockedReason: active.publicReleaseBlockedReason,
      confirmedBlockingDefect: active.confirmedBlockingDefect, packagedPrivately: active.packagedPrivately,
      focusedPassCount: active.focusedVerificationPasses?.length || 0, fullGatePassCount: active.fullGateVerificationPasses?.length || 0,
      sourceUrl: active.sourceUrl || null,
    } : null,
    verdict: 'public_release_not_ready',
    blockersAndGaps: completeness.counts.criticalOmissions,
    statement: active
      ? `Active formal candidate ${active.revision?.slice(0, 12)} (${active.branch || 'branch unknown'}) exact-candidate verification is ${active.exactCandidateVerification}; public release is NOT ready.`
      : 'No active formal candidate; public release is NOT ready.',
  };
  const nextPin = prioritization.nextPin;
  const packageAndReceipt = packages.map(pkg => ({
    id: pkg.id || `package:${String(pkg.sha256 || pkg.name || '').slice(0, 16)}`, name: pkg.name, sha256: pkg.sha256, sourceRevision: pkg.sourceRevision || null,
    artifactKind: pkg.artifactKind || null, nonFinal: pkg.nonFinal === true,
    transferState: pkg.transferState || (pkg.transferExactMatch === true ? 'exact_match' : 'missing_or_mismatch'),
    transferDetail: pkg.transferDetail || null,
    executionResult: pkg.executionResult || 'unknown',
    executionDetail: pkg.executionDetail || null,
    executionStatus: pkg.executionStatus || null,
    testOutcomes: pkg.testOutcomes || [],
    compliance: pkg.complianceOutcome || 'unknown',
    scopedComplianceOutcome: pkg.scopedComplianceOutcome || null,
    complianceDetail: pkg.complianceDetail || null,
    packageFullyCompliant: pkg.packageFullyCompliant ?? null,
    verifierRevision: pkg.verifierRevision || null,
    failedScopes: pkg.failedScopes || [],
    unaffectedScopedChecks: pkg.unaffectedScopedChecks || [],
    historicalPassSuperseded: pkg.supersededOverallPass === true,
    currentVerificationRun: pkg.currentVerificationRun || null,
    historicalVerificationRuns: pkg.historicalVerificationRuns || [],
    closedForFurtherExecution: pkg.closedForFurtherExecution === true,
    identityResolution: pkg.identityResolution || null,
    identityUnresolvedEvidence: pkg.identityUnresolvedEvidence === true,
    failedScopeProvenance: pkg.failedScopeProvenance || null,
    receiptLifecycle: pkg.receiptLifecycle || null,
    receiptHashVerified: pkg.receiptHashVerified === true,
    receiptTransferState: pkg.receiptTransferState || null,
    sourceEvidence: pkg.sourceEvidence?.slice(0, 4) || [],
  }));

  const liveVerificationObligations = [...prioritization.actionableObligations, ...prioritization.unresolvedObligations]
    .filter(item => item.kind === 'verification_request' || item.rawSource === 'verification_request')
    .sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0) || String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')) || String(a.id).localeCompare(String(b.id)));
  const verificationRequired = liveVerificationObligations;
  const verificationPayload = verificationRequired.map(r => ({
    id: r.requestId || r.rawId || r.id, title: clip(r.title || r.whatChanged, 220), action: r.requestAction || r.action || null,
    status: r.classification || r.status, originalStatus: r.status || null,
    entityType: r.requestId?.startsWith?.('readiness:') ? 'verification_request' : 'actionable_request', isClaim: r.isClaim === true,
    targetRoleKey: r.receiverRoleKey || null, receiverCandidates: r.receiverCandidates || [],
    targetRevision: r.targetRevision || null, targetBranch: r.targetBranch || null,
    requestedAction: r.requestedAction ? clip(r.requestedAction, 220) : null,
    classification: r.classification || null, category: r.category || null,
    occurredAt: r.occurredAt || null, sourceUrl: r.sourceUrl || null, commentId: r.commentId || null,
  }));
  const allCompletedEvidence = collectCompletedEvidence(ctx);
  const completedEvidence = allCompletedEvidence.slice(0, 12);
  const allCompletedHandoffs = completeness.handoffs.filter(h => h.completed).sort((a, b) => String(b.closureEvidence?.commentId || b.completion?.occurredAt || '').localeCompare(String(a.closureEvidence?.commentId || a.completion?.occurredAt || '')));
  const completedHandoffLimit = 8;
  const completedHandoffs = allCompletedHandoffs.slice(0, completedHandoffLimit).map(h => ({
    id: h.id, title: clip(h.title, 200), fromRoleKey: h.fromRoleKey || null, toRoleKey: h.toRoleKey || null,
    closure: h.completion ? {id: h.completion.id, sourceUrl: h.completion.sourceUrl || null} : null,
    followUps: (h.followUpObligations || []).map(f => ({sourceCommentId: f.sourceCommentId || null, obligation: clip(f.obligation, 180), status: f.status || 'open'})),
    sourceEvidence: h.sourceEvidence?.slice(0, 3) || [],
  }));
  const completedHandoffOverflow = allCompletedHandoffs.length > completedHandoffs.length ? {
    truncated: true, returned: completedHandoffs.length, total: allCompletedHandoffs.length,
    continuation: `${completenessBase}section=handoffs&offset=${completedHandoffs.length}&limit=20`,
  } : {truncated: false, returned: completedHandoffs.length, total: allCompletedHandoffs.length, continuation: null};
  const acknowledgedDispatches = completeness.handoffs.filter(h => !h.completed && h.classification === 'published_role_boundary_dispatch_acknowledged');
  const openHandoffs = completeness.handoffs.filter(h => !h.completed && !(h.classification === 'published_role_boundary_dispatch_acknowledged')).slice(0, 8).map(h => ({
    id: h.id, title: clip(h.title, 180), fromRoleKey: h.fromRoleKey || null, toRoleKey: h.toRoleKey || null,
    status: h.status, classification: h.classification || null, dispatchKind: h.dispatchKind || null,
    acknowledged: h.acknowledged === true, completed: false,
    missing: h.missingEvidence?.map(g => g.key) || [], sourceUrl: h.sourceEvidence?.[0] || null,
  }));

  const liveObligations = [...prioritization.actionableObligations, ...prioritization.unresolvedObligations]
    .sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0) || String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')) || String(a.id).localeCompare(String(b.id)));
  const immediateLimit = 10;
  const remainingProof = {
    immediate: liveObligations.slice(0, immediateLimit).map((item, index) => ({
      rank: index + 1, kind: item.kind, action: item.category || item.kind, whatChanged: clip(item.title || item.whatChanged, 220),
      requestedAction: clip(item.requestedAction || item.title || '', 220), role: item.receiverRoleKey || null, receiverCandidates: item.receiverCandidates || [],
      currentRevision: item.targetRevision || item.targetBranch || item.artifactSha256 || null,
      sourceUrl: item.sourceUrl || null, commentId: item.commentId || null,
      urgency: item.category === 'confirmed_blocker' ? 'critical' : (item.classification === 'actionable' ? 'high' : 'normal'),
      status: item.classification, category: item.category, priorityScore: item.priorityScore,
    })),
    immediateTotal: liveObligations.length,
    immediateOverflow: liveObligations.length > immediateLimit ? {truncated: true, returned: immediateLimit, total: liveObligations.length, continuation: `${completenessBase}section=verificationRequests&view=actionable&offset=0&limit=40`} : {truncated: false, returned: immediateLimit, total: liveObligations.length, continuation: null},
    rawObligationCandidates: prioritization.counts.rawObligationCandidates,
    filteredOutCount: prioritization.counts.excludedObligations,
    classificationCounts: prioritization.counts.classifications,
    verificationCount: verificationRequired.length,
    openHandoffs: openHandoffs.length,
    completedHandoffs: allCompletedHandoffs.length,
    acknowledgedRoleBoundaryDispatchesNotCompleted: acknowledgedDispatches.length,
    criticalOmissions: prioritization.counts.uniqueCriticalOmissions,
    rawCriticalOmissions: prioritization.counts.rawCriticalOmissions,
    confirmedBlockers: prioritization.counts.confirmedBlockers,
    uncertainties: prioritization.counts.uncertainties,
    ownerDecisionsPending: completeness.decisions.filter(d => d.entityType === 'owner_decision' && /pending/i.test(String(d.status || ''))).length,
    completenessStatus: completeness.overall.status,
    safeToUse: completeness.overall.safeToUse,
  };
  const whoOwesWhat = [];
  const ownerActions = new Map();
  for (const ob of liveObligations) {
    const roleKey = ob.receiverRoleKey || (arr(ob.receiverCandidates).length ? arr(ob.receiverCandidates)[0] : 'unassigned');
    if (!ownerActions.has(roleKey)) ownerActions.set(roleKey, {role: roleKey, actions: [], evidence: []});
    const entry = ownerActions.get(roleKey);
    if (entry.actions.length < 3) entry.actions.push(clip(ob.requestedAction || ob.title || ob.whatChanged, 140));
    if (ob.sourceUrl && entry.evidence.length < 3) entry.evidence.push(sourceRef(typeof ob.sourceUrl === 'string' ? ob.sourceUrl : ob.sourceUrl.url, ob.commentId || null));
  }
  for (const [roleKey, value] of [...ownerActions.entries()].slice(0, 6)) whoOwesWhat.push(value);

  // Ordered durable change feed; never advance cursor past entries not emitted.
  let changes;
  if (ctx.client && ctx.workspaceId && ctx.projectId) {
    if (since === null || since === undefined || since === '') {
      const latest = await readChangeLog(ctx.client, ctx.workspaceId, ctx.projectId, {sinceSeq: 0n, limit: 0, roleKeys: role ? [role] : null});
      const head = latest.earliestSeq === null ? encodeChangeCursor(0n) : encodeChangeCursor(BigInt(latest.latestSeq || 0));
      changes = {initialized: true, cursor: head, resyncRequired: false, noChanges: false, hasMore: false, entries: [], totalReturned: 0};
    } else {
      const decoded = decodeChangeCursor(since);
      if (!decoded.valid) {
        const latest = await readChangeLog(ctx.client, ctx.workspaceId, ctx.projectId, {sinceSeq: 0n, limit: 0});
        changes = {resyncRequired: true, reason: 'invalid_cursor', cursor: null, snapshotCursor: encodeChangeCursor(BigInt(latest.latestSeq || 0)), entries: [], hasMore: false};
      } else {
        const log = await readChangeLog(ctx.client, ctx.workspaceId, ctx.projectId, {sinceSeq: decoded.seq, limit: 20, roleKeys: role ? [role] : null});
        changes = {
          cursor: log.cursor, previousCursor: since, latestSeq: log.latestSeq, earliestSeq: log.earliestSeq,
          resyncRequired: log.resyncRequired === true, reason: log.reason || null, hasMore: log.hasMore === true,
          entries: log.entries.map(projectChangeEntry), noChanges: log.entries.length === 0,
          noChangesMeaning: log.entries.length === 0
            ? (freshness?.visibilityHealthy ? 'no role-relevant local change since cursor; required sources were checked recently (not proof of GitHub-wide quietness)' : 'no role-relevant local change since cursor, but upstream freshness/completeness is NOT fully validated')
            : null,
        };
      }
    }
  } else changes = ctx.changeLogOverride ? {initialized: false, cursor: ctx.changeLogOverride.cursor, resyncRequired: ctx.changeLogOverride.resyncRequired || false, entries: [], hasMore: false, noChanges: true} : {available: false};
  changes.overflow = changes.hasMore ? {
    truncated: true, returned: changes.entries?.length || 0,
    continuation: `/operations/changes?${role ? `role=${encodeURIComponent(role)}&` : ''}since=${encodeURIComponent(changes.cursor || '')}&limit=80`,
    nextSince: changes.cursor || null,
    note: 'Structured entries on this page were all emitted; additional changes remain after cursor.',
  } : {truncated: false, returned: changes.entries?.length || 0, continuation: null};

  const criticalOmissionsAll = prioritization.omissionsAudit
    .filter(item => ['actionable', 'legitimately_unresolved', 'ambiguous'].includes(item.classification))
    .map(item => ({
      code: item.code || item.gapKey || 'omission', severity: item.severity || (item.classification === 'ambiguous' ? 'high' : (item.code === 'exact_candidate_verification' || item.gapKey === 'verification_execution_result' || item.gapKey === 'compliance_notices' ? 'critical' : 'high')),
      subjectType: item.subjectType || (item.artifact ? 'package' : 'evidence'), subjectId: item.subjectId || item.mappedObligationId || item.obligationId || null,
      title: clip(item.title || item.artifact || 'Evidence gap', 160), whatMissing: clip(item.whatMissing || item.detail || item.reason, 180),
      why: clip(item.category || 'unresolved evidence', 140), sourceUrl: item.sourceUrl || null, commentId: item.commentId || null,
      classification: item.classification || null, category: item.category || null, mappedObligationId: item.mappedObligationId || item.obligationId || null,
      expandPath: item.mappedObligationId?.startsWith?.('package:') ? '/operations/completeness?section=packages' : item.mappedObligationId?.startsWith?.('candidate:') ? '/operations/completeness?section=candidates' : '/operations/completeness?section=criticalOmissions',
    }));
  const criticalLimit = 120;
  const criticalOmissions = criticalOmissionsAll.slice(0, criticalLimit);
  const criticalOverflow = criticalOmissionsAll.length > criticalOmissions.length ? {
    truncated: true, returned: criticalOmissions.length, total: criticalOmissionsAll.length,
    continuation: `${completenessBase}section=criticalOmissions&offset=${criticalOmissions.length}&limit=40`,
  } : {truncated: false, returned: criticalOmissions.length, total: criticalOmissionsAll.length, continuation: null};

  const conflictsAndUncertainty = {
    sourceFreshness: freshness ? compactSourceFreshness(freshness) : null,
    completeness: completeness.overall,
    conflicts: criticalOmissionsAll.filter(g => g.severity === 'critical').slice(0, 15).map(g => ({code: g.code, subjectType: g.subjectType, title: clip(g.title, 140), whatMissing: clip(g.whatMissing, 180), sourceUrl: g.sourceUrl || null, classification: g.classification || null})),
    confirmedBlockers: prioritization.confirmedBlockers,
    ambiguities: prioritization.excludedObligations.filter(item => item.classification === 'ambiguous'),
    evidenceAvailability: prioritization.evidenceAvailability,
    limitations: [
      'Verified execution/report completion is distinct from test result, compliance outcome, binary identity, transfer receipt and publication eligibility.',
      'Recorded owner decisions via shared GitHub accounts are not independently authenticated owner authorization.',
      'A local 304/empty delta does not establish upstream quietness without recent source validation.',
      ...(prioritization.evidenceAvailability.optionalEnrichment.optionalUnprocessed > 0 ? [`${prioritization.evidenceAvailability.optionalEnrichment.optionalUnprocessed} optional enrichment observation(s) await local processing; required evidence status is ${prioritization.evidenceAvailability.requiredEvidence.state}.`] : []),
      ...(freshness?.distinctions?.upstreamValidatedUnchanged === false ? ['Required upstream sources have not all been validated recently.'] : []),
    ],
  };
  const operationalState = buildOperationalStateSnapshot(ctx, {applicability, completeness, freshness});
  const lifecycleByComment = new Map();
  for (const item of [...prioritization.actionableObligations, ...prioritization.unresolvedObligations, ...prioritization.excludedObligations, ...prioritization.awaitingVerificationObligations]) if (item.commentId) lifecycleByComment.set(String(item.commentId), item.lifecycleState || null);
  const materialChanges = recentMaterialChanges.map(item => ({...item, lifecycleState: lifecycleByComment.get(String(item.commentId || '')) || item.lifecycleState || null}));
  const reconciledAt = freshness?.lastReconciledAt || freshness?.distinctions?.localSnapshot?.reconciledAt || null;
  const snapshotLagSeconds = latestMaterialAt && reconciledAt ? Math.max(0, Math.round((Date.parse(latestMaterialAt) - Date.parse(reconciledAt)) / 1000)) : null;
  const materialAfterReconciliation = reconciledAt ? materialChanges.filter(item => item.occurredAt && Date.parse(item.occurredAt) > Date.parse(reconciledAt)).map(item => ({commentId: item.commentId, occurredAt: item.occurredAt, sourceUrl: item.sourceUrl, pullNumber: item.pullNumber})).slice(0, 5) : [];
  const snapshotLag = {
    reconciledAt, latestMaterialAt, seconds: snapshotLagSeconds,
    materialEvidenceAfterReconciliation: materialAfterReconciliation,
    status: materialAfterReconciliation.length ? 'material_evidence_newer_than_reconciled_snapshot' : 'snapshot_current_for_material_evidence',
    note: materialAfterReconciliation.length ? 'Material comments were observed after the last reconciled snapshot; verify exact GitHub thread(s) before acting or use a targeted read-only refresh.' : 'No material comment timestamp exceeds the reconciled snapshot timestamp in this collection; this is not a claim of global upstream quietness.',
  };
  const suggestedInvestigations = [];
  const addInvestigation = target => {
    if (!target || (!target.sourceUrl && !target.commentId)) return;
    const key = `${target.commentId || ''}|${target.sourceUrl || ''}|${target.kind}`;
    if (suggestedInvestigations.some(item => `${item.commentId || ''}|${item.sourceUrl || ''}|${item.kind}` === key)) return;
    suggestedInvestigations.push({requestBudget: 1, readOnly: true, ...target, dedupeKey: key});
  };
  for (const action of prioritization.recommendedActions.slice(0, 3)) addInvestigation({
    kind: 'verify_required_evidence', commentId: action.commentId || null, sourceUrl: action.sourceUrl || null,
    why: clip(action.recommendation?.whyNow || action.rationale, 160), completion: clip(action.recommendation?.completionCriteria, 140),
  });
  for (const item of materialChanges.slice(0, 3)) addInvestigation({
    kind: 'verify_latest_material_change', commentId: item.commentId || null, sourceUrl: item.sourceUrl || null, pullNumber: item.pullNumber || null,
    why: item.occurredAt && reconciledAt && Date.parse(item.occurredAt) > Date.parse(reconciledAt)
      ? 'material comment observed after reconciled snapshot; confirm exact GitHub comment/thread'
      : 'latest material comment in this snapshot; confirm exact evidence before action',
    completion: 'Record exact comment, author/role, pin/tree/artifact identity and applicability before changing any obligation.',
  });
  if (freshness?.requiredPendingReconciliation || freshness?.requiredUnprocessedEvidenceCount > 0) addInvestigation({
    kind: 'refresh_required_source', sourceKey: freshness.staleOrUncheckedSources?.[0]?.name || 'required_sources', sourceUrl: null,
    why: 'required evidence is stale or awaiting reconciliation; bounded read-only refresh is justified', completion: 'Required source returns fresh validated state.',
  });
  const investigationTargets = suggestedInvestigations.slice(0, 4);
  const decisionBrief = {
    materialChanges: materialChanges.slice(0, 6),
    currentProductCandidate: baseline.currentCandidate,
    immediateExecutableObligations: prioritization.recommendedActions.filter(action => action.actionType === 'executable_assignment').slice(0, 4),
    releaseGates: prioritization.releaseGates.slice(0, 4),
    confirmedBlockers: prioritization.confirmedBlockers.filter(blocker => blocker.classification === 'legitimately_unresolved').slice(0, 4),
    criticalUncertainties: prioritization.uncertainties.slice(0, 5),
    responsibleReceivers: whoOwesWhat.slice(0, 5),
    targetedEvidenceReferences: materialChanges.slice(0, 5).map(item => ({commentId: item.commentId, sourceUrl: item.sourceUrl, occurredAt: item.occurredAt})),
    suggestedMinimumInvestigations: investigationTargets,
    evidenceAvailability: prioritization.evidenceAvailability,
    snapshotLag,
  };
  const decisiveMap = new Map();
  const addDecisive = item => {
    if (!item || (!item.commentId && !item.sourceUrl)) return;
    const key = item.commentId ? `comment:${item.commentId}` : `url:${item.sourceUrl}`;
    if (!decisiveMap.has(key)) decisiveMap.set(key, {commentId: item.commentId || null, sourceUrl: item.sourceUrl || null, occurredAt: item.occurredAt || null, kind: item.kind || 'evidence', summary: clip(item.summary || '', 150), receiverRoleKey: item.receiverRoleKey || null, stage: item.stage || null, actors: item.actors || null});
  };
  for (const action of prioritization.recommendedActions.slice(0, 5)) addDecisive({commentId: action.commentId, sourceUrl: action.sourceUrl, occurredAt: action.sourceOccurredAt || action.occurredAt, kind: action.category || 'recommended_action', summary: action.action, receiverRoleKey: action.receiverRoleKey || action.receiverCandidates?.join(',') || null});
  for (const blocker of prioritization.confirmedBlockers.filter(item => item.classification === 'legitimately_unresolved').slice(0, 4)) addDecisive({commentId: blocker.commentId, sourceUrl: blocker.sourceUrl, occurredAt: blocker.occurredAt, kind: 'confirmed_blocker', summary: blocker.title, receiverRoleKey: blocker.receiverRoleKey || null});
  for (const pkg of packages) {
    const lc = pkg.receiptLifecycle;
    if (!lc) continue;
    for (const stage of lc.stages || []) addDecisive({commentId: stage.commentId, sourceUrl: stage.sourceUrl, occurredAt: stage.occurredAt, kind: `receipt:${stage.stage}`, summary: `${pkg.name || pkg.sha256?.slice(0,12) || 'artifact'} — ${stage.stage}`, actorSummary: stage.actors, actors: stage.actors, stage: stage.stage});
  }
  for (const item of materialChanges.slice(0, 6)) addDecisive({commentId: item.commentId, sourceUrl: item.sourceUrl, occurredAt: item.occurredAt, kind: item.action || 'material_change', summary: item.excerpt, receiverRoleKey: item.receiverRoleKey || null});
  const decisiveEvidence = [...decisiveMap.values()].sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || ''))).slice(0, 10);
  decisionBrief.decisiveEvidence = decisiveEvidence;
  decisionBrief.receiptLifecycles = canonicalPackages.filter(pkg => pkg.receiptLifecycle).map(pkg => ({name: pkg.name, sha256: pkg.sha256, receiptLifecycle: pkg.receiptLifecycle}));
  const response = {
    schemaVersion: 2, generatedAt: new Date(now).toISOString(), revision: ctx.revision || null,
    role: role || 'all', roleName: roleConfig?.name || role || 'all',
    sourceFreshness: {...compactSourceFreshness(freshness), snapshotLag},
    baseline, nextPin, recommendedActions: prioritization.recommendedActions, prioritization,
    decisionBrief, materialChanges, suggestedInvestigations: investigationTargets, snapshotLag,
    packageAndReceipt, remainingProof, whoOwesWhat,
    changes,
    completedHandoffs,
    completedEvidence,
    verificationRequired: verificationPayload,
    conflictsAndUncertainty,
    criticalOmissions,
    completeness: {status: completeness.overall.status, safeToUse: completeness.overall.safeToUse, counts: completeness.counts, criticalOmissionsCount: criticalOmissionsAll.length, criticalOmissionsTotal: criticalOmissionsAll.length, rawCounts: completeness.counts},
    operationalState,
    workCountReconciliation: operationalState.workCountReconciliation,
    completionEvidenceReconciliation: completeness.completionEvidenceReconciliation || null,
    overflow: {
      criticalOmissions: criticalOverflow,
      packageAndReceipt: packageOverflow,
      completedHandoffs: completedHandoffOverflow,
      verificationRequired: {truncated: false, returned: verificationPayload.length, total: verificationRequired.length, continuation: verificationPayload.length ? `${completenessBase}section=verificationRequests&view=actionable&offset=0&limit=40` : null},
      completedEvidence: allCompletedEvidence.length > completedEvidence.length ? {truncated: true, returned: completedEvidence.length, total: allCompletedEvidence.length, continuation: `${completenessBase}section=completedEvidence&offset=${completedEvidence.length}&limit=20`} : {truncated: false, returned: completedEvidence.length, total: allCompletedEvidence.length, continuation: null},
      changes: changes.overflow,
    },
    expand: {briefing: `/operations/briefing/${role || '{role}'}`, completeness: `/operations/completeness?role=${role || ''}`, sourceFreshness: '/operations/source-freshness', evidence: '/operations/evidence/{id}', investigate: '/operations/investigate'},
  };
  const defaultTokens = Number(roleConfig?.briefing?.maxTokens) || (roleConfig?.seesAllWork || roleConfig?.kind === 'human' ? 2500 : 1000);
  const defaultChars = Number(roleConfig?.briefing?.maxChars) || defaultTokens * 4;
  const budgetTokens = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? Math.min(8000, Math.floor(Number(maxTokens))) : defaultTokens;
  const budgetChars = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Math.min(32000, Math.floor(Number(maxChars))) : defaultChars;
  const baseMarkdown = coordinationMarkdown(response);
  const provisionalTokens = Math.ceil(baseMarkdown.length / 4);
  const budgetLine = `Budget: ~${provisionalTokens} tokens / ${baseMarkdown.length} chars (limit ${budgetTokens} tokens / ${budgetChars} chars${provisionalTokens > budgetTokens || baseMarkdown.length > budgetChars ? '; OVER BUDGET — use continuation/full endpoints, no critical data was silently dropped' : ''}).`;
  const markdown = `${baseMarkdown}\n${budgetLine}`;
  const estimatedTokens = Math.ceil(markdown.length / 4);
  response.budget = {
    maxTokens: budgetTokens, maxChars: budgetChars, estimatedTokens, estimatedChars: markdown.length,
    withinBudget: estimatedTokens <= budgetTokens && markdown.length <= budgetChars,
    overBudget: estimatedTokens > budgetTokens || markdown.length > budgetChars,
    criticalOmissionsRetained: criticalOverflow.truncated === false,
    criticalOmissionsInJson: criticalOmissions.length, criticalOmissionsTotal: criticalOmissionsAll.length,
    note: criticalOverflow.truncated ? `Structured criticalOmissions lists first ${criticalOmissions.length} of ${criticalOmissionsAll.length}; deterministic continuation: ${criticalOverflow.continuation}` : 'All role-relevant critical omissions are present in structured criticalOmissions; Markdown lists the prioritized subset with an explicit overflow continuation when needed.',
  };
  response.markdown = markdown;
  response.policy = 'Compact deterministic coordination advisory. Read-only evidence only; no GitHub writes, merge, dispatch, assignment, release or approval authority. Agent statements never imply owner approval.';
  return response;
}

function coordinationMarkdown(c) {
  const lines = [];
  const mdCriticalLimit = 4;
  const mdVerificationLimit = 2;
  const mdCompletedEvidenceLimit = 2;
  lines.push(`# Coordination — ${c.roleName}${c.role && c.role !== 'all' ? ` (${c.role})` : ''}`);
  lines.push('');
  lines.push(`**Baseline:** ${clip(c.baseline.statement, 220)}`);
  lines.push(`**Next pin:** ${c.nextPin.nextExpectedRevision ? `\`${c.nextPin.nextExpectedRevision}\`${c.nextPin.targetBranch ? ` on ${c.nextPin.targetBranch}` : ''}${c.nextPin.targetReason ? ` — ${clip(c.nextPin.targetReason, 100)}` : ''}${c.nextPin.targetSource?.url ? ` (${c.nextPin.targetSource.url})` : ''}` : 'none pending for primary scope'}`);
  if (c.materialChanges?.length) {
    lines.push(`**Material changes:** ${c.materialChanges.slice(0, 3).map(item => `${item.occurredAt ? String(item.occurredAt).slice(11, 19) + 'Z ' : ''}${item.lifecycleState || item.action} #${item.commentId || '?'} ${clip(item.excerpt, 64)}${item.receiverRoleKey ? ` → ${item.receiverRoleKey}` : ''}${item.sourceUrl ? ` (${item.sourceUrl})` : ''}`).join(' | ')}`);
  }
  if (c.recommendedActions?.length) {
    if (c.decisionBrief?.decisiveEvidence?.length) lines.push(`**Decisive evidence anchors:** ${c.decisionBrief.decisiveEvidence.slice(0, 7).map(item => `${item.kind} #${item.commentId || '?'} ${clip(item.summary, 64)}${item.receiverRoleKey ? ` → ${item.receiverRoleKey}` : ''}${item.sourceUrl ? ` (${item.sourceUrl})` : ''}`).join(' | ')}`);
  lines.push(`**Decision-first recommended actions:** ${c.recommendedActions.slice(0, 3).map(a => `#${a.rank} [${a.actionType || a.category}] ${clip(a.action, 56)} → ${a.receiverRoleKey || (a.receiverCandidates?.length ? `candidates:${a.receiverCandidates.join(',')}` : 'unassigned')} (receiver ${a.receiverConfidence}); why=${clip(a.recommendation?.whyNow, 42)}; evidence=${a.commentId ? `#${a.commentId}` : clip(a.sourceUrl || 'see structured evidence', 42)}; done=${clip(a.recommendation?.completionCriteria, 42)}; invalidatedBy=${clip((a.recommendation?.invalidators || []).join('; '), 32)}`).join(' | ')}`);
  } else if (c.prioritization?.recommendation?.type === 'no_action') {
    lines.push(`**Decision-first recommended actions:** none — ${c.prioritization.recommendation.justified ? 'abstention justified' : 'abstention not justified; unresolved evidence lacks safe assignment'}: ${clip(c.prioritization.recommendation.rationale, 180)}`);
  }
  if (c.prioritization?.confirmedBlockers?.filter(item => item.classification === 'legitimately_unresolved').length || c.prioritization?.releaseGates?.length) {
    const blockers = c.prioritization.confirmedBlockers.filter(item => item.classification === 'legitimately_unresolved').slice(0, 2).map(item => `${clip(item.artifactName || item.id, 30)} failed=${clip((item.failedScopes || []).join(',') || 'see evidence', 34)}${item.receiverRoleKey ? ` → ${item.receiverRoleKey}` : ''}`);
    const gates = c.prioritization.releaseGates.slice(0, 2).map(item => `${item.category}: ${clip(item.title, 40)}${item.receiverRoleKey ? ` → ${item.receiverRoleKey}` : ''}`);
    lines.push(`**Blocking dependencies / release gates:** ${[...blockers, ...gates].join(' | ')}`);
  }
  if (c.prioritization?.uncertainties?.length) lines.push(`**Critical uncertainties:** ${c.prioritization.uncertainties.slice(0, 1).map(item => `${item.category || 'unresolved'} ${clip(item.title, 40)}${item.receiverRoleKey ? ` → ${item.receiverRoleKey}` : ''}`).join(' | ')}`);
  if (c.suggestedInvestigations?.length) lines.push(`**Suggested minimum investigations:** ${c.suggestedInvestigations.slice(0, 2).map(item => `${item.kind} ${item.commentId ? `#${item.commentId}` : item.sourceKey || 'source'}${item.sourceUrl ? ` (${item.sourceUrl})` : ''} — ${clip(item.why, 42)}`).join(' | ')}`);
  lines.push(`**Package/receipt:** ${c.packageAndReceipt.length ? c.packageAndReceipt.map(p => `${clip(p.name, 24)} [${String(p.sha256 || 'unknown').slice(0, 8)}…]: transfer=${p.transferState}; exec=${p.executionResult}${p.testOutcomes?.length ? ` (${p.testOutcomes.map(t => `${t.passed || 0}p/${t.failed || 0}f/${t.skipped ?? 0}s`).join(';')})` : ''}; compliance=${p.compliance}${p.scopedComplianceOutcome && p.scopedComplianceOutcome !== p.compliance ? ` (scoped ${p.scopedComplianceOutcome})` : ''}${p.packageFullyCompliant === false ? `; NOT fully compliant [failed: ${clip((p.failedScopes || []).join(', ') || 'see evidence', 24)}; verifier ${String(p.verifierRevision || 'unknown').slice(0, 8)}; unaffected=${p.unaffectedScopedChecks?.length || 0}${p.historicalPassSuperseded ? '; earlier pass superseded' : ''}]` : ''}; non-final=${p.nonFinal}; no-repeat=${p.closedForFurtherExecution}${p.receiptTransferState ? `; receipt=${p.receiptTransferState}${p.receiptLifecycle?.intendedReceiver ? ` (receiver ${p.receiptLifecycle.intendedReceiver}; verifier ${p.receiptLifecycle.independentVerifier || 'unclaimed'})` : ''}` : ''}`).join(' | ') : 'no exact package identity/transfer receipt observed'}${c.overflow.packageAndReceipt.truncated ? ` | +${c.overflow.packageAndReceipt.total - c.overflow.packageAndReceipt.returned} more packages (${c.overflow.packageAndReceipt.continuation})` : ''}`);
  const rc = c.remainingProof.classificationCounts || {};
  lines.push(`**Remaining proof:** ${c.remainingProof.immediateTotal} prioritized (${c.remainingProof.immediate.length} listed; ${c.remainingProof.immediateOverflow.continuation || 'n/a'}); raw=${c.remainingProof.rawObligationCandidates ?? c.remainingProof.immediateTotal}, filtered=${c.remainingProof.filteredOutCount ?? 0} [H${rc.historical || 0}/D${rc.duplicate || 0}/S${rc.superseded || 0}/A${rc.ambiguous || 0}/FP${rc.false_positive || 0}], action=${rc.actionable || 0}, unresolved=${rc.legitimately_unresolved || 0}; verification=${c.remainingProof.verificationCount}; unique omissions=${c.remainingProof.criticalOmissions} (raw ${c.remainingProof.rawCriticalOmissions ?? c.remainingProof.criticalOmissions}); dispatches acknowledged-not-completed=${c.remainingProof.acknowledgedRoleBoundaryDispatchesNotCompleted ?? 0}; completeness=${c.remainingProof.completenessStatus}.`);
  lines.push(`**Who owes what:** ${c.whoOwesWhat.length ? c.whoOwesWhat.slice(0, 2).map(w => `${w.role}: ${w.actions.slice(0, 1).map(a => clip(a, 44)).join('; ')}`).join(' | ') : 'no role-specific action established'}`);
  if (c.workCountReconciliation?.milestones?.length) {
    const rec = formatWorkCountReconciliation(c.workCountReconciliation);
    if (rec) lines.push(`**Work-count reconciliation:** ${rec}`);
  }
  lines.push(`**Completion evidence:** ${c.completionEvidenceReconciliation ? `${c.completionEvidenceReconciliation.acceptedWorkPackages} accepted; ${c.completionEvidenceReconciliation.reportedAcceptedWithLedgerAcceptanceEvidence} with ledger acceptance evidence; ${c.completionEvidenceReconciliation.linkedToVerificationResult} linked to explicit verification; ${c.completionEvidenceReconciliation.notLinkedToVerificationEntity} unlinked (primarily extraction/linking limitation); ${c.completionEvidenceReconciliation.reportedAcceptedWithResidualOpenChecks} with residual open checks` : 'not available'}.`);
  lines.push('');
  lines.push(`## Changes since cursor`);
  if (c.changes.initialized) lines.push(`- Initialized at head cursor ${c.changes.cursor}; no historical changes replayed.`);
  else if (c.changes.resyncRequired) lines.push(`- RESYNC REQUIRED (${c.changes.reason || 'cursor_expired'}); snapshot cursor ${c.changes.snapshotCursor || '(none)'}`);
  else if (c.changes.noChanges) lines.push(`- No role-relevant changes. ${c.changes.noChangesMeaning || ''}`);
  else for (const entry of (c.changes.entries || []).slice(0, 12)) lines.push(`- [${entry.action || entry.kind}] ${entry.at} ${clip(entry.whatChanged || entry.title, 120)}${entry.requestedAction ? ` — ${clip(entry.requestedAction, 90)}` : ''}${entry.currentRevision ? ` @ ${String(entry.currentRevision).slice(0, 12)}` : ''}${entry.sourceUrl ? ` (${entry.sourceUrl})` : ''}`);
  if ((c.changes.entries?.length || 0) > 12) lines.push(`- … ${c.changes.entries.length - 12} additional emitted change(s) are in structured changes.entries; continuation: ${c.changes.overflow.continuation || c.expand.briefing}`);
  if (c.changes.overflow?.truncated) lines.push(`- More changes after page cursor: ${c.changes.overflow.continuation}`);
  lines.push('');
  if (c.completedHandoffs.length) {
    lines.push(`## Completed handoffs (${c.completedHandoffs.length} listed of ${c.overflow.completedHandoffs.total})`);
    for (const h of c.completedHandoffs.slice(0, 2)) lines.push(`- CLOSED ${clip(h.title, 90)}${h.followUps?.length ? ` — follow-up: ${clip(h.followUps.map(f => f.obligation).join('; '), 80)}` : ''}${h.closure?.sourceUrl ? ` (${String(h.closure.sourceUrl).split('#').at(-1)})` : ''}`);
    if (c.overflow.completedHandoffs.truncated) lines.push(`- … ${c.overflow.completedHandoffs.total - c.overflow.completedHandoffs.returned} more completed handoff(s) not emitted in this page; continuation: ${c.overflow.completedHandoffs.continuation}`);
    else if (c.completedHandoffs.length > 2) lines.push(`- … ${c.completedHandoffs.length - 2} more listed in structured JSON`);
    lines.push('');
  }
  if (c.completedEvidence?.length) {
    lines.push(`## Completed evidence and assessments (${c.completedEvidence.length})`);
    for (const ev of c.completedEvidence.slice(0, mdCompletedEvidenceLimit)) lines.push(`- [${ev.action}] ${clip(ev.whatChanged, 62)}${ev.targetRevision ? ` @ ${String(ev.targetRevision).slice(0, 12)}` : ''}${ev.result ? ` result=${ev.result}` : ''}${ev.complianceOutcome ? ` compliance=${ev.complianceOutcome}` : ''}${ev.closedAssessment ? ' — closed/no-repeat' : ''}${ev.nonFinal ? ' — non-final/input' : ''}${ev.commentId ? ` (#${ev.commentId})` : ''}`);
    if (c.completedEvidence.length > mdCompletedEvidenceLimit) lines.push(`- … ${c.completedEvidence.length - mdCompletedEvidenceLimit} more in structured completedEvidence; continuation: ${c.overflow.completedEvidence.continuation || c.expand.completeness}`);
    if (c.overflow.completedEvidence.truncated) lines.push(`- … structured page truncated (${c.overflow.completedEvidence.returned}/${c.overflow.completedEvidence.total}); continuation: ${c.overflow.completedEvidence.continuation}`);
    lines.push('');
  }
  if (c.verificationRequired.length) {
    lines.push(`## Verification still required / requests and amendments (${c.verificationRequired.length})`);
    for (const r of c.verificationRequired.slice(0, mdVerificationLimit)) lines.push(`- ${clip(r.title, 54)}${r.status ? ` [${r.status}]` : ''}${r.targetRevision ? ` @ ${String(r.targetRevision).slice(0, 10)}` : ''}${r.targetRoleKey ? ` → ${r.targetRoleKey}` : ''}${r.requestedAction ? ` — ${clip(r.requestedAction, 42)}` : ''}${r.commentId ? ` (#${r.commentId})` : ''}`);
    if (c.verificationRequired.length > mdVerificationLimit) lines.push(`- … ${c.verificationRequired.length - mdVerificationLimit} more verification obligations are in structured verificationRequired; deterministic continuation: ${c.overflow.verificationRequired.continuation}`);
    lines.push('');
  }
  if (c.criticalOmissions.length) {
    lines.push(`## Conflicts and unresolved uncertainty (${c.criticalOmissions.length} unique unresolved omissions; raw=${c.remainingProof.rawCriticalOmissions ?? c.criticalOmissions.length})`);
    for (const gap of c.criticalOmissions.slice(0, mdCriticalLimit)) lines.push(`- [${gap.severity}] ${gap.subjectType} ${clip(gap.title, 38)}: ${clip(gap.whatMissing || gap.why, 54)}${gap.commentId ? ` (#${gap.commentId})` : (gap.sourceUrl ? ` (${String(gap.sourceUrl).split('/').slice(-1)[0]})` : '')}`);
    if (c.criticalOmissions.length > mdCriticalLimit) lines.push(`- … ${c.criticalOmissions.length - mdCriticalLimit} more are present in structured criticalOmissions; deterministic continuation: ${c.overflow.criticalOmissions.continuation || `${c.expand.completeness}&section=criticalOmissions&offset=${mdCriticalLimit}&limit=40`}`);
    if (c.overflow.criticalOmissions.truncated) lines.push(`- … structured criticalOmissions itself is truncated (${c.overflow.criticalOmissions.returned}/${c.overflow.criticalOmissions.total}); continuation: ${c.overflow.criticalOmissions.continuation}`);
    lines.push('');
  }
  const availability = c.prioritization?.evidenceAvailability;
  if (availability) {
    lines.push(`Evidence confidence: ${availability.confidence}; required=${availability.requiredEvidence.state} (unprocessed ${availability.requiredEvidence.requiredUnprocessed}, stale ${availability.requiredEvidence.staleSourceCount}, missing ${availability.requiredEvidence.missingSourceCount}); optional=${availability.optionalEnrichment.state} (${availability.optionalEnrichment.optionalUnprocessed} local-only observations; does not block required conclusions or justify remote refresh).`);
  }
  lines.push(`Freshness: ${c.sourceFreshness.status}; upstream checked recently=${c.sourceFreshness.distinctions?.upstreamCheckedRecently}; required unprocessed=${c.sourceFreshness.requiredUnprocessedEvidenceCount ?? 0}; optional unprocessed=${c.sourceFreshness.optionalUnprocessedEvidenceCount ?? 'n/a'}; required pending reconciliation=${availability?.requiredPendingReconciliation ?? 'unknown'}; snapshot lag=${c.snapshotLag?.seconds ?? 'unknown'}s (${c.snapshotLag?.status || 'unknown'}); a local snapshot or 304 does not imply upstream quietness.`);
  lines.push('Expand: full briefing, completeness sections, source freshness, evidence/investigate endpoints. Read-only advisory; no writes/merge/dispatch/assignment/approval authority.');
  return lines.join('\n');
}


// Wire-efficient packet for CLI Markdown callers. The full structured response
// remains available when compact is not requested (for example --json).
export function compactCoordinationResponse(response) {
  if (!response || typeof response !== 'object') return response;
  return {
    schemaVersion: response.schemaVersion || 2,
    generatedAt: response.generatedAt || null,
    revision: response.revision || null,
    role: response.role || null,
    roleName: response.roleName || null,
    markdown: response.markdown || '',
    budget: response.budget || null,
    decisionBrief: response.decisionBrief || null,
    snapshotLag: response.snapshotLag || null,
    recommendedActions: response.recommendedActions || [],
    changes: response.changes ? {
      cursor: response.changes.cursor || null,
      snapshotCursor: response.changes.snapshotCursor || null,
      resyncRequired: response.changes.resyncRequired === true,
      reason: response.changes.reason || null,
    } : null,
    compact: true,
  };
}
