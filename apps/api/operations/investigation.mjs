// Deterministic bounded investigation planner. Reads materialized state and
// cached evidence first; only when a gap cannot be resolved locally and the
// relevant source has not been checked recently does it recommend a bounded,
// targeted GET-only refresh through the existing operations worker. No LLM,
// no recursive requests and no GitHub writes.

const arr = value => Array.isArray(value) ? value : [];
const uniq = values => [...new Set(values.filter(Boolean))];
const norm = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const tokens = value => uniq(norm(value).split(' ').filter(t => t.length >= 4 || /^\d{2,}$/.test(t)));

export function investigationBudgets(input = {}, config = null) {
  const cfg = config?.investigation || {};
  const maxTargets = Math.min(8, Math.max(1, Math.floor(Number(input.maxTargets ?? cfg.maxTargets ?? 4) || 4)));
  const maxSeconds = Math.min(60, Math.max(1, Math.floor(Number(input.maxSeconds ?? cfg.maxSeconds ?? 15) || 15)));
  const maxRequests = Math.min(20, Math.max(1, Math.floor(Number(input.maxRequests ?? cfg.maxRequests ?? 8) || 8)));
  return {maxTargets, maxSeconds, maxRequests, maxDepth: 1, recursive: false, allowWrites: false};
}

