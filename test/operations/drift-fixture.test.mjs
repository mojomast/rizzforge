import assert from 'node:assert/strict';
import test from 'node:test';
import { activeSummaries, loadConfig, loadCorpus, replayStep } from './replay.mjs';

const config = loadConfig();
const corpus = loadCorpus();
const final = replayStep(config, corpus, '2026-12-17T19:40:00Z');

test('reconstructs the six persistent agent roles, temporary workers and two independent products from real history', () => {
  const persistent = final.model.roles.filter((role) => role.kind === 'persistent');
  assert.deepEqual(persistent.map((role) => role.key).sort(), [
    'forge-plugin', 'forge-shared-interface', 'linux-coordinator', 'release-engineering',
    'windows-integrator', 'windows-verification',
  ]);
  for (const role of persistent) {
    assert.ok(role.lastObservedActivity, `${role.key} should have observed activity`);
    assert.equal(role.attribution.liveExecution, 'not_determined');
    assert.ok(role.attribution.note.includes('Observed GitHub activity'));
  }
  assert.ok(final.model.roles.some((role) => role.kind === 'human' && role.name.includes('Kyle Durepos')));
  assert.ok(final.model.roles.some((role) => role.kind === 'advisory'));
  assert.ok(final.model.tempWorkers.some((worker) => /astra/i.test(worker.name)));
  assert.ok(final.model.tempWorkers.some((worker) => /audio/i.test(worker.name)));
  const desktop = final.model.products.find((product) => product.key === 'rizzdaw-desktop');
  const forge = final.model.products.find((product) => product.key === 'forge-vst3');
  assert.equal(desktop.independent, false);
  assert.equal(forge.independent, true);
  assert.equal(forge.releaseDependency, false);
  assert.equal(desktop.version, '0.9.1');
  assert.ok(desktop.blockers.length > 0);
  assert.ok(forge.requirements.length > 0);
  assert.equal(final.model.workItems.length, 98);
  const nl1 = final.model.milestones.find((milestone) => milestone.key === 'NL1');
  assert.equal(nl1.total, 64);
  assert.equal(nl1.accepted, 58);
  assert.ok(nl1.latestReport);
});

test('identity attribution distinguishes confirmed signed reports from ambiguous shared-account comments', () => {
  const byId = new Map(final.model._comments.map((comment) => [comment.commentKey, comment]));
  assert.equal(byId.get('issue_comment:7816857210').roleKey, 'windows-verification');
  assert.equal(byId.get('issue_comment:7816857210').attribution.confidence, 'confirmed');
  assert.match(byId.get('issue_comment:7816857210').attribution.rationale, /shared across roles/);
  assert.equal(byId.get('issue_comment:7817493783').roleKey, 'windows-verification');
  assert.equal(byId.get('issue_comment:7817222998').roleKey, 'windows-integrator');
  assert.equal(byId.get('issue_comment:7816509366').roleKey, 'windows-integrator');
  assert.equal(byId.get('issue_comment:7816541388').roleKey, 'linux-coordinator');
  assert.equal(byId.get('issue_comment:7816464594').roleKey, 'linux-coordinator');
  assert.equal(byId.get('issue_comment:7816542781').roleKey, 'forge-shared-interface');
  assert.equal(byId.get('issue_comment:7816604724').roleKey, 'windows-verification');
  assert.equal(byId.get('issue_comment:7816605072').roleKey, 'windows-verification');
  assert.equal(byId.get('issue_comment:7812447097').roleKey, 'human-owner');
  const ambiguous = byId.get('issue_comment:7818209675');
  assert.equal(ambiguous.roleKey, 'linux-coordinator');
  assert.ok(['tentative', 'strongly_inferred'].includes(ambiguous.attribution.confidence));
  assert.ok(final.model.ambiguousRecords.length > 0);
  const pull5 = final.model.pulls.find((pull) => pull.number === 5);
  assert.equal(pull5.ownerRoleKey, null);
});

