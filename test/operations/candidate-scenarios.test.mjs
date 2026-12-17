import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, loadExtendedCorpus, evidenceAt } from './replay.mjs';
import { extractModel } from '../../apps/api/operations/extract.mjs';
import { reconcile } from '../../apps/api/operations/drift.mjs';
import { extractPackagingSignals } from '../../apps/api/operations/packaging.mjs';
import {
  candidateBasics, buildVerificationData, groupIncidents, incidentMeta,
} from '../../apps/api/operations/dashboard-model.mjs';
import { buildProductStates, buildOwnerDecisions } from '../../apps/api/operations/dashboard-interpret.mjs';
import { buildGraphData } from '../../apps/api/operations/dashboard-graph.mjs';
import { detectD08 } from '../../apps/api/operations/drift-operations.mjs';

const config = loadConfig();
const corpus = loadExtendedCorpus();

function entitiesFromModel(model) {
  const entities = {};
  const push = (type, data) => {
    const list = (entities[type] ||= []);
    const key = data?.id || data?.key || null;
    if (key && list.some((item) => (item.id || item.key) === key)) return;
    list.push(data);
  };
  for (const item of model.roles || []) push('role', item);
  for (const item of model.identityLinks || []) push('identity_link', item);
  for (const item of model.tempWorkers || []) push('temp_worker', item);
  for (const item of model.ambiguityRecords || []) push('ambiguity', item);
  for (const item of model.assignments || []) push('assignment', item);
  for (const item of model.ownership || []) push('ownership', item);
  for (const item of model.products || []) push('product', item);
  for (const item of model.milestones || []) push('milestone', item);
  for (const item of model.workItems || []) push('work_item', item);
  for (const item of model.verifications || []) push('verification', item);
  for (const item of model.verificationRequests || []) push('verification_request', item);
  for (const item of model.releaseBlockers || []) push('release_blocker', item);
  for (const item of model.decisions || []) push('decision', item);
  for (const item of model.handoffs || []) push('handoff', item);
  for (const item of model.candidateDeclarations || []) push('candidate_declaration', item);
  for (const item of model.candidateGateFindings || []) push('candidate_gate_finding', item);
  for (const item of model.integrationGaps || []) push('integration_gap', item);
  for (const item of model.packagingReviews || []) push('packaging_review', item);
  for (const item of model.respinUpdates || []) push('respin_update', item);
  if (model.release) push('release', model.release);
  return entities;
}

function projectionAt(time) {
  const now = Date.parse(time);
  const evidence = evidenceAt(corpus, time);
  const model = extractModel(config, evidence, { now });
  const result = reconcile(config, model, { now, sources: evidence.sources, previousFindings: [] });
  const entities = entitiesFromModel(model);
  const candidate = candidateBasics(entities);
  const branches = (evidence.branches || []).map((branch) => ({ name: branch.name, headSha: branch.headSha }));
  const branchHeads = Object.fromEntries(branches.filter((branch) => branch.name === 'task/091-integration').map((branch) => [branch.name, branch.headSha]));
  const verification = buildVerificationData({
    verifications: entities.verification || [], requests: entities.verification_request || [],
    products: entities.product || [], branches, findings: result.findings, candidate, now,
  });
  const products = buildProductStates({ entities, findings: result.findings, candidate, verification, branchHeads, now });
  const decisions = buildOwnerDecisions({ entities, findings: result.findings, productStates: products });
  const roleByKey = new Map((entities.role || []).map((role) => [role.key, role]));
  const productByKey = new Map((entities.product || []).map((product) => [product.key, product]));
  const incidents = groupIncidents(result.findings, { roleByKey, productByKey });
  return { now, time, evidence, model, result, entities, candidate, verification, products, decisions, incidents, branchHeads };
}

function graphContext(projection) {
  return {
    entities: projection.entities, findings: projection.result.findings, candidate: projection.candidate,
    verification: projection.verification, productStates: projection.products, config, roles: projection.entities.role || [],
    incidents: projection.incidents, branchHeads: projection.branchHeads, revision: 'test-rev', generatedAt: new Date(projection.now).toISOString(),
  };
}

test('candidate declared while readiness manifest still reports pending frontend/no candidate', () => {
  const at = projectionAt('2026-12-17T20:05:00Z');
  assert.equal(at.candidate.observed.revision.slice(0, 8), '3bfdf0a5');
  assert.equal(at.candidate.manifest.candidateRevision, null);
  assert.match(at.candidate.manifest.frontend, /Pending/i);
  const desktop = at.products.find((product) => product.key === 'rizzdaw-desktop');
  assert.deepEqual(desktop.documented.candidateRevision, null);
  assert.equal(desktop.latestObserved.candidateRevision.slice(0, 8), '3bfdf0a5');
  assert.equal(desktop.latestObserved.intendedFrontend, 'Rune');
  assert.equal(desktop.reconciled.releaseReady, false);
  const keys = desktop.reconciled.discrepancies.map((item) => item.key);
  assert.ok(keys.includes('candidate-selection'));
  assert.ok(keys.includes('frontend-selection'));
  assert.ok(keys.includes('current-candidate-verification'));
  assert.ok(desktop.reconciled.discrepancies.some((item) => item.key === 'frontend-selection' && /pending/i.test(item.detail)));

  // Forge VST3 must never inherit desktop candidate/frontend metadata.
  const forge = at.products.find((product) => product.key === 'forge-vst3');
  assert.equal(forge.intendedFrontend, null);
  assert.equal(forge.documented.intendedFrontend, null);
  assert.equal(forge.latestObserved.intendedFrontend, null);
  assert.equal(forge.candidateRevision, null);
  assert.equal(forge.independent, true);
});

test('verified save-guard change absent from candidate remains an outstanding integration decision, then is included by respin', () => {
  const before = projectionAt('2026-12-17T20:05:00Z');
  const gap = before.model.integrationGaps.find((item) => item.branch === 'task/091-save-guard');
  assert.ok(gap);
  assert.equal(gap.status, 'undecided');
  assert.equal(gap.revision.slice(0, 8), '04789fa5');
  assert.equal(gap.candidateRevision.slice(0, 8), '3bfdf0a5');
  const gapFinding = before.result.findings.find((finding) => finding.raw?.subtype === 'integration_decision');
  assert.ok(gapFinding);
  assert.equal(gapFinding.state, 'open');
  assert.equal(gapFinding.raw.inclusionMandatory, false);
  assert.equal(gapFinding.raw.gapStatus, 'undecided');
  assert.equal(gapFinding.raw.verificationResult, 'passed');
  assert.deepEqual(gapFinding.raw.verificationCounts, { passed: 4, failed: 0, ignored: 0, total: 4, unexecuted: null, compileFailure: false, zeroTests: false });
  const focused = before.verification.matrix.find((row) => row.id === 'verification:comment:7818964135');
  assert.ok(focused);
  assert.equal(focused.result, 'passed');
  assert.equal(focused.revision.slice(0, 8), '04789fa5');
  assert.equal(focused.applicability, 'historical_not_current_candidate');
  assert.equal(focused.coversCurrentCandidate, false);
  // A verified branch change is not silently treated as part of the candidate gate.
  assert.equal(before.verification.currentCandidateVerification.status, 'not_verified');
  assert.equal(before.verification.currentCandidateVerification.historicalPasses.some((row) => row.id === 'verification:comment:7818964135'), true);

  const after = projectionAt('2026-12-17T21:10:00Z');
  const included = after.model.integrationGaps.find((item) => item.branch === 'task/091-save-guard');
  assert.equal(included.status, 'included');
  assert.equal(included.candidateRevision.slice(0, 8), '3bfdf0a5');
  assert.equal(after.candidate.effective.revision.slice(0, 8), 'f539c377');
  const resolvedGapFinding = after.result.findings.find((finding) => finding.id === gapFinding.id);
  assert.equal(resolvedGapFinding, undefined, 'integration decision finding is no longer active once the respin includes the verified change');
  // Inclusion in the respin still does not make the earlier focused pass evidence for the new candidate.
  const focusedAfter = after.verification.matrix.find((row) => row.id === 'verification:comment:7818964135');
  assert.equal(focusedAfter.coversCurrentCandidate, false);
  assert.equal(focusedAfter.applicability, 'historical_not_current_candidate');
  assert.equal(after.verification.currentCandidateVerification.status, 'not_verified');
});

