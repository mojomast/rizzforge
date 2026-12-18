import test from 'node:test';
import assert from 'node:assert/strict';
import {loadConfig} from './replay.mjs';
import {validateConfig} from '../../apps/api/operations/config.mjs';
import {
  classifyWorkItem, classifyAssignment, classifyReleaseBlocker, classifyVerificationOutcome,
  classifyVerificationRequest, classifyArtifact, classifyHandoff, classifyDecision,
} from '../../apps/api/operations/operational-entities.mjs';
import {extractActionableSubject, extractActionableSubjects} from '../../apps/api/operations/actionable-subjects.mjs';
import {extractLicensingApprovalProvenance} from '../../apps/api/operations/packaging.mjs';
import {assessCompleteness} from '../../apps/api/operations/completeness.mjs';
import {planInvestigation, investigationBudgets} from '../../apps/api/operations/investigation.mjs';
import {projectChangeEntry} from '../../apps/api/operations/agent-intelligence.mjs';
import {buildHydrationProjection} from '../../apps/api/operations/hydration.mjs';
import {buildOperationalStateSnapshot, summarizeObservedPackages, operationalStateFromProjectionData} from '../../apps/api/operations/operational-state.mjs';
import {candidateBasics, buildVerificationData} from '../../apps/api/operations/dashboard-model.mjs';
import {boundedGitHub} from '../../apps/workers/operations/sync.mjs';
import {parseStatusReport} from '../../apps/api/operations/parsing.mjs';
import {extractBlobDocumentReferences, extractCommitDocumentReferences, extractDocumentAcceptanceClaims} from '../../apps/api/operations/document-discovery.mjs';
import {normalizeCommit} from '../../apps/api/operations/evidence.mjs';
import {reconcileWorkCounts, formatWorkCountReconciliation} from '../../apps/api/operations/operational-state.mjs';

const NOW = Date.parse('2026-01-02T00:00:00.000Z');

function syntheticConfig() {
  return validateConfig({
    schemaVersion: 1, projectKey: 'hardening-test', displayName: 'Hardening Test Project', description: 'Synthetic project.',
    repositories: [{provider: 'github', owner: 'example', name: 'atlas', alias: 'atlas', defaultBranch: 'main'}],
    roles: [
      {key: 'coordinator', name: 'Coordinator', kind: 'persistent', responsibilities: ['Integration'], productKeys: ['atlas-app']},
      {key: 'verifier', name: 'Verifier', kind: 'persistent', responsibilities: ['Verification'], productKeys: ['atlas-app'], aliases: ['QA']},
      {key: 'release', name: 'Release Engineering', kind: 'persistent', responsibilities: ['Release'], productKeys: ['atlas-app']},
      {key: 'owner', name: 'Owner', kind: 'human', responsibilities: ['Decisions'], sharedLogin: true, githubLogins: ['shared-user']},
    ],
    products: [
      {key: 'atlas-app', name: 'Atlas App', kind: 'desktop-application', aliases: ['Atlas'], productionPaths: ['src/'], platforms: ['linux']},
      {key: 'plugin-addon', name: 'Plugin Addon', kind: 'audio-plugin', independent: true, productionPaths: ['plugin/'], platforms: ['linux']},
    ],
    milestones: [{key: 'M1', label: 'M1 · Foundation', patterns: ['M1'], productKey: 'atlas-app'}],
  });
}

function syntheticCtx(overrides = {}) {
  const config = syntheticConfig();
  const work = {id: 'card:A1', cardId: 'A1', title: 'Implement feature', state: 'accepted', productKey: 'atlas-app', milestone: 'M1', ownerRoleKey: 'coordinator', requires: [], confidence: 'confirmed'};
  const entities = {
    work_item: [work], candidate_declaration: [], verification: [], verification_request: [], handoff: [], decision: [], release_artifact: [], product_defect: [], actionable_subject: [],
    ...overrides.entities,
  };
  return {
    config, entities, findings: [], incidents: [], now: NOW, revision: 'rev-1', workspaceId: 'w', projectId: 'p',
    verification: {matrix: [], requests: [], coverage: [], currentCandidate: null, currentCandidateVerification: {status: 'no_candidate'}, ...(overrides.verification || {})},
    productStates: [], decisions: {pending: [], derivedPending: [], explicitPending: [], all: []}, ...overrides,
  };
}

test('shared entity classifiers expose documented, latest observed, reconciled and completion dimensions honestly', () => {
  const accepted = classifyWorkItem({id: 'card:A1', title: 'Accepted task', state: 'accepted', extractionMethod: 'ledger_table'}, {now: NOW});
  assert.equal(accepted.reconciledState, 'Completed');
  assert.equal(accepted.documentedState, 'accepted');
  assert.equal(accepted.latestObservedState, 'accepted');
  assert.equal(accepted.completion.reported, true);
  assert.equal(accepted.completion.independentlyVerified, false);
  assert.equal(accepted.completion.level, 'reported_complete_unverified_scope');
  const active = classifyWorkItem({id: 'card:A2', title: 'Active task', state: 'active'}, {now: NOW});
  assert.equal(active.reconciledState, 'In progress');
  assert.equal(active.inProgress, true);
  const blocked = classifyWorkItem({id: 'card:A3', title: 'Blocked task', state: 'planned', requires: ['A1']}, {now: NOW, eligibility: {eligibility: 'BLOCKED', dependencies: [{cardId: 'A1', state: 'active'}]}});
  assert.equal(blocked.reconciledState, 'Blocked');
  const unknown = classifyWorkItem({id: 'card:A4', title: 'Mystery', state: 'weird-state'}, {now: NOW});
  assert.equal(unknown.reconciledState, 'Unknown');
  const deferred = classifyWorkItem({id: 'card:A5', title: 'Later', state: 'deferred'}, {now: NOW});
  assert.equal(deferred.reconciledState, 'Deferred');
  const reviewVerified = classifyWorkItem({id: 'card:A6', title: 'Review', state: 'review'}, {now: NOW, verification: {status: 'passed', outcome: {result: 'passed'}}});
  assert.equal(reviewVerified.reconciledState, 'Ready for integration');
  const assignment = classifyAssignment({id: 'assignment:coordinator:current', roleKey: 'coordinator', state: 'open pull request', observedAt: new Date(NOW - 1000).toISOString()}, {now: NOW});
  assert.equal(assignment.explicitlyAssignedInRizzForge, false);
  assert.equal(assignment.current, true);
  assert.equal(assignment.associationKind, 'branch_or_pull_request_tracking');
  const stale = classifyAssignment({roleKey: 'verifier', state: 'last observed: verification claim', observedAt: '2025-01-01T00:00:00Z'}, {now: NOW});
  assert.equal(stale.superseded, true);
  const independent = classifyReleaseBlocker({id: 'plugin-req', productKey: 'plugin-addon', status: 'pending', gateType: 'forge_requirement'}, {primaryProductKey: 'atlas-app', independentProductKeys: ['plugin-addon']});
  assert.equal(independent.independentProduct, true);
  assert.equal(independent.blocksPrimaryRelease, false);
  const passed = classifyReleaseBlocker({id: 'resolved-1', productKey: 'atlas-app', status: 'passed'}, {primaryProductKey: 'atlas-app'});
  assert.equal(passed.open, false);
  assert.equal(passed.historical, true);
  const deferredBlocker = classifyReleaseBlocker({id: 'deferred-1', productKey: 'atlas-app', status: 'explicitly_deferred'}, {primaryProductKey: 'atlas-app'});
  assert.equal(deferredBlocker.open, false);
  const outcome = classifyVerificationOutcome({result: 'failed', counts: {passed: 7, failed: 3, skipped: 1}, occurredAt: new Date(NOW).toISOString()});
  assert.equal(outcome.executionCompleted, true);
  assert.equal(outcome.executionStatus, 'completed_with_result');
  assert.equal(outcome.result, 'failed');
  assert.equal(outcome.publicationEligible, false);
  const closed = [{id: 'closure', scope: 'atlas-rc3.zip', artifactSha256: 'a'.repeat(64), closedAssessment: true}];
  const duplicateRequest = classifyVerificationRequest({id: 'req1', title: 'Verify atlas-rc3.zip exactly', status: 'open'}, {closedAssessments: closed});
  assert.equal(duplicateRequest.classification, 'satisfied_by_closed_assessment');
  assert.equal(duplicateRequest.actionable, false);
  const artifact = classifyArtifact({id: 'artifact:reported', name: 'atlas-rc3.zip', sha256: 'a'.repeat(64), revision: 'b'.repeat(40), distribution: 'private'}, {activeCandidate: {revision: 'b'.repeat(40), tree: 'c'.repeat(40)}, transfers: [{artifactId: 'artifact:reported', exactMatch: true, sha256: 'a'.repeat(64)}]});
  assert.equal(artifact.artifactKind, 'private_package');
  assert.equal(artifact.transfer.exactMatch, true);
  assert.equal(artifact.publicationEligible, false);
  const handoff = classifyHandoff({id: 'h1', title: 'Verify exact package', status: 'unacknowledged'}, {closures: [{handoffId: 'h1', id: 'c1', title: 'Closed', sourceUrl: 'https://example.invalid/c1'}]});
  assert.equal(handoff.completed, true);
  const decision = classifyDecision({id: 'decision:comment:1', title: 'Owner decision received', kind: 'owner_directive', status: 'accepted', text: 'Owner decision received: approved'});
  assert.equal(decision.agentRelayedOwnerDecision, true);
  assert.equal(decision.independentlyAuthenticatedOwnerAuthorization, false);
});

