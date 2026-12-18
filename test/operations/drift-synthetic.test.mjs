import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyPaths } from '../../apps/api/operations/config.mjs';
import { detectD05, detectD06, detectD11, detectD12 } from '../../apps/api/operations/drift-operations.mjs';
import { detectD04, findPathBetween } from '../../apps/api/operations/drift-coordination.mjs';
import {
  cloneCorpus, freshSources, loadConfig, loadCorpus, replayStep, syntheticComment,
} from './replay.mjs';

const config = loadConfig();
const corpus = loadCorpus();
const now = Date.parse('2026-12-17T19:40:00Z');

test('D05 flags overlapping active ownership without arrangement and suppresses acknowledged collaboration', () => {
  const miniConfig = {
    repositories: [{ owner: 'o', name: 'r', defaultBranch: 'main', trackedBranchPatterns: [] }],
    roles: [
      { key: 'agent-a', name: 'Agent A', kind: 'persistent', branchPatterns: [], components: [{ key: 'dsp', name: 'Shared DSP', paths: ['crates/shared/'] }] },
      { key: 'agent-b', name: 'Agent B', kind: 'persistent', branchPatterns: [], components: [{ key: 'dsp', name: 'Shared DSP', paths: ['crates/shared/'] }] },
    ],
    products: [], sharedSurfaces: [],
  };
  const model = {
    repository: { id: 'o/r', htmlUrl: 'https://github.com/o/r' },
    branches: [], commits: [],
    pulls: [
      { number: 1, state: 'open', merged: false, ownerRoleKey: 'agent-a', title: 'A DSP work', headRef: 'task/a', headSha: 'a'.repeat(40), updatedAt: new Date(now - 3600_000).toISOString(), htmlUrl: 'https://github.com/o/r/pull/1', files: [{ path: 'crates/shared/dsp.rs' }] },
      { number: 2, state: 'open', merged: false, ownerRoleKey: 'agent-b', title: 'B DSP work', headRef: 'task/b', headSha: 'b'.repeat(40), updatedAt: new Date(now - 3600_000).toISOString(), htmlUrl: 'https://github.com/o/r/pull/2', files: [{ path: 'crates/shared/dsp.rs' }] },
    ],
    handoffs: [], _coordinationTexts: [],
  };
  const findings = detectD05(miniConfig, model, now);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].category, 'D05');
  assert.equal(findings[0].humanIntervention, true);
  assert.match(findings[0].title, /Agent A.*Agent B/);
  const withAgreement = {
    ...model,
    _coordinationTexts: [{ roleKey: 'agent-a', sourceUrl: 'https://github.com/o/r/pull/1#issuecomment-1', text: 'Agent A and Agent B acknowledged the shared-control boundary and agreed a single-writer arrangement for the shared DSP; consumer gate shared review recorded.' }],
  };
  assert.equal(detectD05(miniConfig, withAgreement, now).length, 0);
});

test('D06 flags orphaned PRs/branches and an identity correction resolves orphaned PR #5', () => {
  const baseline = replayStep(config, corpus, '2026-12-17T19:40:00Z');
  assert.ok(baseline.result.activeFindings.some((finding) => finding.category === 'D06' && finding.subjectKey === 'd06:pull:5'));
  const corrected = replayStep(config, corpus, '2026-12-17T19:40:10Z', {
    previousFindings: baseline.result.findings,
    corrections: [{ id: 'corr-1', subjectType: 'pull', subjectKey: 'pull:5', roleKey: 'linux-coordinator', confidence: 'confirmed', reason: 'Owner confirmed the acceptance evaluation report belongs to the Linux coordinator.' }],
  });
  const pull5 = corrected.model.pulls.find((pull) => pull.number === 5);
  assert.equal(pull5.ownerRoleKey, 'linux-coordinator');
  assert.equal(pull5.attribution.overridden, true);
  const priorD06 = baseline.result.activeFindings.find((finding) => finding.subjectKey === 'd06:pull:5');
  assert.equal(corrected.result.findings.find((finding) => finding.id === priorD06.id).state, 'resolved');
  assert.ok(corrected.model.identityLinks.some((link) => link.type === 'human_override' && link.roleKey === 'linux-coordinator'));

  // Record-level correction for a human-attributed ambiguous comment.
  const commentCorrection = replayStep(config, corpus, '2026-12-17T19:40:10Z', {
    corrections: [{ id: 'corr-2', subjectType: 'record', subjectKey: 'comment:issue_comment:7818209675', roleKey: 'human-owner', confidence: 'confirmed', reason: 'Owner confirmed they wrote this review.', }],
  });
  const comment = commentCorrection.model._comments.find((item) => item.commentKey === 'issue_comment:7818209675');
  assert.equal(comment.roleKey, 'human-owner');
  assert.equal(comment.attribution.overridden, true);
  assert.equal(commentCorrection.model.ambiguousRecords.some((item) => item.id === 'comment:7818209675'), false);
});

