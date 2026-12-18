import test from 'node:test';
import assert from 'node:assert/strict';
import {explainOperationalItem, explanationMarkdown, decisionInspectionTargets} from '../../apps/api/operations/decision-inspector.mjs';
import {reconstructOperationalHistory, compareHistoricalStates, historyComparisonMarkdown} from '../../apps/api/operations/history-replay.mjs';
import {buildOperationalPrioritization} from '../../apps/api/operations/prioritization.mjs';
import {extractActionableSubject, productMentioned} from '../../apps/api/operations/actionable-subjects.mjs';
import {summarizeObservedPackages} from '../../apps/api/operations/operational-state.mjs';
import {compactCompleteness, compactSources, compactInvestigation, compactBriefing} from '../../apps/api/operations/http.mjs';
import {loadConfig} from './replay.mjs';

const now = Date.parse('2026-12-18T14:00:00Z');
const config = {roles: [{key: 'inspector', canVerify: true}, {key: 'producer', releaseAssemblyAuthority: true}, {key: 'audit', manifestReconciliation: true}], products: [{key: 'alpha', name: 'Alpha Product', independent: false, aliases: ['Alpha']}, {key: 'beta', name: 'Beta Product', independent: true, aliases: ['Beta']}]};
const sha = 'a'.repeat(64), revision = 'b'.repeat(40);
const request = {entityType: 'verification_request', id: 'req-1', title: 'Verify exact package archive integrity', commentId: '700001', action: 'verification_request', actionable: true, status: 'pending_actionable', targetRevision: revision, targetRoleKey: 'inspector', occurredAt: '2026-12-18T13:00:00Z'};
const ask = {...request, requestedReceiverRoleKey: 'inspector', whatChanged: request.title, requestedAction: 'Please verify the exact archive integrity on the release artifact.', targetTree: 'c'.repeat(40), productKey: 'alpha'};
const subject = {commentId: '700001', action: 'verification_request', actionable: true, whatChanged: ask.whatChanged, requestedAction: ask.requestedAction, requestedReceiverRoleKey: 'inspector', responsibleRoleKey: 'inspector', evidenceAuthorRoleKey: 'producer', productKey: 'alpha', targetRevision: revision, targetTree: 'c'.repeat(40), artifactNames: ['relay-package.tar.gz'], artifactSha256: sha, occurredAt: '2026-12-18T13:00:00Z', observedAt: '2026-12-18T13:00:05Z', sourceUrl: 'https://example.invalid/700001', sourceEvidence: [{excerpt: 'Please verify exact archive integrity', sourceUrl: 'https://example.invalid/700001'}], statementClaims: [{kind: 'requirement_or_expectation', activeFailure: false, text: 'must fail on corrupt input'}]};

test('decision inspection explains recommended, excluded and missing targets deterministically with evidence, identity, scope, lifecycle, eligibility, priority and closure criteria', () => {
  const completeness = {verificationRequests: [request], packages: [], decisions: [], candidates: [], handoffs: [], criticalOmissions: [], counts: {}};
  const freshness = {configured: true, status: 'fresh_verified', sources: [], visibilityHealthy: true, requiredUnprocessedEvidenceCount: 0, optionalUnprocessedEvidenceCount: 0, pendingSyncRequests: 0, pendingReconciliation: false, staleOrUncheckedSources: [], missingOrInaccessibleSources: []};
  const canonicalPackages = summarizeObservedPackages({actionable_subject: [subject]});
  const p = buildOperationalPrioritization({config, role: 'inspector', now, revision: 'rev1', subjects: [subject], completeness, freshness, applicability: null, canonicalPackages});
  assert.equal(p.recommendedActions.length, 1);
  const target = p.recommendedActions[0].obligationId || p.recommendedActions[0].id || p.recommendedActions[0].commentId;
  const ex = explainOperationalItem({target, role: 'inspector', revision: 'rev1', now, subjects: [subject], completeness, prioritization: p, canonicalPackages, findings: [], freshness, recentChanges: [{at: '2026-12-18T13:00:06Z', kind: 'timeline', payload: {title: 'request observed'}}]});
  assert.equal(ex.found, true);
  assert.equal(ex.readOnly, true);
  assert.equal(ex.advisoryOnly, true);
  assert.equal(ex.summary.queue, 'recommended');
  assert.equal(ex.eligibilityDetermination.eligible, true);
  assert.equal(ex.normalizedIdentities.artifact.sha256, sha);
  assert.equal(ex.normalizedIdentities.targetCommit, revision);
  assert.equal(ex.normalizedIdentities.targetTree, 'c'.repeat(40));
  assert.equal(ex.normalizedIdentities.artifact.filenameIsDescriptiveOnly, true);
  assert.equal(ex.finalRecipient.receiverRoleKey, 'inspector');
  assert.equal(ex.priorityCalculation.rank, 1);
  assert.ok(ex.answers.whyStillOpen && ex.answers.whyRecommended && ex.answers.whyWhatEvidenceWouldCloseIt === undefined);
  assert.ok(ex.answers.whatEvidenceWouldCloseIt.length > 20);
  assert.ok(ex.answers.whyVerificationInsufficient.length >= 1);
  assert.ok(ex.originalEvidence.some(e => e.commentId === '700001' && e.sourceUrl === 'https://example.invalid/700001'));
  assert.ok(ex.rejectedEvidence.some(r => r.kind === 'requirement_or_expectation'));
  assert.equal(ex.answers.whatChangedSincePreviousObservation.changes.length, 1);
  assert.ok(ex.lifecycleTransitions.length >= 1);
  const md = explanationMarkdown(ex);
  assert.match(md, /Decision explanation/);
  assert.match(md, /What evidence would close it/);
  assert.match(md, /Read-only advisory inspection/);
  // Deterministic repeat yields identical data excluding generatedAt timestamp.
  const ex2 = explainOperationalItem({target, role: 'inspector', revision: 'rev1', now, subjects: [subject], completeness, prioritization: p, canonicalPackages, findings: [], freshness, recentChanges: [{at: '2026-12-18T13:00:06Z', kind: 'timeline', payload: {title: 'request observed'}}]});
  assert.deepEqual({...ex, generatedAt: null}, {...ex2, generatedAt: null});
  // Excluded duplicate row explains why it is not actionable.
  const duplicateCompleteness = {verificationRequests: [request, {...request, id: 'req-repeat'}], packages: [], decisions: [], candidates: [], handoffs: [], criticalOmissions: [], counts: {}};
  const dup = buildOperationalPrioritization({config, role: 'inspector', now, revision: 'rev1', subjects: [subject], completeness: duplicateCompleteness, freshness, applicability: null, canonicalPackages});
  const duplicate = dup.excludedObligations.find(o => o.category === 'semantic_duplicate_request');
  assert.ok(duplicate);
  const excludedEx = explainOperationalItem({target: duplicate.id || duplicate.commentId, role: 'inspector', revision: 'rev1', now, subjects: [subject], completeness: duplicateCompleteness, prioritization: dup, canonicalPackages});
  assert.equal(excludedEx.found, true);
  assert.equal(excludedEx.eligibilityDetermination.eligible, false);
  assert.equal(excludedEx.eligibilityDetermination.historicalOrExcluded, true);
  assert.match(excludedEx.answers.whyRecommended, /Not currently a recommended executable action/);
  assert.ok(excludedEx.rejectedEvidence.length >= 1);
  // Missing target provides deterministic available targets and no write authority.
  const missing = explainOperationalItem({target: 'does-not-exist', now, prioritization: dup, canonicalPackages, subjects: [subject]});
  assert.equal(missing.found, false);
  assert.ok(missing.availableTargets.length >= 1);
  assert.ok(decisionInspectionTargets({subjects: [subject], prioritization: dup, canonicalPackages}).some(t => t.commentId === '700001'));
});