test('owner decision provenance binds to direct decision evidence, separates relay/recognition and ignores verification reports', () => {
  const config = loadConfig();
  const comments = [
    {commentKey: 'issue_comment:100', authorLogin: 'shared-user', roleKey: 'windows-integrator', attribution: {confidence: 'tentative'}, createdAt: '2026-01-01T01:00:00Z', htmlUrl: 'https://example.invalid/100', body: '## Authoritative Release Gate Verification\n\n- **Overall Verdict:** all core checks passed; one packaging compliance blocker remains (BSL-1.0 notices). Owner has approved BSL-1.0 policy as recorded elsewhere.'},
    {commentKey: 'issue_comment:101', authorLogin: 'shared-user', roleKey: 'human-owner', attribution: {confidence: 'tentative'}, createdAt: '2026-01-01T00:30:00Z', htmlUrl: 'https://example.invalid/101', body: '**Owner decision received: BSL-1.0 is approved.** Kyle confirmed acceptance of the BSL-1.0 dependencies (`clipboard-win 5.5.0`, `error-code 3.4.0`).'},
    {commentKey: 'issue_comment:102', authorLogin: 'shared-user', roleKey: 'human-owner', attribution: {confidence: 'tentative'}, createdAt: '2026-01-01T02:00:00Z', htmlUrl: 'https://example.invalid/102', body: '**Owner decisions (Owner Name, directly — not agent-relayed)**\n\n1. RC3 ZIP transfer approved.\n6. **BSL-1.0 license approval (direct owner reconfirmation):** Confirming directly as owner that `BSL-1.0` for `clipboard-win 5.5.0` is approved for `0.9.1`.'},
    {commentKey: 'issue_comment:103', authorLogin: 'devin-ai-integration[bot]', roleKey: 'release-engineering', attribution: {confidence: 'confirmed'}, createdAt: '2026-01-01T02:10:00Z', htmlUrl: 'https://example.invalid/103', body: 'Response to the owner BSL-1.0 decision in comment `102`. The owner approval is recorded as release evidence; the policy blocker is no longer blocked on an owner decision. Implementation remains open.'},
  ];
  const signals = extractLicensingApprovalProvenance(comments, config);
  assert.ok(signals.recordedOwnerApproval);
  assert.equal(signals.recordedOwnerApproval.commentId, '102');
  assert.equal(signals.recordedOwnerApproval.provenance, 'direct_owner_decision_record');
  assert.equal(signals.recordedOwnerApproval.authenticatedOwnerAuthorization, false);
  assert.ok(signals.relayedOwnerDecisions.some(r => r.commentId === '101'));
  assert.ok(!signals.recordedApprovals.some(r => r.commentId === '100'));
  assert.ok(signals.recognition.some(r => r.commentId === '103'));
  assert.equal(signals.releaseEngineeringRecognition.commentId, '103');
  assert.ok(!signals.recordedOwnerApproval.licenses.includes('R-LIC-02'));
  assert.ok(signals.recordedOwnerApproval.licenses.includes('BSL-1.0'));
  assert.equal(signals.independentlyAuthenticatedOwnerAuthorization.granted, false);
});

test('actionable subjects preserve transfer, verification failure, amendment, package transfer and closeout semantics generically', () => {
  const config = syntheticConfig();
  const comment = (id, body) => ({commentKey: `issue_comment:${id}`, body, authorLogin: 'shared-user', createdAt: new Date(NOW - 1000).toISOString(), htmlUrl: `https://example.invalid/${id}`, pullNumber: 1, attribution: {confidence: 'strongly_inferred'}});
  const transfer = extractActionableSubject(comment('201', '## Native Windows Verification — `rc3-reported-zip`\n\n### 1. Transfer Provenance & Extraction\n- Local / transfer expected: 88,000 bytes, SHA-256 `' + 'a'.repeat(64) + '`\n- Re-hashed on Windows VM (post-transfer): SHA-256 `' + 'a'.repeat(64) + '` (**exact match**)\n- Candidate source checkout: `' + 'b'.repeat(40) + '`\n\n### 3. Consolidated Verifier Result\n- Exit code: 1 — **7 passed, 3 failed, 1 skipped**\n- `rune-notices` failure: compliance blocker remains open\n- `upgrade-rollback`: PASSED'), {config});
  assert.equal(transfer.action, 'artifact_transfer');
  assert.equal(transfer.targetRevision, 'b'.repeat(40));
  assert.equal(transfer.artifactSha256, 'a'.repeat(64));
  assert.equal(transfer.transfer.exactMatch, true);
  assert.equal(transfer.executionCompleted, true);
  assert.equal(transfer.result, 'failed');
  assert.equal(transfer.complianceOutcome, 'failed_or_blocker');
  assert.equal(transfer.nonFinal, false);
  const amendment = extractActionableSubject(comment('202', '## Pin amendment + journeys\n\nPin amendment: respin target is now `' + 'c'.repeat(40) + '`\n\nOne fast-follow lands on top of the declared respin.'), {config});
  assert.equal(amendment.action, 'target_amendment');
  assert.equal(amendment.targetRevision, 'c'.repeat(40));
  const transferRequest = extractActionableSubject(comment('203', '## Evaluation package r2 + RC4 assembly — transfer complete\n\n`atlas-eval-r2.zip` SHA-256 `' + 'd'.repeat(64) + '` from `task/rc4 @ ' + 'e'.repeat(40) + '`\n\nRequesting Verifier re-run on `task/rc4` @ `' + 'e'.repeat(40) + '` — scope is notices/packaging surface plus regression.'), {config});
  assert.equal(transferRequest.action, 'verification_request_and_assembly');
  assert.equal(transferRequest.targetRevision, 'e'.repeat(40));
  assert.ok(transferRequest.affectedRoleKeys.includes('verifier'));
  const closeout = extractActionableSubject(comment('204', '## QA assessment of exact artifact verification\n\nNo additional QA execution is useful on these two exact artifacts. Holding for the corrected usability/RC4 pin. (related comment #203)'), {config});
  assert.equal(closeout.closedAssessment, true);
  assert.equal(closeout.doNotRepeat, true);
  assert.equal(closeout.action, 'verification_assessment');
  const all = extractActionableSubjects([comment('205', 'Please verify the notices package against BSL-1.0 compliance requirements for @verifier.')], {config});
  assert.ok(all.some(s => s.actionable && s.action === 'verification_request' && s.affectedRoleKeys.includes('verifier')));
  assert.ok(transfer.targetRevisionBasis);
  assert.ok(transferRequest.referencedCommentIds !== undefined);
});

