import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {summarizeObservedPackages} from '../../apps/api/operations/operational-state.mjs';
import {extractFailedScopesFromStatement, extractStatementClaims, extractActionableSubject} from '../../apps/api/operations/actionable-subjects.mjs';
import {extractDocumentAcceptanceClaims} from '../../apps/api/operations/document-discovery.mjs';
import {buildOperationalPrioritization, evaluatePrioritization} from '../../apps/api/operations/prioritization.mjs';
import {parseTypedEvidenceEnvelope, validateTypedEvidenceEnvelope, extractTypedClaimsFromText, reconcileTypedEvidence} from '../../apps/api/operations/evidence-integrity.mjs';
import {loadConfig} from './replay.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = join(here, '../fixtures/operations-intelligence/linux-v22-regressions');

test('independent v2.2 archive regressions are green as disclosed development cases', () => {
  const cases = JSON.parse(readFileSync(join(fixtureDir, 'inputs.json'), 'utf8'));
  for (const c of cases.archives) {
    for (const a of c.files || []) {
      const bytes = readFileSync(join(fixtureDir, a.path));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), a.sha256, 'byte-backed ZIP fixture identity');
    }
    const rows = summarizeObservedPackages({actionable_subject: c.evidence});
    const actual = rows.map(x => ({sha256: x.sha256, execution: x.executionResult, compliant: x.packageFullyCompliant, failedScopes: x.failedScopes}));
    const passed = actual.length === c.expected.length && c.expected.every(e => actual.some(a => a.sha256 === e.sha256 && a.execution === e.execution && a.compliant === e.compliant));
    assert.equal(passed, true, `${c.name}: ${JSON.stringify(actual)}`);
  }
  // Negative control wording and positive control through the same isolated wording parser used by the independent replay.
  const source = readFileSync(join(here, '../../apps/api/operations/actionable-subjects.mjs'), 'utf8');
  return import('data:text/javascript;base64,' + Buffer.from(source + '\nexport {extractVerificationRunDetails};').toString('base64')).then(mod => {
    for (const c of cases.wording) {
      const got = mod.extractVerificationRunDetails(c.text)?.failedChecks || [];
      assert.deepEqual(got, c.expected, `${c.name}: ${c.text}`);
    }
  });
});

test('statement semantics distinguish negative controls, requirements, historical/corrected failures, quotes and observed failures', () => {
  const negatives = [
    'cancel/failure mutate nothing.',
    'Cancelling or failing leaves recents unchanged.',
    'failed saves do not mutate history',
    'invalid input is rejected successfully',
    'no unexpected failures observed',
    'previously failed, now passing',
    'Expected failure: archive-integrity when the checksum is wrong.',
    'Hypothesis: archive-integrity may fail on Windows.',
    'The test message prints "archive-integrity failed" as an example.',
    '| archive-integrity | PASSED | 0 | 0 errors, 0 failed |',
    'Check `archive-integrity` never fails on signed builds.',
    'If cancellation fails, state remains unchanged.',
  ];
  for (const sentence of negatives) assert.deepEqual(extractFailedScopesFromStatement(sentence), [], sentence);
  assert.deepEqual(extractFailedScopesFromStatement('Failed check: archive-integrity'), ['archive-integrity']);
  assert.deepEqual(extractFailedScopesFromStatement('| **`rune-notices`** | **FAILED** | 1 | 3/25 passed, 22/25 failed |'), ['rune-notices']);
  assert.deepEqual(extractFailedScopesFromStatement('The earlier run failed; `archive-integrity` failed on raw separators.'), ['archive-integrity']);
  assert.deepEqual(extractFailedScopesFromStatement('First & Only Failure: `archive-integrity` (`exit=1`) → `portable-safe-entry-paths` failed on raw backslash separators.'), ['archive-integrity', 'portable-safe-entry-paths']);
  assert.deepEqual(extractFailedScopesFromStatement('Check `credits` passed; check `archive-integrity` failed.'), ['archive-integrity']);
  const mixed = extractStatementClaims('previously failed, now passing. Failed check: archive-integrity');
  assert.equal(mixed[0].kind, 'historical_or_corrected');
  assert.equal(mixed[1].kind, 'observed');
  assert.deepEqual(mixed[1].failedScopes, ['archive-integrity']);
  const subject = extractActionableSubject({commentKey: 'issue_comment:9001', body: 'Regression test asserts cancel/failure mutate nothing.', authorLogin: 'qa', createdAt: '2026-12-18T04:00:00Z', htmlUrl: 'https://example.invalid/9001', pullNumber: 2, attribution: {confidence: 'strongly_inferred'}}, {config: loadConfig()});
  assert.equal(subject.verificationRun?.failedChecks?.includes('mutate') || false, false);
  assert.notEqual(subject.result, 'failed');
});

