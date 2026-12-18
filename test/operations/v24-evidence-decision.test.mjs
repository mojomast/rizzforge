import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {buildOperationalPrioritization, evaluatePrioritization} from '../../apps/api/operations/prioritization.mjs';
import {summarizeObservedPackages} from '../../apps/api/operations/operational-state.mjs';
import {extractActionableSubject, extractFailedScopesFromStatement, extractStatementClaims, productMentioned} from '../../apps/api/operations/actionable-subjects.mjs';
import {validateTypedEvidenceEnvelope, extractTypedClaimsFromText, reconcileTypedEvidence} from '../../apps/api/operations/evidence-integrity.mjs';
import {parseReceiptSignals, reconcileReceiptsByArtifact, reconcileReceiptTimeline} from '../../apps/api/operations/artifact-receipts.mjs';
import {planInvestigation} from '../../apps/api/operations/investigation.mjs';
import {compactCoordinationResponse} from '../../apps/api/operations/coordination.mjs';
import {loadConfig} from './replay.mjs';

const now = 1800000000000;
const shaA = '1'.repeat(64), shaB = '2'.repeat(64);
const config = {roles: [{key: 'inspector', canVerify: true}, {key: 'producer', releaseAssemblyAuthority: true}, {key: 'audit', manifestReconciliation: true}], products: [{key: 'alpha', name: 'Alpha Product', independent: false, aliases: ['Alpha']}, {key: 'beta', name: 'Beta Product', independent: true, aliases: ['Beta']}]};
const freshness = {configured: true, status: 'fresh_verified', sources: [{sourceName: 'issue_comments', required: true, checkedRecently: true, lastAttemptAt: new Date(now).toISOString(), lastConditionalValidation: new Date(now).toISOString(), lastSuccessfulRetrieval: new Date(now).toISOString(), upstreamChangeState: 'checked_recently_unchanged_since_last_revision'}]};

test('ranking preserves exact package identity under permutation, separates missing/conflict from observed failure, and never requests replacement for missing transfer receipt', () => {
  const pass = {name: 'closed-set.zip', sha256: shaA, executionResult: 'passed', packageFullyCompliant: true, closedForFurtherExecution: true};
  const fail = {name: 'closed-set.zip', sha256: shaB, executionResult: 'failed_or_partial', packageFullyCompliant: false, failedScopes: ['credits']};
  const pending = {name: 'closed-set.zip', sha256: shaB, executionResult: 'observed', packageFullyCompliant: null, failedScopes: [], nonFinal: true};
  const run = (id, canonicalPackages, status, gap) => {
    const pkg = {name: 'closed-set.zip', sha256: shaB, id: 'one', status, nonFinal: true, missingEvidence: [{blocking: true, key: gap, label: gap}]};
    return buildOperationalPrioritization({config, now, canonicalPackages, completeness: {packages: [pkg]}});
  };
  for (const order of [[fail, pass], [pass, fail]]) {
    const out = run('x', order, 'failed', 'verification_execution_result');
    const top = out.recommendedActions[0];
    assert.ok(top);
    assert.equal(top.category, 'confirmed_blocker');
    assert.equal(top.recommendation.supportingEvidence[0].artifactSha256, shaB);
    assert.ok(!JSON.stringify(top).includes(shaA));
  }
  for (const status of ['incomplete', 'conflicting']) {
    const out = run('x', [pending], status, 'compliance_notices');
    assert.equal(out.recommendedActions.some(a => a.category === 'confirmed_blocker' || /replacement|Resolve confirmed artifact blocker/i.test(a.action)), false, `${status} must not become confirmed blocker/replacement`);
    assert.equal(out.confirmedBlockers.length, 0);
  }
  const receipt = run('x', [pending], 'incomplete', 'transfer_receipt');
  assert.equal(receipt.recommendedActions.some(a => /replacement|Resolve confirmed artifact blocker/i.test(a.action)), false);
  assert.ok(receipt.unresolvedObligations.some(o => o.category === 'missing_transfer_receipt'));
  const receiptConflict = run('x', [pending], 'conflicting', 'transfer_receipt');
  assert.equal(receiptConflict.recommendedActions.some(a => /replacement|Resolve confirmed artifact blocker/i.test(a.action)), false);
});