test('stale independent Cargo.lock failure is attached to the exact candidate and distinct from infrastructure failures; respin resolves it', () => {
  const early = projectionAt('2026-12-17T20:20:00Z');
  const gateFinding = early.result.findings.find((finding) => finding.raw?.subtype === 'candidate_gate_failure');
  assert.ok(gateFinding);
  assert.equal(gateFinding.raw.candidateRevision.slice(0, 8), '3bfdf0a5');
  assert.equal(gateFinding.raw.candidateTree, '81b279686255a621d59cb804205cf56e682bab7b');
  assert.equal(gateFinding.raw.classification, 'candidate_defect');
  assert.equal(gateFinding.raw.explicitNotInfrastructure, true);
  assert.ok(gateFinding.raw.lockfiles.includes('benches/perf/Cargo.lock'));
  assert.ok(gateFinding.raw.lockfiles.includes('tests/journeys/Cargo.lock'));
  assert.ok(gateFinding.raw.lockfiles.includes('experimental/rune/Cargo.lock'));
  assert.ok(gateFinding.raw.commands.some((command) => /tests\/journeys/.test(command.command) && /--locked/.test(command.command)));
  assert.ok(gateFinding.raw.lockfiles.some((path) => /benches\/perf/.test(path)));
  assert.equal(gateFinding.raw.earlyFinding, true);
  assert.ok(gateFinding.raw.infrastructureContrastVerificationIds.length > 0);

  // Infrastructure/environment classification stays separate from the candidate defect.
  const partial = early.verification.matrix.find((row) => row.id === 'verification:comment:7818716335');
  assert.ok(partial);
  assert.equal(partial.result, 'partial');
  assert.equal(partial.preCandidate, true);
  assert.equal(partial.applicability, 'pre_candidate_evidence');
  assert.ok(partial.failureClassifications.some((item) => item.classification === 'infrastructure_environment'));

  const next = projectionAt('2026-12-17T21:10:00Z');
  const afterFinding = next.result.findings.find((finding) => finding.id === gateFinding.id);
  assert.equal(afterFinding, undefined, 'old candidate gate defect is no longer active after respin');
  assert.equal(next.candidate.effective.revision.slice(0, 8), 'f539c377');
  assert.equal(next.model.respinUpdates.find((update) => update.commentId === '7819684200').lockfileFixed, true);
  // Superseded candidate remains visible as a declaration record (not erased from history).
  assert.equal(next.candidate.candidates.length >= 2, true);
  assert.equal(next.candidate.candidates.some((declaration) => declaration.revision.startsWith('3bfdf0a5')), true);
});

test('packaging validation preserves Studio source fix pending package verification and Rune notice policy decision', () => {
  const at = projectionAt('2026-12-17T21:10:00Z');
  const desktop = at.products.find((product) => product.key === 'rizzdaw-desktop');
  const desktopFindings = at.result.findings;
  assert.equal(desktopFindings.find((finding) => finding.raw?.subtype === 'packaging_studio_target').state, 'open');
  assert.equal(desktopFindings.find((finding) => finding.raw?.subtype === 'packaging_rune_notices').state, 'open');
  const packaging = desktop.reconciled.packaging;
  assert.ok(packaging);
  assert.equal(packaging.reviewedRevision.slice(0, 8), 'c02b61eb');
  assert.equal(packaging.validationStatus, 'validated');
  assert.equal(packaging.studio.status, 'source_fixed_pending_declared_candidate');
  assert.equal(packaging.studio.confirmed, true);
  assert.equal(packaging.studio.analysis.buildLineNumber, 59);
  assert.equal(packaging.studio.analysis.copyLineNumber, 65);
  assert.equal(packaging.studio.analysis.buildUsesFlags, false);
  assert.equal(packaging.studio.analysis.buildHasTargetDir, false);
  assert.equal(packaging.studio.analysis.copyHardcodedTarget, true);
  assert.equal(packaging.studio.fixedInSourceRevision.slice(0, 8), '15b7afc7');
  assert.equal(packaging.studio.fixRequiresDeclaredCandidatePackageVerification, true);
  assert.equal(packaging.notices.gapConfirmed, true);
  assert.equal(packaging.notices.independentRuneWorkspace, true);
  assert.equal(packaging.notices.rootIncludesRune, false);
  assert.equal(packaging.notices.runePinnedGit, true);
  assert.equal(packaging.notices.runeAboutAcceptsBsl, false);
  assert.deepEqual(packaging.notices.licensing.crates, ['clipboard-win 5.5.0', 'error-code 3.4.0']);
  assert.deepEqual(packaging.notices.licensing.licenses, ['BSL-1.0']);
  assert.equal(packaging.notices.status, 'confirmed_notice_gap_policy_decision_required');
  assert.equal(packaging.notices.policyAccepted, false);
  assert.equal(packaging.notices.noticesVerified, false);
  assert.equal(packaging.policyPending, true);
  assert.ok(desktop.reconciled.notes.some((note) => /Studio defect confirmed/.test(note) && /Source|source/.test(note) && /package verification/i.test(note)));
  assert.ok(desktop.reconciled.notes.some((note) => /owner policy decision/i.test(note) && /BSL-1\.0/.test(note)));

  const ownerDecision = at.decisions.pending.find((item) => item.kind === 'licensing_policy');
  assert.ok(ownerDecision, 'pending licensing decision must be surfaced to the owner');
  assert.equal(ownerDecision.derived, true);
  assert.equal(ownerDecision.blocking.includes('Rune notice'), true);
  assert.ok(ownerDecision.evidence.length > 0);

  // Agent recommendations/inventories must never be parsed as owner approval.
  const baseSignals = {
    config, repository: at.model.repository, documents: at.model.documents,
    resolver: { resolve: (value) => (value ? value : null) }, now: at.now,
  };
  const inventory = extractPackagingSignals({
    ...baseSignals,
    comments: [{
      commentKey: 'issue_comment:7820373069', createdAt: '2026-12-17T20:43:57Z', htmlUrl: 'https://example.invalid/comment',
      roleKey: 'release-engineering', authorLogin: 'mojomast',
      body: 'Inventory completed for candidate f539c377. clipboard-win 5.5.0 and error-code 3.4.0 are runtime-scoped and BSL-1.0. Complete Rune notices remain blocked on the owner’s BSL-1.0 policy decision; if approved, include full terms. No policy approval is asserted here.',
    }, {
      commentKey: 'issue_comment:7819877611', createdAt: '2026-12-17T20:27:43Z', htmlUrl: 'https://example.invalid/comment2',
      roleKey: 'linux-coordinator', authorLogin: 'mojomast',
      body: 'Linux candidate review: clipboard-win 5.5.0 and error-code 3.4.0 declare SPDX BSL-1.0. I recommend narrow approval, but policy remains with owner and policy not changed.',
    }],
  });
  assert.equal(inventory.policyDecisions.length, 0);

  const ownerApproval = extractPackagingSignals({
    ...baseSignals,
    comments: [{
      commentKey: 'issue_comment:7820999999', createdAt: '2026-12-17T21:30:00Z', htmlUrl: 'https://example.invalid/owner',
      roleKey: 'human-owner', authorLogin: 'mojomast',
      body: 'Owner decision: accept BSL-1.0 for clipboard-win 5.5.0 and error-code 3.4.0 in experimental/rune/about.toml. Rune notices verified and generated with full BSL-1.0 terms.',
    }],
  });
  assert.equal(ownerApproval.policyDecisions.length, 1);
  assert.equal(ownerApproval.policyDecisions[0].status, 'accepted');
  assert.equal(ownerApproval.policyDecisions[0].roleKey, 'human-owner');
  assert.equal(ownerApproval.policyDecisions[0].noticesVerified, true);
});