test('completeness engine reports required/observed/missing/conflicting facts, no false release-ready and closed-assessment dedupe', () => {
  const transferComment = {commentKey: 'issue_comment:301', commentId: '301', action: 'artifact_transfer', actionable: true, whatChanged: 'Native Windows verification of reported ZIP', requestedAction: 'verify exact package', affectedRoleKeys: ['verifier'], responsibleRoleKey: 'verifier', targetRevision: 'b'.repeat(40), artifactSha256: 'a'.repeat(64), artifactNames: ['atlas-rc3.zip'], transfer: {observed: true, exactMatch: true, nonFinal: false}, executionCompleted: true, executionStatus: 'completed_with_failures', result: 'failed', testOutcomes: [{passed: 7, failed: 3, skipped: 1}], complianceOutcome: 'failed_or_blocker', outstandingHardwareChecks: ['real GPU visual review'], reproducibilityLimitations: ['byte differences are provenance limitation'], nonFinal: false, closedAssessment: false, closedScopes: [], doNotRepeat: false, sourceEvidence: [{type: 'comment', commentId: '301', url: 'https://example.invalid/301'}], confidence: 'strongly_inferred', occurredAt: new Date(NOW).toISOString()};
  const closeComment = {commentKey: 'issue_comment:302', commentId: '302', action: 'handoff_acknowledgement', actionable: true, whatChanged: 'QA assessment closeout', requestedAction: 'close exact artifact verification', affectedRoleKeys: ['verifier', 'release'], responsibleRoleKey: 'release', artifactSha256: 'a'.repeat(64), artifactNames: ['atlas-rc3.zip'], complianceOutcome: 'failed_or_blocker', closedAssessment: true, closedScopes: ['no further exact artifact execution useful; hold for corrected pin'], doNotRepeat: true, referencedCommentIds: ['301'], sourceEvidence: [{type: 'comment', commentId: '302', url: 'https://example.invalid/302'}], confidence: 'strongly_inferred', occurredAt: new Date(NOW + 1000).toISOString()};
  const ctx = syntheticCtx({entities: {work_item: [{id: 'card:A1', cardId: 'A1', title: 'Implement feature', state: 'accepted', productKey: 'atlas-app', ownerRoleKey: 'coordinator'}], candidate_declaration: [{id: 'cand1', revision: 'b'.repeat(40), tree: 'f'.repeat(40), branch: 'main', version: '1.0', formal: true, declaredAt: new Date(NOW).toISOString(), confidence: 'confirmed'}], verification: [], verification_request: [{id: 'req-dup', title: 'Verify atlas-rc3.zip exact artifact', status: 'open', productKey: 'atlas-app', sourceUrl: 'https://example.invalid/req-dup'}], handoff: [], decision: [], release_artifact: [], product_defect: [], actionable_subject: [transferComment, closeComment]}});
  const applicability = {
    activeCandidate: {revision: 'b'.repeat(40), tree: 'f'.repeat(40), branch: 'main', formal: true, exactCandidateVerification: 'not_verified', publicReleaseReady: false, publicReleaseBlockedReason: 'exact-candidate verification incomplete', confirmedBlockingDefect: false, packagedPrivately: true, sourceUrl: 'https://example.invalid/cand'},
    candidates: [{revision: 'b'.repeat(40), tree: 'f'.repeat(40), branch: 'main', formal: true, status: 'active_declared_candidate', confidence: 'confirmed'}],
    artifacts: [{id: 'artifact:rc3', name: 'atlas-rc3.zip', sha256: 'a'.repeat(64), revision: 'b'.repeat(40), distribution: 'private', sourceUrl: 'https://example.invalid/artifact', currentForActiveCandidate: true}],
    productDefects: [], verification: [],
  };
  const result = assessCompleteness(ctx, {applicability, freshness: null});
  assert.equal(result.overall.noFalseReleaseReady, true);
  assert.equal(result.overall.noInferredOwnerAuthorization, true);
  assert.equal(result.candidates[0].safeToUse, false);
  const executionFact = result.candidates[0].requiredFacts.find(f => f.key === 'verification_execution_result');
  assert.equal(executionFact.status, 'conflicting');
  const complianceFact = result.candidates[0].requiredFacts.find(f => f.key === 'compliance_outcome');
  assert.equal(complianceFact.status, 'conflicting');
  const pkg = result.packages.find(p => p.sha256 === 'a'.repeat(64));
  assert.ok(pkg);
  assert.equal(pkg.doNotRepeatVerification, true);
  const dupReq = result.verificationRequests.find(r => r.id === 'req-dup');
  assert.equal(dupReq.status, 'satisfied_by_closed_assessment');
  assert.equal(dupReq.actionable, false);
  assert.ok(result.criticalOmissions.some(g => g.code === 'exact_candidate_verification'));
  assert.ok(result.handoffs.some(h => h.entityType === 'handoff_closure' && h.followUpObligations.some(f => /compliance/.test(f.obligation))));
  assert.ok(result.workPackages[0].completion.level === 'reported_complete_unverified_scope');
});

test('bounded investigation plans local evidence first, enforces budgets and reports uncertainty instead of manufacturing conclusions', () => {
  const budgets = investigationBudgets({maxTargets: 99, maxRequests: 999, maxSeconds: 999}, syntheticConfig());
  assert.equal(budgets.maxTargets, 8);
  assert.equal(budgets.maxRequests, 20);
  assert.equal(budgets.maxSeconds, 60);
  assert.equal(budgets.recursive, false);
  const subject = {id: 'actionable:comment:401', commentId: '401', action: 'verification_assessment', actionable: true, whatChanged: 'Independent replay PASS on `' + 'a'.repeat(40) + '`', requestedAction: 'clear scalar hold for this pin', result: 'passed', executionCompleted: true, affectedRoleKeys: ['verifier'], sourceUrl: 'https://example.invalid/401', occurredAt: new Date(NOW).toISOString(), confidence: 'strongly_inferred'};
  const ctx = syntheticCtx({entities: {work_item: [], candidate_declaration: [], verification: [], verification_request: [], handoff: [], decision: [], release_artifact: [], product_defect: [], actionable_subject: [subject]}});
  const fresh = {configured: true, sources: [{sourceName: 'issue_comments', required: true, checkedRecently: true, lastAttemptAt: new Date(NOW).toISOString(), lastConditionalValidation: new Date(NOW).toISOString(), lastSuccessfulRetrieval: new Date(NOW).toISOString(), upstreamChangeState: 'checked_recently_unchanged_since_last_revision'}]};
  const completeness = {criticalOmissions: [{code: 'handoff_completion_closure', severity: 'high', subjectType: 'handoff', subjectId: 'h1', title: 'Handoff h1', whatMissing: 'no completion', roleKeys: ['verifier']}]};
  const plan = planInvestigation(ctx, {role: 'verifier', anchor: '401', freshness: fresh, completeness, budgets: {maxTargets: 2}});
  assert.equal(plan.localEvidenceFirst, true);
  assert.equal(plan.recursion, false);
  assert.ok(plan.localEvidence.some(e => e.commentId === '401'));
  assert.ok(plan.targets.length >= 1, 'unresolved gap produces a targeted read-only inspection even when source freshness is recent');
  assert.ok(plan.targets.every(t => t.readOnly === true && t.requestBudget === 1 && t.expectedInformation));
  assert.ok(plan.limitations.length > 0);
  assert.equal(plan.status, 'targeted_inspection_planned');
  const stale = {...fresh, sources: [{...fresh.sources[0], checkedRecently: false, upstreamChangeState: 'checked_but_stale_or_unverified'}]};
  const withRefresh = planInvestigation(ctx, {role: 'verifier', anchor: 'missing', freshness: stale, completeness: {criticalOmissions: [{code: 'verification_obligation_open', severity: 'high', subjectType: 'verification_request', subjectId: 'req-999', title: 'Missing evidence', whatMissing: 'no local detail', roleKeys: ['verifier']}]}, budgets: {maxTargets: 2}});
  assert.equal(withRefresh.status, 'targeted_refresh_recommended');
  assert.ok(withRefresh.targets.length >= 1 && withRefresh.targets.length <= 2);
  assert.ok(withRefresh.targets.every(t => t.sourceKey && t.repository === 'example/atlas'));
  assert.equal(withRefresh.budgets.recursive, false);
});

test('change entry projection preserves actionable subject fields and never reduces them to generic metadata', () => {
  const projected = projectChangeEntry({
    seq: '123', kind: 'timeline', subjectType: 'issue_comment', subjectId: 'issue_comment:501', roleKeys: ['verifier'], at: new Date(NOW).toISOString(), revision: 'rev',
    payload: {title: 'Respin ready for re-verification', sourceUrl: 'https://example.invalid/501', commentId: '501', subject: {action: 'verification_request', whatChanged: 'Respin ready for re-verification', requestedAction: 'verify amended pin', affectedRoleKeys: ['verifier'], currentRevision: 'a'.repeat(40), targetBranch: 'task/respin', artifactNames: ['atlas-eval.zip'], testOutcomes: [{passed: 1, failed: 0}]}},
  });
  assert.equal(projected.action, 'verification_request');
  assert.equal(projected.currentRevision, 'a'.repeat(40));
  assert.equal(projected.targetBranch, 'task/respin');
  assert.equal(projected.responsibleRoleKey, null);
  assert.ok(projected.affectedRoleKeys.includes('verifier'));
  assert.equal(projected.sourceUrl, 'https://example.invalid/501');
  assert.equal(projected.commentId || projected.payload.commentId, '501');
  assert.notEqual(projected.summary, 'generic');
});