export function planInvestigation(ctx, {role = null, question = null, anchor = null, freshness = null, completeness = null, prioritization = null, budgets = {}, offset = 0, limit = 30} = {}) {
  const limits = investigationBudgets(budgets, ctx.config);
  const pageOffset = Math.max(0, Math.floor(Number(offset) || 0));
  const pageLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 30)));
  const subjects = arr(ctx.entities?.actionable_subject);
  const findings = arr(ctx.findings);
  const verifications = arr(ctx.entities?.verification);
  const requests = arr(ctx.entities?.verification_request);
  const documentClaims = arr(ctx.entities?.document_acceptance_claim);
  const queryTokens = tokens(`${question || ''} ${anchor || ''}`);
  const anchorText = String(anchor || '').trim();
  const matches = [];
  const matchesText = (value) => {
    const text = String(value || '');
    if (!anchorText && !queryTokens.length) return Boolean(role);
    if (anchorText) {
      const digits = anchorText.replace(/^#/, '').replace(/^.*issuecomment-/, '');
      if (/^\d{4,}$/.test(digits) && text.includes(digits)) return true;
      if (text.toLowerCase().includes(anchorText.toLowerCase())) return true;
      if (/^[0-9a-f]{7,40}$/i.test(anchorText) && text.toLowerCase().includes(anchorText.toLowerCase())) return true;
    }
    if (!queryTokens.length) return false;
    const hay = norm(text);
    return queryTokens.filter(tok => hay.includes(tok)).length >= Math.max(1, Math.ceil(queryTokens.length / 2));
  };
  for (const subject of subjects) {
    const run = subject.verificationRun || null;
    const hay = `${subject.commentId || ''} ${subject.targetRevision || ''} ${subject.artifactRevision || ''} ${subject.targetBranch || ''} ${subject.artifactSha256 || ''} ${(subject.artifactNames || []).join(' ')} ${subject.whatChanged || ''} ${subject.requestedAction || ''} ${(subject.affectedRoleKeys || []).join(' ')} ${run?.verifierRevision || ''} ${arr(run?.failedChecks).join(' ')} ${arr(run?.passedChecks).join(' ')} ${run?.failedScopeDetail || ''}`;
    if ((subject.actionable && (!anchorText && !queryTokens.length ? (!role || (subject.affectedRoleKeys || []).includes(role)) : matchesText(hay))) || (subject.affectedRoleKeys || []).includes(role) && !anchorText && !queryTokens.length) {
      matches.push({kind: 'actionable_subject', id: subject.id, commentId: subject.commentId, action: subject.action, title: subject.whatChanged, summary: [subject.requestedAction, subject.result, subject.complianceOutcome, run?.verifierRevision ? `verifier=${run.verifierRevision}` : null, arr(run?.failedChecks).length ? `failed scopes=${arr(run.failedChecks).join(',')}` : null].filter(Boolean).join('; '), sourceUrl: subject.sourceUrl, occurredAt: subject.occurredAt, targetRevision: subject.targetRevision, artifactRevision: subject.artifactRevision || null, artifactSha256: subject.artifactSha256, closedAssessment: subject.closedAssessment === true, confidence: subject.confidence});
    }
  }
  for (const claim of documentClaims) {
    const hay = `${claim.id || ''} ${claim.sourcePath || ''} ${claim.sourceRef || ''} ${claim.sourceRefSha || ''} ${claim.excerpt || ''} ${(claim.formalTotals || []).map(total => `${total.accepted}/${total.total} ${total.scope}`).join(' ')} ${(claim.referencedLedgers || []).map(ledger => `${ledger.qualifier || ''} ${ledger.revision || ''} ${ledger.treeSha || ''} ${JSON.stringify(ledger.stateBreakdown || {})}`).join(' ')} ${(claim.candidateAdditionalIdentifiers || []).join(' ')} ${(claim.additionalAcceptanceMentions || []).map(item => item.text || '').join(' ')}`;
    if ((anchorText || queryTokens.length) && matchesText(hay)) {
      matches.push({kind: 'document_acceptance_claim', id: claim.id, title: claim.sourcePath || 'Cross-document acceptance claim', summary: `${(claim.formalTotals || []).map(total => `${total.scope} ${total.accepted}/${total.total}`).join('; ')}${claim.referencedLedgers?.[0] ? `; ${claim.referencedLedgers[0].qualifier || ''} ledger ${claim.referencedLedgers[0].revision}` : ''}`, sourceUrl: claim.sourceUrl || null, occurredAt: claim.committedAt || claim.observedAt || null, sourcePath: claim.sourcePath || null, sourceRefSha: claim.sourceRefSha || null, referencedLedgers: claim.referencedLedgers || [], candidateAdditionalIdentifiers: claim.candidateAdditionalIdentifiers || [], confidence: claim.confidence});
    }
  }
  for (const finding of findings) {
    if (matchesText(`${finding.id} ${finding.title} ${finding.summary} ${finding.subjectKey}`)) matches.push({kind: 'finding', id: finding.id, title: finding.title, summary: finding.summary, state: finding.state, sourceUrl: finding.evidence?.[0]?.url || null, occurredAt: finding.lastReconciledAt || finding.firstObservedAt, confidence: finding.confidence});
  }
  for (const verification of verifications) {
    if (matchesText(`${verification.id} ${verification.title} ${verification.excerpt || ''} ${verification.primaryRevision || verification.sourceRevision || ''} ${verification.source?.url || ''}`)) matches.push({kind: 'verification', id: verification.id, title: verification.title, result: verification.result, platform: verification.platform, occurredAt: verification.occurredAt, sourceUrl: verification.source?.url || null, confidence: verification.confidence});
  }
  for (const request of requests) {
    if (matchesText(`${request.id} ${request.title} ${request.summary || ''} ${request.primaryRevision || ''} ${request.source?.url || ''}`)) matches.push({kind: 'verification_request', id: request.id, title: request.title, status: request.status, isClaim: request.isClaim === true, sourceUrl: request.source?.url || null, occurredAt: request.requestedAt || request.claimedAt, targetRoleKey: request.targetRoleKey || request.ownerRoleKey || null});
  }
  if (prioritization && !anchorText && !queryTokens.length) {
    const prioritizedEvidence = [
      ...arr(prioritization.recommendedActions).map(action => ({
        kind: 'prioritized_action', id: action.obligationId, rank: action.rank, title: action.action,
        summary: [action.category, action.receiverRoleKey ? `receiver=${action.receiverRoleKey}` : (action.receiverCandidates?.length ? `receiverCandidates=${action.receiverCandidates.join(',')}` : 'receiver=unresolved'), action.rationale].filter(Boolean).join('; '),
        sourceUrl: action.sourceUrl, commentId: action.commentId, occurredAt: action.sourceOccurredAt || null,
        classification: action.classification, receiverRoleKey: action.receiverRoleKey || null, receiverCandidates: action.receiverCandidates || [],
        receiverConfidence: action.receiverConfidence, primaryScope: action.primaryScope === true, independentProduct: action.independentProduct === true,
      })),
      ...arr(prioritization.confirmedBlockers).map(blocker => ({
        kind: 'confirmed_blocker', id: blocker.id, title: blocker.title, summary: [blocker.status, blocker.reason].filter(Boolean).join('; '),
        sourceUrl: blocker.sourceUrl, classification: blocker.classification, status: blocker.status,
      })),
    ];
    matches.length = 0;
    matches.push(...prioritizedEvidence);
  }
  const localEvidence = matches.slice(pageOffset, pageOffset + pageLimit);
  const prioritizedGaps = prioritization ? [
    ...arr(prioritization.confirmedBlockers).filter(item => item.classification === 'legitimately_unresolved').map(item => ({
      code: item.category || 'confirmed_blocker', severity: 'critical', subjectType: 'package', subjectId: item.id, title: item.title,
      whatMissing: item.reason, why: 'confirmed artifact/blocker evidence', roleKeys: item.receiverRoleKey ? [item.receiverRoleKey] : [],
      sourceUrl: item.sourceUrl || null, commentId: item.commentId || null, status: item.status, classification: item.classification,
    })),
    ...arr(prioritization.monitoringObligations).map(item => ({
      code: item.category || 'monitoring_obligation', severity: 'high', subjectType: 'evidence', subjectId: item.id, title: item.title,
      whatMissing: item.reason, why: item.category || 'monitoring obligation', roleKeys: item.receiverRoleKey ? [item.receiverRoleKey] : [],
      sourceUrl: item.sourceUrl || null, commentId: item.commentId || null, classification: item.classification,
    })),
    ...arr(prioritization.blockedObligations).map(item => ({
      code: item.category || 'blocked_obligation', severity: 'high', subjectType: 'evidence', subjectId: item.id, title: item.title,
      whatMissing: item.reason, why: item.category || 'blocked/release gate', roleKeys: item.receiverRoleKey ? [item.receiverRoleKey] : [],
      sourceUrl: item.sourceUrl || null, commentId: item.commentId || null, classification: item.classification,
    })),
    ...arr(prioritization.uncertainties).map(item => ({
      code: item.category || 'unresolved_uncertainty', severity: 'high', subjectType: item.kind === 'package_gap' ? 'package' : 'evidence', subjectId: item.id,
      title: item.title, whatMissing: item.reason, why: item.category || 'unresolved uncertainty', roleKeys: item.receiverRoleKey ? [item.receiverRoleKey] : [],
      sourceUrl: item.sourceUrl || null, commentId: item.commentId || null, classification: item.classification,
    })),
  ].slice(0, 80) : null;
  const gaps = prioritizedGaps ? prioritizedGaps : arr(completeness?.criticalOmissions).filter(gap => !role || !gap.roleKeys?.length || gap.roleKeys.includes(role));
  const relevantSources = new Map();
  for (const row of arr(freshness?.sources)) if (row.required) relevantSources.set(row.sourceName || row.sourceType || row.sourceKey, row);
  const targets = [];
  const allTargets = [];
  const limitations = [];
  const targetKeys = new Set();
  let targetsOmittedByBudget = 0;
  const addTarget = (target) => {
    const key = `${target.kind}|${target.sourceKey}|${target.commentId || ''}|${target.pullNumber || ''}|${target.reason || ''}`;
    if (targetKeys.has(key)) return false;
    targetKeys.add(key);
    allTargets.push({...target, dedupeKey: key});
    if (targets.length >= limits.maxTargets) { targetsOmittedByBudget += 1; return false; }
    targets.push(target); return true;
  };
  const repoConfig = ctx.config?.repositories?.[0] || null;
  const repoId = ctx.repository?.id || (repoConfig ? `${repoConfig.owner}/${repoConfig.name}` : null);
  for (const gap of gaps) {
    const relatedLocal = matches.some(e => (gap.commentId && e.commentId === gap.commentId) || (gap.subjectId && e.id === gap.subjectId) || (gap.subjectId && String(gap.subjectId).includes(String(e.commentId || '__none__'))));
    if (gap.subjectType === 'source') {
      const row = relevantSources.get(gap.subjectId);
      if (row && !row.checkedRecently) addTarget({kind: 'source_refresh', repository: repoId, sourceKey: row.sourceName || row.sourceType, reason: `source ${row.sourceName || row.sourceType} not checked recently (${row.upstreamChangeState}); bounded read-only refresh`});
      continue;
    }
    if (relatedLocal) continue;
    const commentId = gap.commentId || (/issuecomment-(\d+)/.exec(String(gap.sourceUrl || ''))?.[1] || null);
    const sourceKey = gap.subjectType === 'package' ? 'issue_comments' : (gap.subjectType === 'handoff' ? 'issue_comments' : (gap.subjectType === 'release_decision' ? 'issue_comments' : 'issue_comments'));
    const row = relevantSources.get(sourceKey) || relevantSources.get('pulls');
    const checkedRecently = row?.checkedRecently === true;
    if (checkedRecently) limitations.push({code: gap.code, subjectId: gap.subjectId, reason: `source ${sourceKey} was checked recently, but local materialized evidence lacks the exact supporting detail for ${gap.title || gap.code}; targeted read-only inspection of the exact thread/comment is required rather than a blind source refresh`});
    const exactUrl = gap.sourceUrl || null;
    const expectedInformation = gap.code === 'transfer_receipt' || /receipt|transfer|delivery/i.test(`${gap.code} ${gap.whatMissing || ''}`)
      ? 'delivery/receipt stage, sender/intermediary/intended receiver, receiver hash verification and artifact digest'
      : (gap.code === 'verification_execution_result' || /verification|verification_request|gate/i.test(`${gap.code} ${gap.whatMissing || ''}`))
        ? 'exact artifact/candidate identity, verification result, requested/passed/failed/skipped/unavailable scopes and verifier provenance'
        : 'the missing or conflicting fact, its applicability scope, current status and provenance';
    addTarget({kind: commentId || exactUrl ? 'targeted_evidence_inspection' : 'bounded_source_refresh', repository: repoId, sourceKey, commentId, pullNumber: null, sourceUrl: exactUrl, severity: gap.severity || 'high', reason: `${gap.code}: ${gap.whatMissing || gap.why || 'supporting evidence missing'}`.slice(0, 240), expectedInformation, requiresSourceRefresh: !checkedRecently, readOnly: true, requestBudget: 1});
  }
  // Stale required sources are always eligible for targeted source refresh when local evidence cannot establish currentness.
  for (const [name, row] of relevantSources) {
    if (!row.checkedRecently) addTarget({kind: 'source_refresh', repository: repoId, sourceKey: name, reason: `source ${name} not recently validated (${row.upstreamChangeState}); local snapshot unchanges do not establish upstream quietness`});
  }
  targets.sort((a, b) => ({critical: 0, high: 1, medium: 2}[a.severity] ?? 3) - ({critical: 0, high: 1, medium: 2}[b.severity] ?? 3) || String(a.sourceKey).localeCompare(String(b.sourceKey)) || String(a.commentId || '').localeCompare(String(b.commentId || '')) || String(a.reason).localeCompare(String(b.reason)));
  const limitedTargets = targets.slice(0, limits.maxTargets);
  const relevantGaps = gaps.filter(g => !anchorText && !queryTokens.length ? true : matchesText(`${g.subjectId} ${g.title} ${g.code} ${g.whatMissing}`));
  const status = limitedTargets.length ? (limitedTargets.some(t => t.requiresSourceRefresh !== false) ? 'targeted_refresh_recommended' : 'targeted_inspection_planned') : (gaps.length && limitations.length === gaps.length ? 'limited_evidence_unavailable' : (!gaps.length || localEvidence.length ? 'complete_from_local_evidence' : 'limited_evidence_unavailable'));
  const localEvidenceTotal = matches.length;
  const relevantGapsTotal = relevantGaps.length;
  const limitationsTotal = limitations.length;
  return {
    schemaVersion: 1, generatedAt: new Date(ctx.now || Date.now()).toISOString(), revision: ctx.revision || null,
    role: role || null, question: question || null, anchor: anchor || null,
    status, localEvidenceFirst: true, recursion: false, depth: 1,
    budgets: limits,
    steps: [
      {step: 1, action: 'read_materialized_operational_state', result: `revision ${ctx.revision || 'unknown'}; ${subjects.length} actionable subject(s), ${findings.length} finding(s), ${verifications.length} verification record(s)`},
      {step: 2, action: 'identify_obligations', result: `${gaps.length} role-relevant completeness gap(s)`},
      {step: 3, action: 'evaluate_local_evidence', result: `${localEvidence.length} local evidence item(s) matched; ${relevantGaps.length} gap(s) require assessment`},
      {step: 4, action: 'plan_bounded_remote_observation', result: limitedTargets.length ? `${limitedTargets.length} bounded GET-only target(s) queued; max ${limits.maxRequests} requests / ${limits.maxSeconds}s / depth 1` : 'no remote request required or safely supportable; limitations reported explicitly'},
      {step: 5, action: 'reconcile_and_report_uncertainty', result: 'reconciliation happens through the existing worker/reconcile path; remaining uncertainty is reported rather than inferred'},
    ],
    localEvidence,
    localEvidenceTotal,
    localEvidenceOffset: pageOffset,
    relevantGaps: relevantGaps.slice(0, 40),
    relevantGapsTotal,
    targets: limitedTargets,
    targetCount: limitedTargets.length,
    targetsPlanned: allTargets.length,
    targetsOmittedByBudget,
    limitations: limitations.slice(0, 20),
    limitationsTotal,
    overflow: {
      localEvidence: localEvidenceTotal > pageOffset + localEvidence.length ? {truncated: true, returned: localEvidence.length, total: localEvidenceTotal, offset: pageOffset, nextOffset: pageOffset + localEvidence.length, continuation: `/operations/investigate?${new URLSearchParams({ ...(role ? {role} : {}), ...(anchor ? {anchor} : {}), ...(question ? {question} : {}), offset: String(pageOffset + localEvidence.length), limit: String(pageLimit) }).toString()}`} : {truncated: false, returned: localEvidence.length, total: localEvidenceTotal, offset: pageOffset, nextOffset: null, continuation: null},
      relevantGaps: relevantGapsTotal > 40 ? {truncated: true, returned: 40, total: relevantGapsTotal, continuation: `/operations/completeness?${new URLSearchParams({ ...(role ? {role} : {}), section: 'criticalOmissions', offset: 40, limit: 40 }).toString()}`} : {truncated: false, returned: relevantGaps.length, total: relevantGapsTotal, continuation: null},
      limitations: limitationsTotal > 20 ? {truncated: true, returned: 20, total: limitationsTotal, continuation: `/operations/completeness?${new URLSearchParams({ ...(role ? {role} : {}), section: 'criticalOmissions', offset: 20, limit: 40 }).toString()}`} : {truncated: false, returned: limitations.length, total: limitationsTotal, continuation: null},
      targets: targetsOmittedByBudget > 0 ? {truncated: true, returned: limitedTargets.length, total: allTargets.length, omittedByBudget: targetsOmittedByBudget, continuation: null, note: `Increase --max-targets up to ${Math.max(8, limits.maxTargets)} or investigate narrowed anchors; bounded request budget was not exceeded.`} : {truncated: false, returned: limitedTargets.length, total: allTargets.length, omittedByBudget: 0, continuation: null},
    },
    uncertainties: [
      ...limitations.map(l => l.reason),
      ...(!limitedTargets.length && gaps.length ? ['No bounded read-only request can resolve the remaining gaps from the currently validated sources; do not assume missing facts are false.'] : []),
      ...(limitedTargets.length ? ['Targeted refresh results are not yet materialized until the existing read-only worker processes the request; re-run coordination/completeness afterwards.'] : []),
    ],
    ...(prioritization ? {
      prioritization: {
        counts: prioritization.counts,
        evidenceAvailability: prioritization.evidenceAvailability,
        topActions: arr(prioritization.recommendedActions).slice(0, 3),
        awaitingProcessing: prioritization.evidenceAvailability.optionalEnrichment.optionalUnprocessed > 0 ? {
          observations: prioritization.evidenceAvailability.optionalEnrichment.optionalUnprocessed,
          localOnly: true, remoteRefreshRequired: false,
          note: 'Optional enrichment is awaiting local reconciliation; it is not counted as unavailable evidence or as a reason to query remote GitHub.',
        } : null,
      },
      unnecessaryInvestigationTargets: [],
    } : {}),
    readOnly: true, noLlm: true, noRecursiveRequests: true,
    policy: 'Investigation expands local cached evidence first. Any remote expansion is a bounded, targeted, GET-only observation enqueued for the existing worker; nothing here mutates GitHub, assignments, cards or approvals.',
  };
}
