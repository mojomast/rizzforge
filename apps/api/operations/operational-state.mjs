// Shared canonical operational-state snapshot used to verify that coordinate,
// complete, sources, investigate, Observed Board and release dashboard all
// represent the same underlying observed state. Pure, read-only and generic.
import {classifyReleaseBlocker} from './operational-entities.mjs';

const arr = value => Array.isArray(value) ? value : [];
const uniq = values => [...new Set(values.filter(Boolean))];

export function summarizeObservedPackages(entities = {}, activeCandidate = null) {
  const map = new Map();
  const keyFor = (name, sha) => sha ? `sha:${String(sha).toLowerCase()}` : `name:${String(name || '').toLowerCase()}`;
  for (const artifact of arr(entities.release_artifact)) {
    const name = artifact.name || artifact.id || null;
    const sha = artifact.sha256 || null;
    const key = keyFor(name, sha);
    if (!name && !sha) continue;
    map.set(key, {
      name, sha256: sha, sourceRevision: artifact.revision || null,
      artifactKind: artifact.kind || (artifact.distribution ? `private_${artifact.distribution}` : 'observed_artifact'),
      nonFinal: /eval|input|non[- ]final|rebuild/i.test(`${name || ''} ${artifact.kind || ''}`),
      transferExactMatch: false, transferMismatch: false, complianceOutcome: null, executionResult: null,
      closedForFurtherExecution: false, closedScopes: [],
      sourceUrl: artifact.sourceUrl || null,
      sourceCommentIds: [],
    });
  }
  const subjects = arr(entities.actionable_subject).slice().sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')));
  for (const subject of subjects) {
    if (!['artifact_transfer', 'verification_assessment', 'verification_request_and_assembly'].includes(subject.action)) continue;
    const zipNames = arr(subject.artifactNames).filter(name => /\.(?:zip|tar\.gz|tgz|7z)$/i.test(String(name)));
    if (!zipNames.length) continue;
    const primaryName = zipNames[0];
    const key = subject.artifactSha256 ? keyFor(null, subject.artifactSha256) : keyFor(primaryName, null);
    let entry = map.get(key);
    if (!entry && !subject.artifactSha256) entry = [...map.values()].find(item => String(item.name || '').toLowerCase() === String(primaryName).toLowerCase());
    if (!entry) {
      entry = {
        name: primaryName, sha256: subject.artifactSha256 || null, sourceRevision: subject.targetRevision || null,
        artifactKind: subject.nonFinal ? 'evaluation_or_input_package' : 'reported_transfer_package',
        nonFinal: subject.nonFinal === true || /eval|input|non[- ]final/i.test(primaryName),
        transferExactMatch: false, transferMismatch: false, complianceOutcome: null, executionResult: null,
        closedForFurtherExecution: false, closedScopes: [], sourceUrl: subject.sourceUrl || null, sourceCommentIds: [],
      };
      map.set(key, entry);
    }
    if (subject.commentId) entry.sourceCommentIds = uniq([...entry.sourceCommentIds, subject.commentId]);
    if (!entry.sha256 && subject.artifactSha256) entry.sha256 = subject.artifactSha256;
    const directArtifactObservation = subject.action === 'artifact_transfer' || subject.action === 'verification_assessment';
    if (directArtifactObservation && subject.targetRevision) entry.sourceRevision = subject.targetRevision;
    if (directArtifactObservation && subject.nonFinal === true) entry.nonFinal = true;
    if (/eval|input|non[- ]final/i.test(`${entry.name || ''} ${primaryName || ''}`)) entry.nonFinal = true;
    if (subject.transfer?.exactMatch === true) entry.transferExactMatch = true;
    if (subject.transfer?.mismatch === true) entry.transferMismatch = true;
    if (directArtifactObservation && subject.complianceOutcome) entry.complianceOutcome = subject.complianceOutcome;
    if (directArtifactObservation && (subject.action === 'verification_assessment' || subject.executionCompleted)) {
      if (['failed', 'partial', 'blocked'].includes(subject.result)) entry.executionResult = 'failed_or_partial';
      else if (subject.result && subject.result !== 'observed') entry.executionResult = subject.result;
      else if (!entry.executionResult && subject.executionCompleted) entry.executionResult = 'observed';
    }
    if (subject.closedAssessment || subject.doNotRepeat) {
      entry.closedForFurtherExecution = true;
      entry.closedScopes = uniq([...entry.closedScopes, ...arr(subject.closedScopes)]);
    }
    if (!entry.sourceUrl && subject.sourceUrl) entry.sourceUrl = subject.sourceUrl;
    entry.artifactKind = entry.nonFinal ? 'evaluation_or_input_package'
      : entry.closedForFurtherExecution ? 'private_or_reported_transfer_package'
        : entry.artifactKind;
  }
  // Propagate explicit QA closeout/no-repeat scopes to exact packages by
  // referenced source comment or artifact hash. Closeout does not imply release
  // eligibility or suppress residual follow-ups.
  const closureSubjects = subjects.filter(subject => (subject.closedAssessment === true || subject.doNotRepeat === true) && (arr(subject.referencedCommentIds).length || subject.artifactSha256 || arr(subject.closedScopes).length));
  for (const entry of map.values()) {
    for (const closure of closureSubjects) {
      const byComment = arr(closure.referencedCommentIds).some(id => entry.sourceCommentIds.includes(String(id)));
      const bySha = Boolean(closure.artifactSha256 && entry.sha256 && String(closure.artifactSha256).toLowerCase() === String(entry.sha256).toLowerCase());
      const byScope = arr(closure.closedScopes).some(scope => {
        const text = String(scope).toLowerCase();
        return entry.name && text.includes(String(entry.name).toLowerCase());
      });
      if (byComment || bySha || byScope) {
        entry.closedForFurtherExecution = true;
        entry.closedScopes = uniq([...entry.closedScopes, ...arr(closure.closedScopes)]);
        if (closure.commentId) entry.sourceCommentIds = uniq([...entry.sourceCommentIds, closure.commentId]);
      }
    }
  }
  return [...map.values()]
    .map(item => ({
      name: item.name || null, sha256: item.sha256 || null, sourceRevision: item.sourceRevision || null,
      artifactKind: item.artifactKind || null, nonFinal: item.nonFinal === true,
      transferExactMatch: item.transferExactMatch === true,
      transferMismatch: item.transferMismatch === true,
      transferState: item.transferExactMatch ? 'exact_match' : (item.transferMismatch ? 'mismatch' : 'not_confirmed'),
      complianceOutcome: item.complianceOutcome || null,
      executionResult: item.executionResult || null,
      closedForFurtherExecution: item.closedForFurtherExecution === true,
      closedScopes: item.closedScopes.slice(0, 4), sourceUrl: item.sourceUrl || null,
      sourceCommentIds: item.sourceCommentIds,
    }))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')) || String(a.sha256 || '').localeCompare(String(b.sha256 || '')));
}