test('hydrated semantic counts separate unfinished, in-progress, reported-complete-only, independent blockers and configured dependencies', () => {
  const config = syntheticConfig();
  const ctx = syntheticCtx({
    config,
    entities: {
      work_item: [
        {id: 'card:A1', cardId: 'A1', title: 'Done reported', state: 'accepted', productKey: 'atlas-app', milestone: 'M1', ownerRoleKey: 'coordinator', confidence: 'confirmed'},
        {id: 'card:A2', cardId: 'A2', title: 'Active', state: 'active', productKey: 'atlas-app', milestone: 'M1', ownerRoleKey: 'coordinator', requires: ['A1'], confidence: 'confirmed'},
        {id: 'card:A3', cardId: 'A3', title: 'Planned blocked', state: 'planned', productKey: 'atlas-app', milestone: 'M1', ownerRoleKey: 'coordinator', requires: ['A2'], confidence: 'confirmed'},
      ],
      release_blocker: [
        {id: 'primary-open', productKey: 'atlas-app', status: 'in_progress', gateType: 'release_blocker', title: 'Primary open'},
        {id: 'primary-passed', productKey: 'atlas-app', status: 'passed', gateType: 'release_blocker', title: 'Past done'},
        {id: 'plugin-open', productKey: 'plugin-addon', status: 'pending', gateType: 'forge_requirement', title: 'Independent plugin requirement'},
      ],
      assignment: [{id: 'assignment:coordinator:current', roleKey: 'coordinator', title: 'PR branch', state: 'open pull request', observedAt: new Date(NOW).toISOString()}],
      verification_request: [{id: 'req1', title: 'Verify A1', requirementId: 'A1', status: 'open', productKey: 'atlas-app', isClaim: true}],
      verification: [{id: 'ver1', title: 'Gate', result: 'failed', platform: 'linux', productKey: 'atlas-app', primaryRevision: 'b'.repeat(40), occurredAt: new Date(NOW).toISOString()}],
      candidate_declaration: [], product_defect: [], release_artifact: [], handoff: [], decision: [], actionable_subject: [], product: [{key: 'atlas-app', name: 'Atlas App'}, {key: 'plugin-addon', name: 'Plugin Addon', independent: true}], milestone: [{id: 'milestone:M1', key: 'M1', title: 'M1', productKey: 'atlas-app', total: 3, accepted: 1, active: 1, planned: 1}],
      role: [], document: [], ownership: [],
    },
    verification: {matrix: [], requests: [{id: 'req1', title: 'Verify A1', requirementId: 'A1', status: 'open', productKey: 'atlas-app', isClaim: true, source: {url: 'https://example.invalid/req1'}}], coverage: [], currentCandidate: null, currentCandidateVerification: {status: 'no_candidate'}},
    candidate: {effective: null, manifest: {}, candidates: []}, commits: [], branches: [], pullRequests: [],
  });
  // Minimal applicability helpers rely on ctx.candidate/productStates; build through real builder helper is covered in hydration.test.
  const built = buildHydrationProjection(ctx);
  assert.equal(built.data.counts.workPackages, 3);
  assert.equal(built.data.counts.unfinishedWorkPackages, 2);
  assert.equal(built.data.counts.inProgressWorkPackages, 1);
  assert.equal(built.data.counts.reportedCompleteOnlyWorkPackages, 1);
  assert.equal(built.data.counts.completedWorkPackages, 1);
  assert.equal(built.data.counts.independentProductBlockers, 1);
  assert.equal(built.data.counts.primaryOpenReleaseBlockers, 1);
  assert.equal(built.data.counts.resolvedReleaseBlockers, 1);
  assert.equal(built.data.counts.currentObservedAssociations, 1);
  assert.equal(built.data.counts.explicitAssignmentsInRizzForge, 0);
  assert.ok(built.data.dependencyBreakdown.byEvidenceType.configured >= 1);
  assert.equal(built.data.workPackages.find(w => w.cardId === 'A1').entityState.completion.level, 'reported_complete_unverified_scope');
  assert.equal(built.data.workPackages.find(w => w.cardId === 'A2').entityState.reconciledState, 'In progress');
  assert.equal(built.data.workPackages.find(w => w.cardId === 'A3').entityState.reconciledState, 'Blocked');
  assert.ok(built.data.proposedSpecification.items.some(i => i.category === 'verification-obligation'));
  assert.equal(built.data.proposedSpecification.items.some(i => i.category === 'acceptance'), false);
  assert.ok(built.data.stateModel.caveats.some(c => /reported completion/i.test(c)));
});


test('accepted completion evidence distinguishes ledger review evidence, linked verification and residual open checks', () => {
  const ctx = syntheticCtx({
    entities: {
      work_item: [
        {id: 'card:A1', cardId: 'A1', title: 'Accepted with ledger review', state: 'accepted', productKey: 'atlas-app', milestone: 'M1', ownerRoleKey: 'coordinator', confidence: 'confirmed', acceptanceEvidence: {sourcePath: 'docs/ledger.md', sourceRefSha: 'a'.repeat(40), sourceUrl: 'https://example.invalid/ledger', note: 'Review link and 8 checks passed; physical gate remains open.', links: [{label: 'Review', path: 'docs/evidence/A1-review.md', url: 'https://example.invalid/A1-review'}], reviewEvidencePaths: ['docs/evidence/A1-review.md'], commitRefs: ['abc1234'], reportedChecks: ['8 tests passed'], hasReviewOrApprovalWording: true, hasCheckWording: true, residualOpenChecks: ['physical gate remains open']}},
        {id: 'card:A2', cardId: 'A2', title: 'Accepted without linked evidence', state: 'accepted', productKey: 'atlas-app', milestone: 'M1', ownerRoleKey: 'coordinator', confidence: 'confirmed'},
      ],
      candidate_declaration: [],
    },
    verification: {matrix: [], requests: [], coverage: [], currentCandidate: null, currentCandidateVerification: {status: 'no_candidate'}},
    candidate: {effective: null, manifest: {}, candidates: []}, commits: [], branches: [], pullRequests: [],
  });
  const built = buildHydrationProjection(ctx).data;
  const a1 = built.workPackages.find(w => w.cardId === 'A1');
  const a2 = built.workPackages.find(w => w.cardId === 'A2');
  assert.equal(a1.completionEvidence.classification, 'ledger_acceptance_evidence_recorded_not_linked_to_verification_entity');
  assert.equal(a1.entityState.completion.level, 'reported_complete_with_ledger_acceptance_evidence');
  assert.equal(a1.entityState.completion.independentlyVerified, false);
  assert.deepEqual(a1.completionEvidence.residualOpenChecks, ['physical gate remains open']);
  assert.equal(a2.completionEvidence.classification, 'reported_acceptance_without_linked_verification_or_review_evidence');
  assert.equal(built.completionEvidenceReconciliation.acceptedWorkPackages, 2);
  assert.ok(built.completionEvidenceReconciliation.reportedAcceptedWithLedgerAcceptanceEvidence >= 1);
  assert.ok(built.completionEvidenceReconciliation.reportedAcceptedWithResidualOpenChecks >= 1);
  const completeness = assessCompleteness(ctx, {});
  const w1 = completeness.workPackages.find(w => w.cardId === 'A1');
  const w2 = completeness.workPackages.find(w => w.cardId === 'A2');
  assert.equal(w1.completion.level, 'reported_complete_with_ledger_acceptance_evidence');
  assert.equal(w2.completion.level, 'reported_complete_unverified_scope');
  assert.equal(completeness.completionEvidenceReconciliation.acceptedWorkPackages, 2);
  assert.equal(completeness.completionEvidenceReconciliation.reportedAcceptedWithLedgerAcceptanceEvidence, 1);
});