test('operational interpretation: no doc-derived D07 handoffs, no undated tag events, fixed attribution and incident grouping', () => {
  const at = projectionAt('2026-12-17T21:10:00Z');
  assert.equal(at.model.handoffs.some((handoff) => String(handoff.id).startsWith('handoff:doc:')), false);
  assert.equal(at.model.handoffs.filter((handoff) => handoff.status === 'unacknowledged').length, 0);
  assert.equal(at.model.timelineEvents.filter((event) => event.kind === 'tag').length, 0);
  const comments = at.model._comments || [];
  assert.equal(comments.find((comment) => comment.commentKey === 'issue_comment:7819939091')?.roleKey, 'linux-coordinator');
  assert.equal(comments.find((comment) => comment.commentKey === 'issue_comment:7819684200')?.roleKey, 'linux-coordinator');
  assert.equal(comments.find((comment) => comment.commentKey === 'issue_comment:7819802003')?.roleKey, 'windows-integrator');
  assert.equal(comments.find((comment) => comment.commentKey === 'issue_comment:7819877611')?.roleKey, 'linux-coordinator');
  const incidents = at.incidents;
  const packagingIncident = incidents.find((incident) => incident.kind === 'packaging');
  assert.ok(packagingIncident);
  assert.equal(packagingIncident.ruleCounts.D12, 2);
  assert.equal(packagingIncident.findings.every((finding) => finding.category === 'D12'), true);
  const unverified = incidents.find((incident) => incident.key === 'unverified-changes:rizzdaw-desktop');
  assert.ok(unverified);
  assert.ok(unverified.ruleCounts.D04 >= 1);
  assert.ok(unverified.findings.every((finding) => finding.category === 'D04'));
  assert.equal(incidentMeta({ category: 'D04', title: 'Unverified production changes', productKey: 'rizzdaw-desktop' }).key, 'unverified-changes:rizzdaw-desktop');
});

test('graph views are complete and explicit about aggregation, with no silent truncation', () => {
  const at = projectionAt('2026-12-17T21:10:00Z');
  const context = graphContext(at);
  for (const view of ['team', 'product', 'release', 'investigation']) {
    const graph = buildGraphData(context, { view });
    assert.ok(graph.nodes.length > 0, `${view} has nodes`);
    assert.ok(graph.edges.length > 0, `${view} has edges`);
    assert.equal(graph.counts.nodes, graph.nodes.length);
    assert.equal(graph.counts.edges, graph.edges.length);
    for (const edge of graph.edges) {
      assert.ok(['observed', 'inferred', 'configured'].includes(edge.provenance));
      assert.ok(graph.nodes.some((node) => node.id === edge.from) && graph.nodes.some((node) => node.id === edge.to));
    }
  }
  const team = buildGraphData(context, { view: 'team' });
  assert.equal(team.nodes.filter((node) => node.group === 'Temporary workers').length, 6);
  assert.ok(team.nodes.some((node) => node.type === 'owner'));
  assert.ok(team.edges.some((edge) => edge.provenance === 'configured'));
  const release = buildGraphData(context, { view: 'release' });
  assert.equal(release.totals.outstandingGates, context.entities.release_blocker.filter((gate) => gate.productKey === 'rizzdaw-desktop' && !['passed', 'closed', 'done', 'resolved', 'explicitly_deferred'].includes(String(gate.status || '').toLowerCase())).length);
  assert.ok(release.nodes.some((node) => node.id === 'candidate:selected'));
  assert.ok(release.nodes.some((node) => node.type === 'packaging_review'));
  // Synthetic expansion: 60 open gates must aggregate explicitly, never silently.
  const manyGates = Array.from({ length: 60 }, (_, index) => ({
    id: `synthetic-gate-${index + 1}`, title: `Synthetic gate ${index + 1}`, gateType: 'release_blocker',
    status: 'blocked', productKey: 'rizzdaw-desktop', ownerRoleKey: 'windows-integrator', severity: 'high',
  }));
  const expandedContext = { ...context, entities: { ...context.entities, release_blocker: manyGates } };
  const aggregated = buildGraphData(expandedContext, { view: 'release' });
  assert.equal(aggregated.totals.outstandingGates, 60);
  assert.ok(aggregated.nodes.some((node) => node.id === 'aggregate:gates' && node.meta.hiddenCount > 0));
  assert.equal(aggregated.aggregated.some((item) => item.group === 'gates' && item.total === 60), true);
  const expanded = buildGraphData(expandedContext, { view: 'release', expand: ['gates'] });
  assert.equal(expanded.nodes.some((node) => node.id === 'aggregate:gates'), false);
  assert.equal(expanded.nodes.filter((node) => node.id.startsWith('gate:synthetic-gate-')).length, 60);
  assert.equal(expanded.aggregated.length, 0);
});


test('D08 does not treat a claim and its own originating request from the same comment as duplicate verification', () => {
  const base = {
    productKey: 'rizzdaw-desktop', primaryRevision: '15b7afc7dc0c7f97c670d5fbab9f21f6b18701fc', primaryBranch: 'task/091-integration',
    title: 'Claiming Windows Verification for integration candidate 15b7afc7', summary: 'Windows verification candidate gate checks',
    source: { type: 'comment', id: 'comment:7820929079', url: 'https://github.com/mojomast/rizzdaw/pull/2#issuecomment-7820929079' },
    ownerRoleKey: 'windows-verification', targetRoleKey: 'windows-verification', claimedAt: '2026-12-17T21:10:00Z',
  };
  const repository = { id: 'mojomast/rizzdaw', htmlUrl: 'https://github.com/mojomast/rizzdaw', defaultBranch: 'main' };
  const sameComment = {
    ...base, repository, verificationRequests: [
      { ...base, id: 'request:comment:7820929079', isClaim: false, requestedAt: '2026-12-17T21:10:00Z', kind: 'verification_request' },
      { ...base, id: 'claim:comment:7820929079', isClaim: true, claimedByRoleKey: 'windows-verification', kind: 'verification_claim' },
    ], verifications: [],
  };
  assert.deepEqual(detectD08(config, sameComment, Date.parse('2026-12-17T21:20:00Z')), []);
  const distinctClaims = {
    ...base, repository, verificationRequests: [
      { ...base, id: 'claim:comment:1', isClaim: true, claimedByRoleKey: 'windows-verification', kind: 'verification_claim', source: { type: 'comment', id: 'comment:1', url: 'https://example.invalid/1' } },
      { ...base, id: 'claim:comment:2', isClaim: true, claimedByRoleKey: 'windows-integrator', kind: 'verification_claim', source: { type: 'comment', id: 'comment:2', url: 'https://example.invalid/2' } },
    ], verifications: [],
  };
  const duplicates = detectD08(config, distinctClaims, Date.parse('2026-12-17T21:20:00Z'));
  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].category, 'D08');
});

test('synthetic 5x and 10x findings/gates remain accurately grouped and explicitly bounded', () => {
  const at = projectionAt('2026-12-17T21:10:00Z');
  const roleByKey = new Map((at.entities.role || []).map((role) => [role.key, role]));
  const productByKey = new Map((at.entities.product || []).map((product) => [product.key, product]));
  for (const scale of [5, 10]) {
    const findings = [];
    for (let copy = 0; copy < scale; copy += 1) {
      for (const finding of at.result.findings) {
        findings.push({ ...finding, id: `${finding.id}:S${copy}`, subjectKey: `${finding.subjectKey}:S${copy}` });
      }
    }
    const incidents = groupIncidents(findings, { roleByKey, productByKey });
    assert.equal(incidents.length, at.incidents.length, `incident grouping should not fragment at ${scale}x`);
    const groupedTotal = incidents.reduce((sum, incident) => sum + incident.counts.unresolved + incident.counts.resolved, 0);
    assert.equal(groupedTotal, findings.length);
    assert.equal(new Set(incidents.map((incident) => incident.key)).size, incidents.length);
    assert.ok(incidents.every((incident) => incident.ruleCounts && Object.values(incident.ruleCounts).reduce((sum, count) => sum + count, 0) === incident.findingCount));
  }
  // Graph aggregation stays explicit at 5x/10x gate volume.
  const openDesktopGates = at.entities.release_blocker.filter((gate) => gate.productKey === 'rizzdaw-desktop' && !['passed', 'closed', 'done', 'resolved', 'explicitly_deferred'].includes(String(gate.status || '').toLowerCase()));
  const baseContext = graphContext(at);
  for (const scale of [5, 10]) {
    const manyGates = Array.from({ length: scale }, (_, copy) => openDesktopGates.map((gate, index) => ({
      ...gate, id: `${gate.id}:S${copy}:${index}`, title: `${gate.title} (S${copy})`,
    }))).flat();
    const context = { ...baseContext, entities: { ...baseContext.entities, release_blocker: manyGates } };
    const graph = buildGraphData(context, { view: 'release' });
    assert.equal(graph.totals.outstandingGates, manyGates.length);
    assert.ok(graph.nodes.some((node) => node.type === 'aggregate' && node.meta.expandGroup === 'gates'));
    assert.ok(graph.nodes.length < manyGates.length + 20, 'aggregation keeps default node count bounded');
    const expanded = buildGraphData(context, { view: 'release', expand: ['gates'] });
    assert.equal(expanded.nodes.filter((node) => node.id.startsWith('gate:')).length, manyGates.length);
    assert.equal(expanded.aggregated.length, 0);
  }
});