export function summarizeRecordedOwnerApproval(ctx) {
  const notices = arr(ctx.productStates).map(p => p?.reconciled?.packaging?.notices).find(n => n && (n.recordedOwnerApproval || n.licensing))
    || arr(ctx.entities?.packaging_review).map(r => r?.validation?.noticesClaim).find(n => n && (n.recordedOwnerApproval || n.licensing))
    || null;
  if (!notices?.recordedOwnerApproval) {
    return {recordedOwnerApproval: null, directlyRecordedOwnerDecisions: [], relayedOwnerDecisions: [], recognition: [], authenticatedOwnerAuthorization: false};
  }
  const primary = notices.recordedOwnerApproval;
  return {
    recordedOwnerApproval: {
      commentId: primary.commentId || null, sourceUrl: primary.sourceUrl || null,
      provenance: primary.provenance || null, authorLogin: primary.authorLogin || null,
      sharedGitHubLogin: primary.sharedGitHubLogin === true,
      attributionConfidence: primary.attributionConfidence || null,
      recordedAt: primary.recordedAt || null,
      authenticatedOwnerAuthorization: false,
      independentlyAuthenticatedOwnerAuthorization: false,
      authorityBoundary: 'recorded GitHub comment evidence; not independently authenticated owner authority',
    },
    directlyRecordedOwnerDecisions: arr(notices.directlyRecordedOwnerDecisions).map(d => d.commentId).filter(Boolean),
    relayedOwnerDecisions: arr(notices.relayedOwnerDecisions).map(d => d.commentId).filter(Boolean),
    recognition: arr(notices.recognition || notices.approvalRecognition).map(r => r.commentId).filter(Boolean),
    recommendations: arr(notices.recommendations || notices.approvalRecommendations).map(r => r.commentId).filter(Boolean),
    authenticatedOwnerAuthorization: false,
  };
}