test('canonical operational state agrees between hydration projection, completeness snapshot and board projection', () => {
  const ctx = syntheticCtx({
    entities: {
      work_item: [
        {id: 'card:A1', cardId: 'A1', title: 'Active work', state: 'active', productKey: 'atlas-app', milestone: 'M1', ownerRoleKey: 'coordinator', confidence: 'confirmed'},
        {id: 'card:A2', cardId: 'A2', title: 'Accepted work', state: 'accepted', productKey: 'atlas-app', milestone: 'M1', ownerRoleKey: 'coordinator', confidence: 'confirmed', acceptanceEvidence: {sourcePath: 'docs/ledger.md', sourceRefSha: 'a'.repeat(40), links: [{label: 'Review', path: 'docs/evidence/A2.md', url: 'https://example.invalid/A2'}], reviewEvidencePaths: ['docs/evidence/A2.md'], reportedChecks: ['4 tests passed'], hasReviewOrApprovalWording: true, hasCheckWording: true, residualOpenChecks: []}},
      ],
      candidate_declaration: [{id: 'candidate:1', revision: 'd'.repeat(40), tree: 'e'.repeat(40), branch: 'main', version: '1.2.0', declaredAt: '2026-01-02T00:00:00.000Z', sourceUrl: 'https://example.invalid/candidate', confidence: 'confirmed', formal: true}],
      release_blocker: [
        {id: 'blocker:docs', key: 'blocker:docs', title: 'Docs incomplete', impact: 'Release needs docs', status: 'open', productKey: 'atlas-app', ownerRoleKey: 'lead', confidence: 'confirmed'},
        {id: 'plugin-req', key: 'plugin-req', title: 'Plugin independent requirement', status: 'pending', productKey: 'plugin-addon', gateType: 'forge_requirement', confidence: 'confirmed'},
      ],
      verification: [{id: 'verification:T6', title: 'Full gate A2', result: 'passed', platform: 'linux', productKey: 'atlas-app', primaryRevision: 'd'.repeat(40), treeSha: 'e'.repeat(40), occurredAt: '2026-01-01T00:00:00.000Z', confidence: 'confirmed'}],
      verification_request: [{id: 'verify:T6', title: 'Verify A2 on Linux', requirementId: 'A2', status: 'passed', primaryMatchId: 'verification:T6', primaryRevision: 'd'.repeat(40), productKey: 'atlas-app', source: {url: 'https://example.invalid/T6'}}],
      actionable_subject: [{id: 'actionable:comment:1', commentId: '1', action: 'artifact_transfer', actionable: true, whatChanged: 'Exact package transfer verification', requestedAction: 'record exact package identity', targetRevision: 'd'.repeat(40), artifactSha256: 'f'.repeat(64), artifactNames: ['atlas-eval.zip'], transfer: {observed: true, exactMatch: true, nonFinal: true}, executionCompleted: true, result: 'failed', complianceOutcome: 'failed_or_blocker', nonFinal: true, closedAssessment: true, closedScopes: ['no further exact artifact execution useful'], doNotRepeat: true, sourceEvidence: [{type: 'comment', commentId: '1', url: 'https://example.invalid/comment/1'}], confidence: 'strongly_inferred', occurredAt: '2026-01-02T00:00:00.000Z'}],
      product: [{key: 'atlas-app', name: 'Atlas Application'}, {key: 'plugin-addon', name: 'Plugin Addon', independent: true}],
      milestone: [{id: 'milestone:M1', key: 'M1', title: 'M1', productKey: 'atlas-app', total: 2, accepted: 1, active: 1, remaining: 1}],
      role: [], ownership: [], document: [],
    },
    verification: {matrix: [], requests: [], coverage: [], currentCandidate: null, currentCandidateVerification: {status: 'no_candidate'}},
    commits: [], branches: [], pullRequests: [],
  });
  ctx.candidate = candidateBasics(ctx.entities);
  ctx.verification = buildVerificationData({verifications: ctx.entities.verification || [], requests: ctx.entities.verification_request || [], products: ctx.entities.product || [], branches: [], findings: [], candidate: ctx.candidate, now: NOW});
  const built = buildHydrationProjection(ctx);
  const applicability = {activeCandidate: {revision: 'd'.repeat(40), tree: 'e'.repeat(40), branch: 'main', exactCandidateVerification: 'not_verified', publicReleaseReady: false, publicReleaseBlockedReason: 'current-candidate verification incomplete'}, candidates: [{revision: 'd'.repeat(40), tree: 'e'.repeat(40), branch: 'main', formal: true, status: 'active_declared_candidate'}], artifacts: [], productDefects: [], verification: []};
  const completeness = assessCompleteness(ctx, {applicability});
  const snapshot = buildOperationalStateSnapshot(ctx, {applicability, completeness, freshness: null});
  const boardState = operationalStateFromProjectionData(built.data, {freshness: null});
  for (const state of [snapshot, boardState]) {
    assert.equal(state.activeCandidate.revision, 'd'.repeat(40));
    assert.equal(state.activeCandidate.publicReleaseReady, false);
    assert.equal(state.work.total, 2);
    assert.equal(state.release.publicReleaseReady, false);
    assert.equal(state.release.primaryOpenBlockers, snapshot.release.primaryOpenBlockers);
    assert.equal(state.release.independentProductBlockers, 1);
    assert.equal(state.recordedOwnerApproval?.authenticatedOwnerAuthorization, false);
    assert.equal(state.packages.length, 1);
    assert.equal(state.packages[0].name, 'atlas-eval.zip');
    assert.equal(state.packages[0].transferExactMatch, true);
  }
  assert.deepEqual(snapshot.work, boardState.work);
  assert.deepEqual(snapshot.release, boardState.release);
  assert.deepEqual(snapshot.packages, boardState.packages);
  assert.deepEqual(snapshot.verification, boardState.verification);
  assert.deepEqual(snapshot.recordedOwnerApproval, boardState.recordedOwnerApproval);
  assert.equal(built.data.operationalState.revision, built.data.source.revision);
});

test('shared package summary groups duplicate artifact hashes and preserves exact/non-final/compliance distinctions', () => {
  const entities = {release_artifact: [], actionable_subject: [
    {id: 's1', commentId: '1', action: 'artifact_transfer', occurredAt: '2026-01-01T00:00:00Z', artifactSha256: 'a'.repeat(64), artifactNames: ['eval.zip', 'other.zip'], transfer: {observed: true, exactMatch: true, nonFinal: true}, nonFinal: true, result: 'failed', executionCompleted: true, complianceOutcome: 'failed_or_blocker', closedAssessment: false, sourceUrl: 'https://example.invalid/1'},
    {id: 's2', commentId: '2', action: 'verification_request_and_assembly', occurredAt: '2026-01-01T00:01:00Z', artifactSha256: 'a'.repeat(64), artifactNames: ['eval.zip'], transfer: {observed: false}, nonFinal: false, result: 'observed', executionCompleted: false, complianceOutcome: 'passed', closedAssessment: true, closedScopes: ['closed scope'], sourceUrl: 'https://example.invalid/2'},
    {id: 's3', commentId: '3', action: 'artifact_transfer', occurredAt: '2026-01-01T00:02:00Z', artifactSha256: 'b'.repeat(64), artifactNames: [], transfer: {observed: true, exactMatch: true}, nonFinal: false, result: 'observed', executionCompleted: false, sourceUrl: 'https://example.invalid/3'},
  ]};
  const packages = summarizeObservedPackages(entities, null);
  const evalPackages = packages.filter(p => p.name === 'eval.zip');
  assert.equal(evalPackages.length, 1);
  assert.equal(evalPackages[0].name, 'eval.zip');
  assert.equal(evalPackages[0].sha256, 'a'.repeat(64));
  assert.equal(evalPackages[0].nonFinal, true);
  assert.equal(evalPackages[0].transferExactMatch, true);
  assert.equal(evalPackages[0].complianceOutcome, 'failed_or_blocker');
  assert.equal(evalPackages[0].closedForFurtherExecution, true);
});

test('bounded investigation caps targets explicitly and supports deterministic local evidence continuation', () => {
  const config = syntheticConfig();
  const subjects = Array.from({length: 6}, (_, i) => ({id: `actionable:comment:${500 + i}`, commentId: String(500 + i), action: 'verification_assessment', actionable: true, whatChanged: `Evidence ${i}`, requestedAction: 'review', result: 'passed', executionCompleted: true, affectedRoleKeys: ['verifier'], sourceUrl: `https://example.invalid/${500 + i}`, occurredAt: new Date(NOW + i * 1000).toISOString(), confidence: 'strongly_inferred'}));
  const ctx = syntheticCtx({entities: {work_item: [], candidate_declaration: [], verification: [], verification_request: [], handoff: [], decision: [], release_artifact: [], product_defect: [], actionable_subject: subjects}});
  const stale = {configured: true, sources: [{sourceName: 'issue_comments', required: true, checkedRecently: false, upstreamChangeState: 'checked_but_stale_or_unverified', lastAttemptAt: '2025-01-01T00:00:00Z'}]};
  const gaps = Array.from({length: 6}, (_, i) => ({code: `gap_${i}`, severity: 'high', subjectType: 'verification_request', subjectId: `req-${i}`, title: `Gap ${i}`, whatMissing: 'missing detail', roleKeys: ['verifier']}));
  const plan = planInvestigation(ctx, {role: 'verifier', freshness: stale, completeness: {criticalOmissions: gaps}, budgets: {maxTargets: 2}, offset: 0, limit: 2});
  assert.ok(plan.targets.length <= 2);
  assert.equal(plan.overflow.targets.truncated, true);
  assert.ok(plan.overflow.targets.omittedByBudget > 0);
  assert.equal(plan.overflow.localEvidence.truncated, true);
  assert.equal(plan.overflow.localEvidence.returned, 2);
  assert.equal(plan.localEvidenceTotal, 6);
  assert.match(plan.overflow.localEvidence.continuation, /offset=2/);
  const page2 = planInvestigation(ctx, {role: 'verifier', freshness: stale, completeness: {criticalOmissions: gaps}, budgets: {maxTargets: 2}, offset: 2, limit: 2});
  assert.deepEqual(page2.localEvidence.map(e => e.commentId), ['502', '503']);
  assert.equal(page2.notes, undefined);
});


test('targeted worker request budget refuses additional GitHub observation calls after the cap', async () => {
  let requests = 0;
  const base = {
    async getJson() { requests += 1; return {ok: true}; },
    getPaginated: async () => { requests += 1; return {items: []}; },
    requestCount: () => requests,
    stats: () => ({requests}),
  };
  const bounded = boundedGitHub(base, {maxRequests: 2, maxSeconds: 5});
  assert.equal((await bounded.getJson('/one')).ok, true);
  assert.equal((await bounded.getPaginated('/two')).items.length, 0);
  await assert.rejects(async () => bounded.getJson('/three'), error => error.code === 'targeted_budget_exhausted');
  assert.equal(requests, 2);
});