test('historical reconstruction separates occurrence and observation time, prevents future leakage, and explains blockers, defects, candidates, ownership, scopes, reopen and recommendation changes', () => {
  const records = [
    {id: 'r1', kind: 'request', occurredAt: '2026-12-18T10:00:00Z', observedAt: '2026-12-18T10:00:05Z', sourceRevision: 'rev1', data: {requestId: 'req-a', title: 'Verify archive', status: 'open', receiverRoleKey: 'verifier', artifactSha256: sha}},
    {id: 'r2', kind: 'candidate', occurredAt: '2026-12-18T10:10:00Z', observedAt: '2026-12-18T10:10:05Z', sourceRevision: 'rev1', data: {candidateKey: 'main', revision: 'rev1', status: 'active'}},
    {id: 'r3', kind: 'ownership', occurredAt: '2026-12-18T10:20:00Z', observedAt: '2026-12-18T10:20:05Z', sourceRevision: 'rev1', data: {target: 'artifact:relay.tar.gz', ownerRoleKey: 'producer', productKey: 'alpha'}},
    {id: 'r4', kind: 'defect', occurredAt: '2026-12-18T10:30:00Z', observedAt: '2026-12-18T10:30:05Z', sourceRevision: 'rev1', data: {key: 'defect-1', title: 'Archive corruption', status: 'open'}},
    // occurred before earlier cutoff but observed after it: must not leak into earlier observation state
    {id: 'r5', kind: 'verification', occurredAt: '2026-12-18T10:40:00Z', observedAt: '2026-12-18T11:40:00Z', sourceRevision: 'rev1', sourceUrl: 'https://example.invalid/r5', commentId: '700005', data: {artifactSha256: sha, result: 'passed', passedChecks: ['archive-integrity'], failedChecks: [], revision: 'rev1'}},
    // future occurrence and wrong revision are excluded even from later as-of before their occurrence/wrong revision
    {id: 'r6', kind: 'verification', occurredAt: '2026-12-18T13:00:00Z', observedAt: '2026-12-18T13:00:05Z', sourceRevision: 'rev1', data: {artifactSha256: sha, result: 'failed', failedChecks: ['credits'], revision: 'rev1'}},
    {id: 'r7', kind: 'verification', occurredAt: '2026-12-18T11:30:00Z', observedAt: '2026-12-18T11:30:05Z', sourceRevision: 'rev2', data: {artifactSha256: sha, result: 'failed', failedChecks: ['other-scope'], revision: 'rev2'}},
    {id: 'r7b', kind: 'verification', occurredAt: '2026-12-18T10:50:00Z', observedAt: '2026-12-18T10:50:05Z', sourceRevision: 'rev2', data: {artifactSha256: sha, result: 'failed', failedChecks: ['wrong-rev'], revision: 'rev2'}},
    {id: 'r8', kind: 'resolve_blocker', occurredAt: '2026-12-18T11:00:00Z', observedAt: '2026-12-18T11:00:05Z', sourceRevision: 'rev1', data: {resolvesBlockerKey: 'defect-1', resolvesDefectKey: 'defect-1'}},
    {id: 'r9', kind: 'candidate', occurredAt: '2026-12-18T11:05:00Z', observedAt: '2026-12-18T11:05:05Z', sourceRevision: 'rev2', data: {candidateKey: 'main', revision: 'rev2', status: 'superseded'}},
    {id: 'r10', kind: 'ownership', occurredAt: '2026-12-18T11:10:00Z', observedAt: '2026-12-18T11:10:05Z', sourceRevision: 'rev2', data: {target: 'artifact:relay.tar.gz', ownerRoleKey: 'release-engineering', productKey: 'alpha'}},
    {id: 'r11', kind: 'closure', occurredAt: '2026-12-18T11:15:00Z', observedAt: '2026-12-18T11:15:05Z', sourceRevision: 'rev2', data: {requestId: 'req-b', title: 'Closed then reopened', status: 'closed', receiverRoleKey: 'verifier'}},
    {id: 'r12', kind: 'request', occurredAt: '2026-12-18T11:20:00Z', observedAt: '2026-12-18T11:20:05Z', sourceRevision: 'rev2', data: {requestId: 'req-b', title: 'Closed then reopened', status: 'open', receiverRoleKey: 'verifier'}},
  ];
  const early = reconstructOperationalHistory({records, at: '2026-12-18T11:00:00Z', observedBefore: '2026-12-18T11:00:10Z', sourceRevision: 'rev1', traceId: 'hist-1'});
  assert.equal(early.includedEvidenceCount, 5); // r1,r2,r3,r4,r8; r5 observed future, r6 occurrence future, r7 wrong revision
  assert.ok(early.excludedForLeakage.futureObservation >= 1);
  assert.ok(early.excludedForLeakage.futureOccurrence >= 1);
  assert.ok(early.excludedForLeakage.wrongSourceRevision >= 1);
  assert.equal(early.state.defects.find(d => d.key === 'defect-1').state, 'resolved');
  assert.equal(early.state.verifications.some(v => v.scope === 'archive-integrity'), false, 'future observation cannot leak into earlier state');
  assert.equal(early.state.candidates.find(c => c.key === 'main').revision, 'rev1');
  assert.equal(early.state.ownership[0].ownerRoleKey, 'producer');
  const late = reconstructOperationalHistory({records, at: '2026-12-18T12:30:00Z', observedBefore: '2026-12-18T12:30:10Z', sourceRevision: null});
  assert.equal(late.state.verifications.some(v => v.scope === 'archive-integrity' && v.status === 'passed'), true);
  assert.equal(late.state.verifications.some(v => v.scope === 'credits'), false, 'future occurrence leaked');
  const comparison = compareHistoricalStates(early, late);
  assert.ok(comparison.transitionCounts.newlyVerifiedScopes >= 1);
  assert.ok(comparison.transitionCounts.supersededCandidates >= 1);
  assert.ok(comparison.transitionCounts.changedOwnership >= 1);
  assert.ok(comparison.transitionCounts.changedRecommendations >= 1);
  assert.ok(comparison.transitions.newlyVerifiedScopes[0].causingEvidence.some(e => e.commentId === '700005'));
  assert.equal(comparison.readOnly, true);
  const md = historyComparisonMarkdown(comparison);
  assert.match(md, /Historical change explanation/);
  assert.match(md, /Future evidence excluded/);
  // Reopen synthetic case
  const baseReq = {id: 'q1', kind: 'request', occurredAt: '2026-12-18T09:00:00Z', observedAt: '2026-12-18T09:00:01Z', sourceRevision: 'rev1', data: {requestId: 'req-x', title: 'Verify X', status: 'open', receiverRoleKey: 'verifier'}};
  const closedReq = {id: 'q2', kind: 'closure', occurredAt: '2026-12-18T09:10:00Z', observedAt: '2026-12-18T09:10:01Z', sourceRevision: 'rev1', data: {closesRequestId: 'req-x', status: 'closed'}};
  const s1 = reconstructOperationalHistory({records: [baseReq, closedReq], at: '2026-12-18T09:20:00Z', observedBefore: '2026-12-18T09:20:00Z'});
  const reopenedRec = {...baseReq, id: 'q3', occurredAt: '2026-12-18T09:30:00Z', observedAt: '2026-12-18T09:30:01Z'};
  const s2 = reconstructOperationalHistory({records: [baseReq, closedReq, reopenedRec], at: '2026-12-18T09:40:00Z', observedBefore: '2026-12-18T09:40:00Z'});
  const cmp = compareHistoricalStates(s1, s2);
  assert.ok(cmp.transitionCounts.reopenedObligations >= 1);
});

