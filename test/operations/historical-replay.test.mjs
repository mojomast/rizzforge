import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeSummaries, addReadinessVersion, cloneCorpus, evidenceAt, findingBySubject, freshSources, loadConfig, loadCorpus,
  replayStep, syntheticComment,
} from './replay.mjs';

const config = loadConfig();
const corpus = loadCorpus();

function stateOf(findings, id) {
  return (findings || []).find((finding) => finding.id === id)?.state || null;
}

function mutReadiness(corpusBase, generatedAt, mutate) {
  return addReadinessVersion(corpusBase, { generatedAt, mutate });
}

test('scenario 1 — transport 17/17 result appears while readiness still says pending; resolves only on status update; duplicate/out-of-order/restart safe', () => {
  const before = replayStep(config, corpus, '2026-12-17T18:10:00Z');
  assert.equal(before.result.activeFindings.some((finding) => finding.category === 'D01' && finding.subjectKey.includes('3c401475')), false);

  const t1 = replayStep(config, corpus, '2026-12-17T19:19:05Z');
  const d01 = findingBySubject(t1.result.activeFindings, 'd01:rizzdaw-desktop:3c40147587ab');
  const d02 = findingBySubject(t1.result.activeFindings, 'd02:rizzdaw-desktop:verification:comment:7816868169#2:transport_17');
  assert.ok(d01, 'D01 stale verification status must appear');
  assert.ok(d02, 'D02 stale release blocker must appear');
  assert.equal(d02.raw.satisfaction, 'partial');
  assert.equal(d02.raw.gateSatisfied, false);
  assert.deepEqual(d02.raw.uncoveredGroups, ['physical']);
  const report = t1.model.verifications.find((verification) => verification.id === 'verification:comment:7816868169#2');
  assert.equal(report.counts.passed, 17);
  assert.ok(report.primaryRevision.startsWith('3c401475'));
  const requirement = t1.model.verificationRequests.find((request) => request.requirementId === 'verify-transport-recovery');
  assert.equal(requirement.status, 'in_progress');
  assert.equal(requirement.sourceStatus, 'in_progress');

  // Missing report event: no finding is fabricated without the result.
  const missing = replayStep(config, corpus, '2026-12-17T19:19:05Z', { omitComments: ['7816868169'] });
  assert.equal(missing.result.activeFindings.some((finding) => finding.category === 'D01' && finding.subjectKey.includes('3c401475')), false);
  assert.equal(missing.result.activeFindings.some((finding) => finding.subjectKey.includes('transport_17')), false);

  // Duplicate and out-of-order delivery: shuffle and duplicate raw records; model and finding IDs stay stable.
  const noisy = cloneCorpus(corpus);
  noisy.comments = [...noisy.comments.slice().reverse(), ...noisy.comments.slice(0, 20)];
  noisy.pulls = [...noisy.pulls.slice().reverse(), ...noisy.pulls.slice(0, 2)];
  noisy.branches = [...noisy.branches.slice().reverse(), ...noisy.branches.slice(0, 10)];
  noisy.commits = [...noisy.commits.slice().reverse(), ...noisy.commits.slice(0, 5)];
  noisy.documents = [...noisy.documents.slice().reverse(), ...noisy.documents.slice(0, 2)];
  const noisyStep = replayStep(config, noisy, '2026-12-17T19:19:05Z');
  assert.deepEqual(activeSummaries(noisyStep.result), activeSummaries(t1.result));

  // Closure: only when the authoritative readiness record is updated do D01/D02 resolve.
  const closedCorpus = mutReadiness(corpus, '2026-12-17T19:20:00Z', (json) => {
    const requirement = json.verification_requirements.find((item) => item.id === 'verify-transport-recovery');
    requirement.status = 'passed';
    const blocker = json.release_blockers.find((item) => item.id === 'expanded-transport-windows-pending');
    blocker.status = 'closed';
  });
  // Simulate a process restart by round-tripping previous findings through JSON.
  const previous = JSON.parse(JSON.stringify(t1.result.findings));
  const t2 = replayStep(config, closedCorpus, '2026-12-17T19:20:10Z', { previousFindings: previous });
  assert.equal(stateOf(t2.result.findings, d01.id), 'resolved');
  assert.equal(stateOf(t2.result.findings, d02.id), 'resolved');
  for (const id of [d01.id, d02.id]) {
    const event = t2.result.events.find((item) => item.findingId === id && item.kind === 'resolved');
    assert.ok(event, `resolution event expected for ${id}`);
  }
  assert.equal(t2.result.activeFindings.some((finding) => finding.subjectKey.includes('transport_17') || finding.subjectKey.includes('3c40147587ab')), false);
  const preserved = t2.result.findings.find((finding) => finding.id === d01.id);
  assert.equal(preserved.firstObservedAt, t1.result.findings.find((finding) => finding.id === d01.id).firstObservedAt);
});