test('generic package extraction recognizes exact byte-for-byte transfer agreement and isolates compliance by artifact scope/order', () => {
  const config = syntheticConfig();
  const H1 = '1'.repeat(64), H2 = '2'.repeat(64), R1 = 'a'.repeat(40), R2 = 'b'.repeat(40);
  const mk = (id, at, body) => ({commentKey: `issue_comment:${id}`, body, authorLogin: 'reporter', createdAt: at, htmlUrl: `https://example.invalid/${id}`, pullNumber: 42, attribution: {confidence: 'strongly_inferred'}});
  const failComment = mk('9103', '2026-01-02T00:30:00Z', '## Supplemental `package-alpha.zip` transfer verification (non-final input)\n\n- **Local / transfer expected:** SHA-256 `' + H1 + '`\n- **Re-hashed on Windows VM (post-transfer):** SHA-256 `' + H1 + '` (**exact match**)\n- **Exit code:** `1` — **7 passed, 3 failed, 1 skipped**\n- `rune-notices`: **FAILED — 3/25 passed, 22/25 failed**\n- Candidate source checkout: `' + R1 + '`');
  const verifyComment = mk('9101', '2026-01-02T01:00:00Z', '## Native Verification — `package-beta.zip` (non-final input)\n\n### 1. Artifact Transfer & Consolidated Verifier\n- **ZIP re-hash (post-transfer):** 12,345 bytes, SHA-256 `' + H2 + '` (**exact byte-for-byte match**)\n- **Result:** EXIT 0 — PASS (`9 passed, 0 failed, 2 skipped`)\n- `rune-notices`: **25/25 PASS**\n- Candidate source checkout: `' + R2 + '`');
  // A later request/assembly comment mentioning both artifacts and a source packaging gate must not overwrite exact package verification results.
  const requestComment = mk('9102', '2026-01-02T02:00:00Z', '## Respin request and package transfer\n\n| artifact | SHA-256 |\n| `package-alpha.zip` | `' + H1 + '` |\n| `package-beta.zip` | `' + H2 + '` |\n\nPackaging gate 25/25 passed for the source build. Requesting re-verification on `task/other` @ `' + R1 + '`.');
  const subject = (comment) => extractActionableSubject(comment, {config});
  const a = subject(failComment), b = subject(requestComment), c = subject(verifyComment);
  assert.equal(a.action, 'artifact_transfer');
  assert.equal(a.transfer.exactMatch, true);
  assert.equal(a.complianceOutcome, 'failed_or_blocker');
  assert.equal(a.result, 'failed');
  assert.equal(c.transfer.exactMatch, true);
  assert.equal(c.complianceOutcome, 'passed');
  assert.equal(c.result, 'passed');
  assert.equal(b.action, 'verification_request_and_assembly');
  const entities = {release_artifact: [], actionable_subject: [c, b, a]};
  const packages = summarizeObservedPackages(entities, null);
  const alpha = packages.find(p => p.name === 'package-alpha.zip');
  const beta = packages.find(p => p.name === 'package-beta.zip');
  assert.ok(alpha && beta);
  assert.equal(alpha.sha256, H1);
  assert.equal(alpha.transferExactMatch, true);
  assert.equal(alpha.transferState, 'exact_match');
  assert.equal(alpha.complianceOutcome, 'failed_or_blocker');
  assert.equal(alpha.executionResult, 'failed_or_partial');
  assert.equal(alpha.sourceRevision, R1);
  assert.equal(alpha.nonFinal, true);
  assert.equal(beta.sha256, H2);
  assert.equal(beta.transferExactMatch, true);
  assert.equal(beta.complianceOutcome, 'passed');
  assert.equal(beta.executionResult, 'passed');
  assert.equal(beta.sourceRevision, R2);
  // Alternative report ordering produces the same canonical package state.
  const reversed = summarizeObservedPackages({release_artifact: [], actionable_subject: [a, b, c]}, null);
  assert.deepEqual(reversed, packages);
  // A different artifact hash with its own passing package verification stays distinct.
  const H3 = '3'.repeat(64);
  const other = extractActionableSubject(mk('9104', '2026-01-02T03:00:00Z', '## Native Verification — `package-gamma.zip`\n\n### Artifact Transfer\n- ZIP re-hash post-transfer: SHA-256 `' + H3 + '` (**exact byte-for-byte match**)\n- `rune-notices`: **25/25 PASS**\n- Candidate source checkout: `' + R2 + '`'), {config});
  const mixed = summarizeObservedPackages({release_artifact: [], actionable_subject: [other, b, a, c]}, null);
  assert.equal(mixed.find(p => p.sha256 === H1).complianceOutcome, 'failed_or_blocker');
  const gamma = mixed.find(p => p.sha256 === H3);
  assert.equal(gamma.transferState, 'exact_match');
  assert.equal(gamma.complianceOutcome, 'passed');
});

test('published role-boundary dispatches are distinguished from receiving acknowledgement and completed work', () => {
  const published = {
    id: 'handoff:comment:9201:role-beta', title: 'Ownership transition → Beta', fromRoleKey: 'role-alpha', toRoleKey: 'role-beta',
    requestText: 'Role boundaries are published. Transfer is pending each receiving agent’s acknowledgement here.', status: 'completed',
    requestedAt: '2026-01-02T00:00:00.000Z', sourceUrl: 'https://example.invalid/comment/9201',
    acknowledgement: {id: 'ack:comment:9202', kind: 'acknowledgement', roleKey: 'role-beta', occurredAt: '2026-01-02T00:05:00.000Z', sourceUrl: 'https://example.invalid/comment/9202'},
    completion: {id: 'verification:unrelated', title: 'Unrelated later verification', occurredAt: '2026-01-02T03:00:00.000Z', sourceUrl: 'https://example.invalid/verification/1'},
  };
  const a = classifyHandoff(published);
  assert.equal(a.dispatchKind, 'published_ownership_boundary_dispatch');
  assert.equal(a.acknowledged, true);
  assert.equal(a.acknowledgementMatchesRecipient, true);
  assert.equal(a.receipt.kind, 'acknowledgement');
  assert.equal(a.completed, false);
  assert.equal(a.workCompletionEstablished, false);
  assert.equal(a.status, 'published_role_boundary_dispatch_acknowledged');
  assert.equal(a.completionInferenceRejected, true);
  assert.equal(a.completionInference.accepted, false);
  const unack = classifyHandoff({...published, acknowledgement: null, completion: null, status: 'unacknowledged'});
  assert.equal(unack.status, 'published_role_boundary_dispatch_unacknowledged');
  assert.equal(unack.completed, false);
  const task = {id: 'handoff:comment:9301:role-beta', title: 'Verify package build', fromRoleKey: 'role-alpha', toRoleKey: 'role-beta', status: 'acknowledged', requestedAt: '2026-01-02T00:00:00.000Z', acknowledgement: {id: 'ack:9302', roleKey: 'role-beta', occurredAt: '2026-01-02T00:01:00.000Z'}, completion: null};
  const open = classifyHandoff(task);
  assert.equal(open.completed, false);
  assert.equal(open.status, 'acknowledged_not_completed');
  const closed = classifyHandoff(task, {closures: [{handoffId: task.id, id: 'closure:1', title: 'Handoff task verified', occurredAt: '2026-01-02T04:00:00.000Z', sourceUrl: 'https://example.invalid/closure/1', closedScopes: ['exact scope complete']}]});
  assert.equal(closed.completed, true);
  assert.equal(closed.status, 'handoff_completed_with_explicit_closure');
  assert.equal(closed.workCompletionEstablished, true);
  // Completeness integration: ack dispatch is not counted as completed handoff work.
  const ctx = syntheticCtx({entities: {work_item: [], candidate_declaration: [], verification: [], verification_request: [], handoff: [published], decision: [], release_artifact: [], product_defect: [], actionable_subject: []}});
  const completeness = assessCompleteness(ctx, {});
  const assessed = completeness.handoffs.find(h => h.id === published.id);
  assert.equal(assessed.completed, false);
  assert.equal(assessed.status, 'published_role_boundary_dispatch_acknowledged');
  assert.equal(completeness.counts.completedHandoffsWithExplicitClosure, 0);
  assert.equal(completeness.counts.acknowledgedRoleBoundaryDispatches, 1);
  assert.equal(completeness.counts.rejectedCompletionInferences, 1);
});