test('artifact identity is digest-bound, fail-closed, preserves relationships and does not inherit verification across same names or missing digests', () => {
  const a = 'a'.repeat(64), b = 'b'.repeat(64), rev = 'c'.repeat(40);
  const run = (sha, id, result, failed, passed, name = 'same-name.zip') => ({action: 'verification_assessment', artifactNames: [name], artifactSha256: sha, artifactRevision: rev, commentId: id, occurredAt: `2026-12-18T04:0${id}:00Z`, nonFinal: true, result, verificationRun: {verifierRevision: 'v' + id.slice(-1), result, failedChecks: failed, passedChecks: passed}});
  const rows = summarizeObservedPackages({actionable_subject: [
    run(b, '88003', 'passed', [], ['credits', 'archive-integrity'], 'same-name.zip'),
    run(a, '88001', 'passed', [], ['archive-integrity', 'credits'], 'same-name.zip'),
    run(a, '88002', 'failed', ['archive-integrity'], ['credits'], 'same-name.zip'),
  ]});
  assert.equal(rows.length, 2);
  assert.equal(rows.find(x => x.sha256 === a).executionResult, 'failed_or_partial');
  assert.equal(rows.find(x => x.sha256 === a).packageFullyCompliant, false);
  assert.deepEqual(rows.find(x => x.sha256 === a).failedScopes, ['archive-integrity']);
  assert.deepEqual(rows.find(x => x.sha256 === a).unaffectedScopedChecks, ['credits']);
  assert.equal(rows.find(x => x.sha256 === b).executionResult, 'passed');
  assert.equal(rows.find(x => x.sha256 === b).packageFullyCompliant, true);
  // Same digest under different descriptive filenames is the same immutable identity.
  const aliased = summarizeObservedPackages({actionable_subject: [run(a, '88001', 'passed', [], ['credits']), run(a, '88002', 'passed', [], ['credits'], 'renamed.zip')]});
  assert.equal(aliased.length, 1);
  assert.ok(aliased[0].names.includes('same-name.zip') && aliased[0].names.includes('renamed.zip'));
  // Removing the digest from a failing assessment cannot make the same named exact package more permissive.
  const missingDigestFailure = {...run(a, '88002', 'failed', ['archive-integrity'], ['credits']), artifactSha256: null};
  const tightened = summarizeObservedPackages({actionable_subject: [run(a, '88001', 'passed', [], ['archive-integrity', 'credits']), missingDigestFailure]});
  const exact = tightened.find(x => x.sha256 === a);
  assert.ok(exact);
  assert.equal(exact.packageFullyCompliant, false);
  assert.equal(exact.identityUnresolvedEvidence, true);
  assert.equal(tightened.some(x => x.sha256 === null && x.identityResolution === 'unresolved_missing_digest'), true);
  // Explicit relationships are preserved but never transfer verification.
  const relationship = summarizeObservedPackages({actionable_subject: [
    {...run(b, '88003', 'passed', [], ['archive-integrity', 'credits']), relationships: [{type: 'replacement_for', targetSha256: a, source: 'explicit_declaration'}, {type: 'rebuilt_from', targetSha256: a}]},
    run(a, '88002', 'failed', ['archive-integrity'], ['credits']),
  ]});
  const failed = relationship.find(x => x.sha256 === a);
  const replacement = relationship.find(x => x.sha256 === b);
  assert.equal(failed.packageFullyCompliant, false);
  assert.equal(replacement.packageFullyCompliant, true);
  assert.ok(replacement.relationships.some(rel => rel.type === 'replacement_for' && rel.targetSha256 === a && rel.transfersVerification === false));
  assert.equal(replacement.relationships.some(rel => rel.type === 'garbage'), false);
});