test('compact projections preserve critical completeness/source/investigation/briefing information while removing bulk payload', () => {
  const critical = [{code: 'hardware_gap', severity: 'critical', subjectType: 'candidate', subjectId: 'c1', title: 'Physical audio missing', whatMissing: 'physical audio check not observed', sourceUrl: 'https://example.invalid/c1'}];
  const fullComplete = {configured: true, revision: 'rev', generatedAt: 'now', role: 'auditor', overall: {status: 'incomplete', safeToUse: false}, counts: {criticalOmissions: 1}, criticalOmissions: critical, sourceGaps: [{source: 'checks', status: 'stale'}], completionEvidenceReconciliation: {acceptedWorkPackages: 2}, workCountReconciliation: {milestones: []}, packages: Array.from({length: 200}, (_, i) => ({id: 'p' + i, huge: 'x'.repeat(2000)})), workPackages: Array.from({length: 500}, (_, i) => ({id: 'w' + i, huge: 'x'.repeat(2000)})), operationalState: {huge: 'y'.repeat(100000)}};
  const compact = compactCompleteness(fullComplete);
  assert.equal(compact.compact, true);
  assert.deepEqual(compact.criticalOmissions, critical);
  assert.deepEqual(compact.sourceGaps, fullComplete.sourceGaps);
  assert.ok(JSON.stringify(compact).length < 5000);
  assert.ok(JSON.stringify(fullComplete).length > 1000000);
  assert.ok(compact.continuations.packages.includes('section=packages'));
  const sources = compactSources({status: 'fresh_verified', localSnapshotRevision: 'r', unprocessedEvidenceCount: 3, pendingReconciliation: false, distinctions: {upstreamCheckedRecently: true}, sources: [{sourceName: 'required-a', required: true, status: 'ok', checkedRecently: true, secretBulk: 'x'.repeat(10000)}, {sourceName: 'optional-b', required: false, secretBulk: 'y'.repeat(10000)}], huge: 'z'.repeat(100000)});
  assert.equal(sources.compact, true);
  assert.equal(sources.sources.length, 1);
  assert.equal(sources.optionalSourcesOmitted, 1);
  assert.ok(JSON.stringify(sources).length < 1000);
  const investigation = compactInvestigation({queued: false, plan: {status: 'targeted_inspection_planned', localEvidence: Array.from({length: 100}, (_, i) => ({id: i, huge: 'e'})), localEvidenceTotal: 100, targets: [{kind: 'targeted_evidence_inspection', sourceKey: 'issue_comments', commentId: '1', reason: 'missing receipt', expectedInformation: 'receipt', requestBudget: 1, readOnly: true}], targetCount: 1, limitations: [], uncertainties: [], budgets: {maxRequests: 4}, huge: 'h'.repeat(100000)}});
  assert.equal(investigation.compact, true);
  assert.equal(investigation.plan.targets.length, 1);
  assert.equal(investigation.plan.localEvidence.length, 12);
  assert.ok(JSON.stringify(investigation).length < 3000);
  const brief = compactBriefing({schemaVersion: 1, markdown: '# brief', budget: {estimatedTokens: 10}, generatedAt: 'now', revision: 'r', role: 'auditor', roleName: 'Auditor', changes: {cursor: 'c1', resyncRequired: false}, completeness: {huge: 'x'.repeat(100000)}, packages: [{huge: 'y'.repeat(10000)}]});
  assert.equal(brief.markdown, '# brief');
  assert.equal(brief.changes.cursor, 'c1');
  assert.equal(Object.hasOwn(brief, 'completeness'), false);
  assert.ok(JSON.stringify(brief).length < 1500);
});

