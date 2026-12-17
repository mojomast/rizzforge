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
  const packagingIncident = incidents.find((incident) => incident.key === 'packaging-091');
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