test('D08 detects duplicate verification jobs against identical inputs and dedupes duplicate delivery', () => {
  const commentA = syntheticComment({
    id: 9990001, pullNumber: 2, authorLogin: 'mojomast', createdAt: '2026-12-17T19:41:00Z',
    body: '**Linux coordinator — 0.9.1 verification request for replacement recovery.** task/091-transport-recovery @ 4444444444444444444444444444444444444444. Please include the delayed paged case on MSVC: `cargo test --locked -p rizzdaw --lib -- audio::tests::replacement:: --test-threads=1`.',
  });
  const commentB = syntheticComment({
    id: 9990002, pullNumber: 2, authorLogin: 'mojomast', createdAt: '2026-12-17T19:41:30Z',
    body: '**Windows integrator — verification request re-run for replacement recovery.** task/091-transport-recovery @ 4444444444444444444444444444444444444444. Include the delayed paged case on MSVC: `cargo test --locked -p rizzdaw --lib -- audio::tests::replacement:: --test-threads=1`.',
  });
  const duplicate = cloneCorpus(corpus);
  duplicate.comments.push(commentA, commentB);
  const step = replayStep(config, duplicate, '2026-12-17T19:42:00Z');
  const d08 = step.result.activeFindings.filter((finding) => finding.category === 'D08');
  assert.equal(d08.length, 1);
  assert.equal(d08[0].raw.jobIds.length, 2);
  assert.ok(d08[0].summary.includes('9990001') && d08[0].summary.includes('9990002'));
  assert.equal(d08[0].revisions[0].sha.startsWith('444444444444'), true);

  // Duplicate delivery of the same two comments must not create additional works/findings.
  const duplicatedDelivery = cloneCorpus(corpus);
  duplicatedDelivery.comments.push(commentA, commentB, { ...commentA }, { ...commentB });
  const again = replayStep(config, duplicatedDelivery, '2026-12-17T19:42:00Z');
  const d08again = again.result.activeFindings.filter((finding) => finding.category === 'D08');
  assert.equal(d08again.length, 1);
  assert.equal(d08again[0].id, d08[0].id);

  // A referenced request is not a duplicate.
  const referenced = cloneCorpus(corpus);
  referenced.comments.push(commentA, { ...commentB, body: `${commentB.body} (per #issuecomment-9990001)` });
  const referencedStep = replayStep(config, referenced, '2026-12-17T19:42:00Z');
  assert.equal(referencedStep.result.activeFindings.some((finding) => finding.category === 'D08'), false);
});

test('D09 documentation drift respects historical pins', () => {
  const step = replayStep(config, corpus, '2026-12-17T19:40:00Z');
  const readiness = step.result.activeFindings.find((finding) => finding.category === 'D09' && finding.subjectKey.includes('091-readiness.json'));
  assert.ok(readiness);
  assert.equal(readiness.raw.stalePins.some((pin) => pin.branch === 'task/forge-plugin'), true);
  const ownership = step.result.activeFindings.find((finding) => finding.category === 'D09' && finding.subjectKey.includes('091-ownership.md'));
  assert.ok(ownership);
  assert.ok(ownership.raw.stalePins.every((pin) => pin.branch === 'task/forge-plugin'));
  // Historical compatibility/control pins are excluded from stale checks.
  const modelPins = step.model.pins.filter((pin) => pin.historical);
  assert.ok(modelPins.length >= 2);
  assert.ok(modelPins.some((pin) => pin.revision.startsWith('745e4ab7')));
});