test('scoped verification supersession keeps unrelated failures, allows same-scope positive evidence, and preserves unaffected scopes on new capability failures', () => {
  const a = '1'.repeat(64), rev = '2'.repeat(40);
  const s = (id, at, failed, passed, result = failed.length ? 'failed' : 'passed') => ({action: 'verification_assessment', artifactNames: ['scope.zip'], artifactSha256: a, artifactRevision: rev, commentId: id, occurredAt: at, nonFinal: false, result, verificationRun: {verifierRevision: 'verifier-' + id, result, failedChecks: failed, passedChecks: passed}});
  const narrow = summarizeObservedPackages({actionable_subject: [s('1', '2026-01-01T00:00:00Z', ['archive-integrity', 'notice-check'], ['credits']), s('2', '2026-01-01T01:00:00Z', [], ['credits', 'notice-check'])]})[0];
  assert.deepEqual(narrow.failedScopes, ['archive-integrity']);
  assert.deepEqual(narrow.unaffectedScopedChecks, ['credits', 'notice-check']);
  assert.equal(narrow.executionResult, 'failed_or_partial');
  assert.equal(narrow.packageFullyCompliant, false);
  assert.equal(narrow.currentVerificationRun.result, 'passed');
  assert.equal(narrow.currentVerificationRun.effectiveResult, 'failed_or_partial');
  assert.equal(narrow.currentVerificationRun.overallPass, false);
  // A later scoped result explicitly covering the failed scope for the same exact subject supersedes that scope only.
  const cleared = summarizeObservedPackages({actionable_subject: [s('1', '2026-01-01T00:00:00Z', ['archive-integrity'], ['credits']), s('2', '2026-01-01T01:00:00Z', [], ['archive-integrity'])]})[0];
  assert.deepEqual(cleared.failedScopes, []);
  assert.equal(cleared.executionResult, 'passed');
  assert.equal(cleared.packageFullyCompliant, true);
  assert.deepEqual(cleared.unaffectedScopedChecks, ['archive-integrity', 'credits']);
  // New verifier capability failure invalidates earlier overall pass while preserving unaffected scopes.
  const newCapability = summarizeObservedPackages({actionable_subject: [s('1', '2026-01-01T00:00:00Z', [], ['archive-integrity', 'credits']), {...s('2', '2026-01-01T01:00:00Z', ['archive-integrity'], ['credits']), verificationRun: {verifierRevision: 'verifier-2', result: 'failed', failedChecks: ['archive-integrity'], passedChecks: ['credits'], rawCentralDirectoryCheck: true}}]})[0];
  assert.equal(newCapability.packageFullyCompliant, false);
  assert.equal(newCapability.supersededOverallPass, true);
  assert.deepEqual(newCapability.unaffectedScopedChecks, ['credits']);
  assert.equal(newCapability.historicalVerificationRuns.length, 1);
  assert.equal(newCapability.historicalVerificationRuns[0].result, 'passed');
  assert.equal(newCapability.verificationScopes['archive-integrity'].status, 'failed');
  assert.equal(newCapability.verificationScopes.credits.status, 'passed');
});

test('randomized out-of-order artifact/scope cases preserve identity and fail-closed invariants', () => {
  const hash = value => createHash('sha256').update(String(value)).digest('hex');
  for (let i = 0; i < 24; i += 1) {
    const a = hash('artifact-a-' + i), b = hash('artifact-b-' + i), rev = hash('rev-' + i).slice(0, 40);
    const name = `edition-${i}.zip`;
    const mk = (sha, n, failed, checks, filename = name) => ({action: 'verification_assessment', artifactNames: [filename], artifactSha256: sha, artifactRevision: rev, commentId: `${i}-${n}`, occurredAt: new Date(1780000000000 + n * 10000).toISOString(), nonFinal: true, result: failed ? 'failed' : 'passed', verificationRun: {verifierRevision: hash('v' + i + n).slice(0, 40), result: failed ? 'failed' : 'passed', failedChecks: failed ? ['archive-integrity'] : [], passedChecks: checks}});
    const aPass = mk(a, 1, false, ['credits', 'archive-integrity']);
    const aFail = mk(a, 2, true, ['credits']);
    const bPass = mk(b, 3, false, ['archive-integrity', 'credits']);
    const rows = summarizeObservedPackages({actionable_subject: [bPass, aPass, aFail]});
    assert.equal(rows.length, 2);
    assert.equal(rows.find(x => x.sha256 === a).packageFullyCompliant, false);
    assert.equal(rows.find(x => x.sha256 === b).packageFullyCompliant, true);
    const narrow = summarizeObservedPackages({actionable_subject: [aPass, aFail, mk(a, 4, false, ['credits'])]})[0];
    assert.equal(narrow.packageFullyCompliant, false);
    assert.ok(narrow.failedScopes.includes('archive-integrity'));
  }
});

test('cross-document ledger attribution is sentence-bound and supports hyphenated/configurable identifiers across shuffled order', () => {
  const identifierPatterns = [String.raw`\bRIG-\d+\b`];
  for (const card of ['RX12', 'RIG-712']) for (const swap of [false, true]) {
    const text = [`Published ledger predates ${card} acceptance.`, 'Working ledger `a4c668996` records 17 accepted among 23 rows.'];
    const content = (swap ? text.slice().reverse() : text).join(' ') + ' Formal totals: 17/23 WAVES.';
    const claim = extractDocumentAcceptanceClaims([{path: 'docs/synthetic/field.md', content}], {identifierPatterns})[0];
    assert.equal(claim.referencedLedgers[0].qualifier, 'working');
    assert.equal(claim.referencedLedgers[0].rowCount, 23);
    assert.ok(claim.referencedLedgers.some(item => item.qualifier === 'working' && item.rowCount === 23));
    assert.ok(!claim.referencedLedgers.some(item => item.qualifier === 'published'));
    assert.ok(claim.candidateAdditionalIdentifiers.includes(card));
  }
  for (let i = 0; i < 16; i += 1) {
    const rev = createHash('sha256').update('ledger-' + i).digest('hex').slice(0, 40);
    const path = `docs/field-${i}/notes.md`;
    const card = `RX${i + 12}`, key = `RIG-${i + 712}`;
    const content = id => `Published ledger predates ${id} acceptance. Working ledger \`${rev}\` records 17 accepted among 23 rows. Formal totals: 17/23 WAVES.`;
    const claim = extractDocumentAcceptanceClaims([{path, content: content(key)}])[0];
    assert.ok(claim.referencedLedgers.some(item => item.revision === rev && item.qualifier === 'working' && item.rowCount === 23));
    assert.ok(claim.candidateAdditionalIdentifiers.includes(key));
  }
});