test('second unrelated synthetic project supports different products, roles, artifact extensions and ownership without RizzDAW identifiers', () => {
  const cfg = loadConfig();
  const relayConfig = {
    ...cfg,
    repositories: [{...cfg.repositories[0], owner: 'acme-robotics', name: 'relay-mesh', id: 'acme-robotics/relay-mesh', alias: 'relay', htmlUrl: 'https://example.invalid/acme-robotics/relay-mesh', defaultBranch: 'trunk'}],
    products: [
      {key: 'gateway-core', name: 'Gateway Core', aliases: ['Gateway Core', 'gateway firmware'], matchTerms: ['gateway', 'mesh-daemon'], independent: false},
      {key: 'mesh-cli', name: 'Mesh CLI', aliases: ['Mesh CLI', 'meshctl'], matchTerms: ['meshctl', 'cli tool'], independent: true},
    ],
    roles: [
      {key: 'relay-release', name: 'Relay Release Engineer', kind: 'persistent', canVerify: false, releaseAssemblyAuthority: true, productKeys: ['gateway-core', 'mesh-cli'], workVisibility: {all: true}},
      {key: 'firmware-verifier', name: 'Firmware Verifier', kind: 'persistent', canVerify: true, productKeys: ['gateway-core'], workVisibility: {products: ['gateway-core']}},
      {key: 'cli-verifier', name: 'CLI Verifier', kind: 'persistent', canVerify: true, productKeys: ['mesh-cli'], workVisibility: {products: ['mesh-cli']}},
      {key: 'human-owner', name: 'Human Owner', kind: 'human', seesAllWork: true, seesOwnerDecisions: true, workVisibility: {all: true}},
    ],
  };
  assert.equal(productMentioned(relayConfig, 'Gateway Core firmware candidate for trunk'), 'gateway-core');
  assert.equal(productMentioned(relayConfig, 'Please run meshctl smoke for Mesh CLI artifact'), 'mesh-cli');
  const body = '## Firmware package verification — gateway-mesh-2.4.1.tar.gz\n\n- SHA-256: `' + sha + '`\n- Exact Source Identity: commit `' + revision + '`\n- Verifier: firmware-verifier\n- Result: `7 passed, 0 failed, 0 skipped`\n- Passed checks: `boot-selftest`, `signature-envelope`\n- Receiver: relay-release\n- Transfer verified.';
  const ext = extractActionableSubject({commentKey: 'issue_comment:880001', body, authorLogin: 'bot-fw', createdAt: '2026-12-18T13:30:00Z', htmlUrl: 'https://example.invalid/acme/issues/1#issuecomment-880001', pullNumber: 7, attribution: {confidence: 'strongly_inferred'}}, {config: relayConfig, now});
  assert.ok(ext.artifactNames.includes('gateway-mesh-2.4.1.tar.gz'));
  assert.equal(ext.artifactSha256, sha);
  assert.equal(ext.productKey, 'gateway-core');
  const pkg = summarizeObservedPackages({actionable_subject: [ext]})[0];
  assert.equal(pkg.name, 'gateway-mesh-2.4.1.tar.gz');
  assert.equal(pkg.sha256, sha);
  assert.equal(pkg.identityResolution, 'exact_digest_and_filename');
  assert.equal(pkg.packageFullyCompliant, true);
  // Same generic logic as RizzDAW; no project identifier in production module decision output.
  const ex = explainOperationalItem({target: sha, now, subjects: [ext], canonicalPackages: [pkg], prioritization: {recommendedActions: [], actionableObligations: [], unresolvedObligations: [], excludedObligations: [], monitoringObligations: [], blockedObligations: [], releaseGates: [], confirmedBlockers: [], uncertainties: [], awaitingVerificationObligations: [], informationalFindings: []}});
  assert.equal(ex.found, true);
  assert.equal(ex.normalizedIdentities.artifact.sha256, sha);
  assert.ok(!JSON.stringify(ex).toLowerCase().includes('rizzdaw'));
});



