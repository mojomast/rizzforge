import test from 'node:test';
import assert from 'node:assert/strict';
import {extractActionableSubject} from '../../apps/api/operations/actionable-subjects.mjs';
import {buildOperationalPrioritization, buildEvidenceAvailability, evaluatePrioritization} from '../../apps/api/operations/prioritization.mjs';
import {planInvestigation} from '../../apps/api/operations/investigation.mjs';
import {summarizeObservedPackages} from '../../apps/api/operations/operational-state.mjs';

const NOW = Date.parse('2026-02-10T12:00:00Z');
function config() {
  return {
    roles: [
      {key: 'alpha-coordinator', name: 'Alpha Coordinator', kind: 'persistent', productKeys: ['atlas-app', 'plugin-addon'], seesAllWork: true, dispatchAuthority: true, canActOnRelease: true},
      {key: 'beta-runner', name: 'Beta Runner', kind: 'persistent', productKeys: ['atlas-app', 'plugin-addon']},
      {key: 'gamma-verifier', name: 'Gamma Verifier', kind: 'persistent', productKeys: ['atlas-app'], canVerify: true, canActOnRelease: true},
      {key: 'delta-release', name: 'Delta Release', kind: 'persistent', productKeys: ['atlas-app'], releaseAssemblyAuthority: true, manifestReconciliation: true, canActOnRelease: true},
      {key: 'omega-owner', name: 'Omega Owner', kind: 'human', productKeys: ['atlas-app']},
    ],
    products: [
      {key: 'atlas-app', name: 'Atlas App', kind: 'desktop-application', branchPatterns: ['^work/'], independent: false, aliases: ['Atlas']},
      {key: 'plugin-addon', name: 'Plugin Addon', kind: 'audio-plugin', branchPatterns: ['^plugin/', '^task/plugin-'], independent: true, aliases: ['Addon', 'Plugin']},
    ],
  };
}
const cfg = config();
const comment = (id, body, createdAt, roleKey = null) => ({commentKey: `issue_comment:${id}`, body, createdAt, htmlUrl: `https://example.invalid/${id}`, roleKey, authorLogin: 'shared-user', pullNumber: 5, attribution: {confidence: 'strongly_inferred'}});
const subject = (id, body, at, roleKey = null) => extractActionableSubject(comment(id, body, at, roleKey), {config: cfg, now: NOW});

test('recipient attribution separates evidence author from explicitly addressed receiver and parses additive/reply results', () => {
  const request = subject('1101', 'Independent review found an edge. Beta Runner please run the isolated probe once on a Linux slot, return failing names to Alpha Coordinator and continue.', '2026-02-10T11:40:00Z', 'alpha-coordinator');
  assert.equal(request.action, 'verification_request');
  assert.equal(request.evidenceAuthorRoleKey, 'alpha-coordinator');
  assert.equal(request.requestedReceiverRoleKey, 'beta-runner');
  assert.equal(request.responsibleRoleKey, 'beta-runner');
  assert.equal(request.recipientAttribution.basis, 'direct_please');

  const completed = subject('1102', '## Native Windows Verification — `plugin-branch` @ `1a2b3c4d`\n\n- **Exact Source Identity:** commit `1a2b3c4d`\n- **Overall Verdict:** NATIVE WINDOWS PASS\n- **Result:** `14 passed, 0 failed, 0 skipped`\n- This supersedes prior evidence.', '2026-02-10T11:45:00Z', 'gamma-verifier');
  assert.equal(completed.action, 'verification_assessment');
  assert.equal(completed.result, 'passed');
  assert.notEqual(completed.action, 'target_amendment');
  assert.equal(completed.requestedReceiverRoleKey, null);

  const amendment = subject('1103', '## Pin amendment + journeys\n\nPin amendment: respin target is now `9f8e7d6c`.\n\nFast-follow commit included.', '2026-02-10T11:46:00Z', 'alpha-coordinator');
  assert.equal(amendment.action, 'target_amendment');
  assert.equal(amendment.targetRevision, '9f8e7d6c');

  const reply = subject('1104', 'Reply to comment `1101`: isolated probe executed once at the requested pin.\n\nResult: **2 passed / 2 failed**\n\nPassing: one, two. Failing: three, four.', '2026-02-10T11:50:00Z', 'beta-runner');
  assert.equal(reply.action, 'verification_assessment');
  assert.equal(reply.result, 'failed');
  assert.deepEqual(reply.testOutcomes.at(-1), {passed: 2, failed: 2, skipped: null});
  assert.ok(reply.referencedCommentIds.includes('1101'));
});

