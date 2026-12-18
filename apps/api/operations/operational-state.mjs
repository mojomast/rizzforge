// Shared canonical operational-state snapshot used to verify that coordinate,
// complete, sources, investigate, Observed Board and release dashboard all
// represent the same underlying observed state. Pure, read-only and generic.
import {classifyReleaseBlocker} from './operational-entities.mjs';

const arr = value => Array.isArray(value) ? value : [];
const uniq = values => [...new Set(values.filter(Boolean))];

export function summarizeObservedPackages(entities = {}, activeCandidate = null) {
  const map = new Map();
  const keyFor = (name, sha) => sha ? `sha:${String(sha).toLowerCase()}` : `name:${String(name || '').toLowerCase()}`;
  const baseEntry = (name, sha) => ({
    name, sha256: sha || null, sourceRevision: null,
    artifactKind: 'observed_artifact',
    nonFinal: /eval|input|non[- ]final|rebuild/i.test(`${name || ''}`),
    transferExactMatch: false, transferMismatch: false, complianceOutcome: null, scopedComplianceOutcome: null,
    executionResult: null, packageFullyCompliant: null, sourceRevisionSource: null,
    closedForFurtherExecution: false, closedScopes: [], sourceUrl: null, sourceCommentIds: [], verificationRuns: [],
  });
  for (const artifact of arr(entities.release_artifact)) {
    const name = artifact.name || artifact.id || null;
    const sha = artifact.sha256 || null;
    const key = keyFor(name, sha);
    if (!name && !sha) continue;
    map.set(key, {...baseEntry(name, sha), sourceRevision: artifact.revision || null, sourceRevisionSource: artifact.revision ? 'artifact' : null, artifactKind: artifact.kind || (artifact.distribution ? `private_${artifact.distribution}` : 'observed_artifact'), nonFinal: /eval|input|non[- ]final|rebuild/i.test(`${name || ''} ${artifact.kind || ''}`), sourceUrl: artifact.sourceUrl || null});
  }
  const subjects = arr(entities.actionable_subject).slice().sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')) || String(a.commentId || '').localeCompare(String(b.commentId || '')));
  for (const subject of subjects) {
    if (!['artifact_transfer', 'verification_assessment', 'verification_request_and_assembly'].includes(subject.action)) continue;
    const zipNames = arr(subject.artifactNames).filter(name => /\.(?:zip|tar\.gz|tgz|7z)$/i.test(String(name)));
    const sha = subject.artifactSha256 || null;
    const primaryName = zipNames[0] || null;
    const artifactRevision = subject.artifactRevision || null;
    let entry = null;
    if (sha) entry = map.get(keyFor(null, sha)) || null;
    if (!entry && primaryName) entry = [...map.values()].find(item => String(item.name || '').toLowerCase() === String(primaryName).toLowerCase()) || null;
    if (!entry && !sha && !primaryName && artifactRevision) entry = [...map.values()].find(item => item.sourceRevision && (String(item.sourceRevision).startsWith(String(artifactRevision).slice(0, 8)) || String(artifactRevision).startsWith(String(item.sourceRevision).slice(0, 8)))) || null;
    // A package row requires an observed package/artifact name. A bare digest
    // in triage prose (for example a debug executable hash) is preserved on the
    // actionable subject as evidence, but must not fabricate an unnamed package.
    if (!entry && !primaryName) continue;
    if (!entry) {
      const key = keyFor(primaryName, sha);
      entry = {
        ...baseEntry(primaryName, sha),
        sourceRevision: artifactRevision || subject.targetRevision || null,
        sourceRevisionSource: artifactRevision ? 'artifactRevision' : (subject.targetRevision ? 'targetRevision' : null),
        artifactKind: subject.nonFinal ? 'evaluation_or_input_package' : 'reported_transfer_package',
        nonFinal: subject.nonFinal === true || /eval|input|non[- ]final/i.test(primaryName || ''),
        sourceUrl: subject.sourceUrl || null,
      };
      map.set(key, entry);
    }
    if (subject.commentId) entry.sourceCommentIds = uniq([...entry.sourceCommentIds, subject.commentId]);
    if (!entry.sha256 && sha) entry.sha256 = sha;
    if (!entry.name && primaryName) entry.name = primaryName;
    const directArtifactObservation = subject.action === 'artifact_transfer' || subject.action === 'verification_assessment';
    if (directArtifactObservation && artifactRevision && (primaryName || sha)) {
      const existing = entry.sourceRevision || '';
      const incoming = artifactRevision;
      const related = existing && incoming && (String(existing).startsWith(String(incoming)) || String(incoming).startsWith(String(existing)));
      if (!existing || entry.sourceRevisionSource !== 'artifactRevision' || related) {
        entry.sourceRevision = related ? (String(incoming).length > String(existing).length ? incoming : existing) : (String(incoming).length === 40 || !existing ? incoming : existing);
      }
      entry.sourceRevisionSource = 'artifactRevision';
    } else if (directArtifactObservation && !entry.sourceRevision && subject.targetRevision && (primaryName || sha)) {
      entry.sourceRevision = subject.targetRevision;
      entry.sourceRevisionSource = 'targetRevision';
    }
    if (directArtifactObservation && subject.nonFinal === true) entry.nonFinal = true;
    if (/eval|input|non[- ]final/i.test(`${entry.name || ''} ${primaryName || ''}`)) entry.nonFinal = true;
    if (subject.transfer?.exactMatch === true) entry.transferExactMatch = true;
    if (subject.transfer?.mismatch === true) entry.transferMismatch = true;
    if (directArtifactObservation && subject.complianceOutcome) {
      entry.complianceOutcome = subject.complianceOutcome;
      entry.scopedComplianceOutcome = subject.complianceOutcome;
    }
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
    const run = subject.verificationRun;
    const hasRunSignal = Boolean(run && directArtifactObservation && (
      run.verifierRevision || arr(run.failedChecks).length || arr(run.passedChecks).length ||
      run.rawCentralDirectoryCheck || run.containerDefect ||
      arr(run.testOutcomes).length || arr(subject.testOutcomes).length ||
      (subject.action === 'verification_assessment' && ['passed', 'failed', 'partial', 'blocked'].includes(String(run.result || subject.result || '').toLowerCase()))
    ));
    if (hasRunSignal) {
      entry.verificationRuns.push({
        commentId: subject.commentId || null, occurredAt: subject.occurredAt || null,
        verifierRevision: run.verifierRevision || null,
        result: run.result || subject.result || 'observed',
        counts: run.counts || arr(run.testOutcomes).at(-1) || arr(subject.testOutcomes).at(-1) || null,
        testOutcomes: arr(run.testOutcomes || subject.testOutcomes),
        passedChecks: arr(run.passedChecks), failedChecks: arr(run.failedChecks),
        failedScopeDetail: run.failedScopeDetail || null,
        containerDefect: run.containerDefect || null,
        rawCentralDirectoryCheck: run.rawCentralDirectoryCheck === true,
        supersedesPriorVerifiedResults: run.supersedesPriorVerifiedResults === true,
        limitations: arr(run.limitations), sourceUrl: subject.sourceUrl || null,
      });
    }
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
  // Reconcile multiple verifier runs for the same exact artifact. The newest
  // run supersedes earlier overall passes while preserving unaffected scoped
  // checks and all historical evidence.
  for (const entry of map.values()) {
    const runs = uniqByRuns(entry.verificationRuns);
    delete entry.verificationRuns;
    if (!runs.length) continue;
    const latest = runs[runs.length - 1];
    const historical = runs.slice(0, -1).map(run => ({
      ...run, superseded: true,
      status: 'historical_superseded_by_newer_verifier_capability', supersededByCommentId: latest.commentId,
    }));
    const failedScopes = uniq(latest.failedChecks);
    const unaffected = uniq([...latest.passedChecks, ...historical.flatMap(run => run.passedChecks)]).filter(check => !failedScopes.includes(check));
    const latestFailed = failedScopes.length > 0 || ['failed', 'partial', 'blocked'].includes(String(latest.result).toLowerCase());
    entry.currentVerificationRun = {
      commentId: latest.commentId, occurredAt: latest.occurredAt, verifierRevision: latest.verifierRevision,
      result: latest.result, overallPass: latest.result === 'passed' && failedScopes.length === 0,
      counts: latest.counts, testOutcomes: latest.testOutcomes, failedChecks: latest.failedChecks,
      failedScopeDetail: latest.failedScopeDetail, containerDefect: latest.containerDefect,
      rawCentralDirectoryCheck: latest.rawCentralDirectoryCheck, limitations: latest.limitations,
      sourceUrl: latest.sourceUrl,
    };
    entry.historicalVerificationRuns = historical;
    entry.failedScopes = failedScopes;
    entry.unaffectedScopedChecks = unaffected;
    entry.supersededOverallPass = historical.some(run => run.result === 'passed') && latestFailed;
    entry.verifierRevision = latest.verifierRevision || null;
    if (latest.sourceUrl) entry.sourceUrl = latest.sourceUrl;
    if (latestFailed) {
      entry.executionResult = 'failed_or_partial';
      if (failedScopes.some(check => /archive|notice|compliance|audit|pack|integrity|license/i.test(check))) entry.complianceOutcome = 'failed_or_blocker';
      entry.packageFullyCompliant = false;
    } else if (latest.result === 'passed' || unaffected.length) {
      entry.executionResult = entry.executionResult === 'failed_or_partial' && latest.result === 'passed' && !failedScopes.length ? 'passed' : (latest.result === 'passed' ? 'passed' : entry.executionResult);
      entry.packageFullyCompliant = entry.complianceOutcome === 'failed_or_blocker' ? false : (latest.result === 'passed' ? true : entry.packageFullyCompliant);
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
      scopedComplianceOutcome: item.scopedComplianceOutcome || null,
      executionResult: item.executionResult || null,
      packageFullyCompliant: item.packageFullyCompliant ?? null,
      verifierRevision: item.verifierRevision || null,
      currentVerificationRun: item.currentVerificationRun || null,
      historicalVerificationRuns: item.historicalVerificationRuns || [],
      failedScopes: item.failedScopes || [],
      unaffectedScopedChecks: item.unaffectedScopedChecks || [],
      supersededOverallPass: item.supersededOverallPass === true,
      closedForFurtherExecution: item.closedForFurtherExecution === true,
      closedScopes: item.closedScopes.slice(0, 4), sourceUrl: item.sourceUrl || null,
      sourceCommentIds: item.sourceCommentIds,
    }))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')) || String(a.sha256 || '').localeCompare(String(b.sha256 || '')));
}
function uniqByRuns(runs = []) {
  const byKey = new Map();
  for (const run of runs) {
    const key = `${run.commentId || ''}|${run.verifierRevision || ''}|${run.occurredAt || ''}`;
    if (!byKey.has(key)) byKey.set(key, run);
  }
  return [...byKey.values()].sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')) || String(a.commentId || '').localeCompare(String(b.commentId || '')));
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
  const documentClaims = arr(entities.document_acceptance_claim);
  const documents = arr(entities.document);
  const milestoneKeys = uniq([
    ...arr(config?.milestones).map(item => item.key),
    ...work.map(item => item.milestone).filter(Boolean),
    ...reports.map(report => report.milestone).filter(Boolean),
  ]);
  const ledgerDocPath = arr(config?.repositories).flatMap(repo => arr(repo.documents)).find(doc => doc.kind === 'ledger-markdown')?.path || null;
  const entries = [];
  const discrepancies = [];
  const reportedCampaignTotals = [];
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
      authority: 'published_ledger_rows_in_synchronized_snapshot',
      scope: 'milestone work-item rows (documented state)',
    };
    const reportedSources = [];
    for (const report of reports.filter(report => report.milestone === key)) {
      reportedSources.push({
        kind: 'reported_status', accepted: Number(report.accepted), total: Number(report.total),
        occurredAt: report.occurredAt || null, sourceUrl: report.sourceUrl || null, sourceId: report.sourceId || null,
        title: report.title || null, basis: report.basis || 'reported_progress', summary: report.summary || null,
      });
    }
    for (const claim of documentClaims) {
      for (const total of arr(claim.formalTotals)) {
        if (String(total.scope || '').toLowerCase() === 'campaign') {
          reportedCampaignTotals.push({accepted: total.accepted, total: total.total, occurredAt: claim.committedAt || claim.observedAt || null, sourcePath: claim.sourcePath || null, sourceRefSha: claim.sourceRefSha || null, sourceUrl: claim.sourceUrl || null, excerpt: total.text || null});
          continue;
        }
        if (String(total.scope || '').toLowerCase() !== String(key).toLowerCase()) continue;
        const working = arr(claim.referencedLedgers)[0] || null;
        const workingRevision = working?.revision || null;
        const workingAvailable = Boolean(workingRevision && documents.some(doc => String(doc.refSha || '').toLowerCase().startsWith(String(workingRevision).toLowerCase()) && (!ledgerDocPath || doc.path === ledgerDocPath)));
        const candidateItems = items.filter(item => !['accepted', 'completed', 'done'].includes(String(item.state || '').toLowerCase()) && arr(claim.candidateAdditionalIdentifiers).some(identifier => [item.cardId, item.taskId, item.id].filter(Boolean).some(ref => String(ref) === identifier || String(ref).endsWith(`:${identifier}`)))).map(item => ({cardId: item.cardId || null, taskId: item.taskId || null, title: item.title || null, publishedState: item.state || null, sourceRefSha: documented.sourceRefSha}));
        reportedSources.push({
          kind: 'document_acceptance_claim', accepted: Number(total.accepted), total: Number(total.total),
          occurredAt: claim.committedAt || claim.observedAt || null,
          sourceUrl: claim.sourceUrl || null, sourceId: claim.id || null, sourcePath: claim.sourcePath || null, sourceRefSha: claim.sourceRefSha || null,
          title: claim.excerpt || null, basis: claim.sourceRefSha ? 'published_engineering_handoff_document' : 'documented_handoff_claim',
          summary: claim.excerpt || total.text || null,
          authority: claim.authoritative === false ? 'published_handoff_document_claim' : 'published_engineering_handoff_document',
          scope: 'reported formal acceptance totals and referenced working-ledger revision; not a substitute for independently enumerating the working revision',
          workingLedger: working ? {revision: workingRevision, qualifier: working.qualifier || null, treeSha: working.treeSha || null, rowCount: working.rowCount ?? null, stateBreakdown: working.stateBreakdown || {}, available: workingAvailable, availabilityReason: workingAvailable ? 'referenced revision document is present in synchronized evidence' : 'referenced working-ledger commit/document is not present in synchronized read-only evidence; unavailable for independent verification', sourcePath: ledgerDocPath} : null,
          candidateAdditionalIdentifiers: arr(claim.candidateAdditionalIdentifiers), candidateAdditionalAcceptanceItems: candidateItems,
        });
      }
    }
    reportedSources.sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')) || String(b.sourceId || '').localeCompare(String(a.sourceId || '')));
    const latestReported = reportedSources[0] || null;
    const differences = [];
    if (latestReported) {
      if (latestReported.accepted !== documented.accepted) differences.push({kind: 'accepted_count_mismatch', documented: documented.accepted, reported: latestReported.accepted});
      if (latestReported.total !== documented.total) differences.push({kind: 'total_count_mismatch', documented: documented.total, reported: latestReported.total});
      const additionalCount = Math.max(0, latestReported.accepted - documented.accepted);
      if (additionalCount > 0) {
        if (arr(latestReported.candidateAdditionalAcceptanceItems).length) {
          for (const item of arr(latestReported.candidateAdditionalAcceptanceItems)) differences.push({kind: 'reported_additional_acceptance', countDelta: additionalCount, cardId: item.cardId, taskId: item.taskId, publishedState: item.publishedState, reportedRevision: latestReported.workingLedger?.revision || null, underlyingRevisionAvailable: latestReported.workingLedger?.available ?? null});
        } else {
          differences.push({kind: 'reported_additional_acceptance', countDelta: additionalCount, candidatePublishedStates: [], reportedRevision: latestReported.workingLedger?.revision || null, underlyingRevisionAvailable: latestReported.workingLedger?.available ?? null});
        }
      }
    }
    const agreement = latestReported ? differences.length === 0 : null;
    const workingUnavailable = Boolean(latestReported?.workingLedger && latestReported.workingLedger.available === false);
    const entry = {
      milestone: key, documented, latestReported, reportedSources: reportedSources.slice(0, 8), agreement, differences,
      reportedAdditionalAcceptance: latestReported ? Math.max(0, latestReported.accepted - documented.accepted) : 0,
      candidateAdditionalAcceptanceItems: latestReported?.candidateAdditionalAcceptanceItems || [],
      underlyingWorkingRevision: latestReported?.workingLedger ? {revision: latestReported.workingLedger.revision, qualifier: latestReported.workingLedger.qualifier || null, treeSha: latestReported.workingLedger.treeSha, available: latestReported.workingLedger.available, reason: latestReported.workingLedger.availabilityReason, rowCount: latestReported.workingLedger.rowCount, stateBreakdown: latestReported.workingLedger.stateBreakdown, reportedBySourcePath: latestReported.sourcePath || null, reportedBySourceRefSha: latestReported.sourceRefSha || null, reportedBySourceUrl: latestReported.sourceUrl || null} : null,
      status: !latestReported ? 'no_matching_status_report' : agreement ? 'documented_matches_latest_report' : workingUnavailable ? 'documented_reported_discrepancy_working_revision_unavailable' : 'documented_reported_discrepancy',
    };
    entries.push(entry);
    if (differences.length) discrepancies.push({milestone: key, documented, latestReported, differences, reportedAdditionalAcceptance: entry.reportedAdditionalAcceptance, candidateAdditionalAcceptanceItems: entry.candidateAdditionalAcceptanceItems, underlyingWorkingRevision: entry.underlyingWorkingRevision});
  }
  return {
    policy: 'Published ledger work-item rows are the documented count. Latest status/comments and newer engineering-handoff documents are preserved separately with source revisions/scope; discrepancies, additional reported acceptances and unavailable underlying working revisions are disclosed without silently overwriting either side. Historical comments distinguish locally accepted counts from published ledger counts; unsynchronized later acceptances cannot be verified from the local snapshot.',
    milestones: entries, discrepancies,
    reportedCampaignTotals: [...new Map(reportedCampaignTotals.map(item => [`${item.accepted}/${item.total}|${item.sourceRefSha || ''}`, item])).values()].slice(0, 6),
  };
}