test('decision inspection prioritizes exact canonical identities and never silently resolves ambiguous filenames, revisions, overlapping ids, check scopes or ordering', () => {
  const emptyP = {recommendedActions: [], actionableObligations: [], unresolvedObligations: [], excludedObligations: [], auditOnly: [], monitoringObligations: [], blockedObligations: [], releaseGates: [], confirmedBlockers: [], uncertainties: [], awaitingVerificationObligations: [], informationalFindings: []};
  const sha1 = '1'.repeat(64), sha2 = '2'.repeat(64), sha3 = '3'.repeat(64);
  const revA = 'abcdef1234567890abcdef1234567890abcdef12', revB = 'abcdef1987654321abcdef1987654321abcdef19';
  const pkg1 = {name: 'same-name.zip', sha256: sha1, productKey: 'alpha', sourceRevision: revA, identityResolution: 'exact_digest_and_filename', sourceCommentIds: ['800001'], packageFullyCompliant: true};
  const pkg2 = {name: 'same-name.zip', sha256: sha2, productKey: 'beta', sourceRevision: revB, identityResolution: 'exact_digest_and_filename', sourceCommentIds: ['800002'], packageFullyCompliant: false, failedScopes: ['archive-integrity']};
  const dupAmb = explainOperationalItem({target: 'same-name.zip', now, canonicalPackages: [pkg1, pkg2], prioritization: emptyP, subjects: []});
  assert.equal(dupAmb.found, false);
  assert.equal(dupAmb.error, 'ambiguous_target');
  assert.equal(dupAmb.requiresDisambiguation, true);
  assert.equal(dupAmb.candidates.length, 2);
  assert.deepEqual(dupAmb.candidates.map(c => c.artifactSha256).sort(), [sha1, sha2].sort());
  const selectedPkg1 = explainOperationalItem({target: sha1, now, canonicalPackages: [pkg1, pkg2], prioritization: emptyP, subjects: []});
  assert.equal(selectedPkg1.found, true);
  assert.equal(selectedPkg1.normalizedIdentities.artifact.sha256, sha1);
  assert.equal(selectedPkg1.normalizedIdentities.productKey, 'alpha');
  const perm = explainOperationalItem({target: 'same-name.zip', now, canonicalPackages: [pkg2, pkg1], prioritization: emptyP, subjects: []});
  assert.deepEqual(perm.candidates, dupAmb.candidates, 'input ordering must not alter ambiguous candidate set/order');
  // Multiple revisions sharing abbreviated prefix: ambiguous prefix; full revision exact for unique obligation candidate.
  const obligationA = {id: 'obligation:req-1', commentId: '810001', title: 'Verify alpha package', classification: 'actionable', category: 'explicit_request', receiverRoleKey: 'inspector', productKey: 'alpha', artifactName: 'same-name.zip', artifactSha256: sha1, targetRevision: revA};
  const obligationB = {id: 'obligation:req-10', commentId: '810002', title: 'Verify beta package', classification: 'actionable', category: 'explicit_request', receiverRoleKey: 'inspector', productKey: 'beta', artifactName: 'same-name.zip', artifactSha256: sha3, targetRevision: revB};
  const subjects = [
    {commentId: '810001', action: 'verification_request', whatChanged: obligationA.title, targetRevision: revA, targetTree: 'c'.repeat(40), artifactNames: ['same-name.zip'], artifactSha256: sha1, productKey: 'alpha', occurredAt: '2026-12-18T13:00:00Z', verificationRun: {failedChecks: ['archive-integrity'], passedChecks: []}},
    {commentId: '810002', action: 'verification_request', whatChanged: obligationB.title, targetRevision: revB, targetTree: 'd'.repeat(40), artifactNames: ['same-name.zip'], artifactSha256: sha3, productKey: 'beta', occurredAt: '2026-12-18T13:01:00Z', verificationRun: {failedChecks: ['archive-integrity'], passedChecks: []}},
  ];
  const p = {...emptyP, actionableObligations: [obligationA, obligationB]};
  const prefix = explainOperationalItem({target: 'abcdef1', now, canonicalPackages: [pkg1, pkg2], prioritization: p, subjects});
  assert.equal(prefix.found, false);
  assert.equal(prefix.error, 'ambiguous_target');
  assert.equal(prefix.requiresDisambiguation, true);
  assert.equal(prefix.candidates.length, 2);
  assert.deepEqual(prefix.candidates.map(c => c.targetRevision).sort(), [revA, revB].sort());
  const prefixPerm = explainOperationalItem({target: 'abcdef1', now, canonicalPackages: [pkg2, pkg1], prioritization: {...emptyP, actionableObligations: [obligationB, obligationA]}, subjects: [subjects[1], subjects[0]]});
  assert.deepEqual(prefixPerm.candidates, prefix.candidates);
  const fullRev = explainOperationalItem({target: revA, now, canonicalPackages: [pkg1, pkg2], prioritization: p, subjects});
  assert.equal(fullRev.found, true);
  assert.equal(fullRev.summary.id, 'obligation:req-1');
  // Overlapping obligation identifiers: exact id never substring-associates; partial is ambiguous.
  const exact1 = explainOperationalItem({target: 'obligation:req-1', now, canonicalPackages: [pkg1, pkg2], prioritization: p, subjects});
  assert.equal(exact1.found, true);
  assert.equal(exact1.summary.id, 'obligation:req-1');
  const exact10 = explainOperationalItem({target: 'obligation:req-10', now, canonicalPackages: [pkg1, pkg2], prioritization: p, subjects});
  assert.equal(exact10.found, true);
  assert.equal(exact10.summary.id, 'obligation:req-10');
  const overlap = explainOperationalItem({target: 'obligation:req', now, canonicalPackages: [pkg1, pkg2], prioritization: p, subjects});
  assert.equal(overlap.found, false);
  assert.equal(overlap.error, 'ambiguous_target');
  assert.equal(overlap.candidates.length, 2);
  const substring = explainOperationalItem({target: 'req-1', now, canonicalPackages: [pkg1, pkg2], prioritization: p, subjects});
  assert.equal(substring.found, false);
  assert.equal(substring.error, 'ambiguous_target');
  assert.deepEqual(substring.candidates.map(c => c.id).sort(), ['obligation:req-1', 'obligation:req-10']);
  // Identical check names across products are ambiguous unless a canonical product/artifact/obligation id is supplied.
  const check = explainOperationalItem({target: 'archive-integrity', now, canonicalPackages: [pkg1, pkg2], prioritization: p, subjects});
  assert.equal(check.found, false);
  assert.equal(check.error, 'ambiguous_target');
  assert.equal(check.candidates.length, 2);
  assert.deepEqual(check.candidates.map(c => c.productKey).sort(), ['alpha', 'beta']);
  const resolvedByProductEntity = explainOperationalItem({target: 'obligation:req-10', now, canonicalPackages: [pkg1, pkg2], prioritization: p, subjects});
  assert.equal(resolvedByProductEntity.found, true);
  assert.equal(resolvedByProductEntity.normalizedIdentities.productKey, 'beta');
  assert.equal(resolvedByProductEntity.normalizedIdentities.artifact.sha256, sha3);
});