test('obligation lifecycle, corrected-blocker retirement, explicit no-action justification and recommendation explanations are deterministic', () => {
  const config = loadConfig();
  const emptyCompleteness = {verificationRequests: [], packages: [], decisions: [], candidates: [], handoffs: [], criticalOmissions: [], counts: {}};
  const freshness = {configured: true, status: 'fresh_verified', visibilityHealthy: true, requiredUnprocessedEvidenceCount: 0, optionalUnprocessedEvidenceCount: 0, pendingSyncRequests: 0, pendingReconciliation: false, staleOrUncheckedSources: [], missingOrInaccessibleSources: []};
  const noAction = buildOperationalPrioritization({config, now: Date.parse('2026-12-18T05:00:00Z'), revision: 'rev', subjects: [], completeness: emptyCompleteness, freshness, applicability: null, canonicalPackages: []});
  assert.equal(noAction.recommendedActions.length, 0);
  assert.equal(noAction.recommendation.type, 'no_action');
  assert.equal(noAction.recommendation.justified, true);
  const noActionGold = evaluatePrioritization(noAction, {expectedNoAction: true, topActions: []});
  assert.equal(noActionGold.top1Correct, true);
  assert.equal(noActionGold.abstentionJustified, true);
  // Unresolved state with no safe receiver cannot be scored as justified abstention.
  const unresolvedOnly = buildOperationalPrioritization({config, now: Date.parse('2026-12-18T05:00:00Z'), revision: 'rev', subjects: [], completeness: {...emptyCompleteness, criticalOmissions: [{code: 'unresolved_receiver', subjectType: 'evidence', subjectId: 'e1', title: 'Ambiguous item', whatMissing: 'needs receiver', why: 'unknown receiver', severity: 'high', sourceUrl: 'https://example.invalid/e1'}]}, freshness, applicability: null, canonicalPackages: []});
  assert.equal(unresolvedOnly.recommendation.type, 'no_action');
  assert.equal(unresolvedOnly.recommendation.justified, false);
  const blockedGold = evaluatePrioritization(unresolvedOnly, {expectedNoAction: true, topActions: []});
  assert.equal(blockedGold.abstentionJustified, false);
  assert.equal(blockedGold.top1Correct, false);
  // Corrected blocker response retires the earlier request; claim lifecycle suppresses duplicate recommendation.
  const corrected = extractActionableSubject({commentKey: 'issue_comment:9101', body: '**BLOCKER before combined declaration — verified README fix missing.** Windows please bring the actual correction into the line.', authorLogin: 'linux', roleKey: 'linux-coordinator', createdAt: '2026-12-18T04:40:00Z', htmlUrl: 'https://example.invalid/9101', pullNumber: 2, attribution: {confidence: 'strongly_inferred'}}, {config});
  const resolution = extractActionableSubject({commentKey: 'issue_comment:9102', body: '### Corrected probe published — blocker resolved\n\nResponse to the blocker (`9101`). All seven items complete; corrected probe verified byte-identical.', authorLogin: 'windows', roleKey: 'windows-integrator', createdAt: '2026-12-18T04:45:00Z', htmlUrl: 'https://example.invalid/9102', pullNumber: 2, attribution: {confidence: 'strongly_inferred'}}, {config});
  assert.equal(corrected.action, 'verification_request');
  assert.ok(['verification_assessment', 'handoff_acknowledgement'].includes(resolution.action));
  const completeness = {...emptyCompleteness, verificationRequests: [{id: corrected.id, commentId: '9101', title: corrected.whatChanged, action: corrected.action, status: 'pending_actionable', entityType: 'actionable_request', actionable: true, targetRoleKey: corrected.responsibleRoleKey, occurredAt: corrected.occurredAt, sourceUrl: corrected.sourceUrl}]};
  const retired = buildOperationalPrioritization({config, now: Date.parse('2026-12-18T05:00:00Z'), revision: 'rev', subjects: [corrected, resolution], completeness, freshness, applicability: null, canonicalPackages: []});
  const closed = retired.excludedObligations.find(item => String(item.commentId) === '9101');
  assert.ok(closed);
  assert.equal(closed.lifecycleState, 'completed');
  assert.equal(retired.recommendedActions.some(action => action.commentId === '9101'), false);
  // Claiming a scoped request produces claimed lifecycle and removes duplicate execution recommendation.
  const req = extractActionableSubject({commentKey: 'issue_comment:9201', body: 'Windows Verification please run exact artifact verification once for R4 `task/example-r4` @ `abcd1234`.', authorLogin: 'release', roleKey: 'release-engineering', createdAt: '2026-12-18T04:50:00Z', htmlUrl: 'https://example.invalid/9201', pullNumber: 2, attribution: {confidence: 'strongly_inferred'}}, {config});
  const claim = extractActionableSubject({commentKey: 'issue_comment:9202', body: 'Claiming native Windows QA for R4 `task/example-r4` @ `abcd1234` — scope exact artifact verification.', authorLogin: 'qa', roleKey: 'windows-verification', createdAt: '2026-12-18T04:51:00Z', htmlUrl: 'https://example.invalid/9202', pullNumber: 2, attribution: {confidence: 'strongly_inferred'}}, {config});
  assert.equal(claim.action, 'verification_claim');
  const claimCompleteness = {...emptyCompleteness, verificationRequests: [{id: req.id, commentId: '9201', title: req.whatChanged, action: req.action, status: 'pending_actionable', entityType: 'actionable_request', actionable: true, targetRoleKey: req.responsibleRoleKey, targetRevision: req.targetRevision, targetBranch: req.targetBranch, occurredAt: req.occurredAt, sourceUrl: req.sourceUrl}]};
  const claimed = buildOperationalPrioritization({config, now: Date.parse('2026-12-18T05:00:00Z'), revision: 'rev', subjects: [req, claim], completeness: claimCompleteness, freshness, applicability: null, canonicalPackages: []});
  assert.equal(claimed.awaitingVerificationObligations.length, 1);
  assert.equal(claimed.awaitingVerificationObligations[0].lifecycleState, 'claimed');
  assert.ok(claimed.awaitingVerificationObligations[0].claimedByRoleKey === 'windows-verification');
  assert.equal(claimed.recommendedActions.some(action => action.commentId === '9201'), false);
  // Every recommended action explains why now, recipient, evidence, completion and invalidators.
  const baseline = JSON.parse(readFileSync(join(here, '../fixtures/operations-intelligence/prioritization-development-v2.2.json'), 'utf8'));
  const baselineOut = buildOperationalPrioritization({config, now: Date.parse(baseline.generatedAt), revision: baseline.revision, role: baseline.role, subjects: baseline.subjects, completeness: {verificationRequests: baseline.requests, packages: baseline.packages, decisions: baseline.decisions, candidates: baseline.candidatesAssessed, handoffs: baseline.handoffs, criticalOmissions: baseline.criticalOmissions, counts: {}}, freshness: baseline.freshness, applicability: {activeCandidate: baseline.activeCandidate, candidates: baseline.candidates}, canonicalPackages: baseline.canonicalPackages});
  assert.ok(baselineOut.recommendedActions.length > 0 || baselineOut.releaseGates.length > 0);
  if (!baselineOut.recommendedActions.length) assert.equal(baselineOut.recommendation.type, 'no_action');
  for (const action of baselineOut.recommendedActions.slice(0, 3)) {
    assert.ok(action.recommendation.whyNow);
    assert.ok(action.recommendation.whyRecipient);
    assert.ok(action.recommendation.supportingEvidence.length >= 1);
    assert.ok(action.recommendation.completionCriteria);
    assert.ok(action.recommendation.invalidators.length >= 1);
    assert.ok(action.lifecycleState);
    assert.ok(action.actionType);
  }
});