test('D11 flags conflicting authoritative decisions for human review unless superseded', () => {
  const base = {
    repository: { id: 'o/r' },
    decisions: [
      { id: 'd1', title: 'Keep 24-stop budget', kind: 'owner_directive', status: 'accepted', roleKey: 'human-owner', decidedAt: '2026-12-17T10:00:00Z', sourceUrl: 'https://github.com/o/r/pull/1#issuecomment-1', text: 'Keep the 24-stop whole-window focus budget.', topics: [{ topic: 'focus-budget-stops', value: '24', requirement: 'keep' }] },
      { id: 'd2', title: 'Raise budget to 26', kind: 'owner_directive', status: 'accepted', roleKey: 'human-owner', decidedAt: '2026-12-17T11:00:00Z', sourceUrl: 'https://github.com/o/r/pull/2#issuecomment-2', text: 'Raise the stop budget to 26 for the inspector.', topics: [{ topic: 'focus-budget-stops', value: '26', requirement: 'raise' }] },
    ],
  };
  const conflicts = detectD11(config, base, now);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].category, 'D11');
  assert.equal(conflicts[0].humanIntervention, true);
  assert.match(conflicts[0].title, /focus budget stops/);
  assert.equal(conflicts[0].evidence.length, 2);
  assert.match(conflicts[0].summary, /does not select one/);
  const superseded = { ...base, decisions: [base.decisions[0], { ...base.decisions[1], supersedes: true, text: 'Supersedes prior budget: raise stop budget to 26.' }] };
  assert.equal(detectD11(config, superseded, now).length, 0);
});

test('D12 detects release candidate drift against package/test evidence and resolves when aligned', () => {
  const candidate = 'a'.repeat(40), other = 'c'.repeat(40), wrongTree = 'b'.repeat(40), realTree = 'd'.repeat(40);
  const model = {
    repository: { id: 'o/r', htmlUrl: 'https://github.com/o/r' },
    products: [{
      key: 'rizzdaw-desktop', name: 'RizzDAW Desktop', version: '0.9.1',
      candidateRevision: candidate, candidateTree: wrongTree,
      release: { version: '0.9.1', candidateSourceRevision: candidate, candidateTree: wrongTree, docUrl: 'https://github.com/o/r/blob/x/docs/readiness.json', generatedAt: '2026-12-17T19:00:00Z' },
    }],
    tags: [{ name: 'v0.9.1', commitSha: other, observedAt: '2026-12-17T19:05:00Z' }],
    commits: [{ sha: candidate, treeSha: realTree, htmlUrl: `https://github.com/o/r/commit/${candidate}`, committedAt: '2026-12-17T18:00:00Z' }],
    verificationRequests: [{
      id: 'readiness:verification:verify-windows-full-gate', requirementId: 'verify-windows-full-gate', productKey: 'rizzdaw-desktop',
      status: 'completed', sourceStatus: 'passed', title: 'Full Windows gate', source: { url: 'https://github.com/o/r/blob/x/docs/readiness.json' },
      matchedVerification: { id: 'v1', title: 'Windows gate at older revision', result: 'passed', revision: other, sourceUrl: 'https://github.com/o/r/pull/2#issuecomment-9', occurredAt: '2026-12-17T18:30:00Z' },
    }],
    releaseBlockers: [], verifications: [],
  };
  const findings = detectD12(config, model, now);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].category, 'D12');
  assert.equal(findings[0].humanIntervention, true);
  assert.match(findings[0].summary, /release tag v0\.9\.1 points to cccccccccc/);
  assert.match(findings[0].summary, /declared candidate tree b{12} differs/);
  assert.match(findings[0].summary, /passed requirement verify-windows-full-gate is backed by verification at cccccccccc/);
  const aligned = {
    ...model,
    products: [{ ...model.products[0], candidateTree: realTree, release: { ...model.products[0].release, candidateTree: realTree } }],
    tags: [{ name: 'v0.9.1', commitSha: candidate, observedAt: '2026-12-17T19:05:00Z' }],
    verificationRequests: [{ ...model.verificationRequests[0], matchedVerification: { ...model.verificationRequests[0].matchedVerification, revision: candidate } }],
  };
  assert.equal(detectD12(config, aligned, now).length, 0);
});