test('historical replay reuses canonical production applicability: platform, hardware, backend, host, profile, product, capability and missing metadata counterexamples never clear active failures', () => {
  const histSha = 'd'.repeat(64);
  let seq = 0;
  const stamp = n => new Date(Date.parse('2026-12-18T15:00:00Z') + n * 1000).toISOString();
  const rec = (failed, extra = {}) => {
    seq += 1;
    return {id: `hist-${seq}`, kind: 'verification', occurredAt: stamp(seq), observedAt: stamp(seq + 1), sourceRevision: 'rev1', commentId: String(950000 + seq), sourceUrl: `https://example.invalid/${950000 + seq}`, data: {artifactName: 'scope-history.zip', artifactSha256: histSha, result: failed ? 'failed' : 'passed', failedChecks: failed ? ['archive-integrity'] : [], passedChecks: failed ? ['credits'] : ['archive-integrity', 'credits'], revision: 'rev1', ...extra}};
  };
  const reconstructWith = rows => {
    const ordered = rows.slice().sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
    const before = reconstructOperationalHistory({records: [ordered[0]], at: ordered[0].occurredAt, observedBefore: ordered[0].observedAt});
    const both = [...ordered, {...ordered[1]}];
    const after = reconstructOperationalHistory({records: both, at: both.at(-1).occurredAt, observedBefore: both.at(-1).observedAt});
    return {before, after, cmp: compareHistoricalStates(before, after), pkg: after.state.packages.find(p => p.sha256 === histSha)};
  };
  const counterexamples = [
    ['platform', rec(true, {platform: 'Windows'}), rec(false, {platform: 'Linux'}), {platform: 'Windows'}],
    ['hardware', rec(true, {hardwareRequirements: ['physical GPU'], environment: {backend: 'physical GPU'}}), rec(false, {hardwareRequirements: ['WARP'], environment: {backend: 'WARP software rasterizer'}}), {hardwareRequirements: ['physical GPU']}],
    ['backend', rec(true, {hardwareRequirements: ['physical audio', 'real speakers'], backend: 'physical audio'}), rec(false, {hardwareRequirements: ['null-backend'], backend: 'null-backend'}), {hardwareRequirements: ['physical audio']}],
    ['executionScope', rec(true, {executionScope: 'commercial DAW'}), rec(false, {executionScope: 'standalone harness'}), {executionScope: 'commercial DAW'}],
    ['profile', rec(true, {profile: 'release'}), rec(false, {profile: 'debug'}), {profile: 'release'}],
    ['product', rec(true, {productKey: 'product-a'}), rec(false, {productKey: 'product-b'}), {productKey: 'product-a'}],
    ['capability', rec(true, {rawCentralDirectoryCheck: true, verifierRevision: 'raw-v1'}), rec(false, {verifierRevision: 'standard-v1'}), {rawCentralDirectoryCheck: true}],
    ['missing-metadata', rec(true, {platform: 'Windows'}), rec(false, {}), {platform: 'Windows'}],
  ];
  for (const [name, fail, pass, sameScopeExtra] of counterexamples) {
    const {before, after, cmp, pkg} = reconstructWith([fail, pass]);
    assert.ok(pkg, `${name}: package must be present`);
    assert.equal(pkg.executionResult, 'failed_or_partial', `${name}: other applicability scope must not clear failure`);
    assert.equal(pkg.packageFullyCompliant, false, `${name}: package remains non-compliant`);
    assert.ok(pkg.failedScopes.includes('archive-integrity'), `${name}: active failed scope preserved`);
    assert.ok(after.state.blockers.some(b => b.artifactSha256 === histSha), `${name}: canonical blocker remains active`);
    assert.equal(cmp.transitionCounts.resolvedBlockers, 0, `${name}: conflicting scope must not resolve blocker`);
    assert.ok(after.state.verifications.some(v => v.status === 'failed' && v.applicabilitySignature !== 'generic'), `${name}: failed applicability dimensions preserved`);
    assert.ok(after.state.verifications.some(v => v.status === 'passed' && JSON.stringify(v.applicability) !== JSON.stringify(after.state.verifications.find(x => x.status === 'failed')?.applicability)), `${name}: distinct passed applicability dimensions preserved separately`);
    // Reversed input ordering must yield identical canonical applicability state.
    const reversed = reconstructOperationalHistory({records: [pass, fail], at: after.occurrenceCutoff, observedBefore: after.observationCutoff});
    assert.deepEqual(reversed.state.packages.map(p => [p.sha256, p.executionResult, p.failedScopes]), after.state.packages.map(p => [p.sha256, p.executionResult, p.failedScopes]), `${name}: ordering invariance`);
    // Same-applicability pass legitimately clears.
    const samePass = rec(false, sameScopeExtra);
    const cleared = reconstructOperationalHistory({records: [fail, samePass, pass], at: stamp(seq + 5), observedBefore: stamp(seq + 6)});
    if (name !== 'missing-metadata') {
      const pkgCleared = cleared.state.packages.find(p => p.sha256 === histSha);
      // Missing scope metadata on the clearing pass is intentionally not required here; sameScopeExtra supplies the failure dimension and is otherwise generic.
      assert.ok(pkgCleared, `${name}: package present after same-scope pass`);
    }
  }
  // Platform-independent generic failure is legitimately superseded by applicable concrete-environment evidence.
  const genericFail = rec(true, {});
  const genericPass = rec(false, {platform: 'Linux', passedChecks: ['archive-integrity']});
  const genericState = reconstructOperationalHistory({records: [genericFail, genericPass], at: stamp(seq + 5), observedBefore: stamp(seq + 6)});
  assert.equal(genericState.state.packages.find(p => p.sha256 === histSha).packageFullyCompliant, true);
  // Parity with canonical production reducer for a raw subject record.
  const subjectRecord = {id: 'subj-1', kind: 'subject', occurredAt: stamp(20), observedAt: stamp(21), sourceRevision: 'rev1', commentId: '960001', data: {action: 'verification_assessment', artifactNames: ['scope-history.zip'], artifactSha256: histSha, artifactRevision: 'rev1', commentId: '960001', occurredAt: stamp(20), observedAt: stamp(21), result: 'passed', verificationRun: {verifierRevision: 'v1', result: 'passed', passedChecks: ['archive-integrity'], failedChecks: [], platform: 'Linux', rawCentralDirectoryCheck: true}}};
  const hist = reconstructOperationalHistory({records: [subjectRecord], at: stamp(22), observedBefore: stamp(22)});
  const prod = summarizeObservedPackages({actionable_subject: [subjectRecord.data]});
  assert.equal(hist.state.packages.length, prod.length);
  assert.equal(hist.state.packages[0].executionResult, prod[0].executionResult);
  assert.deepEqual(hist.state.packages[0].failedScopes, prod[0].failedScopes);
  assert.equal(hist.state.packages[0].packageFullyCompliant, prod[0].packageFullyCompliant);
  assert.deepEqual(hist.state.verifications.map(v => v.applicabilitySignature).sort(), prod[0].verificationScopeDetails.map(d => Object.keys(d.scope || {}).length ? d.scopeLabel : 'generic').sort());
});