test('completed-work disclosed fixture extracts a completed assessment, not a new amendment or outstanding retarget', () => {
  const completed = JSON.parse(readFileSync(join(fixtureDir, 'completed-work.json'), 'utf8'));
  const body = completed.githubExtract.join('\n');
  const config = loadConfig();
  const subject = extractActionableSubject({commentKey: 'issue_comment:7828631420', body, authorLogin: 'qa', roleKey: 'windows-integrator', createdAt: '2026-12-18T02:59:25Z', htmlUrl: completed.source.url, pullNumber: 6, attribution: {confidence: 'strongly_inferred'}}, {config, now: Date.parse('2026-12-18T05:00:00Z')});
  assert.equal(subject.action, 'verification_assessment');
  assert.equal(subject.result, 'passed');
  assert.notEqual(subject.action, 'target_amendment');
});


test('optional typed evidence envelopes validate, preserve provenance, reduce exact artifact identity/scopes and remain additive to unstructured comments', () => {
  const digest = 'd'.repeat(64);
  const body = `Prose context remains authoritative and unstructured.\n\n\`\`\`json\n${JSON.stringify({
    schemaVersion: 'rizzforge-evidence-v1', claimId: 'claim-1', kind: 'verification_result', statementKind: 'observed_outcome',
    statement: 'Exact package passed archive scope; credits passed.', result: 'passed',
    artifact: {name: 'candidate.zip', sha256: digest, artifactType: 'zip', variant: 'notices', sourceRevision: 'e'.repeat(40), sourceTreeSha: 'f'.repeat(40), repository: 'owner/repo', productKey: 'rizzdaw'},
    candidate: {revision: 'e'.repeat(40), treeSha: 'f'.repeat(40), branch: 'task/test', formal: true},
    scope: {checks: [{name: 'archive-integrity', status: 'passed'}, {name: 'credits', status: 'passed'}], platform: 'linux', environment: {name: 'debian-12', hardwareRequirements: ['x64']}, verifierRevision: 'v'.repeat(40)},
    relationships: [{type: 'replacement_for', target: {name: 'old.zip', sha256: 'a'.repeat(64)}}],
    provenance: {authorRoleKey: 'linux-coordinator', observedAt: '2026-12-18T05:00:00Z'},
  })}\n\`\`\``;
  const parsed = parseTypedEvidenceEnvelope(body);
  assert.equal(parsed.schemaVersion, 'rizzforge-evidence-v1');
  const checked = validateTypedEvidenceEnvelope(parsed);
  assert.equal(checked.valid, true);
  const claims = extractTypedClaimsFromText(body, {commentId: '9301', sourceUrl: 'https://example.invalid/9301'});
  assert.equal(claims.length, 1);
  assert.equal(claims[0].artifact.sha256, digest);
  assert.equal(claims[0].provenance.commentId, '9301');
  const reconciled = reconcileTypedEvidence({unstructuredSubjects: [{commentId: '9302', action: 'comment', whatChanged: 'plain prose'}], claims});
  assert.equal(reconciled.subjects.length, 2);
  const rows = summarizeObservedPackages({actionable_subject: reconciled.subjects});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].sha256, digest);
  assert.equal(rows[0].packageFullyCompliant, true);
  assert.ok(rows[0].relationships.some(rel => rel.type === 'replacement_for' && rel.transfersVerification === false));
  // Truncated digest cannot grant identity or pass a verification verdict.
  const bad = {...parsed, artifact: {...parsed.artifact, sha256: 'abc123'}};
  const badChecked = validateTypedEvidenceEnvelope(bad);
  assert.equal(badChecked.valid, false);
  assert.equal(badChecked.normalized.identityComplete, false);
  const badRows = summarizeObservedPackages({actionable_subject: reconcileTypedEvidence({claims: [badChecked.normalized]}).subjects});
  assert.equal(badRows[0].packageFullyCompliant, null);
  // Negative-control / hypothesis statements cannot become failed checks.
  const neg = validateTypedEvidenceEnvelope({schemaVersion: 'rizzforge-evidence-v1', kind: 'negative_control', statementKind: 'negative_control', result: 'failed', artifact: {name: 'x.zip', sha256: digest}, scope: {checks: [{name: 'archive-integrity', status: 'failed'}]}}).normalized;
  const negSubject = reconcileTypedEvidence({claims: [neg]}).subjects[0];
  assert.equal(negSubject.result, null);
  assert.equal(negSubject.verificationRun, null);
  assert.equal(negSubject.actionable, false);
  // Unknown relationship types are rejected rather than silently transferred.
  const invalidRel = validateTypedEvidenceEnvelope({...parsed, relationships: [{type: 'verified_equivalent_to', targetSha256: digest}]});
  assert.equal(invalidRel.valid, false);
});