import { extractCandidateSignals } from '../../apps/api/operations/candidates.mjs';
import { extractArtifactSignals } from '../../apps/api/operations/artifacts.mjs';
import {
  buildEvidenceApplicability, buildBriefing, workEligibility, releaseReadinessResponse,
} from '../../apps/api/operations/agent-intelligence.mjs';
import { encodeChangeCursor, decodeChangeCursor } from '../../apps/api/operations/store.mjs';

const LIVE_SHA = {
  '3bfdf0a5': '3bfdf0a5126eb2ade5cf36888cf3bedef65ecf50',
  'c02b61eb': 'c02b61ebfb429f2e4edcc5fa3dfc77a17da83b99',
  'f539c377': 'f539c3775567bda360e7b4dc5efef6d81eb24258',
  '15b7afc7': '15b7afc7dc0c7f97c670d5fbab9f21f6b18701fc',
  '8e4e63ce': '8e4e63ce42433211046d4a585ce3e4c88786308d',
  '04789fa5': '04789fa5edc0793db71754f95deacb089f2ad306',
  'da4e9cb5': 'da4e9cb55fce84495d6368c26ba60e3be81cc211',
  '5a270386': '5a2703862722b6c16d24f8de51a92a6202cf2cc6',
  '4a528778': '4a528778e865d418f4e693bc1a4eebf9eafbc04b',
  'deac64e3': 'deac64e3a95f62839975484fa47ef36461a31001',
  '2085d9b4': '2085d9b4b25cd91577457213501baaffb688c49e',
  '58f087c9': '58f087c9b4a473ea9e6ac6775b7f7bd45b5a1f68',
  '3056b1c0': '3056b1c0a3476fd06b3f3a05414a2932a895bbc1',
};
const liveResolver = { resolve: (value) => { const key = String(value || '').slice(0, 8).toLowerCase(); return LIVE_SHA[key] || (String(value || '').length === 40 ? String(value).toLowerCase() : null); } };
const candidateComments = [
  { commentKey: 'issue_comment:7818798878', createdAt: '2026-12-17T19:52:24Z', htmlUrl: 'https://example.invalid/3bfd', roleKey: 'windows-integrator', body: '## 0.9.1 integration candidate declared — `task/091-integration` @ `3bfdf0a5`\n**Candidate commit:** `3bfdf0a5126eb2ade5cf36888cf3bedef65ecf50`\n**Candidate tree:** `81b279686255a621d59cb804205cf56e682bab7b`\nBranch: `task/091-integration`.\nIntended version: **0.9.1**\nIntended shipping frontend: **Rune**\nWorkspace version bumped in-candidate.' },
  { commentKey: 'issue_comment:7819518471', createdAt: '2026-12-17T20:20:00Z', htmlUrl: 'https://example.invalid/c02b', roleKey: 'release-engineering', body: 'Packaging review for `c02b61eb`: scripts/package.ps1 builds Studio without target flags.' },
  { commentKey: 'issue_comment:7819802003', createdAt: '2026-12-17T20:25:29Z', htmlUrl: 'https://example.invalid/f539', roleKey: 'windows-integrator', body: '## 0.9.1 integration candidate — respin pin (supersedes `3bfdf0a5`)\n**Candidate commit:** `f539c3775567bda360e7b4dc5efef6d81eb24258`\n**Candidate tree:** `068bb5ab00f4d80a39f4a2d0ca483b1f0f9e2c79`\nBranch: `task/091-integration`.\nIntended frontend: Rune. 0.9.1 lockfiles refreshed.' },
  { commentKey: 'issue_comment:7820171235', createdAt: '2026-12-17T21:05:00Z', htmlUrl: 'https://example.invalid/15b7', roleKey: 'linux-coordinator', body: '## Save-UX owner decision implemented — pin update `15b7afc7`\nImplemented on `task/091-integration` head `15b7afc7dc0c7f97c670d5fbab9f21f6b18701fc`.' },
  { commentKey: 'issue_comment:7821235106', createdAt: '2026-12-17T21:23:00Z', htmlUrl: 'https://example.invalid/8e4e', roleKey: 'windows-integrator', body: `## 0.9.1 candidate assembly — \`8e4e63ce\` — joint handbacks integrated
**Pin:** commit \`8e4e63ce42433211046d4a585ce3e4c88786308d\` · tree \`5375c314b18f02d536ad0030a14d94ba27fc9d41\` on \`task/091-integration\`.
### Included revisions
| Input | Commit | Content |
|---|---|---|
| Base candidate | \`15b7afc7\` | Save-target adoption at open |
| Linux \`task/091-rune-guard\` | \`5a270386\` | Exact decoded-byte binding |
| Linux \`task/091-stream-identity\` | \`deac64e3\` | deterministic post-read stamps |
| \`task/091-rune-entrypoints\` | \`a79b0245\` | startup/CLI adoption |
| \`task/091-open-origin\` | \`4a528778\` | production open-origin correction |` },
];
const artifactComments = [
  { commentKey: 'issue_comment:7821411810', createdAt: '2026-12-17T21:27:10Z', htmlUrl: 'https://example.invalid/rc2', roleKey: 'windows-integrator', body: `## rizzdaw-0.9.1-rc2-windows-x64.zip — private RC shipped to owner Desktop
- **Zip SHA-256: \`2A4A463957286AB05E615BD9EFDBD245329863FA84BA4585E9C1577717E67DE0\`** · 84.0 MiB · 516 files
- Source pin: commit \`8e4e63ce42433211046d4a585ce3e4c88786308d\` · tree \`5375c314b18f02d536ad0030a14d94ba27fc9d41\`
- Includes in-package \`SHA256SUMS.txt\` (515 entries) covering every shipped file
### Package verification completed here (headless)
- Manifest internal consistency: all 515 entries hash-match, zero missing
- \`rizzdaw-cli.exe --version\` → 0.9.1
- Exe-relative demo resolution path verified present
- Dev generators (\`generate.py\`/\`score.py\`/\`sound.py\`) confirmed absent; 39 guides + 6 schemas present
- studio.exe is the exact locked \`--target x86_64-pc-windows-msvc\` output` },
  { commentKey: 'issue_comment:7821332595', createdAt: '2026-12-17T21:24:00Z', htmlUrl: 'https://example.invalid/early', roleKey: 'windows-verification', body: 'Windows Verification early static finding on candidate `8e4e63ce`: the new positional-project parsing appears to misclassify verification flags as project paths. This is a product CLI-parsing defect in the positional-argument implementation, not a capture harness failure. Recommended next action: fix positional parsing before rc2 packaging/candidate respin. It will report this as an actionable failure if reproduced.' },
  { commentKey: 'issue_comment:7821615136', createdAt: '2026-12-17T21:34:00Z', htmlUrl: 'https://example.invalid/defect', roleKey: 'windows-verification', body: `## Focused Defect & Reusable Core/Save Verification — \`task/091-integration\` @ \`8e4e63ce\`
- **Exact Pin Verified:** \`8e4e63ce42433211046d4a585ce3e4c88786308d\`
- **Git Tree:** \`5375c314b18f02d536ad0030a14d94ba27fc9d41\` (exact match)
- **Verdict:** **CONFIRMED RESPIN-BLOCKING CLI DEFECT ON \`8e4e63ce\` — NOT READY FOR PACKAGING.** Full scripts/check.ps1 is held pending respin.
### 1. Confirmed Actionable Defects / Release Blockers
1. **Product Defect — Positional CLI Parsing Breaks \`--snap\` / \`capture.py\` (Responsible Agent: Windows Integrator / Rune Entrypoint Owner):**
   - Observed: Exit \`1\`, \`repro-snap.png\` not created; stderr reading \`--snap\`.
   - Classification: Definite product/CLI regression in \`8e4e63ce\` (treats \`--snap\` as a positional project file path).
2. **Version / Packaging Blocker (tracked):** \`Cargo.toml:22\` declares \`version = "0.9.1"\`, while \`experimental/rune/Cargo.toml:6\` still declares \`version = "0.0.1"\`.
### 5. Unexecuted Coverage (Held for Respin)
- Full scripts/check.ps1 and full workspace test held pending respin.` },
  { commentKey: 'issue_comment:7820971716', createdAt: '2026-12-17T21:17:00Z', htmlUrl: 'https://example.invalid/forgewin', roleKey: 'windows-verification', body: '## Independent Accepted Forge Joint Windows MSVC + Actual `Forge.vst3` DLL Verification\n- Host: `58f087c9b4a473ea9e6ac6775b7f7bd45b5a1f68`\n- Live clock: `3056b1c0a3476fd06b3f3a05414a2932a895bbc1`\n- Adapter: `2085d9b4b25cd91577457213501baaffb688c49e`\n- Resulting Disposable Joint Tree: `89f561df87e7bf064c450eb72e1b1d085834d6e0`\nPASS sample-accurate parity with actual Forge.vst3 DLL.' },
  { commentKey: 'issue_comment:7820380464', createdAt: '2026-12-17T21:01:00Z', htmlUrl: 'https://example.invalid/forgelin', roleKey: 'linux-coordinator', body: '### Linux joint PASS | actual Forge.so · standalone verification\nAdapter `2085d9b4b25cd91577457213501baaffb688c49e`, host `58f087c9b4a473ea9e6ac6775b7f7bd45b5a1f68`, live clock `3056b1c0a3476fd06b3f3a05414a2932a895bbc1`. Disposable joint `c5a634280722fdd21fe7e9860b666aa81104d49d` tree `ac5e1a36c67aa0173f02068d531a4a4b68716d40`. Module SHA-256 `e82ea3e4297675d04c73f617a75a8a46ef18cd1d13845259a754484f87ee43bf`. PASS parity.' },
];