export function summarizeWorkState(entities = {}, acceptedCounts = null) {
  const work = arr(entities.work_item);
  const accepted = work.filter(item => ['accepted', 'completed', 'done'].includes(String(item.state || '').toLowerCase()));
  const linked = accepted.filter(item => {
    const refs = [item.cardId, item.taskId, item.id].filter(Boolean);
    if (!refs.length) return false;
    const regex = new RegExp(`(?:^|[^A-Za-z0-9])(?:${refs.map(ref => String(ref).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?:[^A-Za-z0-9]|$)`);
    return arr(entities.verification).some(v => (!v.productKey || !item.productKey || v.productKey === item.productKey) && String(v.result || '').toLowerCase() === 'passed' && ['title', 'summary', 'excerpt'].some(key => regex.test(String(v[key] || ''))));
  }).length;
  const acceptedWithLedger = accepted.filter(item => Boolean(item.acceptanceEvidence || item.documentedAcceptance)).length;
  const residual = accepted.filter(item => arr((item.acceptanceEvidence || item.documentedAcceptance)?.residualOpenChecks).length > 0).length;
  return {
    total: work.length,
    unfinished: work.filter(item => !['accepted', 'completed', 'done', 'integrated', 'deferred', 'superseded', 'canceled', 'cancelled'].includes(String(item.state || '').toLowerCase())).length,
    inProgress: work.filter(item => ['active', 'in_progress'].includes(String(item.state || '').toLowerCase())).length,
    completed: accepted.length,
    reportedCompleteOnly: accepted.length - linked,
    acceptedWithLedgerAcceptanceEvidence: acceptedCounts?.acceptedWithLedgerAcceptanceEvidence ?? acceptedWithLedger,
    acceptedWithLinkedVerification: acceptedCounts?.acceptedWithLinkedVerification ?? linked,
    acceptedNotLinkedToVerificationEntity: acceptedCounts?.acceptedNotLinkedToVerification ?? (acceptedWithLedger - linked),
    acceptedWithResidualOpenChecks: acceptedCounts?.acceptedWithResidualOpenChecks ?? residual,
  };
}

export function summarizeReleaseState(ctx, activeCandidate = null) {
  const config = ctx.config || {};
  const primaryProductKey = arr(config.products).find(p => !p.independent)?.key || null;
  const independentProductKeys = arr(config.products).filter(p => p.independent).map(p => p.key);
  const blockers = arr(ctx.entities?.release_blocker).map(b => classifyReleaseBlocker(b, {primaryProductKey, independentProductKeys, activeCandidate}));
  const groups = new Map();
  for (const b of blockers) { const key = String(b.id || '').replace(/^(?:defect|blocker|requirement|gate)[-_:]/i, '').replace(/[-_]+/g, '-').toLowerCase(); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(b); }
  const conflictingDuplicateGroups = [...groups.values()].filter(list => list.length > 1 && new Set(list.map(b => String(b.status || '').toLowerCase())).size > 1).length;
  return {
    verdict: 'public_release_not_ready', publicReleaseReady: false, releaseReady: false,
    recordsTotal: blockers.length,
    primaryOpenBlockers: blockers.filter(b => b.blocksPrimaryRelease).length,
    independentProductBlockers: blockers.filter(b => b.independentProduct).length,
    resolvedOrHistoricalBlockers: blockers.filter(b => b.historical === true || b.passedOrResolved === true).length,
    conflictingDuplicateGroups,
  };
}