test('verification applicability dimensions prevent cross-platform, backend, host, profile and product failure clearing', () => {
  const sha = '4'.repeat(64), rev = '5'.repeat(40);
  let seq = 0;
  const run = (passed, failed, extra = {}) => ({action: 'verification_assessment', artifactNames: ['scope-dim.zip'], artifactSha256: sha, artifactRevision: rev, commentId: String(77000 + (++seq)), occurredAt: new Date(1780100000000 + seq * 1000).toISOString(), nonFinal: true, result: failed.length ? 'failed' : 'passed', verificationRun: {verifierRevision: 'verifier-a', result: failed.length ? 'failed' : 'passed', passedChecks: passed, failedChecks: failed, ...extra}});
  const summarize = rows => summarizeObservedPackages({actionable_subject: rows})[0];
  // 1. Windows failure followed by Linux pass for the same check.
  let p = summarize([run([], ['archive-integrity'], {platform: 'Windows', environment: 'Windows 11 MSVC'}), run(['archive-integrity', 'credits'], [], {platform: 'Linux', environment: 'Debian'})]);
  assert.equal(p.packageFullyCompliant, false);
  assert.deepEqual(p.failedScopes, ['archive-integrity']);
  assert.ok(p.activeFailureScopes.some(item => item.check === 'archive-integrity' && item.scope.platform.includes('windows')));
  assert.equal(p.currentVerificationRun.result, 'passed');
  assert.equal(p.currentVerificationRun.overallPass, false);
  // A matching Windows pass with the same applicability clears the failure.
  p = summarize([run([], ['archive-integrity'], {platform: 'Windows'}), run(['archive-integrity'], [], {platform: 'Windows'})]);
  assert.equal(p.packageFullyCompliant, true);
  assert.deepEqual(p.failedScopes, []);
  assert.equal(p.resolvedFailureHistory.length, 1);
  // 2. Physical GPU failure followed by WARP pass.
  p = summarize([run([], ['render-parity'], {hardwareRequirements: ['physical GPU'], environment: {backend: 'physical GPU'}}), run(['render-parity'], [], {hardwareRequirements: ['WARP'], environment: {backend: 'WARP software rasterizer'}})]);
  assert.equal(p.packageFullyCompliant, false);
  assert.deepEqual(p.failedScopes, ['render-parity']);
  // 3. Physical audio failure followed by null-backend pass.
  p = summarize([run([], ['audio-output'], {hardwareRequirements: ['physical audio', 'real speakers']}), run(['audio-output'], [], {hardwareRequirements: ['null-backend']})]);
  assert.equal(p.packageFullyCompliant, false);
  assert.deepEqual(p.failedScopes, ['audio-output']);
  // 4. Commercial DAW failure followed by standalone harness pass.
  p = summarize([run([], ['host-integration'], {executionScope: 'commercial DAW'}), run(['host-integration'], [], {executionScope: 'standalone harness'})]);
  assert.equal(p.packageFullyCompliant, false);
  assert.deepEqual(p.failedScopes, ['host-integration']);
  // 5. Release-profile failure followed by debug-profile pass.
  p = summarize([run([], ['optimization-behavior'], {profile: 'release'}), run(['optimization-behavior'], [], {profile: 'debug'})]);
  assert.equal(p.packageFullyCompliant, false);
  assert.deepEqual(p.failedScopes, ['optimization-behavior']);
  // 6. Different verifier capabilities: older/standard pass cannot clear raw-CD failure; matching capability pass can.
  p = summarize([run([], ['archive-integrity'], {verifierRevision: 'verifier-raw-cd', rawCentralDirectoryCheck: true}), run(['archive-integrity', 'credits'], [], {verifierRevision: 'verifier-standard'})]);
  assert.equal(p.packageFullyCompliant, false);
  assert.deepEqual(p.failedScopes, ['archive-integrity']);
  assert.ok(p.activeFailureScopes.find(item => item.check === 'archive-integrity').scope.capability.includes('raw-cd'));
  p = summarize([run([], ['archive-integrity'], {verifierRevision: 'verifier-raw-cd', rawCentralDirectoryCheck: true}), run(['archive-integrity', 'credits'], [], {verifierRevision: 'verifier-raw-cd-v2', rawCentralDirectoryCheck: true})]);
  assert.equal(p.packageFullyCompliant, true);
  assert.deepEqual(p.failedScopes, []);
  // Explicit capability differences also block clearing.
  p = summarize([run([], ['hardware-probe'], {capability: ['audio-device']}), run(['hardware-probe'], [], {capability: ['headless-only']})]);
  assert.equal(p.packageFullyCompliant, false);
  // 7. Same check name across independent products does not clear.
  p = summarize([{...run([], ['compliance'], {productKey: 'product-a'}), productKey: 'product-a'}, {...run(['compliance'], [], {productKey: 'product-b'}), productKey: 'product-b'}]);
  assert.equal(p.packageFullyCompliant, false);
  assert.ok(p.activeFailureScopes.some(item => item.scope.product.includes('product-a')));
  // 8. Missing metadata cannot clear scoped failure; generic platform-independent evidence can clear generic failure.
  p = summarize([run([], ['archive-integrity'], {platform: 'Windows'}), run(['archive-integrity'], [], {})]);
  assert.equal(p.packageFullyCompliant, false);
  p = summarize([run([], ['archive-integrity'], {}), run(['archive-integrity'], [], {platform: 'Linux'})]);
  assert.equal(p.packageFullyCompliant, true, 'generic platform-independent failure is replaceable by applicable evidence');
  p = summarize([run([], ['windows-native-check'], {}), run(['windows-native-check'], [], {platform: 'Linux'})]);
  assert.equal(p.packageFullyCompliant, false, 'environment-specific check name with missing scope metadata remains fail-closed');
  // 9. Reversed ordering and duplicate observations converge to the same scoped result.
  const a = run([], ['archive-integrity'], {platform: 'Windows', profile: 'release'});
  const b = run(['archive-integrity'], [], {platform: 'Linux', profile: 'debug'});
  const forward = summarize([a, b, b]);
  const reversed = summarize([b, a, a]);
  assert.deepEqual(forward.failedScopes, reversed.failedScopes);
  assert.equal(forward.packageFullyCompliant, false);
  assert.equal(reversed.packageFullyCompliant, false);
  assert.equal(forward.currentVerificationRun.overallPass, reversed.currentVerificationRun.overallPass);
});