test('lifecycle deduplicates duplicate request rows, closes on later applicable result, and keeps open/claimed/rejected/cancelled outcomes explicit', () => {
  const revision = 'f'.repeat(40);
  const request = {entityType: 'verification_request', title: 'Verify the Windows instrument', commentId: '7890001', action: 'verification_request', actionable: true, status: 'pending_actionable', targetRevision: revision, targetRoleKey: 'inspector', occurredAt: new Date(now - 300000).toISOString()};
  const ask = {...request, requestedReceiverRoleKey: 'inspector', whatChanged: request.title, requestedAction: 'Please verify the exact instrument on Windows.'};
  const result = {action: 'verification_assessment', result: 'passed', commentId: '7890002', occurredAt: new Date(now - 270000).toISOString(), authorRoleKey: 'inspector', evidenceAuthorRoleKey: 'inspector', targetRevision: revision, whatChanged: 'Exact Windows instrument validation passed.'};
  const probe = (reqs, events = [], subject = ask) => buildOperationalPrioritization({config, now, subjects: [subject, ...events], completeness: {verificationRequests: reqs}});
  const duplicate = probe([request, {...request, id: 'repeat'}]);
  assert.equal(duplicate.actionableObligations.length, 1);
  assert.equal(duplicate.excludedObligations.filter(o => o.category === 'semantic_duplicate_request').length, 1);
  const complete = probe([request], [result]);
  assert.equal(complete.actionableObligations.length, 0);
  assert.equal(complete.excludedObligations.some(o => o.commentId === '7890001' && o.lifecycleState === 'completed'), true);
  const rejected = probe([request], [{...result, result: 'failed', whatChanged: 'Exact Windows instrument validation failed.'}]);
  assert.equal(rejected.actionableObligations.length, 0);
  const claim = probe([request], [{...result, action: 'verification_claim', result: null}]);
  assert.equal(claim.actionableObligations.length, 0);
  assert.equal(claim.awaitingVerificationObligations.length, 1);
  const superseded = probe([{...request, status: 'superseded_by_amendment', actionable: false}], []);
  assert.equal(superseded.actionableObligations.length, 0);
  assert.equal(superseded.excludedObligations.some(o => o.category === 'superseded_request'), true);
  const noRecipient = probe([{...request, targetRoleKey: null}], [], {...ask, requestedReceiverRoleKey: null, targetRoleKey: null});
  assert.equal(noRecipient.actionableObligations.length, 0);
  assert.equal(noRecipient.excludedObligations.some(o => o.category === 'unresolved_receiver'), true);
});

test('statement semantics recover prose failed check scopes while rejecting requirements, negatives and historical failures', () => {
  assert.deepEqual(extractFailedScopesFromStatement('Archive integrity failed; credits passed.'), ['archive-integrity']);
  assert.deepEqual(extractFailedScopesFromStatement('The current archive-integrity check failed.'), ['archive-integrity']);
  assert.deepEqual(extractFailedScopesFromStatement('If the check fails, withhold the build.'), []);
  assert.deepEqual(extractFailedScopesFromStatement('The check must fail on corrupt input.'), []);
  assert.deepEqual(extractFailedScopesFromStatement('The prior README failed. The replacement passed.'), []);
  const claims = extractStatementClaims('Archive integrity failed; credits passed.');
  assert.deepEqual(claims[0].failedScopes, ['archive-integrity']);
  assert.deepEqual(claims[1].failedScopes, []);
});