test('final deterministic reconciliation finds real stale records without noisy false positives', () => {
  const active = final.result.activeFindings;
  const summaries = activeSummaries(final.result);
  const byCategory = (category) => active.filter((finding) => finding.category === category);
  assert.equal(byCategory('D01').length, 1);
  assert.match(byCategory('D01')[0].title, /Expanded transport recovery pin passes 17\/17/);
  assert.equal(byCategory('D02').length, 5);

  const transport = byCategory('D02').find((finding) => finding.raw.gateIds.includes('expanded-transport-windows-pending'));
  assert.ok(transport);
  assert.equal(transport.raw.satisfaction, 'partial');
  assert.equal(transport.raw.candidateForClosure, true);
  assert.equal(transport.raw.gateSatisfied, false);
  assert.deepEqual(transport.raw.coveredGroups, ['transport_17']);
  assert.ok(transport.raw.uncoveredGroups.includes('physical'));
  assert.match(transport.summary, /NOT a fully satisfied release gate/);
  assert.equal(transport.responsibleRoleKey, 'windows-verification');
  assert.ok(transport.evidence.some((item) => item.url?.includes('7816868169')));

  const rune = byCategory('D02').find((finding) => finding.raw.gateIds.includes('rune-visual-keyboard-open'));
  assert.ok(rune);
  assert.ok(rune.raw.gateIds.includes('defect-rune-focus-budget'));
  assert.deepEqual(rune.raw.coveredGroups, ['focus_budget']);
  assert.ok(rune.raw.uncoveredGroups.includes('gpu'));
  assert.ok(rune.raw.uncoveredGroups.includes('notes_traversal'));
  assert.match(rune.summary, /70929f6a/);
  assert.equal(rune.raw.matchedVerification.counts?.passed ?? null, null); // report exposes stop count in narrative, not test counts

  const forgeDefect = byCategory('D02').find((finding) => finding.raw.gateIds.includes('defect-forge-msvc-prior-compile'));
  assert.ok(forgeDefect);
  assert.equal(forgeDefect.productKey, 'forge-vst3');
  assert.match(forgeDefect.summary, /independent product/);
  assert.match(forgeDefect.summary, /fb663870/);
  const forgeNative = byCategory('D02').find((finding) => finding.raw.gateIds.includes('forge-native-windows-execution'));
  assert.ok(forgeNative);
  assert.equal(forgeNative.productKey, 'forge-vst3');
  assert.equal(forgeNative.raw.candidateForClosure, true);
  assert.match(forgeNative.summary, /independent product/);
  assert.equal(byCategory('D02').some((finding) => finding.raw.gateIds.includes('forge-licensing-notices')), false, 'plugin validation does not satisfy license/notice inventory requirements');

  const d04 = byCategory('D04');
  assert.equal(d04.length, 1);
  assert.equal(d04[0].subjectKey, 'd04:forge-vst3:task/forge-plugin');
  assert.deepEqual(d04[0].raw.baselines.map((baseline) => baseline.revision.slice(0, 8)), ['fb663870']);
  assert.deepEqual(d04[0].raw.unverifiedCommits.map((commit) => commit.sha.slice(0, 8)).sort(), ['8e416d66', 'f7082b02']);
  assert.ok(d04[0].raw.unverifiedCommits.every((commit) => commit.productionPaths.some((path) => path.startsWith('plugins/forge-vst3/src/'))));
  assert.equal(d04[0].productKey, 'forge-vst3');
  assert.equal(byCategory('D04').some((finding) => finding.subjectKey.includes('task/windows-rune-nl1')), false, '70929f6a focus report covers the Windows branch head');

  assert.equal(byCategory('D06').length, 1);
  assert.equal(byCategory('D06')[0].subjectKey, 'd06:pull:5');
  assert.equal(byCategory('D07').length, 0);
  assert.equal(byCategory('D08').length, 0);
  assert.equal(byCategory('D09').length, 2);
  assert.ok(byCategory('D09').some((finding) => finding.subjectKey.includes('091-readiness.json')));
  assert.ok(byCategory('D09').some((finding) => finding.subjectKey.includes('091-ownership.md')));
  assert.ok(byCategory('D09').every((finding) => !/v0\.9\.0|745e4ab7/.test(JSON.stringify(finding.raw))), 'historical baseline pins must not be flagged stale');
  const readinessD09 = byCategory('D09').find((finding) => finding.subjectKey.includes('091-readiness.json'));
  assert.ok(readinessD09.raw.stalePins.some((pin) => pin.branch === 'task/forge-plugin' && pin.pinnedRevision === '993188038bd6e1fd5c6608897a7f63f7b0e0e713'));
  assert.ok(readinessD09.raw.stalePins.some((pin) => pin.branch === 'task/windows-rune-nl1' && pin.pinnedRevision.startsWith('5b9f46a3')));
  assert.equal(byCategory('D10').length, 1);
  assert.equal(byCategory('D10')[0].subjectKey, 'd10:forge-shared:branch:task/forge-shared-ui');
  assert.equal(byCategory('D10')[0].productKey, 'forge-vst3');
  assert.equal(byCategory('D11').length, 0);
  assert.equal(byCategory('D12').length, 0);
  assert.equal(byCategory('D13').length, 2);
  assert.ok(byCategory('D13').some((finding) => finding.subjectKey === 'd13:pull:5'));
  assert.equal(byCategory('D14').length, 0);
  assert.equal(byCategory('D03').length, 0, 'parity-reporting defect was corrected by the retest in final history');
  assert.equal(final.result.sourceEvaluation.visibilityHealthy, true);
  assert.equal(summaries.length, 13);
});