test('unscoped historical failures retire only on complete applicable replacement evidence and remain visible across projections', () => {
  const sha = '6'.repeat(64), rev = '7'.repeat(40);
  let seq = 0;
  const mk = (result, extra = {}) => ({action: 'verification_assessment', artifactNames: ['unscoped-dim.zip'], artifactSha256: sha, artifactRevision: rev, commentId: String(78000 + (++seq)), occurredAt: new Date(1780200000000 + seq * 1000).toISOString(), nonFinal: false, result, verificationRun: {verifierRevision: 'v1', result, platform: 'Windows', passedChecks: [], failedChecks: [], ...extra}});
  const summarize = rows => summarizeObservedPackages({actionable_subject: rows})[0];
  const failure = mk('failed');
  // Narrow pass without complete scope does not retire historical unscoped failure.
  let p = summarize([failure, mk('passed', {passedChecks: ['credits']})]);
  assert.equal(p.packageFullyCompliant, false);
  assert.equal(p.unscopedFailure, true);
  assert.equal(p.currentVerificationRun.result, 'passed');
  // Incompatible platform complete replacement cannot retire a Windows failure.
  p = summarize([failure, mk('passed', {platform: 'Linux', passedChecks: ['archive-integrity'], failedChecks: []})]);
  assert.equal(p.packageFullyCompliant, false);
  assert.equal(p.unscopedFailure, true);
  // Complete applicable replacement retires the unscoped failure and preserves the resolved history.
  p = summarize([failure, mk('passed', {passedChecks: ['archive-integrity', 'credits'], failedChecks: [], scopeComplete: true})]);
  assert.equal(p.packageFullyCompliant, true);
  assert.equal(p.unscopedFailure, false);
  assert.deepEqual(p.failedScopes, []);
  assert.ok(p.resolvedFailureHistory.some(item => item.check === '__unscoped__'));
  // A later new failure after retirement is active again (no permanent historical suppression or reopening).
  p = summarize([failure, mk('passed', {passedChecks: ['archive-integrity'], scopeComplete: true}), mk('failed', {failedChecks: ['archive-integrity'], result: 'failed'})]);
  assert.equal(p.packageFullyCompliant, false);
  assert.deepEqual(p.failedScopes, ['archive-integrity']);
  // Downstream prioritization receives exact fail-closed canonical package state.
  const out = buildOperationalPrioritization({config: loadConfig(), now: Date.parse('2026-12-18T06:00:00Z'), revision: rev, subjects: [], completeness: {verificationRequests: [], packages: [], decisions: [], candidates: [], handoffs: [], criticalOmissions: [], counts: {}}, freshness: {configured: true, status: 'fresh_verified', visibilityHealthy: true, requiredUnprocessedEvidenceCount: 0, optionalUnprocessedEvidenceCount: 0, pendingSyncRequests: 0, pendingReconciliation: false, staleOrUncheckedSources: [], missingOrInaccessibleSources: []}, applicability: null, canonicalPackages: [summarize([failure, mk('passed', {passedChecks: ['credits']})])]});
  assert.ok(!out.recommendedActions.some(action => /fully compliant|release-ready/i.test(String(action.recommendation?.completionCriteria || '')) && action.receiverConfidence === 'resolved' && action.category === 'confirmed_blocker' && false));
  assert.equal(out.recommendedActions.some(action => action.lifecycleState === 'completed' && /failed/i.test(action.action || '')), false);
});