test('D13 suppresses stalled investigation candidates when an explanation is recorded', () => {
  const baseline = replayStep(config, corpus, '2026-12-17T19:40:00Z');
  assert.ok(baseline.result.activeFindings.some((finding) => finding.category === 'D13' && finding.subjectKey === 'd13:pull:5'));
  const explained = cloneCorpus(corpus);
  explained.comments.push(syntheticComment({
    id: 9980001, pullNumber: 5, authorLogin: 'mojomast', createdAt: '2026-12-17T19:35:00Z',
    body: 'Deferred: waiting on owner decision about acceptance scope; keep this evaluation report open until the next milestone review.',
  }));
  const step = replayStep(config, explained, '2026-12-17T19:40:00Z');
  assert.equal(step.result.activeFindings.some((finding) => finding.category === 'D13' && finding.subjectKey === 'd13:pull:5'), false);
  assert.ok(step.result.activeFindings.some((finding) => finding.category === 'D06' && finding.subjectKey === 'd06:pull:5'), 'explanation does not assign an owner');
});

test('D14 visibility failure surfaces stale/failing/missing sources and prevents false resolution', () => {
  const healthy = replayStep(config, corpus, '2026-12-17T19:40:00Z');
  const healthyOpen = healthy.result.activeFindings.map((finding) => finding.id);

  const failedSources = freshSources(now, { branches: { status: 'error', errorCode: 'rate_limited', lastSuccessAt: new Date(now - 45 * 60_000).toISOString() } });
  const degraded = replayStep(config, corpus, '2026-12-17T19:41:00Z', { previousFindings: healthy.result.findings, sources: failedSources });
  assert.equal(degraded.result.sourceEvaluation.visibilityHealthy, false);
  assert.equal(degraded.result.sourceEvaluation.evaluatedCategories.D04, false);
  assert.equal(degraded.result.sourceEvaluation.evaluatedCategories.D09, false);
  assert.equal(degraded.result.sourceEvaluation.evaluatedCategories.D01, false);
  const d14 = degraded.result.activeFindings.filter((finding) => finding.category === 'D14');
  assert.equal(d14.length, 1);
  assert.equal(d14[0].raw.source, 'branches');
  assert.equal(d14[0].raw.problem, 'failing');
  assert.equal(d14[0].raw.errorCode, 'rate_limited');
  assert.equal(d14[0].confidence, 'confirmed');
  for (const id of healthyOpen) {
    const kept = degraded.result.findings.find((finding) => finding.id === id);
    assert.ok(kept, `previous finding ${id} must be retained`);
    assert.notEqual(kept.state, 'resolved', 'findings must not resolve while evidence is incomplete');
    assert.equal(kept.raw.deferredBecause, 'incomplete_or_stale_sources');
  }
  assert.equal(degraded.result.events.some((event) => event.kind === 'resolved' && healthyOpen.includes(event.findingId)), false);

  // Missing required source entirely.
  const withoutDocuments = freshSources(now).filter((source) => source.sourceType !== 'documents');
  const missing = replayStep(config, corpus, '2026-12-17T19:41:00Z', { previousFindings: healthy.result.findings, sources: withoutDocuments });
  const missingD14 = missing.result.activeFindings.find((finding) => finding.category === 'D14');
  assert.equal(missingD14.raw.source, 'documents');
  assert.equal(missingD14.raw.problem, 'unavailable');
  assert.equal(missing.result.sourceEvaluation.evaluatedCategories.D09, false);

  // Stale source (last success outside freshness window).
  const staleSources = freshSources(now).map((source) => source.sourceType === 'commits'
    ? { ...source, status: 'not_modified', lastSuccessAt: new Date(now - 31 * 60_000).toISOString(), lastAttemptAt: new Date(now - 31 * 60_000).toISOString() }
    : source);
  const stale = replayStep(config, corpus, '2026-12-17T19:41:00Z', { previousFindings: healthy.result.findings, sources: staleSources });
  const staleD14 = stale.result.activeFindings.find((finding) => finding.category === 'D14');
  assert.equal(staleD14.raw.source, 'commits');
  assert.equal(staleD14.raw.problem, 'stale');
  assert.equal(stale.result.sourceEvaluation.visibilityHealthy, false);

  // Recovery: fresh sources resolve D14 and restore normal finding evaluation.
  const recovered = replayStep(config, corpus, '2026-12-17T19:42:00Z', { previousFindings: degraded.result.findings });
  assert.equal(recovered.result.sourceEvaluation.visibilityHealthy, true);
  assert.equal(recovered.result.activeFindings.some((finding) => finding.category === 'D14'), false);
  assert.equal(recovered.result.findings.find((finding) => finding.id === d14[0].id).state, 'resolved');
});