export function formatWorkCountReconciliation(workCountReconciliation) {
  const milestones = arr(workCountReconciliation?.milestones).filter(m => m.documented.total > 0 || m.latestReported);
  return milestones.map(m => {
    const ledger = `${m.milestone}: ledger ${m.documented.accepted}/${m.documented.total}${m.documented.sourceRefSha ? ` @${String(m.documented.sourceRefSha).slice(0, 10)}` : ''}`;
    if (!m.latestReported) return `${ledger}; latest report none (no matching report)`;
    const latest = m.latestReported;
    const where = latest.sourcePath ? ` from ${latest.sourcePath}${latest.sourceRefSha ? `@${String(latest.sourceRefSha).slice(0, 10)}` : ''}` : (latest.sourceRefSha ? ` @${String(latest.sourceRefSha).slice(0, 10)}` : '');
    const state = m.agreement === true ? 'agrees' : m.agreement === false ? 'DISCREPANCY' : 'no matching report';
    const delta = m.reportedAdditionalAcceptance > 0
      ? `; reported additional acceptance=${m.reportedAdditionalAcceptance}${arr(m.candidateAdditionalAcceptanceItems).length ? ` [${arr(m.candidateAdditionalAcceptanceItems).map(item => `${[item.cardId, item.taskId].filter(Boolean).join('/') || 'candidate'} in published ledger: ${item.publishedState || 'unknown'}`).join(', ')}]` : ''}`
      : '';
    const working = m.underlyingWorkingRevision
      ? `; working ledger ${String(m.underlyingWorkingRevision.revision || 'unknown').slice(0, 10)} ${m.underlyingWorkingRevision.available === true ? 'available' : 'UNAVAILABLE for independent verification'}`
      : '';
    return `${ledger}; latest report ${latest.accepted}/${latest.total}${where} (${state})${delta}${working}`;
  }).join('; ');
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
      complianceOutcome: p.complianceOutcome || null, scopedComplianceOutcome: p.scopedComplianceOutcome || null,
      executionResult: p.executionResult || null, packageFullyCompliant: p.packageFullyCompliant ?? null,
      verifierRevision: p.verifierRevision || p.currentVerificationRun?.verifierRevision || null,
      currentVerificationRun: p.currentVerificationRun || null,
      historicalVerificationRuns: p.historicalVerificationRuns || [],
      failedScopes: p.failedScopes || [], unaffectedScopedChecks: p.unaffectedScopedChecks || [],
      supersededOverallPass: p.supersededOverallPass === true,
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