export function summarizeVerificationState(entities = {}) {
  const requests = arr(entities.verification_request);
  const outcomes = arr(entities.verification);
  const terminal = new Set(['completed', 'failed', 'passed', 'deferred', 'cancelled', 'canceled', 'closed', 'superseded']);
  const open = requests.filter(r => !r.matchedVerificationId && !terminal.has(String(r.status || '').toLowerCase()));
  return {
    requestRecords: requests.length,
    outcomeRecords: outcomes.length,
    openUnmatchedRequests: open.length,
    pendingClaims: open.filter(r => r.isClaim === true).length,
    failedOrPartialOutcomes: outcomes.filter(o => ['failed', 'partial', 'blocked'].includes(String(o.result || '').toLowerCase())).length,
    passedOutcomes: outcomes.filter(o => String(o.result || '').toLowerCase() === 'passed').length,
  };
}

export function reconcileWorkCounts(entities = {}, config = null) {
  const work = arr(entities.work_item);
  const reports = arr(entities.status_report).filter(report => report && report.accepted !== null && report.accepted !== undefined && report.total !== null && report.total !== undefined);
  const milestoneKeys = uniq([
    ...arr(config?.milestones).map(item => item.key),
    ...work.map(item => item.milestone).filter(Boolean),
    ...reports.map(report => report.milestone).filter(Boolean),
  ]);
  const entries = [];
  const discrepancies = [];
  for (const key of milestoneKeys) {
    const items = work.filter(item => item.milestone === key);
    const byState = items.reduce((acc, item) => { const state = String(item.state || 'unknown').toLowerCase(); acc[state] = (acc[state] || 0) + 1; return acc; }, {});
    const acceptedItems = items.filter(item => ['accepted', 'completed', 'done'].includes(String(item.state || '').toLowerCase()));
    const evidence = acceptedItems.map(item => item.acceptanceEvidence).find(Boolean) || items.map(item => item.acceptanceEvidence).find(Boolean) || null;
    const documented = {
      milestone: key, total: items.length, accepted: acceptedItems.length, byState,
      sourcePath: evidence?.sourcePath || null, sourceRefSha: evidence?.sourceRefSha || null,
      sourceUrl: evidence?.sourceUrl || items.map(item => item.sourceUrl).find(Boolean) || null,
      observedAt: items.map(item => item.lastObservedAt).filter(Boolean).sort().at(-1) || null,
      basis: 'enumerated work-item ledger states in the synchronized snapshot',
    };
    const milestoneReports = reports.filter(report => report.milestone === key).sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')) || String(b.id || '').localeCompare(String(a.id || '')));
    const latest = milestoneReports[0] || null;
    const latestReported = latest ? {
      accepted: Number(latest.accepted), total: Number(latest.total), occurredAt: latest.occurredAt || null,
      sourceUrl: latest.sourceUrl || null, sourceId: latest.sourceId || null, title: latest.title || null,
      basis: latest.basis || 'reported_progress', summary: latest.summary || null,
    } : null;
    const differences = [];
    if (latestReported) {
      if (latestReported.accepted !== documented.accepted) differences.push({kind: 'accepted_count_mismatch', documented: documented.accepted, reported: latestReported.accepted});
      if (latestReported.total !== documented.total) differences.push({kind: 'total_count_mismatch', documented: documented.total, reported: latestReported.total});
    }
    const agreement = latestReported ? differences.length === 0 : null;
    const entry = {milestone: key, documented, latestReported, agreement, differences, status: latestReported ? (agreement ? 'documented_matches_latest_report' : 'documented_reported_discrepancy') : 'no_matching_status_report'};
    entries.push(entry);
    if (differences.length) discrepancies.push({milestone: key, documented, latestReported, differences});
  }
  return {
    policy: 'Ledger work-item rows are the documented count. Latest status reports are preserved separately and mismatches are disclosed without silently overwriting either side. Historical comments distinguish locally accepted counts from published ledger counts; unsynchronized later acceptances cannot be verified from the local snapshot.',
    milestones: entries, discrepancies,
  };
}