test('verification evidence classification separates production, docs-only and test-only changes for D04', () => {
  const forgeProduct = config.products.find((product) => product.key === 'forge-vst3');
  const prod = classifyPaths(config, 'rizzdaw', ['plugins/forge-vst3/src/processor.rs']);
  assert.equal(prod.classification, 'production');
  const docs = classifyPaths(config, 'rizzdaw', ['docs/forge-plugin-integration.md', 'plugins/forge-vst3/README.md']);
  assert.equal(docs.classification, 'docs_only');
  const tests = classifyPaths(config, 'rizzdaw', ['plugins/forge-vst3/src/tests.rs']);
  assert.equal(tests.classification, 'test_only');
  assert.ok(forgeProduct.productionPaths.includes('plugins/forge-vst3/'));

  // Direct D04 check: a docs-only commit after verification does not trigger drift.
  const verified = 'a'.repeat(40), head = 'b'.repeat(40), mid = 'c'.repeat(40);
  const model = {
    repository: { id: 'rizzdaw', alias: 'rizzdaw', htmlUrl: 'https://github.com/mojomast/rizzdaw' },
    branches: [{ name: 'task/forge-plugin', headSha: head, protected: false }],
    commits: [
      { sha: verified, treeSha: '1'.repeat(40), parents: [], committedAt: '2026-12-17T18:00:00Z', files: [] },
      { sha: mid, treeSha: '2'.repeat(40), parents: [verified], committedAt: '2026-12-17T18:10:00Z', message: 'docs only', files: [{ path: 'docs/forge-plugin-integration.md' }] },
      { sha: head, treeSha: '3'.repeat(40), parents: [mid], committedAt: '2026-12-17T18:20:00Z', message: 'tests only', files: [{ path: 'plugins/forge-vst3/src/tests.rs' }] },
    ],
    verifications: [{ id: 'v1', productKey: 'forge-vst3', result: 'passed', platform: 'windows', primaryRevision: verified, branch: 'task/forge-plugin', occurredAt: '2026-12-17T18:05:00Z', title: 'Windows verify', source: { url: 'https://github.com/x/y' } }],
    pulls: [],
  };
  assert.ok(findPathBetween(head, verified, new Map(model.commits.map((commit) => [commit.sha, commit]))).reached);
  assert.equal(detectD04(config, model, now).length, 0, 'docs/test-only changes are excluded from unverified production changes');
  model.commits[2].files = [{ path: 'plugins/forge-vst3/src/lib.rs' }];
  const drift = detectD04(config, model, now);
  assert.equal(drift.length, 1);
  assert.equal(drift[0].raw.unverifiedCommits.some((commit) => commit.sha === head), true);
});