test('scenario A: candidate succession distinguishes formal declarations from intermediate integration pins', () => {
  const signals = extractCandidateSignals({ comments: candidateComments, verifications: [], resolver: liveResolver, now: Date.parse('2026-12-17T21:40:00Z') });
  const sequence = signals.candidateSequence;
  const byPrefix = (prefix) => sequence.find((item) => item.revision.startsWith(prefix));
  for (const prefix of ['3bfdf0a5', 'c02b61eb', 'f539c377', '15b7afc7', '8e4e63ce']) assert.ok(byPrefix(prefix), `sequence includes ${prefix}`);
  assert.equal(byPrefix('3bfdf0a5').formal, true);
  assert.equal(byPrefix('f539c377').formal, true);
  assert.equal(byPrefix('8e4e63ce').formal, true);
  assert.equal(byPrefix('8e4e63ce').status, 'declared_active');
  assert.equal(byPrefix('8e4e63ce').tree, '5375c314b18f02d536ad0030a14d94ba27fc9d41');
  assert.equal(byPrefix('15b7afc7').formal, false);
  assert.equal(byPrefix('c02b61eb').formal, false);
  assert.equal(byPrefix('f539c377').status, 'superseded');
  assert.equal(byPrefix('f539c377').supersededBy.slice(0, 8), '8e4e63ce');
  const latest = signals.latestCandidate;
  assert.equal(latest.revision.slice(0, 8), '8e4e63ce');
  assert.equal(latest.tree, '5375c314b18f02d536ad0030a14d94ba27fc9d41');
  assert.equal(latest.frontend, 'Rune');
  assert.equal(latest.versionBumped, true);
  assert.ok(latest.includedRevisions.some((item) => String(item.revision).startsWith('5a270386')));
  assert.ok(latest.includedRevisions.some((item) => String(item.revision).startsWith('4a528778')));
});

test('scenario B/C/D/E: private RC defect, package version discrepancy, revision states and Forge independent evidence', () => {
  const comments = [...artifactComments, ...candidateComments];
  const artifactSignals = extractArtifactSignals({ comments, resolver: liveResolver, now: Date.parse('2026-12-17T21:40:00Z'), config });
  assert.equal(artifactSignals.releaseArtifacts.length, 1);
  const artifact = artifactSignals.releaseArtifacts[0];
  assert.equal(artifact.name, 'rizzdaw-0.9.1-rc2-windows-x64.zip');
  assert.equal(artifact.sha256, '2a4a463957286ab05e615bd9efdbd245329863fa84ba4585e9c1577717e67de0');
  assert.equal(artifact.revision.slice(0, 8), '8e4e63ce');
  assert.equal(artifact.tree, '5375c314b18f02d536ad0030a14d94ba27fc9d41');
  assert.equal(artifact.distribution, 'private_owner_delivery');
  assert.equal(artifact.packageChecks.manifestInternalConsistency, true);
  assert.equal(artifact.packageChecks.manifestEntries, 515);
  assert.equal(artifact.releaseReady, false);
  assert.equal(artifact.runtimeVerified, false);
  assert.equal(artifactSignals.productDefects.length, 1);
  const defect = artifactSignals.productDefects[0];
  assert.equal(defect.kind, 'positional_cli_parsing');
  assert.equal(defect.confirmed, true);
  assert.equal(defect.blocking, true);
  assert.equal(defect.replacementCandidateRequired, true);
  assert.equal(defect.publicReleaseBlocked, true);
  assert.equal(defect.fullVerificationComplete, false);
  assert.deepEqual(artifact.defects, [defect.id]);
  assert.equal(artifactSignals.versionDiscrepancies.length, 1);
  const discrepancy = artifactSignals.versionDiscrepancies[0];
  assert.equal(discrepancy.packageName, 'rizzdaw-rune');
  assert.equal(discrepancy.packageVersion, '0.0.1');
  assert.equal(discrepancy.workspaceVersion, '0.9.1');
  assert.equal(discrepancy.independentWorkspace, true);
  assert.equal(artifactSignals.forgeCombinations.length, 2);
  const linux = artifactSignals.forgeCombinations.find((item) => item.platform === 'linux');
  const windows = artifactSignals.forgeCombinations.find((item) => item.platform === 'windows');
  for (const combo of [linux, windows]) {
    assert.equal(combo.adapterRevision.slice(0, 8), '2085d9b4');
    assert.equal(combo.hostRevision.slice(0, 8), '58f087c9');
    assert.equal(combo.clockRevision.slice(0, 8), '3056b1c0');
    assert.equal(combo.productKey, 'forge-vst3');
    assert.equal(combo.independentProduct, true);
    assert.equal(combo.scope, 'compiled_plugin_module');
  }
  assert.equal(linux.jointRevision.slice(0, 8), 'c5a63428');
  assert.equal(windows.jointRevision.slice(0, 8), '89f561df');
  // Revision-level applicability for save-integrity/recovery/guard/open-origin/stream anchors.
  const base = projectionAt('2026-12-17T21:10:00Z');
  const signals = extractCandidateSignals({ comments: candidateComments, verifications: [], resolver: liveResolver, now: Date.parse('2026-12-17T21:40:00Z') });
  const entities = {
    ...base.entities,
    candidate_declaration: [...(base.entities.candidate_declaration || []), ...signals.candidates.filter((c) => c.revision.startsWith('8e4e63ce'))],
    candidate_sequence: signals.candidateSequence,
    release_artifact: artifactSignals.releaseArtifacts,
    product_defect: artifactSignals.productDefects,
    version_discrepancy: artifactSignals.versionDiscrepancies,
    forge_verification_combination: artifactSignals.forgeCombinations,
  };
  const ctx = {
    ...base, entities, candidate: candidateBasics(entities), commits: [],
    verification: { ...base.verification, currentCandidateVerification: { status: 'not_verified', windows: { status: 'not_verified_current_candidate' }, historicalPasses: [] } },
    productStates: base.products,
    decisions: base.decisions,
  };
  ctx.roleByKey = new Map((entities.role || []).map((role) => [role.key, role]));
  ctx.now = Date.parse('2026-12-17T21:40:00Z');
  ctx.branchHeads = { ...(ctx.branchHeads || {}), 'task/091-integration': '8e4e63ce42433211046d4a585ce3e4c88786308d' };
  const applicability = buildEvidenceApplicability(ctx);
  assert.equal(applicability.activeCandidate.revision.slice(0, 8), '8e4e63ce');
  assert.equal(applicability.activeCandidate.tree, '5375c314b18f02d536ad0030a14d94ba27fc9d41');
  assert.equal(applicability.activeCandidate.packagedPrivately, true);
  assert.equal(applicability.activeCandidate.confirmedBlockingDefect, true);
  assert.equal(applicability.activeCandidate.publicReleaseReady, false);
  const revision = (prefix) => applicability.revisionStates.find((item) => item.revision.startsWith(prefix));
  for (const prefix of ['04789fa5', 'da4e9cb5', '5a270386', '4a528778', 'deac64e3']) assert.ok(revision(prefix), `revision state exists for ${prefix}`);
  assert.equal(revision('04789fa5').state.independentlyVerified, true);
  assert.equal(revision('04789fa5').integratedInActiveCandidate, true);
  assert.equal(revision('5a270386').integratedInActiveCandidate, true);
  assert.equal(revision('4a528778').integratedInActiveCandidate, true);
  assert.equal(revision('deac64e3').integratedInActiveCandidate, true);
  assert.equal(applicability.artifacts[0].releaseReady, false);
  assert.equal(applicability.artifacts[0].state.packaged, true);
  assert.equal(applicability.artifacts[0].state.released, false);
  const readiness = releaseReadinessResponse(ctx);
  assert.equal(readiness.rizzdawDesktop.releaseReady, false);
  assert.equal(readiness.rizzdawDesktop.publicReleaseBlocked, true);
  assert.ok(readiness.rizzdawDesktop.blockers.some((item) => item.code === 'confirmed_product_defect'));
  assert.ok(readiness.rizzdawDesktop.blockers.some((item) => item.code === 'owner_decision_pending'));
  assert.ok(readiness.rizzdawDesktop.blockers.some((item) => item.code === 'independent_package_version_discrepancy'));
  assert.equal(readiness.rizzdawDesktop.artifacts[0].sha256, '2a4a463957286ab05e615bd9efdbd245329863fa84ba4585e9c1577717e67de0');
  assert.equal(readiness.forgeVst3.independentProduct, true);
  assert.equal(readiness.forgeVst3.primaryReleaseDependency, false);
  assert.equal(readiness.forgeVst3.releaseReady, false);
  assert.equal(readiness.forgeVst3.combinations.length, 2);
});