test('deterministic prioritization separates completed independent verification, amendments, closures, blockers, uncertainty and optional enrichment', () => {
  const completedIndependent = subject('1201', '## Native Windows MSVC Verification — `task/plugin-feature` @ `a1b2c3d4`\n\n- **Overall Verdict:** PASS\n- **Result:** `20 passed, 0 failed, 0 skipped`\n- Previous run superseded.', '2026-02-10T11:55:00Z', 'gamma-verifier');
  assert.equal(completedIndependent.action, 'verification_assessment');

  const oldAmendment = subject('1202', '## Pin amendment\n\nrespin target is now `b2c3d4e5`.\n\nOpen evaluation input.', '2026-02-10T11:20:00Z', 'alpha-coordinator');
  assert.equal(oldAmendment.action, 'target_amendment');

  const closedRequest = subject('1203', 'Alpha Coordinator: Beta Runner please run the isolated probe once at `c3d4e5f6`; report exact names.', '2026-02-10T11:30:00Z', 'alpha-coordinator');
  assert.equal(closedRequest.action, 'verification_request');
  assert.equal(closedRequest.requestedReceiverRoleKey, 'beta-runner');
  const closure = subject('1204', 'Reply to comment `1203`: isolated probe executed once at the requested pin.\n\nResult: **1 passed / 0 failed**. No further exact runs useful.', '2026-02-10T11:35:00Z', 'beta-runner');
  assert.equal(closure.action, 'verification_assessment');

  const currentRequest = subject('1205', 'Gamma Verifier please review the new sample once and report exact findings.', '2026-02-10T11:58:00Z', 'alpha-coordinator');
  assert.equal(currentRequest.action, 'verification_request');
  assert.equal(currentRequest.requestedReceiverRoleKey, 'gamma-verifier');

  const independentRequest = subject('1206', 'Addon work: Beta Runner please run the addon smoke test once on `plugin/smoke`.', '2026-02-10T11:59:00Z', 'alpha-coordinator');
  assert.equal(independentRequest.action, 'verification_request');
  assert.equal(independentRequest.requestedReceiverRoleKey, 'beta-runner');

  const artifactSha = 'd'.repeat(64);
  const canonicalPackages = [{
    name: 'atlas-rc.zip', sha256: artifactSha, sourceRevision: 'e'.repeat(40), artifactKind: 'private_release_package',
    nonFinal: false, transferExactMatch: true, transferMismatch: false, transferState: 'exact_match',
    complianceOutcome: 'failed_or_blocker', scopedComplianceOutcome: 'failed_or_blocker', executionResult: 'failed_or_partial',
    packageFullyCompliant: false, verifierRevision: 'f'.repeat(40), failedScopes: ['notice-check'], unaffectedScopedChecks: ['smoke'],
    supersededOverallPass: false, closedForFurtherExecution: false, sourceUrl: 'https://example.invalid/201-src',
  }, {
    name: 'atlas-eval.zip', sha256: '1'.repeat(64), sourceRevision: 'b2c3d4e5', artifactKind: 'evaluation_or_input_package',
    nonFinal: true, transferExactMatch: true, transferMismatch: false, transferState: 'exact_match', complianceOutcome: 'passed', executionResult: 'passed',
    packageFullyCompliant: true, failedScopes: [], unaffectedScopedChecks: [], supersededOverallPass: false, closedForFurtherExecution: true,
  }];
  const packages = [{
    id: 'package:dup-one', name: 'atlas-rc.zip', sha256: artifactSha, status: 'conflicting',
    missingEvidence: [], conflictingEvidence: [
      {key: 'verification_execution_result', label: 'Verification execution and result', detail: 'latest failed scope notice-check'},
      {key: 'compliance_notices', label: 'Compliance/notices outcome', detail: 'compliance blocker'},
      {key: 'package_full_compliance', label: 'Package fully compliant', detail: 'not fully compliant'},
    ], sourceEvidence: ['https://example.invalid/201-src'],
  }, {
    id: 'package:dup-two', name: 'atlas-rc.zip', sha256: artifactSha, status: 'conflicting',
    missingEvidence: [{key: 'package_identity', label: 'Package name and SHA-256 identity', detail: 'identity missing from duplicate subject', blocking: true}],
    conflictingEvidence: [
      {key: 'verification_execution_result', label: 'Verification execution and result', detail: 'same blocker'},
    ], sourceEvidence: ['https://example.invalid/201-src-alt'],
  }];
  const completeness = {
    verificationRequests: [closedRequest, currentRequest, independentRequest].map(s => ({
      id: s.id, commentId: s.commentId, title: s.whatChanged, action: s.action, status: 'pending_actionable', entityType: 'actionable_request',
      actionable: true, targetRoleKey: s.responsibleRoleKey, targetRevision: s.targetRevision, targetBranch: s.targetBranch,
      requestedAction: s.requestedAction, occurredAt: s.occurredAt, sourceUrl: s.sourceUrl,
    })).concat([{
      id: 'readiness:verification:asset-check', title: 'Asset check on exact package', status: 'pending_actionable', entityType: 'verification_request',
      actionable: true, targetRoleKey: 'gamma-verifier', occurredAt: '2026-02-10T11:50:00Z', sourceUrl: 'https://example.invalid/readiness',
    }]),
    packages,
    decisions: [{id: 'decision:release', entityType: 'release_decision', title: 'Release packaging decision', missingEvidence: [{key: 'package_verification_stage', label: 'Packaged verification', detail: 'packaged verification not observed', blocking: true}], conflictingEvidence: [], sourceEvidence: ['https://example.invalid/decision']}],
    candidates: [{id: 'candidate:active', candidateRevision: 'e'.repeat(40), revision: 'e'.repeat(40), missingEvidence: [{key: 'exact_candidate_verification', label: 'Exact candidate verification', detail: 'not verified', blocking: true}], conflictingEvidence: [], sourceEvidence: ['https://example.invalid/candidate']}],
    handoffs: [],
    criticalOmissions: [
      {code: 'compliance_notices', subjectType: 'package', subjectId: 'package:dup-one', title: 'atlas-rc.zip', whatMissing: 'compliance blocker', why: 'compliance', severity: 'critical', sourceUrl: 'https://example.invalid/201-src'},
      {code: 'package_identity', subjectType: 'package', subjectId: 'package:dup-two', title: 'atlas-rc.zip', whatMissing: 'identity missing', why: 'identity', severity: 'high', sourceUrl: 'https://example.invalid/201-src-alt'},
      {code: 'exact_candidate_verification', subjectType: 'candidate', subjectId: 'candidate:active', title: 'Candidate active', whatMissing: 'not verified', why: 'gate', severity: 'critical', sourceUrl: 'https://example.invalid/candidate'},
      {code: 'verification_obligation_open', subjectType: 'verification_request', subjectId: 'readiness:verification:asset-check', title: 'Asset check on exact package', whatMissing: 'no matching result', why: 'gate', severity: 'high', sourceUrl: 'https://example.invalid/readiness'},
    ],
    counts: {},
  };
  const freshness = {configured: true, status: 'fresh_verified', visibilityHealthy: true, requiredUnprocessedEvidenceCount: 0, optionalUnprocessedEvidenceCount: 140, pendingSyncRequests: 0, pendingReconciliation: true, staleOrUncheckedSources: [], missingOrInaccessibleSources: [], distinctions: {upstreamCheckedRecently: true}};
  const applicability = {
    activeCandidate: {revision: 'e'.repeat(40), tree: '2'.repeat(40), branch: 'work/release', formal: true},
    candidates: [{revision: 'e'.repeat(40), tree: '2'.repeat(40), formal: true, status: 'active_declared_candidate'}, {revision: 'b2c3d4e5', formal: true, status: 'superseded_formal_candidate'}],
    productDefects: [], artifacts: [],
  };
  const output = buildOperationalPrioritization({
    config: cfg, now: NOW, role: 'alpha-coordinator', revision: 'rev-test',
    subjects: [completedIndependent, oldAmendment, closedRequest, closure, currentRequest, independentRequest],
    completeness, freshness, applicability, canonicalPackages,
  });
  assert.equal(output.nextPin.nextExpectedRevision, null);
  assert.equal(output.nextPin.kind, 'no_pending_primary_target_amendment');
  assert.ok(output.informationalFindings.some(item => item.commentId === '1201' && item.independentProduct && item.kind === 'completed_verification'));
  assert.ok(output.amendments.some(item => item.commentId === '1202' && item.status === 'superseded'));
  assert.equal(output.evidenceAvailability.confidence, 'high');
  assert.equal(output.evidenceAvailability.requiredEvidence.state, 'available_and_fresh');
  assert.equal(output.evidenceAvailability.optionalEnrichment.state, 'awaiting_local_processing');
  assert.equal(output.evidenceAvailability.optionalEnrichment.optionalUnprocessed, 140);
  assert.equal(output.evidenceAvailability.requiredPendingReconciliation, false);
  // Completed request is historical; current primary request is actionable with explicit receiver.
  const closed = output.excludedObligations.find(item => item.commentId === '1203');
  assert.equal(closed.classification, 'historical');
  assert.equal(closed.receiverRoleKey, 'beta-runner');
  assert.equal(closed.evidenceAuthorRoleKey, 'alpha-coordinator');
  const current = output.actionableObligations.find(item => item.commentId === '1205');
  assert.ok(current);
  assert.equal(current.receiverRoleKey, 'gamma-verifier');
  assert.equal(current.evidenceAuthorRoleKey, 'alpha-coordinator');
  // Duplicate package facts collapse; identity false-positive is excluded; one confirmed blocker remains.
  assert.equal(output.confirmedBlockers.filter(item => item.artifactSha256 === artifactSha).length, 1);
  assert.ok(output.excludedObligations.some(item => item.classification === 'false_positive' && item.gapKey === 'package_identity'));
  assert.ok(output.excludedObligations.some(item => item.classification === 'duplicate' && item.kind === 'package_gap'));
  // Confirmed blockers are executable recommendations; release gates are separate.
  const top = output.recommendedActions.slice(0, 3);
  assert.ok(top.some(action => action.category === 'confirmed_blocker'));
  assert.ok(!top.some(action => action.category === 'unverified_required_gate'), 'release gates are not executable assignments');
  assert.ok(output.releaseGates.some(action => action.category === 'unverified_required_gate'));
  assert.equal(top[0].category, 'confirmed_blocker', 'primary-scope blockers rank ahead of independent-product work');
  const index1206 = top.findIndex(action => action.commentId === '1206');
  assert.ok(index1206 === -1 || index1206 > 0, 'independent product request should not displace primary-scope blockers');
  // Evaluation metrics against explicit development gold labels.
  const gold = {
    validObligationIds: [...output.actionableObligations, ...output.unresolvedObligations].map(item => item.id),
    topActions: [
      {category: 'confirmed_blocker', receiverRoleKey: 'delta-release'},
    ],
    recipientExpectations: [
      {commentId: '1203', evidenceAuthorRoleKey: 'alpha-coordinator', receiverRoleKey: 'beta-runner'},
      {commentId: '1205', evidenceAuthorRoleKey: 'alpha-coordinator', receiverRoleKey: 'gamma-verifier'},
      {commentId: '1206', evidenceAuthorRoleKey: 'alpha-coordinator', receiverRoleKey: 'beta-runner'},
    ],
  };
  const metrics = evaluatePrioritization(output, gold);
  assert.equal(metrics.top1Correct, true);
  assert.equal(metrics.top3Correct, true);
  assert.equal(metrics.top3HitRate, 1);
  assert.equal(metrics.actionableObligationPrecision, 1);
  assert.equal(metrics.staleObligationRate, 0);
  assert.equal(metrics.recipientAccuracy, 1);
  assert.equal(metrics.unnecessaryInvestigationTargets, 0);

  // Prioritization-aware investigation returns prioritized local evidence, reports optional local-only processing, and emits no unnecessary remote target.
  const ctx = {config: cfg, now: NOW, revision: 'rev-test', entities: {actionable_subject: [completedIndependent, oldAmendment, closedRequest, closure, currentRequest, independentRequest], verification: [], verification_request: [], document_acceptance_claim: []}, findings: []};
  const plan = planInvestigation(ctx, {role: 'alpha-coordinator', freshness, completeness, prioritization: output, budgets: {maxTargets: 2, maxRequests: 2, maxSeconds: 5}});
  assert.ok(plan.targets.length <= 2);
  assert.ok(plan.targets.every(t => t.readOnly === true && t.requestBudget === 1 && t.expectedInformation));
  assert.equal(plan.prioritization.awaitingProcessing.observations, 140);
  assert.equal(plan.prioritization.awaitingProcessing.remoteRefreshRequired, false);
  assert.equal(plan.unnecessaryInvestigationTargets.length, 0);
  assert.ok(plan.localEvidence.some(item => item.kind === 'prioritized_action'));
});

