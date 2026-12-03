import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fixture, lease, replay, until } from './fixture.mjs';

const initial = { expectedRevision: 1 };
const emptyExternal = h => {
  assert.deepEqual(h.external, { actions: [], truncated: false });
  assert.deepEqual(h.inFlight, []);
  assert.deepEqual(h.integrated, [], 'local acceptance is not provider integration');
};

function history(f, events, type, subjectId, subjectRevision, actorId) {
  const matching = events.filter(e => e.type === type && e.subjectId === subjectId && e.subjectRevision === subjectRevision && e.actorId === actorId);
  assert.equal(matching.length, 1, `${type} revision ${subjectRevision} must appear exactly once for the expected actor`);
  const [event] = matching;
  assert.equal(event.projectId, f.projectId);
  assert.equal(event.workspaceId, f.workspaceId);
  return event;
}

function claimLink(f, events, window, revision, claim, attempt, status) {
  assert.deepEqual([claim.cardId, claim.cardRevision, claim.attemptId, claim.fence, claim.actorId, claim.status],
    [attempt.cardId, attempt.cardRevision, attempt.id, attempt.fence, f.agentId, status]);
  // Checkpoint events can reuse the current revision and actor. A counted
  // claim emits the card change immediately before its authorization event.
  const counted = history(f, events, 'authorization.changed', window.id, revision, claim.actorId);
  const event = events[events.indexOf(counted) - 1];
  assert.deepEqual([event.type, event.subjectId, event.subjectRevision, event.actorId],
    ['card.changed', claim.cardId, claim.cardRevision, claim.actorId]);
  assert.equal(Date.parse(event.occurredAt), Date.parse(claim.at));
  assert.equal(event.occurredAt, counted.occurredAt);
}

function evidenceLink(f, events, claim, submission, settled) {
  assert.equal(claim.submissionRevision, submission.submitted.revision);
  assert.deepEqual(claim.evidence, { headSha: submission.target.headSha, evidenceDigest: submission.target.evidenceDigest,
    checks: [submission.check], checksTruncated: false, hasFailedChecks: submission.check.outcome === 'failed' });
  // Review assignment emits the same card revision as the submission but
  // under the owner. The accepting/rework event is under the distinct reviewer.
  assert.ok(events.some(e => e.type === 'card.changed' && e.subjectId === claim.cardId &&
    e.subjectRevision === claim.submissionRevision && e.actorId === f.agentId && Date.parse(e.occurredAt) >= Date.parse(claim.at)));
  return history(f, events, 'card.changed', claim.cardId, settled.revision, f.reviewerId);
}