test('verification evidence preserves exact revisions, failure history, limitations and model separation', () => {
  const verifications = final.model.verifications;
  const failure = verifications.find((verification) => verification.source?.id === '7815977755');
  assert.ok(failure);
  assert.equal(failure.result, 'failed');
  assert.equal(failure.counts.zeroTests, true);
  assert.ok(failure.primaryRevision.startsWith('42b03652'));
  assert.equal(failure.platform, 'windows');
  assert.match(failure.title, /compile failure/);

  const transport = verifications.find((verification) => verification.id === 'verification:comment:7816868169#2');
  assert.ok(transport);
  assert.equal(transport.productKey, 'rizzdaw-desktop');
  assert.equal(transport.platform, 'windows');
  assert.equal(transport.result, 'passed');
  assert.equal(transport.counts.passed, 17);
  assert.equal(transport.counts.total, 17);
  assert.ok(transport.primaryRevision.startsWith('3c401475'));
  assert.equal(transport.treeSha, 'c71047bbb7a752ba1351964e516003243e95a849');
  assert.equal(transport.physicalAudio, false);
  assert.ok(transport.limitations.some((line) => /physical|wasapi|hardware/i.test(line)));

  const forge29 = verifications.find((verification) => verification.source?.id === '7816857210');
  assert.equal(forge29.result, 'passed');
  assert.equal(forge29.productKey, 'forge-vst3');
  assert.equal(forge29.counts.passed, 29);
  assert.equal(forge29.counts.total, 29);
  assert.equal(forge29.scopeDefect, true);
  assert.ok(forge29.primaryRevision.startsWith('55e9e687'));
  assert.equal(forge29.treeSha, '5ce1ce767283b2545393d75d69a71e96b539ece3');
  assert.ok(forge29.mergeParents.includes('df0d39e4c9ae7bb1f5e9a11b1ce319fc20625e7d'));

  const forgeM2 = verifications.filter((verification) => verification.id === 'verification:comment:7817899774#1');
  assert.equal(forgeM2.length, 1);
  assert.equal(forgeM2[0].productKey, 'forge-vst3');
  assert.equal(forgeM2[0].counts.passed, 36);
  assert.ok(forgeM2[0].primaryRevision.startsWith('fb663870'));
  assert.equal(forgeM2[0].treeSha, '7ce8c8b4b9a57421b247fcf562eb183ead137438');

  const linuxPlugin = verifications.find((verification) => verification.source?.id === 'pull:6');
  assert.ok(linuxPlugin);
  assert.equal(linuxPlugin.platform, 'linux');
  assert.equal(linuxPlugin.result, 'passed');
  assert.ok(linuxPlugin.limitations.some((line) => /msvc|f7082b02|no custom|third-party|macOS/i.test(line)));

  const saveAs = verifications.find((verification) => verification.source?.id === '7815916280');
  assert.equal(saveAs.productKey, 'rizzdaw-desktop');
  assert.equal(saveAs.counts.passed, 3);
  assert.equal(saveAs.counts.total, 3);
  assert.ok(saveAs.primaryRevision.startsWith('bcaeda37'));
  assert.ok(saveAs.limitations.some((line) => /manual|interactive|headless/i.test(line)), 'scripted save-as does not prove interactive desktop verification');
});

test('handoffs, decisions, milestones and release inputs are reconstructed', () => {
  assert.equal(final.model.handoffs.length, 5);
  assert.ok(final.model.handoffs.every((handoff) => ['acknowledged', 'claimed', 'completed'].includes(handoff.status)));
  assert.ok(final.model.handoffs.every((handoff) => handoff.acknowledgement || handoff.claim));
  const rolesAcked = new Set(final.model.handoffs.map((handoff) => handoff.toRoleKey));
  assert.deepEqual([...rolesAcked].sort(), ['forge-plugin', 'forge-shared-interface', 'release-engineering', 'windows-integrator', 'windows-verification']);
  assert.ok(final.model.decisions.some((decision) => decision.kind === 'accepted_directive' && /Devin Cloud Windows VM|MSVC verification queue/i.test(decision.text)));
  assert.ok(final.model.decisions.some((decision) => decision.roleKey === 'human-owner' && decision.topics.some((topic) => topic.topic === 'additional-genre-packs' && topic.value === 'deferred')));
  assert.ok(final.model.release.status === 'in_progress');
  assert.equal(final.model.release.candidateSourceRevision, null);
  assert.equal(final.model.release.noRcSelected, true);
  assert.ok(final.model.releaseBlockers.some((gate) => gate.id === 'manual-desktop-hardware-open' && gate.status === 'blocked'));
  assert.equal(final.model.verificationRequests.find((request) => request.requirementId === 'verify-physical-audio').matchedVerificationId, undefined);
  assert.equal(final.model.verificationRequests.find((request) => request.requirementId === 'verify-save-collect-interactive').matchedVerificationId, undefined);
  assert.equal(final.model.verificationRequests.find((request) => request.requirementId === 'verify-transport-recovery').satisfaction, 'full');
});

test('evidence loader / timeline includes source links and stable event keys', () => {
  assert.ok(final.model.timelineEvents.length > 200);
  const verificationEvents = final.model.timelineEvents.filter((event) => event.kind === 'verification_report');
  assert.ok(verificationEvents.some((event) => event.sourceUrl?.includes('issuecomment-7816868169')));
  const keys = final.model.timelineEvents.map((event) => event.eventKey);
  assert.equal(new Set(keys).size, keys.length);
  for (const event of final.model.timelineEvents.slice(0, 30)) {
    assert.ok(event.occurredAt);
    assert.ok(event.title);
  }
});