test('status report parsing and count reconciliation distinguish ledger counts from reported counts without overwriting', () => {
  const config = {milestones: [{key: 'NL1', patterns: ['NL1']}, {key: 'NL2', patterns: ['NL2']}]};
  const parsed = parseStatusReport('### NL1 update · 43/43 stages passed\n\n**58/64 NL1, 58/98 campaign.** More checks follow.', {config});
  assert.equal(parsed.accepted, 58);
  assert.equal(parsed.total, 64);
  assert.equal(parsed.basis, 'reported_progress');
  const stagesOnly = parseStatusReport('## Windows native verification\n\n42/42 stages passed; 167/167 checks passed.', {config});
  assert.equal(stagesOnly.accepted, null);
  assert.equal(stagesOnly.total, null);
  const perfOnly = parseStatusReport('### NL1 batch verification\n\nMaster repeat hash `af81ad2c` matched. J2 rows: 24/24 snare, 21/24 rate, 54/54 kicks; table cell 1/600 callbacks.', {config});
  assert.equal(perfOnly.accepted, null);
  assert.equal(perfOnly.total, null);
  const local = parseStatusReport('### NL1 local\n\n56/64 accepted locally (56/98 campaign). Published preview contains 55.', {config});
  assert.equal(local.accepted, 56);
  assert.equal(local.total, 64);
  assert.equal(local.basis, 'locally_reported_acceptance');
  const makeItems = (accepted) => Array.from({length: 64}, (_, i) => ({
    id: `card:X${i + 1}`, cardId: `X${i + 1}`, milestone: 'NL1', state: i < accepted ? 'accepted' : 'planned',
    productKey: 'atlas-app', acceptanceEvidence: i < accepted ? {sourcePath: 'docs/ledger.md', sourceRefSha: 'c'.repeat(40), sourceUrl: 'https://example.invalid/ledger'} : null,
    lastObservedAt: '2026-01-02T00:00:00.000Z',
  }));
  const entities = {
    work_item: makeItems(58),
    status_report: [
      {id: 'status:later', milestone: 'NL1', accepted: 59, total: 64, occurredAt: '2026-01-02T05:00:00.000Z', sourceUrl: 'https://example.invalid/report/59', title: 'NL1 59/64 accepted'},
      {id: 'status:older', milestone: 'NL1', accepted: 58, total: 64, occurredAt: '2026-01-02T01:00:00.000Z', sourceUrl: 'https://example.invalid/report/58', title: 'NL1 58/64 accepted'},
    ],
  };
  const mismatch = reconcileWorkCounts(entities, config);
  const nl1 = mismatch.milestones.find(m => m.milestone === 'NL1');
  assert.equal(nl1.documented.accepted, 58);
  assert.equal(nl1.documented.total, 64);
  assert.equal(nl1.latestReported.accepted, 59);
  assert.equal(nl1.agreement, false);
  assert.ok(nl1.differences.some(d => d.kind === 'accepted_count_mismatch' && d.documented === 58 && d.reported === 59));
  assert.equal(mismatch.discrepancies.length, 1);
  const matching = reconcileWorkCounts({work_item: makeItems(58), status_report: [{id: 'status:same', milestone: 'NL1', accepted: 58, total: 64, occurredAt: '2026-01-02T05:00:00.000Z'}]}, config);
  assert.equal(matching.milestones.find(m => m.milestone === 'NL1').agreement, true);
  assert.equal(matching.discrepancies.length, 0);
});


test('generic acknowledgement subjects without explicit closeout scope do not become completed handoffs', () => {
  const ctx = syntheticCtx({entities: {
    work_item: [], candidate_declaration: [], verification: [], verification_request: [], handoff: [], decision: [], release_artifact: [], product_defect: [],
    actionable_subject: [
      {id: 'actionable:comment:9401', commentId: '9401', action: 'handoff_acknowledgement', actionable: true, whatChanged: 'Acknowledged role boundaries on the thread', requestedAction: 'coordinate under boundaries', affectedRoleKeys: ['verifier'], authorRoleKey: 'role-beta', closedAssessment: false, closedScopes: [], doNotRepeat: false, referencedCommentIds: ['7816351101'], sourceEvidence: [{type: 'comment', commentId: '9401', url: 'https://example.invalid/9401'}], confidence: 'strongly_inferred', occurredAt: '2026-01-02T00:00:00.000Z'},
      {id: 'actionable:comment:9402', commentId: '9402', action: 'handoff_acknowledgement', actionable: true, whatChanged: 'Release Engineering acknowledgement of QA artifact assessment', requestedAction: 'hold for corrected pin', affectedRoleKeys: ['release'], authorRoleKey: 'release', closedAssessment: true, closedScopes: ['No further QA execution is needed on these exact artifacts; hold for corrected pin'], doNotRepeat: true, referencedCommentIds: ['9399'], sourceEvidence: [{type: 'comment', commentId: '9402', url: 'https://example.invalid/9402'}], confidence: 'strongly_inferred', occurredAt: '2026-01-02T01:00:00.000Z'},
    ],
  }});
  const completeness = assessCompleteness(ctx, {});
  assert.equal(completeness.handoffs.filter(h => h.entityType === 'handoff_closure').length, 1);
  const closure = completeness.handoffs.find(h => h.entityType === 'handoff_closure');
  assert.equal(closure.commentId, '9402');
  assert.equal(closure.completed, true);
  assert.ok(!completeness.handoffs.some(h => h.commentId === '9401'));
});


test('referenced handoff documents are discovered and reconcile a newer reported ledger without overwriting published counts', () => {
  const repo = {owner: 'example', name: 'atlas', htmlUrl: 'https://github.com/example/atlas'};
  const handoffSha = 'd'.repeat(40), workingLedgerRevision = 'e'.repeat(40), workingTree = 'f'.repeat(40);
  const links = extractBlobDocumentReferences(`See [next orders](https://github.com/example/atlas/blob/${handoffSha}/docs/handoff/next-orders.md) and [ignore](https://github.com/example/atlas/tree/${handoffSha}/src)`, repo);
  assert.deepEqual(links.map(link => [link.path, link.refSha]), [['docs/handoff/next-orders.md', handoffSha]]);
  const siblingDocs = extractCommitDocumentReferences([{sha: handoffSha, committedAt: '2026-01-03T00:00:00Z', files: [
    {path: 'docs/handoff/next-orders.md', status: 'modified'},
    {path: 'docs/handoff/other-evidence.md', status: 'added'},
    {path: 'docs/handoff/removed.md', status: 'removed'},
    {path: 'src/app.ts', status: 'modified'},
  ]}], repo);
  assert.deepEqual(siblingDocs.map(link => link.path), ['docs/handoff/next-orders.md', 'docs/handoff/other-evidence.md']);
  assert.ok(siblingDocs.every(link => link.refSha === handoffSha && link.ref === `commit/${handoffSha}` && link.commitDocument === true));
  const normalized = normalizeCommit({sha: handoffSha, commit: {message: 'docs update', author: {name: 'A', date: '2026-01-03T00:00:00Z'}, committer: {date: '2026-01-03T00:00:00Z'}, tree: {sha: 'a'.repeat(40)}}, parents: [], files: [{filename: 'docs/handoff/next-orders.md', status: 'modified', additions: 9, deletions: 2}, {filename: 'docs/handoff/other-evidence.md', status: 'added', additions: 5, deletions: 0}], stats: {total: 16, additions: 14, deletions: 2}});
  assert.equal(normalized.filesComplete, true);
  const docContent = `# Next orders\n\nWorking ledger \`${workingLedgerRevision}\`, tree \`${workingTree}\`, has 59 accepted, 16 review, 5 active, 4 deferred, 1 blocked among 85 rows. The dispatch contains 98 cards.\n\nThe older ledger predates C7 acceptance. Formal totals: **59/64 NL1, 59/98 campaign**.\n`;
  const config = {milestones: [{key: 'NL1', patterns: ['NL1']}], repositories: [{documents: [{path: 'docs/next-level/ledger.md', kind: 'ledger-markdown'}]}]};
  const claims = extractDocumentAcceptanceClaims([{path: 'docs/handoff/next-orders.md', ref: `commit/${handoffSha}`, refSha: handoffSha, content: docContent, sourceUrl: `https://github.com/example/atlas/blob/${handoffSha}/docs/handoff/next-orders.md`, committedAt: '2026-01-03T00:00:00.000Z', authoritative: true}], {config, repository: repo});
  assert.equal(claims.length, 1);
  const claim = claims[0];
  assert.deepEqual(claim.formalTotals.map(item => [item.scope, item.accepted, item.total]), [['NL1', 59, 64], ['campaign', 59, 98]]);
  assert.equal(claim.referencedLedgers[0].revision, workingLedgerRevision);
  assert.equal(claim.referencedLedgers[0].treeSha, workingTree);
  assert.equal(claim.referencedLedgers[0].acceptedFromSummary, 59);
  assert.equal(claim.referencedLedgers[0].rowCount, 85);
  assert.ok(claim.candidateAdditionalIdentifiers.includes('C7'));
  const items = Array.from({length: 64}, (_, i) => ({
    id: `card:Z${i + 1}`, cardId: i === 20 ? 'C7' : `Z${i + 1}`, taskId: i === 20 ? 'T-907' : `T-${100 + i}`,
    title: i === 20 ? 'Synthetic review item' : `Synthetic item ${i + 1}`, milestone: 'NL1',
    state: i < 58 || i === 20 && false ? 'accepted' : (i === 20 ? 'review' : 'planned'),
    productKey: 'atlas-app', acceptanceEvidence: i < 58 ? {sourcePath: 'docs/next-level/ledger.md', sourceRefSha: 'b'.repeat(40), sourceUrl: 'https://example.invalid/ledger'} : null,
    lastObservedAt: '2026-01-02T00:00:00.000Z',
  }));
  // Ensure exactly 58 accepted and C7 remains in review in the published ledger.
  let accepted = 0;
  for (const item of items) { if (item.cardId === 'C7') { item.state = 'review'; continue; } if (accepted < 58) { item.state = 'accepted'; accepted += 1; } else item.state = 'planned'; }
  assert.equal(items.filter(item => item.state === 'accepted').length, 58);
  assert.equal(items.find(item => item.cardId === 'C7').state, 'review');
  const entities = {
    work_item: items,
    document_acceptance_claim: claims,
    document: [{path: 'docs/next-level/ledger.md', ref: 'preview/next', refSha: 'b'.repeat(40)}],
    status_report: [{id: 'status:older', milestone: 'NL1', accepted: 58, total: 64, occurredAt: '2026-01-02T01:00:00.000Z', sourceUrl: 'https://example.invalid/status/58', sourceId: '58', basis: 'published_or_preview_report'}],
  };
  const recon = reconcileWorkCounts(entities, config);
  const nl1 = recon.milestones.find(m => m.milestone === 'NL1');
  assert.equal(nl1.documented.accepted, 58);
  assert.equal(nl1.documented.total, 64);
  assert.equal(nl1.latestReported.kind, 'document_acceptance_claim');
  assert.equal(nl1.latestReported.accepted, 59);
  assert.equal(nl1.latestReported.total, 64);
  assert.equal(nl1.latestReported.sourceRefSha, handoffSha);
  assert.equal(nl1.latestReported.sourcePath, 'docs/handoff/next-orders.md');
  assert.equal(nl1.agreement, false);
  assert.ok(nl1.differences.some(d => d.kind === 'accepted_count_mismatch' && d.documented === 58 && d.reported === 59));
  assert.ok(nl1.differences.some(d => d.kind === 'reported_additional_acceptance' && d.cardId === 'C7' && d.publishedState === 'review' && d.underlyingRevisionAvailable === false));
  assert.equal(nl1.reportedAdditionalAcceptance, 1);
  assert.equal(nl1.candidateAdditionalAcceptanceItems[0].cardId, 'C7');
  assert.equal(nl1.candidateAdditionalAcceptanceItems[0].taskId, 'T-907');
  assert.equal(nl1.underlyingWorkingRevision.revision, workingLedgerRevision);
  assert.equal(nl1.underlyingWorkingRevision.available, false);
  assert.equal(nl1.status, 'documented_reported_discrepancy_working_revision_unavailable');
  assert.equal(nl1.reportedSources.length, 2);
  assert.ok(nl1.reportedSources.some(source => source.kind === 'reported_status' && source.accepted === 58));
  assert.equal(recon.reportedCampaignTotals[0].accepted, 59);
  const formatted = formatWorkCountReconciliation(recon);
  assert.match(formatted, /ledger 58\/64/);
  assert.match(formatted, /latest report 59\/64 from docs\/handoff\/next-orders\.md/);
  assert.match(formatted, /DISCREPANCY/);
  assert.match(formatted, /reported additional acceptance=1 \[C7\/T-907 in published ledger: review\]/);
  assert.match(formatted, /working ledger eeeeeeeeee UNAVAILABLE for independent verification/);
  // If a document for the referenced working revision becomes available, availability is reflected while both counts remain preserved.
  const available = reconcileWorkCounts({...entities, document: [...entities.document, {path: 'docs/next-level/ledger.md', ref: 'commit/working', refSha: workingLedgerRevision}]}, config).milestones.find(m => m.milestone === 'NL1');
  assert.equal(available.underlyingWorkingRevision.available, true);
  assert.equal(available.status, 'documented_reported_discrepancy');
  assert.equal(available.documented.accepted, 58);
  assert.equal(available.latestReported.accepted, 59);
  const investigation = planInvestigation({
    entities, findings: [], config, revision: 'b'.repeat(40), now: Date.parse('2026-01-04T00:00:00Z'),
    freshness: null, completeness: {criticalOmissions: []},
  }, {role: 'coordinator', question: '59/64', anchor: null});
  assert.ok(investigation.localEvidence.some(item => item.kind === 'document_acceptance_claim' && item.referencedLedgers?.[0]?.revision === workingLedgerRevision));
  assert.ok(investigation.localEvidence[0].summary.includes('NL1 59/64'));
});