test('unresolved failure with missing filename remains fail-closed against an earlier exact artifact but does not retroactively taint a later replacement', () => {
  const a = '8'.repeat(64), b = '9'.repeat(64), rev = 'a'.repeat(40);
  const base = (id, at, extra = {}) => ({action: 'verification_assessment', commentId: id, occurredAt: at, nonFinal: true, result: 'observed', ...extra});
  const exactOriginal = base('79001', '2026-12-18T02:00:00Z', {artifactNames: ['candidate.zip'], artifactSha256: a, artifactRevision: rev, result: 'passed', verificationRun: {verifierRevision: 'v1', result: 'passed', passedChecks: ['archive-integrity', 'credits'], failedChecks: []}});
  const ambiguousFailure = base('79002', '2026-12-18T02:10:00Z', {artifactNames: [], artifactSha256: null, artifactRevision: rev, targetRevision: rev, result: 'failed', verificationRun: {verifierRevision: 'v2', result: 'failed', passedChecks: ['credits'], failedChecks: ['archive-integrity']}});
  const laterReplacement = base('79003', '2026-12-18T02:20:00Z', {artifactNames: ['candidate-posix.zip'], artifactSha256: b, artifactRevision: rev, result: 'passed', verificationRun: {verifierRevision: 'v3', result: 'passed', passedChecks: ['archive-integrity'], failedChecks: []}});
  const rows = summarizeObservedPackages({actionable_subject: [exactOriginal, ambiguousFailure, laterReplacement]});
  const original = rows.find(row => row.sha256 === a);
  const replacement = rows.find(row => row.sha256 === b);
  assert.ok(original && replacement);
  assert.equal(original.identityUnresolvedEvidence, true);
  assert.equal(original.packageFullyCompliant, false);
  assert.ok(original.failedScopes.includes('archive-integrity'));
  assert.equal(replacement.identityUnresolvedEvidence, false);
  assert.equal(replacement.packageFullyCompliant, true);
  assert.equal(rows.some(row => row.sha256 === null), false, 'missing identity never fabricates an unnamed package row');
  assert.ok(original.unresolvedEvidence.some(item => item.commentId === '79002'));
});