test('work eligibility returns explicit machine-readable states and never infers availability', () => {
  const base = projectionAt('2026-12-17T21:10:00Z');
  const workItems = [
    { id: 'card:ready', cardId: 'READY-1', title: 'Ready task', state: 'planned', requires: ['DONE-1'], ownerRoleKey: 'linux-coordinator', productKey: 'rizzdaw-desktop', lastObservedAt: '2026-12-17T21:00:00Z' },
    { id: 'card:done', cardId: 'DONE-1', title: 'Completed dependency', state: 'accepted', requires: [], ownerRoleKey: 'linux-coordinator', productKey: 'rizzdaw-desktop' },
    { id: 'card:blocked', cardId: 'BLOCKED-1', title: 'Blocked task', state: 'planned', requires: ['MISSING-1'], ownerRoleKey: 'linux-coordinator' },
    { id: 'card:review', cardId: 'REVIEW-1', title: 'Review task', state: 'review', requires: [], ownerRoleKey: 'linux-coordinator' },
    { id: 'card:verify', cardId: 'VERIFY-1', title: 'Windows verify task', state: 'review', windowsVerification: true, requires: [], ownerRoleKey: 'linux-coordinator' },
    { id: 'card:completed', cardId: 'COMP-1', title: 'Finished', state: 'accepted', requires: [], ownerRoleKey: 'linux-coordinator' },
    { id: 'card:superseded', cardId: 'SUP-1', title: 'Old task', state: 'superseded', requires: [], ownerRoleKey: 'linux-coordinator' },
    { id: 'card:owner', cardId: 'OWNER-1', title: 'Needs owner', state: 'planned', requires: [], ownerRoleKey: 'linux-coordinator' },
    { id: 'card:conflict', cardId: 'CONFLICT-1', title: 'Conflict task', state: 'planned', requires: [], ownerRoleKey: 'linux-coordinator' },
  ];
  const ctx = {
    ...base, entities: { ...base.entities, work_item: workItems, claim: [], ownership: [] },
    findings: [
      { id: 'F-conflict', category: 'D05', severity: 'high', state: 'open', title: 'Ownership conflict for CONFLICT-1', subjectKey: 'd05:CONFLICT-1', productKey: 'rizzdaw-desktop' },
    ],
    decisions: { pending: [{ id: 'dec-1', title: 'Owner decision for OWNER-1', text: 'Owner must choose option for OWNER-1', blocking: 'OWNER-1', derived: true }], derivedPending: [], explicitPending: [] },
    verification: { ...base.verification, matrix: [] },
  };
  const result = workEligibility(ctx, { role: 'linux-coordinator' });
  const state = (cardId) => result.find((item) => item.cardId === cardId);
  assert.equal(state('READY-1').eligibility, 'READY');
  assert.ok(state('READY-1').reasons.length > 0);
  assert.equal(state('BLOCKED-1').eligibility, 'BLOCKED');
  assert.ok(state('BLOCKED-1').reasons.some((reason) => reason.code === 'unmet_dependencies'));
  assert.equal(state('REVIEW-1').eligibility, 'AWAITING_REVIEW');
  assert.equal(state('VERIFY-1').eligibility, 'AWAITING_VERIFICATION');
  assert.equal(state('COMP-1').eligibility, 'COMPLETED');
  assert.equal(state('SUP-1').eligibility, 'SUPERSEDED');
  assert.equal(state('OWNER-1').eligibility, 'AWAITING_OWNER');
  assert.equal(state('CONFLICT-1').eligibility, 'POTENTIAL_CONFLICT');
  for (const item of result) {
    assert.equal(item.availability, 'unknown_not_confirmed');
    assert.ok(Array.isArray(item.reasons) && item.reasons.length > 0, `${item.cardId} has reasons`);
    assert.equal(item.assignedByAuthority.includes('not RizzForge'), true);
  }
});

test('deterministic role briefings respect budgets without dropping critical obligations', async () => {
  const base = projectionAt('2026-12-17T21:10:00Z');
  const minimalEntities = {
    ...base.entities,
    work_item: [], handoff: [], verification_request: [], verification: [], product_defect: [], release_artifact: [], version_discrepancy: [], forge_verification_combination: [],
    candidate_sequence: [], decision: [],
  };
  const roleByKey = new Map((minimalEntities.role || []).map((role) => [role.key, role]));
  const emptyCtx = {
    ...base, entities: minimalEntities, roleByKey, findings: [], incidents: [],
    decisions: { pending: [], derivedPending: [], explicitPending: [], conflicts: [], all: [] },
    verification: { matrix: [], requests: [], coverage: [], currentCandidate: null, currentCandidateVerification: { status: 'no_candidate', windows: null, historicalPasses: [] } },
    candidate: candidateBasics(minimalEntities),
    now: Date.parse('2026-12-17T21:40:00Z'), revision: 'briefing-rev', workspaceId: 'w', projectId: 'p', client: null,
    changeLogOverride: { entries: [], cursor: encodeChangeCursor(9n), resyncRequired: false, latestSeq: '9', earliestSeq: '1', total: 0 },
    sync: { intervalSeconds: 60, lastRun: null, explanation: {} },
  };
  const noChange = await buildBriefing(emptyCtx, 'forge-plugin', { since: encodeChangeCursor(9n) });
  assert.equal(noChange.changes.entries.length, 0);
  assert.ok(noChange.budget.estimatedTokens <= 150, `no-change briefing tokens=${noChange.budget.estimatedTokens}`);
  assert.equal(noChange.budget.truncated, false);
  assert.match(noChange.markdown, /No changes since cursor/);
  assert.match(noChange.markdown, /read-only|No GitHub writes/i);

  // Owner briefing must preserve pending owner decisions (critical) even under a small budget.
  const decisions = base.decisions;
  assert.ok(decisions.pending.length > 0);
  const ownerCtx = {
    ...base, entities: { ...minimalEntities, verification: [], verification_request: [], release_artifact: [], product_defect: [] },
    roleByKey, findings: base.result.findings.filter((finding) => finding.state !== 'resolved' && finding.humanIntervention).slice(0, 12),
    incidents: [], decisions, now: Date.parse('2026-12-17T21:40:00Z'), revision: 'briefing-rev', workspaceId: 'w', projectId: 'p', client: null,
  };
  const owner = await buildBriefing(ownerCtx, 'human-owner', { maxTokens: 200 });
  assert.equal(owner.ownerDecisions.length, decisions.pending.length, 'critical owner decisions are never dropped');
  assert.equal(owner.budget.criticalObligationsRetained, true);
  assert.ok(owner.recommendedNextActions.length > 0);
  assert.ok(owner.recommendedNextActions.every((action) => action.rationale));
  assert.equal(owner.policyBoundary.includes('never imply approval'), true);
  const windows = await buildBriefing(ownerCtx, 'windows-verification', { maxChars: 3000 });
  assert.equal(windows.role.key, 'windows-verification');
  assert.ok(windows.fullEvidencePaths.evidence);
});