test('typed evidence preserves profile/executionScope, rejects unsupported fields, suppresses negative-control failed checks, and keeps missing digests unresolved', () => {
  const base = {schemaVersion: 'rizzforge-evidence-v1', kind: 'verification_result', result: 'failed', artifact: {name: 'app.zip', sha256: shaA, sourceRevision: 'a'.repeat(40)}, scope: {checks: [{name: 'runtime', status: 'failed'}], passedChecks: [], failedChecks: ['runtime'], platform: 'Windows', profile: 'release', executionScope: 'commercial DAW', verifierRevision: 'v1'}, provenance: {commentId: '1', sourceUrl: 'https://example.invalid/1'}};
  assert.equal(validateTypedEvidenceEnvelope(base).valid, true);
  const releaseFail = extractTypedClaimsFromText(`\`\`\`json\n${JSON.stringify(base)}\n\`\`\``)[0];
  const debugPass = extractTypedClaimsFromText(`\`\`\`json\n${JSON.stringify({...base, result: 'passed', scope: {...base.scope, passedChecks: ['runtime'], failedChecks: [], checks: [{name: 'runtime', status: 'passed'}], profile: 'debug', executionScope: 'standalone harness'}})}\n\`\`\``)[0];
  const rows = summarizeObservedPackages({actionable_subject: reconcileTypedEvidence({claims: [releaseFail, debugPass]}).subjects});
  assert.equal(rows[0].packageFullyCompliant, false);
  assert.ok(rows[0].failedScopes.includes('runtime'));
  assert.equal(releaseFail.scope.profile, 'release');
  assert.equal(releaseFail.scope.executionScope, 'commercial DAW');
  const unsupported = validateTypedEvidenceEnvelope({...base, unsupportedField: true});
  assert.equal(unsupported.valid, false);
  assert.ok(unsupported.errors.some(e => /unsupported/.test(e)));
  const unsupportedScope = validateTypedEvidenceEnvelope({...base, scope: {...base.scope, unsupportedScopeField: 1}});
  assert.equal(unsupportedScope.valid, false);
  const negative = validateTypedEvidenceEnvelope({...base, statementKind: 'negative_control', negativeControl: true}).normalized;
  const negSubject = reconcileTypedEvidence({claims: [negative]}).subjects[0];
  assert.equal(negSubject.action, 'negative_control');
  assert.equal(negSubject.verificationRun, null);
  assert.equal(negSubject.result, null);
  assert.equal(summarizeObservedPackages({actionable_subject: [negSubject]}).length, 0);
  const badDigest = validateTypedEvidenceEnvelope({...base, artifact: {name: 'app.zip', sha256: 'abc123'}});
  assert.equal(badDigest.valid, false);
  assert.equal(badDigest.normalized.identityComplete, false);
  assert.equal(summarizeObservedPackages({actionable_subject: reconcileTypedEvidence({claims: [badDigest.normalized]}).subjects})[0].packageFullyCompliant, null);
});