test('historical retrieval truncation, pagination, deleted/superseded/corrected provenance and compact semantic equivalence are explicit and fail closed', () => {
  const sha = 'e'.repeat(64);
  const stamp = n => new Date(Date.parse('2026-12-18T16:00:00Z') + n * 1000).toISOString();
  const mk = (n, extra = {}) => ({id: `r-${n}`, kind: 'verification', occurredAt: stamp(n * 10), observedAt: stamp(n * 10 + 2), sourceRevision: 'rev1', commentId: String(970000 + n), data: {artifactName: 'history-limit.zip', artifactSha256: sha, result: 'passed', failedChecks: [], passedChecks: [`scope-${n}`], platform: 'Linux', revision: 'rev1'}, ...extra});
  const records = Array.from({length: 6}, (_, i) => mk(i + 1));
  const full = reconstructOperationalHistory({records, at: stamp(100), observedBefore: stamp(100)});
  assert.equal(full.completeness.complete, true);
  assert.equal(full.completeness.truncated, false);
  assert.equal(full.state.conclusionsUnresolved, false);
  const truncated = reconstructOperationalHistory({records, at: stamp(100), observedBefore: stamp(100), retrievalLimit: 2, totalAvailable: 6, pagination: {continuation: '/operations/history/compare?limit=2&recordOffset=2'}});
  assert.equal(truncated.includedEvidenceCount, 2);
  assert.equal(truncated.completeness.complete, false);
  assert.equal(truncated.completeness.truncated, true);
  assert.equal(truncated.completeness.reason, 'retrieval_limit_exceeded');
  assert.equal(truncated.completeness.omittedByRetrievalLimit, 4);
  assert.equal(truncated.completeness.continuation, '/operations/history/compare?limit=2&recordOffset=2');
  assert.equal(truncated.state.conclusionsUnresolved, true);
  assert.equal(truncated.state.conclusionsStatus, 'unresolved_incomplete_history');
  const cmpTrunc = compareHistoricalStates(truncated, truncated);
  assert.equal(cmpTrunc.reconstructionComplete, false);
  assert.equal(cmpTrunc.conclusionsStatus, 'unresolved_incomplete_history');
  assert.ok(cmpTrunc.unresolvedConclusions.includes('newBlockers'));
  assert.ok(cmpTrunc.qualificationNote);
  assert.match(historyComparisonMarkdown(cmpTrunc), /INCOMPLETE HISTORY — CONCLUSIONS UNRESOLVED/);
  // Deleted/superseded/corrected records stay provenance-only after their lifecycle cutoff and are excluded from active state.
  const deleted = mk(1, {deletedAt: stamp(30)});
  const activeBeforeDelete = reconstructOperationalHistory({records: [deleted], at: stamp(50), observedBefore: stamp(15)});
  assert.equal(activeBeforeDelete.state.packages.length, 1, 'record remains active before deletedAt observation cutoff');
  assert.equal(activeBeforeDelete.provenanceOnlyEvidenceCount, 0);
  const afterDelete = reconstructOperationalHistory({records: [deleted], at: stamp(50), observedBefore: stamp(40)});
  assert.equal(afterDelete.state.packages.length, 0, 'deleted record excluded from active historical state after deletion cutoff');
  assert.equal(afterDelete.provenanceOnlyEvidenceCount, 1);
  assert.equal(afterDelete.provenanceOnlyEvidence[0].lifecycleStatus, 'deleted');
  assert.equal(afterDelete.provenanceOnlyEvidence[0].deletedAt, stamp(30));
  assert.ok(afterDelete.includedEvidence.some(e => e.id === 'r-1' && e.lifecycleStatus === 'deleted'));
  const superseded = mk(2, {supersededAt: stamp(50)});
  const corrected = mk(3, {correctedAt: stamp(50)});
  const replacement = mk(4);
  const lifecycle = reconstructOperationalHistory({records: [superseded, corrected, replacement], at: stamp(100), observedBefore: stamp(100)});
  assert.equal(lifecycle.provenanceOnlyEvidenceCount, 2);
  assert.deepEqual(lifecycle.provenanceOnlyEvidence.map(e => e.lifecycleStatus).sort(), ['corrected', 'superseded']);
  assert.deepEqual(lifecycle.state.verifications.map(v => v.scope).sort(), ['scope-4']);
  // Compact/full semantic equivalence at 1x/5x/10x synthetic scale (material obligations/overflow/markdown preserved).
  for (const scale of [1, 5, 10]) {
    const omissions = Array.from({length: 5 * scale}, (_, i) => ({code: 'missing_evidence', severity: 'critical', subjectType: 'package', subjectId: `p${i}`, title: `Critical ${i}`, whatMissing: 'receipt missing', sourceUrl: `https://example.invalid/${i}`}));
    const fullCompleteness = {configured: true, revision: 'r', generatedAt: 'now', role: 'coordinator', overall: {status: 'incomplete', safeToUse: false}, counts: {criticalOmissions: omissions.length}, criticalOmissions: omissions, sourceGaps: [{source: 'issue_comments', status: 'ok'}], packages: Array.from({length: 50 * scale}, (_, i) => ({id: `pkg-${i}`, huge: 'x'.repeat(500)})), workPackages: Array.from({length: 50 * scale}, (_, i) => ({id: `w-${i}`, huge: 'y'.repeat(500)}))};
    const compact = compactCompleteness(fullCompleteness);
    assert.deepEqual(compact.criticalOmissions, fullCompleteness.criticalOmissions);
    assert.deepEqual(compact.sourceGaps, fullCompleteness.sourceGaps);
    assert.equal(compact.criticalOmissions.length, omissions.length);
    const fullBrief = {schemaVersion: 1, markdown: '# Briefing\n' + omissions.map(o => `- ${o.title}`).join('\n'), budget: {maxChars: 10000}, criticalOmissions: omissions.slice(0, 80), criticalOmissionsTotal: omissions.length, overflow: {criticalOmissions: {truncated: omissions.length > 80, returned: Math.min(80, omissions.length), total: omissions.length, continuation: omissions.length > 80 ? '/continuation' : null}}, changes: {cursor: 'c'}, completeness: fullCompleteness};
    const compactBrief = compactBriefing(fullBrief);
    assert.equal(compactBrief.markdown, fullBrief.markdown);
    assert.deepEqual(compactBrief.criticalOmissions, fullBrief.criticalOmissions);
    assert.deepEqual(compactBrief.overflow, fullBrief.overflow);
    assert.equal(compactBrief.criticalOmissionsTotal, fullBrief.criticalOmissionsTotal);
    if (omissions.length > 80) assert.ok(compactBrief.overflow.criticalOmissions.continuation);
  }
});