export function canonicalOperationalState({revision, generatedAt = null, activeCandidate = null, work = null, release = null, packages = [], recordedOwnerApproval = null, verification = null, completionEvidenceReconciliation = null, workCountReconciliation = null, freshness = null} = {}) {
  return {
    contractVersion: 1,
    revision: revision || null,
    generatedAt,
    activeCandidate: activeCandidate ? {
      revision: activeCandidate.revision || null, tree: activeCandidate.tree || activeCandidate.treeSha || null,
      branch: activeCandidate.branch || null, exactCandidateVerification: activeCandidate.exactCandidateVerification || activeCandidate.verification || 'unknown',
      publicReleaseReady: false, publicReleaseBlockedReason: activeCandidate.publicReleaseBlockedReason || null,
      confirmedBlockingDefect: activeCandidate.confirmedBlockingDefect === true,
      packagedPrivately: activeCandidate.packagedPrivately === true,
      sourceUrl: activeCandidate.sourceUrl || null,
    } : null,
    work: work || null,
    release: release || {verdict: 'public_release_not_ready', publicReleaseReady: false, releaseReady: false, primaryOpenBlockers: null, independentProductBlockers: null, resolvedOrHistoricalBlockers: null, recordsTotal: null, conflictingDuplicateGroups: null},
    packages: arr(packages).map(p => ({
      name: p.name || null, sha256: p.sha256 || null, sourceRevision: p.sourceRevision || null,
      artifactKind: p.artifactKind || null, nonFinal: p.nonFinal === true,
      transferExactMatch: p.transferExactMatch === true,
      transferMismatch: p.transferMismatch === true,
      transferState: p.transferState || (p.transferExactMatch === true ? 'exact_match' : (p.transferMismatch ? 'mismatch' : 'not_confirmed')),
      complianceOutcome: p.complianceOutcome || null, executionResult: p.executionResult || null,
      closedForFurtherExecution: p.closedForFurtherExecution === true,
      sourceUrl: p.sourceUrl || null,
    })).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')) || String(a.sha256 || '').localeCompare(String(b.sha256 || ''))),
    recordedOwnerApproval,
    verification: verification || null,
    completionEvidenceReconciliation: completionEvidenceReconciliation || null,
    workCountReconciliation: workCountReconciliation || null,
    sources: freshness ? {
      status: freshness.status || null,
      localSnapshotRevision: freshness.localSnapshotRevision || revision || null,
      upstreamCheckedRecently: freshness.distinctions?.upstreamCheckedRecently === true,
      upstreamChangedRecently: freshness.distinctions?.upstreamChangedRecently === true,
      upstreamValidatedUnchanged: freshness.distinctions?.upstreamValidatedUnchanged === true,
      unprocessedEvidenceCount: freshness.unprocessedEvidenceCount ?? null,
      requiredUnprocessedEvidenceCount: freshness.requiredUnprocessedEvidenceCount ?? null,
      optionalUnprocessedEvidenceCount: freshness.optionalUnprocessedEvidenceCount ?? null,
      pendingReconciliation: freshness.pendingReconciliation === true,
      staleOrUncheckedSources: freshness.staleOrUncheckedSources || [],
      missingOrInaccessibleSources: freshness.missingOrInaccessibleSources || [],
      policy: freshness.policy || null,
    } : null,
  };
}