test('R4 receipt convention replays full lifecycle with separate actors, resolves delivery blockers on receiver hash verification, and never turns missing receipt into a product defect', () => {
  const rev = 'b'.repeat(40);
  const mk = (id, at, text, extra = {}) => ({commentId: id, occurredAt: new Date(Date.parse('2026-12-18T09:00:00Z') + at * 1000).toISOString(), whatChanged: text, requestedAction: '', sourceUrl: `https://example.invalid/${id}`, artifactNames: ['r4.zip'], artifactSha256: shaA, ...extra});
  const obs = [
    mk('1', 0, 'BUILD_COMPLETE sender=release-engineering'),
    mk('2', 10, 'ARTIFACT_HASHED sender=release-engineering'),
    mk('3', 20, 'TRANSFER_INITIATED intermediary=release-engineering intended-receiver=qa'),
    mk('4', 30, 'AVAILABLE_TO_RECEIVER intended-receiver=qa'),
    mk('5', 40, 'RECEIVER_HASH_VERIFIED intended-receiver=qa independent-verifier=qa'),
    mk('6', 50, 'VERIFICATION_CLAIMED intended-receiver=qa'),
    mk('7', 60, 'VERIFICATION_COMPLETE independent-verifier=qa'),
    mk('8', 70, 'ACCEPTED independent-verifier=qa'),
  ].map((x, i) => ({...x, verificationRun: {verifierRevision: i === 7 ? 'qa-v1' : null, result: i === 7 ? 'passed' : null, passedChecks: i === 7 ? ['qa-suite'] : [], failedChecks: []}, action: i >= 4 ? 'verification_assessment' : 'artifact_transfer', result: i === 7 ? 'passed' : null}));
  // Ensure intermediate delivery stage has no product failure and does not imply replacement.
  const interim = reconcileReceiptTimeline(obs.slice(0, 4));
  assert.ok(interim.deliveryBlocked === 'awaiting_receiver_hash_verification');
  const beforeReceipt = reconcileReceiptTimeline(obs.slice(0, 3));
  assert.equal(beforeReceipt.deliveryBlocked, 'awaiting_artifact_attachment_or_receipt');
  assert.match(beforeReceipt.note, /does not establish a product defect/);
  const final = reconcileReceiptTimeline(obs);
  assert.equal(final.deliveryBlocked, null);
  assert.equal(final.receiverHashVerified, true);
  assert.equal(final.verificationComplete, true);
  assert.equal(final.accepted, true);
  assert.equal(final.sender, 'release-engineering');
  assert.equal(final.intendedReceiver, 'qa');
  assert.equal(final.independentVerifier || final.verifier, 'qa');
  const packages = summarizeObservedPackages({actionable_subject: obs});
  const pkg = packages.find(p => p.sha256 === shaA);
  assert.ok(pkg);
  assert.equal(pkg.receiptLifecycle.receiverHashVerified, true);
  assert.equal(pkg.receiptTransferState, 'receiver_hash_verified');
  assert.equal(pkg.receiptLifecycle.stages.length, 8);
  assert.equal(pkg.failedScopes.length, 0);
  assert.equal(pkg.packageFullyCompliant, true);
  // Missing receipt alone (no failure) never creates a confirmed blocker or replacement recommendation.
  const pendingPkg = {name: 'r4.zip', sha256: shaA, executionResult: 'observed', packageFullyCompliant: null, failedScopes: [], nonFinal: true};
  const completeness = {packages: [{name: 'r4.zip', sha256: shaA, id: 'p', status: 'incomplete', missingEvidence: [{blocking: true, key: 'transfer_receipt', label: 'transfer_receipt'}]}]};
  const out = buildOperationalPrioritization({config, now, canonicalPackages: [pendingPkg], completeness});
  assert.equal(out.recommendedActions.some(a => /Resolve confirmed artifact blocker|replacement/i.test(a.action)), false);
  assert.equal(out.confirmedBlockers.length, 0);
  // After receiver hash verified receipt, the transfer gap is retired before ranking.
  const verifiedPkg = {...pendingPkg, receiptLifecycle: final, receiptHashVerified: true};
  const satisfied = buildOperationalPrioritization({config, now, canonicalPackages: [verifiedPkg], completeness});
  assert.equal(satisfied.excludedObligations.some(o => o.category === 'receiver_hash_verified_receipt'), true);
  assert.equal(satisfied.recommendedActions.some(a => a.category === 'confirmed_blocker'), false);
});