test('scenario 2 — Rune focus-budget defect (25>24) and later 70929f6a correction with 19 trees / 23 stops', () => {
  const beforeFix = replayStep(config, corpus, '2026-12-17T18:30:00Z');
  assert.equal(beforeFix.result.activeFindings.some((finding) => finding.category === 'D02' && finding.raw.gateIds?.includes('rune-visual-keyboard-open')), false);
  assert.equal(beforeFix.model.verifications.some((verification) => verification.primaryRevision?.startsWith('70929f6a')), false);

  const t1 = replayStep(config, corpus, '2026-12-17T19:19:05Z');
  const finding = findingBySubject(t1.result.activeFindings, 'd02:rizzdaw-desktop:verification:comment:7817222998:focus_budget');
  assert.ok(finding, 'D02 must flag stale Rune focus-budget readiness records');
  assert.deepEqual([...finding.raw.gateIds].sort(), ['defect-rune-focus-budget', 'rune-visual-keyboard-open']);
  assert.deepEqual(finding.raw.coveredGroups, ['focus_budget']);
  assert.ok(finding.raw.uncoveredGroups.includes('notes_traversal'));
  assert.ok(finding.raw.uncoveredGroups.includes('gpu'));
  assert.equal(finding.raw.candidateForClosure, true);
  assert.equal(finding.raw.gateSatisfied, false);
  assert.ok(finding.raw.matchedVerification.revision.startsWith('70929f6a'));
  const fixReport = t1.model.verifications.find((verification) => verification.source?.id === '7817222998');
  assert.ok(fixReport);
  assert.equal(fixReport.result, 'passed');
  assert.equal(fixReport.platform, 'windows');
  assert.match(fixReport.searchText, /19 capture trees/);
  assert.match(fixReport.searchText, /23 focusable stops/);
  assert.match(finding.summary, /NOT a fully satisfied release gate/);
  assert.match(finding.summary, /gpu, notes_traversal|gpu.*notes_traversal/);

  // Missing fix report event leaves the contradiction invisible rather than inventing evidence.
  const missing = replayStep(config, corpus, '2026-12-17T19:19:05Z', { omitComments: ['7817222998'] });
  assert.equal(missing.result.activeFindings.some((finding) => finding.subjectKey.includes('7817222998')), false);

  // Partial closure: update only the focus-budget defect; the Rune blocker still carries uncovered GPU/Notes scope.
  const partialCorpus = mutReadiness(corpus, '2026-12-17T19:21:00Z', (json) => {
    const defect = json.known_defects.find((item) => item.id === 'defect-rune-focus-budget');
    defect.status = 'passed';
  });
  const partial = replayStep(config, partialCorpus, '2026-12-17T19:21:10Z', { previousFindings: t1.result.findings });
  const partialFinding = partial.result.activeFindings.find((item) => item.subjectKey === finding.subjectKey);
  assert.ok(partialFinding);
  assert.deepEqual(partialFinding.raw.gateIds, ['rune-visual-keyboard-open']);
  assert.equal(partialFinding.raw.candidateForClosure, true);

  // Full closure: both records updated; the finding resolves.
  const closedCorpus = mutReadiness(corpus, '2026-12-17T19:22:00Z', (json) => {
    json.known_defects.find((item) => item.id === 'defect-rune-focus-budget').status = 'passed';
    json.release_blockers.find((item) => item.id === 'rune-visual-keyboard-open').status = 'passed';
  });
  const closed = replayStep(config, closedCorpus, '2026-12-17T19:22:10Z', { previousFindings: t1.result.findings });
  assert.equal(stateOf(closed.result.findings, finding.id), 'resolved');
  assert.equal(closed.result.activeFindings.some((item) => item.subjectKey === finding.subjectKey), false);
});