test('change cursors are durable opaque values and invalid cursors request explicit resync', () => {
  assert.equal(decodeChangeCursor('').valid, true);
  assert.equal(decodeChangeCursor('').seq, 0n);
  const encoded = encodeChangeCursor(123n);
  const decoded = decodeChangeCursor(encoded);
  assert.equal(decoded.valid, true);
  assert.equal(decoded.seq, 123n);
  assert.equal(decodeChangeCursor('not-a-cursor').valid, false);
});

test('newer authoritative evidence: ade89114 respin supersedes 8e4e63ce, resolves defect/version discrepancy and RC3 is private-only', () => {
  const comments = [
    ...artifactComments,
    ...candidateComments,
    { commentKey: 'issue_comment:7821762553', createdAt: '2026-12-17T21:34:00Z', htmlUrl: 'https://example.invalid/ade', roleKey: 'windows-integrator', body: `## 0.9.1 candidate respin — \`ade89114\` — QA-confirmed defects corrected
**Pin:** commit \`ade891149c697030cdfde09803f814e01df3aea9\` · tree \`0791f229611c7080d7b42bb38e301d26bf5cb711\` on \`task/091-integration\`. Supersedes \`8e4e63ce\`.
1. **Positional CLI parsing** (QA-confirmed product defect): flags can no longer be misclassified.
2. **\`rizzdaw-rune\` version** aligned to \`0.9.1\` (lockfile refreshed).
Please run the full authoritative gate on \`ade89114\`.` },
    { commentKey: 'issue_comment:7821837062', createdAt: '2026-12-17T21:36:00Z', htmlUrl: 'https://example.invalid/rc3', roleKey: 'windows-integrator', body: `## rizzdaw-0.9.1-rc3-windows-x64.zip — corrective RC shipped to owner Desktop
- **Zip SHA-256: \`A26624F1B8CCE82BCA3B6CC6E2D31ABD1AACA3DCF042D1EA70DD942A6AC20EF3\`** · 84.0 MiB · 516 files
- Source pin: commit \`ade891149c697030cdfde09803f814e01df3aea9\` · tree \`0791f229611c7080d7b42bb38e301d26bf5cb711\`
- Package verification: manifest consistent (515 entries), CLI smoke green, exe-relative demo path present, dev generators absent
rc3 supersedes rc2 (creation-version stamping + CLI parsing). QA full authoritative gate on \`ade89114\` is the remaining release evidence.` },
    { commentKey: 'issue_comment:7821994259', createdAt: '2026-12-17T21:41:00Z', htmlUrl: 'https://example.invalid/ready', roleKey: 'release-engineering', body: 'Readiness updated to active candidate `ade891149c697030cdfde09803f814e01df3aea9` / tree `0791f229611c7080d7b42bb38e301d26bf5cb711`. Source version consistency now exits 0 with `rizzdaw-rune` 0.9.1; the Rune lock delta is only `rizzdaw-rune` 0.0.1 → 0.9.1. Source-version blocker is marked passed.' },
    { commentKey: 'issue_comment:7821899816', createdAt: '2026-12-17T21:38:00Z', htmlUrl: 'https://example.invalid/claim3', roleKey: 'windows-verification', body: 'Windows Verification Claim (Authoritative 0.9.1 RC3 Respin): Starting full independent native Windows MSVC gate on exact commit `ade891149c697030cdfde09803f814e01df3aea9` (required tree `0791f229611c7080d7b42bb38e301d26bf5cb711`).' },
  ];
  const resolverWithAde = { resolve: (value) => { const k = String(value || '').slice(0, 8).toLowerCase(); if (k === 'ade89114') return 'ade891149c697030cdfde09803f814e01df3aea9'; return liveResolver.resolve(value); } };
  const candidateSignals = extractCandidateSignals({ comments, verifications: [], resolver: resolverWithAde, now: Date.parse('2026-12-17T21:50:00Z') });
  assert.equal(candidateSignals.latestCandidate.revision.slice(0, 8), 'ade89114');
  assert.equal(candidateSignals.latestCandidate.tree, '0791f229611c7080d7b42bb38e301d26bf5cb711');
  assert.equal(candidateSignals.latestCandidate.frontend, 'Rune');
  const seq = candidateSignals.candidateSequence;
  assert.equal(seq.find((x) => x.revision.startsWith('8e4e63ce')).status, 'superseded');
  assert.equal(seq.find((x) => x.revision.startsWith('ade89114')).status, 'declared_active');
  const arts = extractArtifactSignals({ comments, resolver: resolverWithAde, now: Date.parse('2026-12-17T21:50:00Z'), config });
  assert.equal(arts.releaseArtifacts.length, 2);
  const rc3 = arts.releaseArtifacts.find((a) => a.name.includes('rc3'));
  assert.equal(rc3.sha256, 'a26624f1b8cce82bca3b6cc6e2d31abd1aaca3dcf042d1ea70dd942a6ac20ef3');
  assert.equal(rc3.revision.slice(0, 8), 'ade89114');
  assert.equal(rc3.distribution, 'private_owner_delivery');
  assert.equal(rc3.packageChecks.manifestInternalConsistency, true);
  assert.equal(rc3.packageChecks.manifestEntries, 515);
  assert.equal(rc3.releaseReady, false);
  const defect = arts.productDefects.find((d) => d.revision.startsWith('8e4e63ce'));
  assert.equal(defect.confirmed, true);
  assert.equal(defect.resolved, true);
  assert.equal(defect.resolvedByRevision.slice(0, 8), 'ade89114');
  assert.equal(defect.publicReleaseBlocked, false);
  assert.equal(arts.versionDiscrepancies.every((d) => d.resolved === true), true);
  assert.equal(arts.forgeCombinations.length, 2);
});

test('full candidate gate verification is distinguished from documentation-only and focused passes', () => {
  const base = projectionAt('2026-12-17T21:10:00Z');
  const candidate = {
    revision: 'ade891149c697030cdfde09803f814e01df3aea9', tree: '0791f229611c7080d7b42bb38e301d26bf5cb711',
    branch: 'task/091-integration', declaredAt: '2026-12-17T21:34:00Z', frontend: 'Rune', version: '0.9.1', versionBumped: true,
  };
  const baseVerification = {
    id: 'verification:docs', title: 'Summary', productKey: 'rizzdaw-desktop', platform: 'docs', result: 'passed',
    primaryRevision: candidate.revision, treeSha: candidate.tree, occurredAt: '2026-12-17T21:41:00Z', isDocOnly: true,
    excerpt: 'Documentation-only verification; native build and test gates not run.',
  };
  const run = (extra) => {
    const entities = { ...base.entities, product: (base.entities.product || []).map((p) => p.key === 'rizzdaw-desktop' ? { ...p, candidateRevision: candidate.revision, candidateTree: candidate.tree } : p) };
    return buildVerificationData({
      verifications: [baseVerification, ...extra], requests: [], products: entities.product,
      branches: [], findings: [], candidate: { effective: candidate, manifest: { candidateRevision: candidate.revision } }, now: Date.parse('2026-12-17T21:50:00Z'),
    });
  };
  const docsOnly = run([]);
  assert.equal(docsOnly.currentCandidateVerification.status, 'not_verified');
  assert.equal(docsOnly.currentCandidateVerification.fullGateVerified, false);
  const focused = run([{ id: 'verification:focused', title: 'Focused Defect & Reusable Core/Save Verification — 8e4e63ce', productKey: 'rizzdaw-desktop', platform: 'windows', result: 'passed', primaryRevision: candidate.revision, treeSha: candidate.tree, occurredAt: '2026-12-17T21:45:00Z', isDocOnly: false, excerpt: 'Focused checks passed; full scripts/check.ps1 held pending respin.' }]);
  assert.equal(focused.currentCandidateVerification.status, 'focused_only');
  assert.equal(focused.currentCandidateVerification.fullGateVerified, false);
  const full = run([{ id: 'verification:full', title: 'Windows full native gate — exact candidate ade89114', productKey: 'rizzdaw-desktop', platform: 'windows', result: 'passed', primaryRevision: candidate.revision, treeSha: candidate.tree, occurredAt: '2026-12-17T21:50:00Z', isDocOnly: false, excerpt: 'scripts/check.ps1 and full workspace tests passed.' }]);
  assert.equal(full.currentCandidateVerification.status, 'verified');
  assert.equal(full.currentCandidateVerification.fullGateVerified, true);
});