async function paused(t) {
  const f = await fixture(t);
  const { owner, ownerId, agent, agentId, api, internal } = f;
  await f.release(2, 409, 'wave_blocked');
  const first = await f.releaseFirst();
  const [guide, marker] = first.cardIds;
  const w = await f.open(first.batchId, 90000, 4, first.releasedAt);
  const preview = () => f.report(w, 'preview');
  const handover = () => f.report(w, 'handover');
  const baseline = await preview();
  assert.equal(baseline.window.status, 'active');
  assert.deepEqual(baseline.packages.map(p => [p.packageId, p.cardId, p.effortMinutes, p.availability]),
    [['guide', guide, 1, 'ready'], ['marker', marker, null, 'ready']]);
  assert.deepEqual(baseline.forecast.projectedPackageIds, ['guide']);
  assert.deepEqual(baseline.forecast.unknownEffortPackageIds, ['marker']);
  assert.deepEqual(baseline.forecast.estimatedCardCount, { min: 0, max: 1 });
  assert.equal(baseline.forecast.confidence, 'low');
  assert.ok(baseline.forecast.assumptions.some(a => a.includes('not observed duration')));

  const original = await f.claim(guide, initial);
  await f.claim(marker, initial, 409, 'window_capacity_exhausted');
  const checkpointId = await f.checkpoint(guide, original);
  const request = { kind: 'clarification', context: 'Check synthetic visibility observations before continuing.', affected: [],
    blockingCardIds: [guide], evidenceIds: [checkpointId], ownerRole: 'owner', options: [
      { id: 'matte', label: 'Use matte marker', consequence: 'Continue the controlled local fixture.' },
    ] };
  const a = await agent.expect('raise first guide blocker', 201, `${api}/decisions`, { ...request, title: 'Confirm marker finish' });
  const b = await agent.expect('raise overlapping guide blocker', 201, `${api}/decisions`, { ...request, title: 'Confirm route wording' });
  const parked = await agent.expect('park guide and free the slot', 200, `${f.cardPath(guide)}/park`, {
    ...lease(original, (await f.card(guide)).revision), checkpointId, decisionId: a.id,
  });
  const waiting = await handover();
  assert.deepEqual(waiting.claims.map(c => [c.attemptId, c.status]), [[original.id, 'parked']]);
  assert.deepEqual(waiting.stoppedOrParked, [guide]);
  assert.deepEqual(waiting.humanNeeds.map(p => [p.cardId, p.availability, p.decisionIds]), [[guide, 'decision-gated', [a.id, b.id].sort()]]);
  assert.deepEqual(waiting.upcoming.map(p => [p.cardId, p.availability]), [[guide, 'decision-gated'], [marker, 'ready']]);
  const answer = (d, scope) => owner.expect('answer a blocking decision', 201, `${api}/decisions/${d.id}/answer`, {
    expectedRevision: d.revision, choiceId: 'matte', scope,
  });
  const resume = async () => ({ expectedRevision: (await f.card(guide)).revision, resumeAttemptId: original.id });
  const answeredA = await answer(a, 'attempt');
  await f.claim(guide, await resume(), 409, 'decision_pending');
  assert.deepEqual((await handover()).humanNeeds.map(p => p.decisionIds), [[b.id]]);

  const independent = await f.claim(marker, initial);
  const markerSubmission = await f.submit(marker, independent, await f.checkpoint(marker, independent), 'b'.repeat(40));
  const markerAccepted = await f.review(markerSubmission);
  assert.equal(markerAccepted.state, 'accepted');
  await f.release(2, 409, 'wave_blocked');
  const answeredB = await answer(b, 'card');
  const unblocked = await preview();
  assert.deepEqual(unblocked.packages.map(p => [p.cardId, p.availability, p.decisionIds]), [[guide, 'ready', []], [marker, 'accepted', []]]);
  assert.deepEqual(unblocked.forecast.projectedPackageIds, ['guide']);
  const resumeBody = await resume(), resumeKey = randomUUID();
  const resumed = await f.claim(guide, resumeBody, 201, undefined, resumeKey);
  assert.equal(resumed.id, original.id);
  assert.ok(BigInt(resumed.fence) > BigInt(original.fence));
  await agent.expect('deny stale pre-park fence', 409, `${f.cardPath(guide)}/heartbeat`, lease(original, resumed.cardRevision), { code: 'stale_lease' });
  const active = await handover();
  const paused = await owner.expect('pause with resumed guide still live', 200, `${api}/windows/${w.id}/pause`, { expectedRevision: active.window.revision });
  assert.equal(paused.state, 'paused');
  assert.deepEqual(await f.claim(guide, resumeBody, 201, undefined, resumeKey), resumed);
  const pausedReport = await handover();
  assert.equal(pausedReport.window.status, 'paused');
  assert.equal(pausedReport.claims.at(-1).status, 'active');
  assert.deepEqual((await preview()).forecast.estimatedCardCount, { min: 0, max: 0 });
  const guideSubmission = await f.submit(guide, resumed, checkpointId, 'a'.repeat(40));
  const verification = await handover();
  assert.deepEqual(verification.accepted, [marker]);
  assert.deepEqual(verification.humanNeeds.map(p => [p.cardId, p.availability]), [[guide, 'verification-gated']]);
  await f.release(2, 409, 'wave_blocked');
  const guideAccepted = await f.review(guideSubmission);
  assert.equal(guideAccepted.state, 'accepted');
  const releaseKey = randomUUID();
  const second = await f.release(2, 201, undefined, releaseKey);
  assert.deepEqual(await f.release(2, 201, undefined, releaseKey), second);
  assert.equal(second.cardIds.length, 1);
  const [pilot] = second.cardIds;
  const pilotCard = await f.card(pilot);
  assert.deepEqual([pilotCard.packageId, pilotCard.state], ['pilot', 'ready']);
  await f.claim(pilot, initial, 403, 'window_not_active');

  const final = await handover();
  assert.equal(final.window.status, 'paused');
  assert.deepEqual(final.window.claims, { used: 3, remaining: 1 });
  assert.equal(final.claims.length, 3);
  assert.deepEqual(final.accepted, [guide, marker]);
  assert.ok(final.accepted.length > baseline.forecast.estimatedCardCount.max, 'unknown work may settle outside the estimate');
  assert.deepEqual(final.humanNeeds, []);
  assert.deepEqual(final.upcoming, [], 'wave two is outside the original released-batch grant');
  assert.deepEqual(final.failedChecks, []);
  assert.deepEqual(final.stoppedOrParked, [guide], 'handover retains the historical superseded fence');
  emptyExternal(final);
  assert.equal(final.window.watermark, (await f.view()).watermark);

  const events = await replay(owner, `${api}/events`, first.before, final.window.watermark);
  assert.equal(events.at(-1).subjectId, second.batchId);
  assert.deepEqual(events.filter(e => e.type === 'authorization.changed').map(e => [e.subjectId, e.subjectRevision, e.actorId]),
    [[w.id, 1, ownerId], [w.id, 2, agentId], [w.id, 3, agentId], [w.id, 4, agentId], [w.id, 5, ownerId]]);
  history(f, events, 'card.changed', guide, parked.revision, agentId);
  for (const d of [a, b]) history(f, events, 'decision.changed', d.id, d.revision, agentId);
  for (const d of [answeredA, answeredB]) history(f, events, 'decision.changed', d.id, d.revision, ownerId);
  claimLink(f, events, w, 2, final.claims[0], original, 'superseded');
  assert.equal(final.claims[0].evidence, undefined);
  claimLink(f, events, w, 3, final.claims[1], independent, 'submitted');
  claimLink(f, events, w, 4, final.claims[2], resumed, 'submitted');
  evidenceLink(f, events, final.claims[1], markerSubmission, markerAccepted);
  const guideReviewEvent = evidenceLink(f, events, final.claims[2], guideSubmission, guideAccepted);
  const releaseEvent = history(f, events, 'batch.released', second.batchId, 1, ownerId);
  assert.ok(BigInt(guideReviewEvent.sequence) < BigInt(releaseEvent.sequence), 'downstream release follows reviewed completion');
  t.diagnostic('Forecast 0–1 (guide), unknown marker; handover 2 local acceptances, 3 counted fences, wave 2 released after completed prerequisites.');
}