test('multiple verifier capabilities reconcile the latest archive-integrity failure while preserving superseded passes and unaffected checks', () => {
  const config = syntheticConfig();
  const H = 'a'.repeat(64), R = 'b'.repeat(40);
  const V1 = '1a'.repeat(20), V2 = '2b'.repeat(20), V3 = '3c'.repeat(20);
  const mk = (id, at, body) => ({commentKey: `issue_comment:${id}`, body, authorLogin: 'qa', createdAt: at, htmlUrl: `https://example.invalid/${id}`, pullNumber: 9, attribution: {confidence: 'strongly_inferred'}});
  const first = mk('9501', '2026-01-02T01:00:00Z', `## Package verification — widget-7.zip (not final combined candidate)\n\n- **Scope & Identity:** \`task/qa-rc4\` commit \`${R}\`, packaged artifact \`widget-7.zip\` SHA-256 \`${H}\` — exact byte-for-byte match.\n- **RE Consolidated Verifier Pin:** \`${V1}\`\n- **Result:** \`14 passed, 0 failed, 0 skipped\`\n\`archive-integrity\`, \`audit-archive\`, \`rune-notices\`, \`version\` — all passed.`);
  const second = mk('9502', '2026-01-02T02:00:00Z', `### Addendum — widget-7.zip SHA-256 \`${H}\`: \`${V2}\` Verifier Rerun + raw archive correction\n\n- Direct raw-byte parsing shows \`510/519\` raw entries contain \`0x5C\` backslashes.\n- Observed result: \`14 passed, 0 failed, 0 skipped\`. Verifier blind spot identified; prior verifier evidence preserved intact.`);
  const third = mk('9503', '2026-01-02T03:00:00Z', `### Addendum 2 — widget-7.zip SHA-256 \`${H}\`: \`${V3}\` Raw-CD Verifier Confirms archive failure\n\n- **Current Stable Helper Pin:** \`${V3}\`\n- **Result:** EXIT 1 — \`13 passed, 1 failed, 0 skipped\`\n- **First & Only Failure:** \`archive-integrity\` (\`exit=1\`) → \`portable-safe-entry-paths\` failed on raw backslash separators.\n- All 13 other checks passed (\`audit-archive\`, \`rune-notices\`, \`version\`, \`package-readme\`).\n- Prior \`${V1}\`/\`${V2}\` 14/14 runs are superseded and not final archive-layout acceptance. Extracted-tree checks remain valid supporting evidence.`);
  const subjects = [first, second, third].map(comment => extractActionableSubject(comment, {config}));
  assert.equal(subjects[0].action, 'verification_assessment');
  assert.equal(subjects[0].artifactRevision, R);
  assert.equal(subjects[1].action, 'verification_assessment');
  assert.equal(subjects[2].action, 'verification_assessment');
  const packages = summarizeObservedPackages({release_artifact: [], actionable_subject: subjects}, null);
  assert.equal(packages.length, 1);
  const pkg = packages[0];
  assert.equal(pkg.name, 'widget-7.zip');
  assert.equal(pkg.sha256, H);
  assert.equal(pkg.sourceRevision, R);
  assert.equal(pkg.transferState, 'exact_match');
  assert.equal(pkg.executionResult, 'failed_or_partial');
  assert.equal(pkg.complianceOutcome, 'failed_or_blocker');
  assert.equal(pkg.packageFullyCompliant, false);
  assert.equal(pkg.verifierRevision, V3);
  assert.equal(pkg.currentVerificationRun.verifierRevision, V3);
  assert.equal(pkg.currentVerificationRun.result, 'failed');
  assert.equal(pkg.currentVerificationRun.overallPass, false);
  assert.ok(pkg.failedScopes.includes('archive-integrity'));
  assert.ok(pkg.unaffectedScopedChecks.includes('audit-archive'));
  assert.ok(pkg.unaffectedScopedChecks.includes('rune-notices'));
  assert.ok(pkg.unaffectedScopedChecks.includes('version'));
  assert.ok(pkg.unaffectedScopedChecks.includes('package-readme'));
  assert.ok(!pkg.unaffectedScopedChecks.includes('archive-integrity'));
  assert.equal(pkg.historicalVerificationRuns.length, 2);
  assert.deepEqual(pkg.historicalVerificationRuns.map(run => [run.verifierRevision, run.result, run.superseded]), [[V1, 'passed', true], [V2, 'passed', true]]);
  assert.equal(pkg.historicalVerificationRuns[1].containerDefect.affectedEntries, 510);
  assert.equal(pkg.historicalVerificationRuns[1].containerDefect.totalEntries, 519);
  assert.equal(pkg.supersededOverallPass, true);
});