test('required-evidence problems lower confidence while optional pending enrichment remains local-only', () => {
  const high = buildEvidenceAvailability({configured: true, status: 'fresh_verified', visibilityHealthy: true, requiredUnprocessedEvidenceCount: 0, optionalUnprocessedEvidenceCount: 20, pendingSyncRequests: 0, pendingReconciliation: true, staleOrUncheckedSources: [], missingOrInaccessibleSources: []});
  assert.equal(high.confidence, 'high');
  assert.equal(high.requiredPendingReconciliation, false);
  const stale = buildEvidenceAvailability({configured: true, status: 'stale_or_unverified_upstream', visibilityHealthy: false, requiredUnprocessedEvidenceCount: 0, optionalUnprocessedEvidenceCount: 0, pendingSyncRequests: 0, pendingReconciliation: false, staleOrUncheckedSources: [{name: 'comments'}], missingOrInaccessibleSources: []});
  assert.equal(stale.confidence, 'low');
  assert.equal(stale.requiredPendingReconciliation, true);
  const pending = buildEvidenceAvailability({configured: true, status: 'incomplete_sync', visibilityHealthy: false, requiredUnprocessedEvidenceCount: 3, optionalUnprocessedEvidenceCount: 5, pendingSyncRequests: 1, pendingReconciliation: true, staleOrUncheckedSources: [], missingOrInaccessibleSources: []});
  assert.equal(pending.confidence, 'low');
  assert.equal(pending.requiredEvidence.state, 'incomplete_or_unverified');
});

test('hash-only unnamed transfer evidence does not fabricate an unnamed package summary row', () => {
  const packages = summarizeObservedPackages({release_artifact: [], actionable_subject: [{
    id: 'actionable:comment:900', commentId: '900', action: 'artifact_transfer', occurredAt: '2026-02-10T11:00:00Z',
    whatChanged: 'Debug executable triage addendum', artifactNames: [], artifactSha256: '9'.repeat(64), nonFinal: true,
    transfer: {observed: true, exactMatch: false, mismatch: false, nonFinal: true},
  }]}, null);
  assert.equal(packages.length, 0);
});