test('scenario 3 — Windows Forge VST3 MSVC compile failure preserved, then superseded by native verification', () => {
  const failing = replayStep(config, corpus, '2026-12-17T18:13:00Z');
  const failure = failing.model.verifications.find((verification) => verification.source?.id === '7815977755');
  assert.ok(failure);
  assert.equal(failure.result, 'failed');
  assert.equal(failure.counts.zeroTests, true);
  assert.equal(failure.counts.passed, 0);
  assert.ok(failure.primaryRevision.startsWith('42b03652'));
  assert.equal(failing.model.verifications.some((verification) => verification.source?.id === '7816857210'), false);

  const afterFix = replayStep(config, corpus, '2026-12-17T18:43:00Z');
  const stillFailure = afterFix.model.verifications.find((verification) => verification.source?.id === '7815977755');
  assert.ok(stillFailure, 'historical failure evidence must never be overwritten');
  assert.equal(stillFailure.result, 'failed');
  const fixed = afterFix.model.verifications.find((verification) => verification.source?.id === '7816857210');
  assert.ok(fixed, 'native MSVC pass at the newer pin must be imported separately');
  assert.equal(fixed.result, 'passed');
  assert.equal(fixed.counts.passed, 29);
  assert.equal(fixed.counts.total, 29);
  assert.ok(fixed.primaryRevision.startsWith('55e9e687'));
  assert.notEqual(fixed.primaryRevision, failure.primaryRevision);

  const later = replayStep(config, corpus, '2026-12-17T19:25:00Z');
  const d02 = findingBySubject(later.result.activeFindings, 'd02:forge-vst3:verification:comment:7817899774#1');
  assert.ok(d02);
  assert.ok(d02.raw.gateIds.includes('defect-forge-msvc-prior-compile'));
  assert.equal(d02.raw.matchedVerification.result, 'passed');
  assert.ok(d02.raw.matchedVerification.revision.startsWith('fb663870'));
  assert.ok(later.model.verifications.some((verification) => verification.source?.id === '7815977755' && verification.result === 'failed'));
});

test('scenario 4 — Windows parity-reporting defect claimed Linux-only tests covered; correction and retest resolve D03', () => {
  const t1 = replayStep(config, corpus, '2026-12-17T18:43:30Z');
  const d03 = findingBySubject(t1.result.activeFindings, 'd03:parity-report-os-coverage');
  assert.ok(d03, 'D03 verification scope mismatch must appear');
  assert.equal(d03.productKey, 'forge-vst3');
  assert.equal(d03.severity, 'high');
  assert.match(d03.title, /Linux-only/);
  assert.ok(d03.evidence.some((item) => item.url?.includes('7816857210')));
  assert.ok(t1.model.reportingDefects.length >= 1);
  assert.equal(t1.model.reportingResolutions.length, 0);
  assert.ok(t1.model.verifications.some((verification) => verification.scopeDefect === true));

  const t2 = replayStep(config, corpus, '2026-12-17T18:54:30Z', { previousFindings: t1.result.findings });
  assert.equal(stateOf(t2.result.findings, d03.id), 'resolved');
  assert.equal(t2.result.activeFindings.some((finding) => finding.category === 'D03'), false);
  assert.ok(t2.result.events.some((event) => event.findingId === d03.id && event.kind === 'resolved'));
  assert.ok(t2.model.reportingResolutions.length >= 1);
  const correction = t2.model.reportingResolutions[0];
  assert.ok(correction.occurredAt >= '2026-12-17T18:53:00Z');
  assert.ok(correction.revision.startsWith('f02c35b3'));

  const beforeCorrection = replayStep(config, corpus, '2026-12-17T18:54:30Z', { previousFindings: t1.result.findings, omitComments: ['7817145387', '7817244131'] });
  assert.equal(beforeCorrection.result.activeFindings.some((finding) => finding.category === 'D03'), true, 'missing correction keeps the finding open');
});