test('recorded relayed owner approval is distinguished from authenticated owner authority and implementation/package stages', () => {
  const ev = evidenceAt(corpus, '2026-12-17T21:50:00Z');
  const reviewComment = ev.comments.find((comment) => String(comment.commentKey).includes('7819518471'));
  const approvalComment = {
    commentKey: 'issue_comment:7822021886', createdAt: '2026-12-17T21:44:01Z', htmlUrl: 'https://example.invalid/owner-approval',
    authorLogin: 'mojomast', roleKey: 'human-owner', attribution: { confidence: 'tentative' },
    body: '**Owner decision received: BSL-1.0 is approved.** Kyle confirmed acceptance of the Boost Software License 1.0 dependencies (`clipboard-win 5.5.0`, `error-code 3.4.0`) entering through the Rune framework clipboard chain. Windows integrator is implementing: accept BSL-1.0 in the license policy configuration, generate the independent Rune workspace notices with both crate notices and the full BSL-1.0 text, and integrate them into the package alongside the existing workspace notices.',
  };
  const recognitionComment = {
    commentKey: 'issue_comment:7822078573', createdAt: '2026-12-17T21:45:51Z', htmlUrl: 'https://example.invalid/recognition',
    authorLogin: 'devin-ai-integration[bot]', roleKey: 'release-engineering', attribution: { confidence: 'confirmed' },
    body: 'Response to the owner BSL-1.0 decision in comment `7822021886`: Readiness is updated at `6b5bef19`. The owner approval is recorded as release evidence for `clipboard-win 5.5.0` and `error-code 3.4.0`; the policy blocker is no longer blocked on an owner decision. The release blocker remains open only for implementation/verification: accept BSL-1.0 in the independent Rune license policy configuration, generate Studio/Rune notices containing both crate notices plus the full BSL-1.0 text, integrate them beside the root notices, and verify them in the extracted package.',
  };
  const signals = extractPackagingSignals({
    config, repository: { htmlUrl: 'https://github.com/mojomast/rizzdaw' },
    comments: [reviewComment, approvalComment, recognitionComment], documents: ev.documents, resolver: liveResolver, now: Date.parse('2026-12-17T21:50:00Z'),
  });
  assert.equal(signals.packagingReviews.length, 1);
  const notices = signals.packagingReviews[0].validation.noticesClaim;
  assert.ok(notices.recordedOwnerApproval);
  assert.equal(notices.recordedOwnerApproval.commentId, '7822021886');
  assert.equal(notices.recordedOwnerApproval.sharedGitHubLogin, true);
  assert.equal(notices.recordedOwnerApproval.authenticatedOwnerAuthorization, false);
  assert.equal(notices.recordedOwnerApproval.provenance, 'relayed_third_person_record');
  assert.match(notices.recordedOwnerApproval.provenanceUncertainty, /shared account/i);
  assert.match(notices.recordedOwnerApproval.provenanceUncertainty, /cannot independently authenticate/i);
  assert.equal(notices.authenticatedOwnerAuthorization.granted, false);
  assert.equal(notices.authenticatedOwnerAuthorization.status, 'not_independently_authenticated');
  assert.equal(notices.releaseEngineeringRecognition.commentId, '7822078573');
  assert.equal(notices.ownerDecisionPending, false);
  assert.equal(notices.implementationPending, true);
  assert.equal(notices.policyDecisionRequired, false);
  assert.equal(notices.status, 'recorded_owner_approval_implementation_pending');
  assert.equal(notices.configurationImplemented.status, 'not_observed');
  assert.equal(notices.configurationImplemented.verified, false);
  assert.equal(notices.noticesGenerated.status, 'not_observed');
  assert.equal(notices.packagedNoticesVerified.verified, false);
  assert.equal(notices.resolvedByPolicy, false);

  // A claims-only comment may mark a claimed stage but never independently verified stages.
  const claimsOnly = extractPackagingSignals({
    config, repository: { htmlUrl: 'https://github.com/mojomast/rizzdaw' },
    comments: [reviewComment, approvalComment, recognitionComment, {
      commentKey: 'issue_comment:7823000000', createdAt: '2026-12-17T21:55:00Z', htmlUrl: 'https://example.invalid/claim', authorLogin: 'mojomast', roleKey: 'windows-integrator',
      body: 'Updated experimental/rune/about.toml to accept BSL-1.0 in the license policy configuration. Rune notices generated with both crate notices and full BSL-1.0 terms. Packaged notices verified in the extracted package.',
    }], documents: ev.documents, resolver: liveResolver, now: Date.parse('2026-12-17T21:56:00Z'),
  });
  const stages = claimsOnly.packagingReviews[0].validation.noticesClaim;
  assert.equal(stages.authenticatedOwnerAuthorization.granted, false);
  assert.equal(['claimed', 'observed'].includes(stages.configurationImplemented.status), true);
  assert.equal(stages.packagedNoticesVerified.verified, false, 'comment claim alone is not verified packaged evidence');
  assert.equal(stages.resolvedByPolicy, false);

  // Owner decisions must not show BSL-1.0 as pending when recorded approval exists.
  const base = projectionAt('2026-12-17T21:10:00Z');
  const productStates = base.products.map((product) => product.key === 'rizzdaw-desktop'
    ? { ...product, reconciled: { ...product.reconciled, packaging: { ...(product.reconciled.packaging || {}), notices: { ...(product.reconciled.packaging?.notices || {}), ownerDecisionPending: false, implementationPending: true, policyPending: false, recordedOwnerApproval: notices.recordedOwnerApproval, releaseEngineeringRecognition: notices.releaseEngineeringRecognition, authenticatedOwnerAuthorization: notices.authenticatedOwnerAuthorization, configurationImplemented: notices.configurationImplemented, noticesGenerated: notices.noticesGenerated, packagedNoticesVerified: notices.packagedNoticesVerified, status: notices.status } } } }
    : product);
  const decisions = buildOwnerDecisions({ entities: base.entities, findings: base.result.findings, productStates });
  assert.equal(decisions.pending.some((item) => item.kind === 'licensing_policy'), false);
  assert.equal(decisions.licensing.recordedOwnerApproval.commentId, '7822021886');
  assert.equal(decisions.licensing.authenticatedOwnerAuthorization.granted, false);
});

test('logical role binding authorization uses explicit owner-assigned device bindings, never display names', async () => {
  const { roleFromBinding, roleAllowed, roleBindingForActor } = await import('../../apps/api/operations/agent-intelligence.mjs');
  const fakeActor = { actorType: 'agent', displayName: 'Linux Coordinator Agent', role: 'observer' };
  assert.equal(roleBindingForActor(config, fakeActor), null, 'display name binding is removed');
  assert.equal(roleAllowed(fakeActor, config, 'linux-coordinator', null), false);
  assert.equal(roleAllowed(fakeActor, config, 'linux-coordinator', 'linux-coordinator'), true);
  assert.equal(roleAllowed(fakeActor, config, 'windows-integrator', 'linux-coordinator'), false);
  assert.equal(roleFromBinding({ active: true, logicalRoleKey: 'linux-coordinator' }, config), 'linux-coordinator');
  assert.equal(roleFromBinding({ active: false, logicalRoleKey: 'linux-coordinator' }, config), null);
  assert.equal(roleFromBinding({ active: true, logicalRoleKey: 'not-a-role' }, config), null);
  assert.equal(roleAllowed({ actorType: 'human' }, config, 'human-owner', null), true);
});