test('permutation/order invariance and non-RizzDAW synthetic projects keep identities and recommendations stable', () => {
  const hash = value => createHash('sha256').update(String(value)).digest('hex');
  for (let i = 0; i < 12; i += 1) {
    const a = hash('alpha-' + i), b = hash('beta-' + i), rev = hash('rev-' + i).slice(0, 40);
    const mk = (id, sha, result, passed, failed, at) => ({action: 'verification_assessment', artifactNames: ['same.zip'], artifactSha256: sha, artifactRevision: rev, commentId: String(90000 + id), occurredAt: new Date(1770000000000 + at * 1000).toISOString(), nonFinal: true, result, verificationRun: {verifierRevision: 'v' + id, result, passedChecks: passed, failedChecks: failed}});
    const subjects = [mk(1, b, 'passed', ['archive', 'credits'], [], 1), mk(2, a, 'failed', ['credits'], ['archive'], 2), mk(3, a, 'passed', ['credits'], [], 3)];
    const base = summarizeObservedPackages({actionable_subject: subjects});
    const permutations = [subjects.slice().reverse(), [subjects[2], subjects[0], subjects[1]], [...subjects, subjects[1]]];
    for (const perm of permutations) {
      const rows = summarizeObservedPackages({actionable_subject: perm});
      assert.equal(rows.length, 2);
      assert.equal(rows.find(x => x.sha256 === a).packageFullyCompliant, false, 'partial unrelated rerun cannot clear archive failure');
      assert.ok(rows.find(x => x.sha256 === a).failedScopes.includes('archive'));
      assert.equal(rows.find(x => x.sha256 === a).failedScopes.includes('archive'), true);
      assert.equal(rows.find(x => x.sha256 === b).packageFullyCompliant, true);
      assert.deepEqual(rows.map(r => r.sha256).sort(), base.map(r => r.sha256).sort());
    }
  }
  assert.equal(productMentioned(loadConfig(), 'Forge coordination target `f699dcd4`'), 'forge-vst3');
  const target = extractActionableSubject({commentKey: 'issue_comment:999', body: 'Queue pin is `94af53a6cac07f2c36850a3c21631841b2fc6d31` (tree `8e9bc0c2c0c12ac6ad426d843011d9721b4e0ef6`). Forge coordination target', authorLogin: 'x', createdAt: '2026-12-18T11:00:00Z', htmlUrl: 'https://example.invalid/999', pullNumber: 2, attribution: {confidence: 'strongly_inferred'}}, {config: loadConfig()});
  assert.equal(target.targetRevision, '94af53a6cac07f2c36850a3c21631841b2fc6d31');
  assert.equal(target.targetTree, '8e9bc0c2c0c12ac6ad426d843011d9721b4e0ef6');
  assert.equal(target.productKey, 'forge-vst3');
});

test('evidence-directed investigation emits bounded exact-source targets with expected information even when freshness is recent; compact packet removes bulk payload', () => {
  const ctx = {revision: 'rev', now, config: {repositories: [{owner: 'synthetic', name: 'project'}]}, entities: {actionable_subject: []}, findings: []};
  const completeness = {criticalOmissions: [{code: 'transfer_receipt', severity: 'critical', subjectType: 'package', subjectId: 'pkg', title: 'candidate.zip receipt', whatMissing: 'receiver hash verification receipt absent', sourceUrl: 'https://github.com/synthetic/project/pull/4#issuecomment-123456789', commentId: '123456789', roleKeys: ['auditor']}]};
  const plan = planInvestigation(ctx, {role: 'auditor', freshness, completeness, budgets: {maxTargets: 2, maxRequests: 2}});
  assert.equal(plan.targets.length, 1);
  assert.equal(plan.targets[0].sourceUrl, 'https://github.com/synthetic/project/pull/4#issuecomment-123456789');
  assert.equal(plan.targets[0].commentId, '123456789');
  assert.match(plan.targets[0].expectedInformation, /receipt|delivery/i);
  assert.equal(plan.budgets.maxRequests, 2);
  assert.equal(plan.readOnly, true);
  const compact = compactCoordinationResponse({schemaVersion: 2, generatedAt: 'now', revision: 'rev', markdown: '# compact', decisionBrief: {decisiveEvidence: []}, changes: {cursor: 'c'}, completeness: {huge: 'x'.repeat(10000)}, policy: {x: 1}});
  assert.equal(compact.markdown, '# compact');
  assert.equal(Object.hasOwn(compact, 'completeness'), false);
  assert.ok(JSON.stringify(compact).length < 1000);
});