test('scenario 5 — Forge saw-wave timing change (99318803) challenged and reverted (9b1238db); shared-interface drift resolves on revert', () => {
  const t1 = replayStep(config, corpus, '2026-12-17T18:35:00Z');
  const branch = t1.model.branches.find((item) => item.name === 'task/forge-plugin');
  assert.ok(branch.headSha.startsWith('99318803'), `expected 99318803 at 18:35, got ${branch.headSha}`);
  const d10 = findingBySubject(t1.result.activeFindings, 'd10:forge-shared:branch:task/forge-plugin');
  assert.ok(d10, 'D10 shared interface drift must appear for the saw-wave shared DSP change');
  assert.ok(d10.raw.commits.some((commit) => commit.sha.startsWith('99318803')), 'the saw-wave change must be named in the drift evidence');
  assert.ok(d10.raw.netPaths.includes('crates/rizz-dsp/src/motion/lfo.rs'));
  assert.equal(d10.raw.baselineSha, null, 'no passed shared-runtime verification exists yet at this replay time');
  assert.equal(d10.productKey, 'forge-vst3');

  const t2 = replayStep(config, corpus, '2026-12-17T18:45:00Z', { previousFindings: t1.result.findings });
  const revertedBranch = t2.model.branches.find((item) => item.name === 'task/forge-plugin');
  assert.ok(revertedBranch.headSha.startsWith('9b1238db'), `expected revert head at 18:45, got ${revertedBranch.headSha}`);
  assert.ok(t2.model.commits.some((commit) => commit.sha.startsWith('9b1238db') && /Revert "Snap discontinuous saw modulation/.test(commit.message)));
  assert.equal(t2.result.activeFindings.some((finding) => finding.subjectKey === 'd10:forge-shared:branch:task/forge-plugin'), false);
  assert.equal(stateOf(t2.result.findings, d10.id), 'resolved');
  assert.ok(t2.result.events.some((event) => event.findingId === d10.id && event.kind === 'resolved'));
  assert.ok(t2.model._comments.some((comment) => comment.commentKey === 'issue_comment:7816897178' && /reverted exactly/.test(comment.body)) || t2.model.timelineEvents.some((event) => event.kind === 'comment' && /reverted exactly/.test(event.summary || '')));
});

test('scenario 6 — older pinned plugin validation is not applied to newer production adapter changes (D04)', () => {
  const final = replayStep(config, corpus, '2026-12-17T19:40:00Z');
  const d04 = findingBySubject(final.result.activeFindings, 'd04:forge-vst3:task/forge-plugin');
  assert.ok(d04);
  assert.equal(d04.productKey, 'forge-vst3');
  assert.deepEqual(d04.raw.baselines.map((baseline) => baseline.revision.slice(0, 8)), ['fb663870']);
  assert.deepEqual(d04.raw.unverifiedCommits.map((commit) => commit.sha.slice(0, 8)).sort(), ['8e416d66', 'f7082b02']);
  assert.match(d04.summary, /plugins\/forge-vst3\/src\/lib\.rs/);
  assert.match(d04.summary, /plugins\/forge-vst3\/src\/controller\.rs/);
  assert.equal(d04.raw.platforms.includes('windows'), true);
  const oldPin = final.model.verifications.find((verification) => verification.source?.id === '7816857210');
  assert.ok(oldPin.primaryRevision.startsWith('55e9e687'));
  const newPin = final.model.verifications.find((verification) => verification.id === 'verification:comment:7817899774#1');
  assert.ok(newPin.primaryRevision.startsWith('fb663870'));
  assert.equal(newPin.counts.passed, 36);
  const branch = final.model.branches.find((item) => item.name === 'task/forge-plugin');
  assert.ok(branch.headSha.startsWith('f7082b02'));
  assert.equal(d04.raw.headSha, branch.headSha);
  assert.ok(d04.revisions.some((revision) => revision.sha?.startsWith('fb663870') && revision.role === 'verified_baseline'));
  assert.ok(d04.revisions.some((revision) => revision.sha?.startsWith('f7082b02') && revision.role === 'unverified_production'));
  // Evidence at the older revision is explicitly scoped to that revision, not the current head.
  const linuxSelfValidation = final.model.verifications.find((verification) => verification.id === 'verification:pull:6');
  assert.ok(linuxSelfValidation);
  assert.match(linuxSelfValidation.limitations.join(' '), /f7082b02|8e416d66|does not cover|newer/i);
});

test('scenario 7 — six-agent ownership transition in PR #7: acknowledgements, missing events, out-of-order delivery and closure', () => {
  const t1 = replayStep(config, corpus, '2026-12-17T18:24:10Z');
  assert.equal(t1.model.handoffs.length, 5);
  assert.ok(t1.model.handoffs.every((handoff) => handoff.status === 'unacknowledged'));
  const d07 = t1.result.activeFindings.filter((finding) => finding.category === 'D07');
  assert.equal(d07.length, 5);
  assert.deepEqual(d07.map((finding) => finding.raw.toRoleKey).sort(), ['forge-plugin', 'forge-shared-interface', 'release-engineering', 'windows-integrator', 'windows-verification']);

  // Out-of-order delivery: reversing all comments yields the same handoffs and findings.
  const reversed = cloneCorpus(corpus);
  reversed.comments = reversed.comments.slice().reverse();
  const reversedStep = replayStep(config, reversed, '2026-12-17T18:24:10Z');
  assert.deepEqual(activeSummaries(reversedStep.result), activeSummaries(t1.result));

  const t2 = replayStep(config, corpus, '2026-12-17T18:34:00Z', { previousFindings: t1.result.findings });
  assert.ok(t2.model.handoffs.every((handoff) => ['acknowledged', 'claimed', 'completed'].includes(handoff.status)));
  assert.equal(t2.result.activeFindings.some((finding) => finding.category === 'D07'), false);
  for (const finding of d07) assert.equal(stateOf(t2.result.findings, finding.id), 'resolved');

  // Missing acknowledgement events: omitting every Release Engineering acknowledgement/online record
  // leaves exactly that handoff unacknowledged while the other five remain resolved.
  const releaseAckComments = t2.model._comments.filter((comment) => comment.roleKey === 'release-engineering' &&
    /acknowledg|online|claiming/i.test(comment.body) && Date.parse(comment.createdAt) <= Date.parse('2026-12-17T18:34:00Z'));
  assert.ok(releaseAckComments.length >= 1, 'Release Engineering acknowledgement/online record should be observed');
  const t3 = replayStep(config, corpus, '2026-12-17T18:34:00Z', {
    previousFindings: t2.result.findings,
    omitComments: releaseAckComments.map((comment) => String(comment.commentKey).split(':').at(-1)),
  });
  // Release Engineering may still have completion evidence from PR #9 only after 18:55; at 18:34 it has none.
  const openAfterMissing = t3.result.activeFindings.filter((finding) => finding.category === 'D07');
  assert.equal(openAfterMissing.length, 1);
  assert.equal(openAfterMissing[0].raw.toRoleKey, 'release-engineering');
  const restored = replayStep(config, corpus, '2026-12-17T18:34:30Z', { previousFindings: t3.result.findings });
  assert.equal(restored.result.activeFindings.some((finding) => finding.category === 'D07'), false);
  assert.equal(stateOf(restored.result.findings, openAfterMissing[0].id), 'resolved');
});

test('scenario 8 — completed isolated transport verification vs outstanding physical audio/manual hardware testing', () => {
  const final = replayStep(config, corpus, '2026-12-17T19:40:00Z');
  const transportVerification = final.model.verifications.find((verification) => verification.id === 'verification:comment:7816868169#2');
  assert.ok(transportVerification);
  assert.equal(transportVerification.counts.passed, 17);
  assert.equal(transportVerification.platform, 'windows');
  assert.equal(transportVerification.physicalAudio, false);
  assert.ok(transportVerification.limitations.some((line) => /physical wasapi/i.test(line)));
  assert.ok(transportVerification.limitations.some((line) => /delegated to the windows integrator/i.test(line)));

  const transportBlocker = final.model.releaseBlockers.find((gate) => gate.id === 'expanded-transport-windows-pending');
  assert.equal(transportBlocker.status, 'in_progress');
  const physical = final.model.releaseBlockers.find((gate) => gate.id === 'manual-desktop-hardware-open');
  assert.equal(physical.status, 'blocked');
  assert.equal(final.model.verificationRequests.find((request) => request.requirementId === 'verify-physical-audio').matchedVerificationId, undefined);
  assert.equal(final.model.verificationRequests.find((request) => request.requirementId === 'verify-save-collect-interactive').matchedVerificationId, undefined);

  const d02 = findingBySubject(final.result.activeFindings, 'd02:rizzdaw-desktop:verification:comment:7816868169#2:transport_17');
  assert.ok(d02);
  assert.equal(d02.raw.satisfaction, 'partial');
  assert.equal(d02.raw.candidateForClosure, true);
  assert.equal(d02.raw.gateSatisfied, false);
  assert.ok(d02.raw.coveredGroups.includes('transport_17'));
  assert.ok(d02.raw.uncoveredGroups.includes('physical'));
  assert.match(d02.summary, /NOT a fully satisfied release gate/);
  assert.match(d02.summary, /physical/);

  const saveAs = final.model.verifications.find((verification) => verification.source?.id === '7815916280');
  assert.equal(saveAs.counts.passed, 3);
  assert.ok(saveAs.limitations.some((line) => /manual.*interactive|headless|desktop sessions/i.test(line)));
  assert.equal(final.result.activeFindings.some((finding) => finding.subjectKey.includes('task/091-transport-recovery') && ['D03', 'D04', 'D10'].includes(finding.category)), false, 'the isolated transport branch head is covered by exact-revision Windows evidence');
});
