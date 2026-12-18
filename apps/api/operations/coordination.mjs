// Single compact deterministic coordination response ordered by decision need.
// Composes materialized Operations state, applicability, source freshness and
// completeness without new collection work or LLM inference.
import {buildEvidenceApplicability, projectChangeEntry} from './agent-intelligence.mjs';
import {readChangeLog, encodeChangeCursor, decodeChangeCursor} from './store.mjs';
import {buildSourceFreshness} from './source-freshness.mjs';
import {assessCompleteness} from './completeness.mjs';
import {buildOperationalStateSnapshot, formatWorkCountReconciliation, summarizeObservedPackages} from './operational-state.mjs';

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

  const canonicalPackages = summarizeObservedPackages(ctx.entities, active);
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
  const packageLimit = 8;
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
  const amendment = [...subjects].reverse().find(s => s.action === 'target_amendment');
  const recentRequests = subjects.filter(s => ['verification_request', 'verification_request_and_assembly', 'target_amendment'].includes(s.action)).slice(-6);
  const nextPin = {
    nextExpectedRevision: amendment?.targetRevision || recentRequests.find(r => r.action !== 'target_amendment' && r.targetRevision)?.targetRevision || null,
    targetBranch: amendment?.targetBranch || recentRequests.find(r => r.targetBranch)?.targetBranch || null,
    targetReason: amendment?.whatChanged || recentRequests.find(r => r.targetRevision)?.whatChanged || null,
    targetSource: amendment ? sourceRef(amendment.sourceUrl, amendment.commentId) : null,
    candidateSequence: applicability.candidates.slice(-6).map(c => ({revision: c.revision, tree: c.tree, formal: c.formal, status: c.status, superseded: c.superseded === true})),
    pendingIntegrationDecisions: arr(ctx.entities?.integration_gap).filter(g => g.status === 'undecided').slice(0, 5),
  };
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
    sourceEvidence: pkg.sourceEvidence?.slice(0, 4) || [],
  }));

  const verificationRequired = completeness.verificationRequests
    .filter(r => r.actionable !== false && (r.actionable === true || ['pending_actionable', 'target_amendment', 'older_revision_request'].includes(r.status)))
    .sort((a, b) => {
      const priority = r => r.status === 'target_amendment' ? 0 : r.entityType === 'actionable_request' ? 1 : r.status === 'pending_actionable' ? 2 : 3;
      return priority(a) - priority(b) || String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')) || String(a.id).localeCompare(String(b.id));
    });
  const verificationPayload = verificationRequired.map(r => ({
    id: r.id, title: clip(r.title || r.whatChanged, 220), action: r.action || null, status: r.status,
    entityType: r.entityType || null, isClaim: r.isClaim === true,
    targetRoleKey: r.responsibleRoleKey || arr(r.targetRoleKeys)[0] || r.targetRoleKey || r.ownerRoleKey || null,
    targetRevision: r.targetRevision || r.primaryRevision || null, targetBranch: r.targetBranch || null,
    requestedAction: r.requestedAction ? clip(r.requestedAction, 220) : null,
    occurredAt: r.occurredAt || null, sourceUrl: r.sourceEvidence?.[0] || r.sourceUrl || null, commentId: r.commentId || null,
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

  const immediateObligations = [];
  const addObligation = (obligation) => {
    const key = `${obligation.kind}|${obligation.role || obligation.ownerRole || ''}|${obligation.whatChanged || obligation.action}`;
    if (immediateObligations.some(o => o.key === key)) return;
    immediateObligations.push({key, ...obligation});
  };
  for (const request of verificationPayload.slice(0, 16)) {
    addObligation({kind: 'verification', action: request.action || request.title, whatChanged: request.title, requestedAction: request.requestedAction || 'complete or clarify verification scope', role: request.targetRoleKey, currentRevision: request.targetRevision || request.targetBranch || null, sourceUrl: request.sourceUrl, commentId: request.commentId || null, urgency: 'high', status: request.status});
  }
  for (const handoff of openHandoffs) {
    if (handoff.classification === 'published_role_boundary_dispatch_acknowledged') continue;
    addObligation({kind: 'handoff', action: handoff.title, whatChanged: handoff.title, requestedAction: /unacknowledged/.test(String(handoff.status)) ? 'acknowledge or act on handoff' : 'complete handoff with explicit closure evidence', role: handoff.toRoleKey, sourceUrl: handoff.sourceUrl, urgency: 'high'});
  }
  for (const pkg of completeness.packages) {
    for (const gap of [...arr(pkg.missingEvidence), ...arr(pkg.conflictingEvidence)].filter(g => g.blocking !== false)) {
      addObligation({kind: 'package_evidence', action: gap.key, whatChanged: `${pkg.name || pkg.id}: ${gap.label}`, requestedAction: clip(gap.detail, 220), role: gap.key === 'compliance_notices' ? ['release-engineering', 'windows-integrator'].find(r => (config.roles || []).some(x => x.key === r)) : 'windows-verification', artifactSha256: pkg.sha256, sourceUrl: pkg.sourceEvidence?.[0] || null, urgency: 'critical'});
    }
  }
  for (const decision of completeness.decisions.filter(d => d.entityType === 'release_decision')) {
    for (const gap of [...decision.missingEvidence, ...decision.conflictingEvidence].filter(g => g.blocking !== false)) {
      addObligation({kind: 'decision', action: gap.key, whatChanged: `${decision.title}: ${gap.label}`, requestedAction: clip(gap.detail, 220), role: 'human-owner', sourceUrl: decision.sourceEvidence?.[0] || null, urgency: gap.key.includes('provenance') ? 'critical' : 'high'});
    }
  }
  for (const gap of completeness.criticalOmissions) {
    addObligation({kind: 'critical_omission', action: gap.code, whatChanged: gap.title, requestedAction: clip(gap.whatMissing || gap.why, 220), role: gap.roleKeys?.[0] || null, sourceUrl: gap.sourceUrl, commentId: gap.commentId || null, urgency: gap.severity || 'high'});
  }
  const immediateLimit = 10;
  const remainingProof = {
    immediate: immediateObligations.slice(0, immediateLimit).map(({key, ...rest}) => rest),
    immediateTotal: immediateObligations.length,
    immediateOverflow: immediateObligations.length > immediateLimit ? {truncated: true, returned: immediateLimit, total: immediateObligations.length, continuation: `${completenessBase}section=verificationRequests&view=actionable&offset=0&limit=40`} : {truncated: false, returned: immediateLimit, total: immediateObligations.length, continuation: null},
    verificationCount: verificationRequired.length,
    openHandoffs: openHandoffs.length,
    completedHandoffs: allCompletedHandoffs.length,
    acknowledgedRoleBoundaryDispatchesNotCompleted: acknowledgedDispatches.length,
    criticalOmissions: completeness.criticalOmissions.length,
    ownerDecisionsPending: completeness.decisions.filter(d => d.entityType === 'owner_decision' && /pending/i.test(String(d.status || ''))).length,
    completenessStatus: completeness.overall.status,
    safeToUse: completeness.overall.safeToUse,
  };
  const whoOwesWhat = [];
  const ownerActions = new Map();
  for (const ob of immediateObligations) {
    const roleKey = ob.role || 'unassigned';
    if (!ownerActions.has(roleKey)) ownerActions.set(roleKey, {role: roleKey, actions: [], evidence: []});
    const entry = ownerActions.get(roleKey);
    if (entry.actions.length < 3) entry.actions.push(clip(ob.requestedAction || ob.whatChanged, 140));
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

  const criticalOmissionsAll = completeness.criticalOmissions;
  const criticalLimit = 120;
  const criticalOmissions = criticalOmissionsAll.slice(0, criticalLimit).map(gap => ({
    code: gap.code, severity: gap.severity, subjectType: gap.subjectType, subjectId: gap.subjectId,
    title: clip(gap.title, 160), whatMissing: clip(gap.whatMissing, 180), why: clip(gap.why, 140),
    sourceUrl: gap.sourceUrl || null, commentId: gap.commentId || null, expandPath: gap.expandPath || null,
  }));
  const criticalOverflow = criticalOmissionsAll.length > criticalOmissions.length ? {
    truncated: true, returned: criticalOmissions.length, total: criticalOmissionsAll.length,
    continuation: `${completenessBase}section=criticalOmissions&offset=${criticalOmissions.length}&limit=40`,
  } : {truncated: false, returned: criticalOmissions.length, total: criticalOmissionsAll.length, continuation: null};

  const conflictsAndUncertainty = {
    sourceFreshness: freshness ? compactSourceFreshness(freshness) : null,
    completeness: completeness.overall,
    conflicts: completeness.criticalOmissions.filter(g => g.severity === 'critical').slice(0, 15).map(g => ({code: g.code, subjectType: g.subjectType, title: clip(g.title, 140), whatMissing: clip(g.whatMissing, 180), sourceUrl: g.sourceUrl || null})),
    limitations: [
      'Verified execution/report completion is distinct from test result, compliance outcome, binary identity, transfer receipt and publication eligibility.',
      'Recorded owner decisions via shared GitHub accounts are not independently authenticated owner authorization.',
      'A local 304/empty delta does not establish upstream quietness without recent source validation.',
      ...(freshness?.distinctions?.upstreamValidatedUnchanged === false ? ['Required upstream sources have not all been validated recently.'] : []),
    ],
  };
  const operationalState = buildOperationalStateSnapshot(ctx, {applicability, completeness, freshness});
  const response = {
    schemaVersion: 2, generatedAt: new Date(now).toISOString(), revision: ctx.revision || null,
    role: role || 'all', roleName: roleConfig?.name || role || 'all',
    sourceFreshness: compactSourceFreshness(freshness),
    baseline, nextPin, packageAndReceipt, remainingProof, whoOwesWhat,
    changes,
    completedHandoffs,
    completedEvidence,
    verificationRequired: verificationPayload,
    conflictsAndUncertainty,
    criticalOmissions,
    completeness: {status: completeness.overall.status, safeToUse: completeness.overall.safeToUse, counts: completeness.counts, criticalOmissionsCount: completeness.counts.criticalOmissions, criticalOmissionsTotal: completeness.counts.criticalOmissionsTotal},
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
  const mdCriticalLimit = 12;
  const mdVerificationLimit = 8;
  const mdCompletedEvidenceLimit = 8;
  lines.push(`# Coordination — ${c.roleName}${c.role && c.role !== 'all' ? ` (${c.role})` : ''}`);
  lines.push('');
  lines.push(`**Baseline:** ${clip(c.baseline.statement, 240)}`);
  lines.push(`**Next pin:** ${c.nextPin.nextExpectedRevision ? `\`${c.nextPin.nextExpectedRevision}\`${c.nextPin.targetBranch ? ` on ${c.nextPin.targetBranch}` : ''}${c.nextPin.targetReason ? ` — ${clip(c.nextPin.targetReason, 120)}` : ''}${c.nextPin.targetSource?.url ? ` (${c.nextPin.targetSource.url})` : ''}` : 'no explicit next pin/amendment observed beyond current candidate sequence'}`);
  lines.push(`**Package/receipt:** ${c.packageAndReceipt.length ? c.packageAndReceipt.map(p => `${clip(p.name, 42)} [${String(p.sha256 || 'unknown').slice(0, 16)}…]: transfer=${p.transferState}; exec=${p.executionResult}${p.testOutcomes?.length ? ` (${p.testOutcomes.map(t => `${t.passed || 0}p/${t.failed || 0}f/${t.skipped ?? 0}s`).join(';')})` : ''}; compliance=${p.compliance}${p.scopedComplianceOutcome && p.scopedComplianceOutcome !== p.compliance ? ` (scoped ${p.scopedComplianceOutcome})` : ''}${p.packageFullyCompliant === false ? `; NOT fully compliant [failed: ${clip((p.failedScopes || []).join(', ') || 'see evidence', 70)}; verifier ${String(p.verifierRevision || 'unknown').slice(0, 8)}; unaffected scoped checks preserved=${p.unaffectedScopedChecks?.length || 0}${p.historicalPassSuperseded ? '; earlier overall pass superseded' : ''}]` : ''}; non-final=${p.nonFinal}; no-repeat=${p.closedForFurtherExecution}`).join(' | ') : 'no exact package identity/transfer receipt observed'}${c.overflow.packageAndReceipt.truncated ? ` | +${c.overflow.packageAndReceipt.total - c.overflow.packageAndReceipt.returned} more packages (${c.overflow.packageAndReceipt.continuation})` : ''}`);
  lines.push(`**Remaining proof:** ${c.remainingProof.immediateTotal} immediate obligation(s) (${c.remainingProof.immediate.length} listed; continuation: ${c.remainingProof.immediateOverflow.continuation || 'n/a'}); ${c.remainingProof.verificationCount} verification request/amendment(s); ${c.remainingProof.criticalOmissions} critical omission(s); acknowledged published dispatches not completed=${c.remainingProof.acknowledgedRoleBoundaryDispatchesNotCompleted ?? 0}; completeness=${c.remainingProof.completenessStatus}.`);
  lines.push(`**Who owes what:** ${c.whoOwesWhat.length ? c.whoOwesWhat.slice(0, 4).map(w => `${w.role}: ${w.actions.slice(0, 2).map(a => clip(a, 64)).join('; ')}`).join(' | ') : 'no role-specific action established'}`);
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
    for (const h of c.completedHandoffs.slice(0, 3)) lines.push(`- CLOSED ${clip(h.title, 90)}${h.followUps?.length ? ` — follow-up: ${clip(h.followUps.map(f => f.obligation).join('; '), 80)}` : ''}${h.closure?.sourceUrl ? ` (${String(h.closure.sourceUrl).split('#').at(-1)})` : ''}`);
    if (c.overflow.completedHandoffs.truncated) lines.push(`- … ${c.overflow.completedHandoffs.total - c.overflow.completedHandoffs.returned} more completed handoff(s) not emitted in this page; continuation: ${c.overflow.completedHandoffs.continuation}`);
    else if (c.completedHandoffs.length > 3) lines.push(`- … ${c.completedHandoffs.length - 3} more listed in structured JSON`);
    lines.push('');
  }
  if (c.completedEvidence?.length) {
    lines.push(`## Completed evidence and assessments (${c.completedEvidence.length})`);
    for (const ev of c.completedEvidence.slice(0, mdCompletedEvidenceLimit)) lines.push(`- [${ev.action}] ${clip(ev.whatChanged, 78)}${ev.targetRevision ? ` @ ${String(ev.targetRevision).slice(0, 12)}` : ''}${ev.result ? ` result=${ev.result}` : ''}${ev.complianceOutcome ? ` compliance=${ev.complianceOutcome}` : ''}${ev.closedAssessment ? ' — closed/no-repeat' : ''}${ev.nonFinal ? ' — non-final/input' : ''}${ev.commentId ? ` (#${ev.commentId})` : ''}`);
    if (c.completedEvidence.length > mdCompletedEvidenceLimit) lines.push(`- … ${c.completedEvidence.length - mdCompletedEvidenceLimit} more in structured completedEvidence; continuation: ${c.overflow.completedEvidence.continuation || c.expand.completeness}`);
    if (c.overflow.completedEvidence.truncated) lines.push(`- … ${c.overflow.completedEvidence.total - c.overflow.completedEvidence.returned} additional completed evidence item(s) beyond structured page; continuation: ${c.overflow.completedEvidence.continuation}`);
    lines.push('');
  }
  if (c.verificationRequired.length) {
    lines.push(`## Verification still required / requests and amendments (${c.verificationRequired.length})`);
    for (const r of c.verificationRequired.slice(0, mdVerificationLimit)) lines.push(`- ${clip(r.title, 72)}${r.status ? ` [${r.status}]` : ''}${r.targetRevision ? ` @ ${String(r.targetRevision).slice(0, 10)}` : ''}${r.targetRoleKey ? ` → ${r.targetRoleKey}` : ''}${r.requestedAction ? ` — ${clip(r.requestedAction, 58)}` : ''}${r.commentId ? ` (#${r.commentId})` : ''}`);
    if (c.verificationRequired.length > mdVerificationLimit) lines.push(`- … ${c.verificationRequired.length - mdVerificationLimit} more verification obligations are in structured verificationRequired; deterministic continuation: ${c.overflow.verificationRequired.continuation}`);
    lines.push('');
  }
  if (c.criticalOmissions.length) {
    lines.push(`## Conflicts and unresolved uncertainty (${c.criticalOmissions.length} critical omissions)`);
    for (const gap of c.criticalOmissions.slice(0, mdCriticalLimit)) lines.push(`- [${gap.severity}] ${gap.subjectType} ${clip(gap.title, 48)}: ${clip(gap.whatMissing || gap.why, 72)}${gap.commentId ? ` (#${gap.commentId})` : (gap.sourceUrl ? ` (${String(gap.sourceUrl).split('/').slice(-1)[0]})` : '')}`);
    if (c.criticalOmissions.length > mdCriticalLimit) lines.push(`- … ${c.criticalOmissions.length - mdCriticalLimit} more are present in structured criticalOmissions; deterministic continuation: ${c.overflow.criticalOmissions.continuation || `${c.expand.completeness}&section=criticalOmissions&offset=${mdCriticalLimit}&limit=40`}`);
    if (c.overflow.criticalOmissions.truncated) lines.push(`- … structured criticalOmissions itself is truncated (${c.overflow.criticalOmissions.returned}/${c.overflow.criticalOmissions.total}); continuation: ${c.overflow.criticalOmissions.continuation}`);
    lines.push('');
  }
  lines.push(`Freshness: ${c.sourceFreshness.status}; upstream checked recently=${c.sourceFreshness.distinctions?.upstreamCheckedRecently}; required unprocessed=${c.sourceFreshness.requiredUnprocessedEvidenceCount ?? 0}; optional unprocessed=${c.sourceFreshness.optionalUnprocessedEvidenceCount ?? 'n/a'}; pending reconciliation=${c.sourceFreshness.pendingReconciliation}; local snapshot unchanged does not imply upstream unchanged.`);
  lines.push('Expand: full briefing, completeness sections, source freshness, evidence/investigate endpoints. Read-only advisory; no writes/merge/dispatch/assignment/approval authority.');
  return lines.join('\n');
}