async function expired(t) {
  const f = await fixture(t);
  const { owner, ownerId, agent, agentId, api } = f;
  const first = await f.releaseFirst();
  const [guide, marker] = first.cardIds;
  const w = await f.open(first.batchId, 5000, 1, first.releasedAt);
  const get = () => f.report(w, 'handover');
  const capPreview = await f.report(w, 'preview');
  assert.deepEqual(capPreview.forecast.estimatedCardCount, { min: 0, max: 0 }, 'one-minute guide does not fit a five-second horizon');
  assert.deepEqual(capPreview.forecast.unknownEffortPackageIds, ['marker']);
  const attempt = await f.claim(guide, initial);
  const failed = await f.submit(guide, attempt, await f.checkpoint(guide, attempt), 'c'.repeat(40), 'failed');
  await f.review(failed, 'accept', 409, 'verification_incomplete');
  const reworked = await f.review(failed, 'rework');
  assert.equal(reworked.state, 'ready');
  assert.equal((await f.card(marker)).state, 'ready');
  const capped = await get();
  assert.equal(capped.window.status, 'active');
  assert.deepEqual(capped.window.claims, { used: 1, remaining: 0 });
  assert.deepEqual(capped.failedChecks, [guide]);
  assert.deepEqual(capped.accepted, []);
  assert.deepEqual(capped.upcoming.map(p => [p.cardId, p.availability, p.reasons]),
    [[guide, 'authorization-gated', ['claim_budget_exhausted']], [marker, 'authorization-gated', ['claim_budget_exhausted']]]);
  await f.claim(marker, initial, 409, 'window_claim_budget_exhausted');
  const rotated = await until('first window expires to permit new authorization', async () => {
    const h = await get();
    return h.window.status === 'expired' && h;
  });
  assert.equal(rotated.window.watermark, capped.window.watermark, 'rejection and clock projection must not append history');

  const w2 = await f.open(first.batchId, 5000, 2, rotated.window.asOf);
  const markerAttempt = await f.claim(marker, initial);
  const active = await f.report(w2, 'handover');
  assert.equal(active.window.status, 'active');
  const late = await until('second window expires with a running lease', async () => {
    const h = await f.report(w2, 'handover');
    return h.window.status === 'expired' && h;
  });
  assert.equal(late.window.watermark, active.window.watermark);
  assert.ok(Date.parse(late.window.asOf) >= Date.parse(w2.endsAt));
  assert.ok(Date.parse(late.window.asOf) < Date.parse(markerAttempt.leaseExpiresAt));
  assert.deepEqual(late.window.claims, { used: 1, remaining: 1 });
  assert.equal(late.claims[0].status, 'active');
  assert.deepEqual(late.upcoming.map(p => [p.cardId, p.availability, p.reasons]),
    [[guide, 'authorization-gated', ['window_not_active_for_agents']], [marker, 'active', []]]);
  await f.claim(guide, { expectedRevision: reworked.revision }, 403, 'window_not_active');
  assert.equal((await f.report(w2, 'handover')).window.watermark, late.window.watermark);
  const renewed = await agent.expect('renew already admitted work after window expiry', 200, `${f.cardPath(marker)}/heartbeat`, lease(markerAttempt));
  assert.deepEqual([renewed.id, renewed.fence], [markerAttempt.id, markerAttempt.fence]);
  assert.ok(Date.parse(renewed.leaseExpiresAt) > Date.parse(markerAttempt.leaseExpiresAt));
  const markerSubmission = await f.submit(marker, renewed, await f.checkpoint(marker, renewed), 'd'.repeat(40));
  const markerAccepted = await f.review(markerSubmission);
  const final = await f.report(w2, 'handover');
  assert.deepEqual(final.accepted, [marker]);
  assert.deepEqual(final.failedChecks, [], 'other window failures are not attributed to this window');
  assert.deepEqual(final.window.claims, { used: 1, remaining: 1 });
  emptyExternal(final);
  emptyExternal(rotated);
  await f.release(2, 409, 'wave_blocked');
  assert.equal(final.window.watermark, (await f.view()).watermark);
  const events = await replay(owner, `${api}/events`, first.before, final.window.watermark);
  for (const grant of [w, w2]) {
    assert.deepEqual(events.filter(e => e.type === 'authorization.changed' && e.subjectId === grant.id).map(e => e.subjectRevision), [1, 2]);
    history(f, events, 'authorization.changed', grant.id, 1, ownerId);
  }
  claimLink(f, events, w, 2, rotated.claims[0], attempt, 'submitted');
  evidenceLink(f, events, rotated.claims[0], failed, reworked);
  claimLink(f, events, w2, 2, final.claims[0], markerAttempt, 'submitted');
  const renewal = events.find(e => e.type === 'card.changed' && e.subjectId === marker &&
    e.subjectRevision === renewed.cardRevision && e.actorId === agentId);
  assert.ok(Date.parse(renewal?.occurredAt) >= Date.parse(w2.endsAt));
  evidenceLink(f, events, final.claims[0], markerSubmission, markerAccepted);
  t.diagnostic('Five-second grants: budget rejection with a free slot; natural expiry blocks fresh claims but permits the already admitted fence to renew and settle.');
}

const scenario = process.env.RF_HANDOVER_CASE;
const cases = {
  pause: ['shipped image: overlapping blockers, bounded forecast, pause, and downstream release', paused],
  expiry: ['shipped image: hard claim cap, failed evidence, and real mid-lease expiry', expired],
};
if (scenario === undefined) test('shipped image handover', { skip: 'run test/handover-image/run.sh to launch disposable containers' }, () => {});
else {
  assert.ok(Object.hasOwn(cases, scenario), 'unknown handover scenario');
  const [name, run] = cases[scenario];
  test(name, { timeout: 45000 }, run);
}