export function buildOperationalStateSnapshot(ctx, {applicability = null, completeness = null, freshness = null, acceptedCounts = null} = {}) {
  const active = applicability?.activeCandidate || null;
  const work = summarizeWorkState(ctx.entities, acceptedCounts || (completeness ? {
    acceptedWithLedgerAcceptanceEvidence: completeness.completionEvidenceReconciliation?.reportedAcceptedWithLedgerAcceptanceEvidence ?? null,
    acceptedWithLinkedVerification: completeness.completionEvidenceReconciliation?.linkedToVerificationResult ?? null,
    acceptedNotLinkedToVerification: completeness.completionEvidenceReconciliation?.notLinkedToVerificationEntity ?? null,
    acceptedWithResidualOpenChecks: completeness.completionEvidenceReconciliation?.reportedAcceptedWithResidualOpenChecks ?? null,
  } : null));
  return canonicalOperationalState({
    revision: ctx.revision || null, generatedAt: new Date(ctx.now || Date.now()).toISOString(), activeCandidate: active,
    work, release: summarizeReleaseState(ctx, active),
    packages: summarizeObservedPackages(ctx.entities, active),
    recordedOwnerApproval: summarizeRecordedOwnerApproval(ctx),
    verification: summarizeVerificationState(ctx.entities),
    completionEvidenceReconciliation: completeness?.completionEvidenceReconciliation || null,
    workCountReconciliation: reconcileWorkCounts(ctx.entities, {...ctx.config, now: ctx.now}),
    freshness,
  });
}

export function operationalStateFromProjectionData(data, {freshness = null} = {}) {
  const counts = data.counts || {};
  const active = data.activeReleaseCandidate || null;
  return canonicalOperationalState({
    revision: data.source?.revision || null, generatedAt: data.projectionGeneratedAt || data.generatedAt || null,
    activeCandidate: active ? {
      revision: active.revision, tree: active.tree || active.treeSha || null, branch: active.branch || null,
      exactCandidateVerification: data.releaseReadiness?.activeCandidateVerification || active.verificationStatus || 'unknown',
      publicReleaseReady: false, publicReleaseBlockedReason: active.publicReleaseBlockedReason || active.blockingReason || null,
      confirmedBlockingDefect: active.confirmedBlockingDefect === true, packagedPrivately: active.packagedPrivately === true, sourceUrl: active.sourceUrl || null,
    } : null,
    work: {
      total: counts.workPackages ?? null,
      unfinished: counts.unfinishedWorkPackages ?? null,
      inProgress: counts.inProgressWorkPackages ?? null,
      completed: counts.completedWorkPackages ?? null,
      reportedCompleteOnly: counts.reportedCompleteOnlyWorkPackages ?? null,
      acceptedWithLedgerAcceptanceEvidence: counts.acceptedWithLedgerAcceptanceEvidenceWorkPackages ?? counts.acceptedWithLedgerAcceptanceEvidence ?? null,
      acceptedWithLinkedVerification: counts.acceptedWithLinkedVerificationWorkPackages ?? counts.acceptedWithLinkedVerification ?? null,
      acceptedNotLinkedToVerificationEntity: counts.acceptedNotLinkedToVerificationEntityWorkPackages ?? counts.acceptedNotLinkedToVerification ?? null,
      acceptedWithResidualOpenChecks: counts.acceptedWithResidualOpenChecksWorkPackages ?? counts.acceptedWithResidualOpenChecks ?? null,
    },
    release: {
      verdict: 'public_release_not_ready', publicReleaseReady: false, releaseReady: false,
      recordsTotal: counts.releaseBlockers ?? null,
      primaryOpenBlockers: counts.primaryOpenReleaseBlockers ?? null,
      independentProductBlockers: counts.independentProductBlockers ?? null,
      resolvedOrHistoricalBlockers: counts.resolvedReleaseBlockers ?? null,
      conflictingDuplicateGroups: counts.conflictingReleaseBlockerGroups ?? null,
    },
    packages: data.observedPackages || [],
    recordedOwnerApproval: data.recordedOwnerApproval || null,
    verification: data.verificationState || summarizeVerificationState({verification_request: data.verificationRequestsRaw || [], verification: data.verificationOutcomesRaw || []}),
    completionEvidenceReconciliation: data.completionEvidenceReconciliation || null,
    workCountReconciliation: data.workCountReconciliation || null,
    freshness,
  });
}
