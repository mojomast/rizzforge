import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { transaction } from '../../apps/api/store.mjs';
import { enrollDevice } from '../e2e/device-helper.mjs';
import { enabled, replay, until, workflow } from './fixture.mjs';

const lease = (attempt, expectedRevision = attempt.cardRevision) => ({ attemptId: attempt.id, fence: attempt.fence, expectedRevision });
const choice = { id: 'matte', label: 'Use matte marker', consequence: 'Continue the local fixture trial.' };

test('grouped human blockers, reservation fences, and window cap survive HTTP retries and restart', { skip: !enabled, timeout: 35000 }, async t => {
  const f = await workflow(t);
  const { owner, api, internal, view } = f;
  await f.seed();
  const original = await view();
  const guide = original.artifacts.find(a => a.id === 'guide');
  const { requirements, acceptance, ...work } = guide.content.work;
  await owner.expect('set known effort on guide; marker stays unknown', 201, `${internal}/graph`, {
    action: 'updateArtifact', artifactId: guide.id, expectedRevision: original.revision,
    title: guide.title, text: guide.content.text, work: { ...work, effortMinutes: 1 },
  });
  await f.approve();
  const plan = await f.compile();
  assert.deepEqual(plan.waves.map(w => w.packages), [['guide', 'marker'], ['pilot']]);
  await f.release(plan, 2, 409, 'wave_blocked');
  const batch = await f.release(plan);
  const [guideCard, markerCard] = batch.cardIds;
  const cardPath = id => `${api}/cards/${id}`;
  const card = id => owner.expect('read card', 200, cardPath(id));
  assert.equal((await card(guideCard)).packageId, 'guide');
  assert.equal((await card(markerCard)).packageId, 'marker');
  const { instanceFingerprint } = await f.clients.anonymous.expect('read local protocol', 200, '/enroll/v1/protocol');
  const enroll = index => enrollDevice(f.clients, owner, instanceFingerprint, {
    displayName: `Window implementer ${index}`, purpose: 'agent_device', role: 'implementer',
  });
  const agents = [await enroll(1), await enroll(2)];
  const body = { startsAt: new Date(Date.now() - 500).toISOString(), endsAt: new Date(Date.now() + 3 * 60_000).toISOString(),
    agentIds: agents.map(a => a.me.actorId), repositoryIds: [], batchIds: [batch.batchId], maxClaims: 3, mergeMode: 'none', policyVersion: 1 };
  const wKey = randomUUID();
  const open = () => owner.expect('authorize bounded local window', 201, `${api}/windows`, body, { key: wKey });
  const w = await open();
  const getWindow = (id, what) => owner.expect(`read ${what}`, 200, `${internal}/windows/${id}/${what}`);
  const preview = await getWindow(w.id, 'preview');
  assert.deepEqual(preview.forecast.projectedPackageIds, ['guide']);
  assert.deepEqual(preview.forecast.estimatedCardCount, { min: 0, max: 1 });
  assert.deepEqual(preview.forecast.unknownEffortPackageIds, ['marker']);
  assert.equal(preview.forecast.confidence, 'low');
  const raceBody = { expectedRevision: 1 };
  const keys = [randomUUID(), randomUUID()];
  const race = await Promise.all(agents.map(({client}, i) => client.send('race guide claim', `${cardPath(guideCard)}/claim`, raceBody, keys[i])));
  assert.deepEqual(race.map(r => r.status).sort(), [201, 409]);
  const i = race.findIndex(r => r.status === 201), winner = agents[i].client, loser = agents[1 - i].client, attempt = race[i].body;
  assert.equal(race[1 - i].body.code, 'revision_conflict');
  const claim = (client, id, body, status = 201, code, key) => client.expect('claim card', status, `${cardPath(id)}/claim`, body, { code, key });
  const heartbeat = (client, id, body, status, code) => client.expect('fenced heartbeat', status, `${cardPath(id)}/heartbeat`, body, { code });
  await claim(winner, markerCard, raceBody, 409, 'capacity_exhausted');
  await heartbeat(loser, guideCard, lease(attempt), 403, 'forbidden');
  const { checkpointId } = await winner.expect('capture fenced checkpoint', 200, `${internal}/cards/${guideCard}/checkpoint`, {
    ...lease(attempt), text: 'Synthetic local report with recorded route observation.',
  });
  const request = { kind: 'clarification', title: 'Confirm marker choice', context: 'Synthetic visibility observation.', affected: [],
    blockingCardIds: [guideCard], evidenceIds: [checkpointId], ownerRole: 'owner', options: [choice] };
  const first = await winner.expect('ask first blocker', 201, `${api}/decisions`, request);
  const second = await winner.expect('ask distinct case on same target', 201, `${api}/decisions`, { ...request, title: 'Confirm guide wording' });
  const inboxPath = `${internal}/decision-inbox`;
  const inbox = () => owner.expect('read grouped inbox', 200, inboxPath);
  const item = async id => (await inbox()).groups.flatMap(g => g.items).find(it => it.decision.id === id);
  const group = (await inbox()).groups.find(g => g.items.some(it => it.decision.id === first.id));
  assert.deepEqual(new Set(group.items.map(it => it.decision.id)), new Set([first.id, second.id]));
  assert.deepEqual(group.items.map(it => it.otherBlockers), [[{ cardId: guideCard, count: 1 }], [{ cardId: guideCard, count: 1 }]]);
  const parked = await winner.expect('park with retained reservation', 200, `${cardPath(guideCard)}/park`, {
    ...lease(attempt, (await card(guideCard)).revision), decisionId: first.id, checkpointId,
  });
  assert.equal(parked.activeAttemptId, attempt.id);
  const independent = await claim(winner, markerCard, raceBody);
  const parkMark = (await view()).watermark;
  const untilTime = new Date(Date.now() + 2500).toISOString();
  const snooze = { expectedRevision: second.revision, until: untilTime }, snoozeKey = randomUUID();
  const dPath = `${inboxPath}/${second.id}`;
  const snoozeOnce = () => owner.expect('snooze one case', 200, `${dPath}/snooze`, snooze, { key: snoozeKey });
  const snoozed = await snoozeOnce();
  const reopen = { expectedRevision: snoozed.revision };
  await owner.expect('cannot reopen before deadline', 409, `${dPath}/reopen`, reopen, { code: 'snooze_not_due' });
  assert.equal((await item(first.id)).persistedState, 'open');
  assert.equal((await item(second.id)).persistedState, 'snoozed');
  assert.deepEqual((await getWindow(w.id, 'preview')).packages[0].decisionIds, [first.id, second.id].sort());
  await f.restart();
  assert.deepEqual(await snoozeOnce(), snoozed);
  assert.equal((await card(guideCard)).activeAttemptId, attempt.id);
  const snoozeMark = (await view()).watermark;
  const due = await until('DB clock reaches snooze deadline', async () => { const it = await item(second.id); return it.reopenDue && it; });
  assert.equal(due.decision.state, 'open');
  assert.equal(due.persistedState, 'snoozed');
  assert.equal(due.decision.revision, snoozed.revision);
  assert.equal((await view()).watermark, snoozeMark, 'projecting a due snooze is not a write');
  const reopenKey = randomUUID();
  const reopened = await owner.expect('persist due reopen', 200, `${dPath}/reopen`, reopen, { key: reopenKey });
  const answerPath = id => `${api}/decisions/${id}/answer`;
  const answer = { expectedRevision: first.revision, choiceId: choice.id, scope: 'attempt' }, answerKey = randomUUID();
  await owner.expect('deny implicit promotion to project', 422, answerPath(first.id), { ...answer, scope: 'project' }, { code: 'scope_promotion_required' });
  const answerOne = () => owner.expect('resolve first case', 201, answerPath(first.id), answer, { key: answerKey });
  const answered = await answerOne();
  assert.deepEqual(await answerOne(), answered);
  const reservation = async () => ({ expectedRevision: (await card(guideCard)).revision, resumeAttemptId: attempt.id });
  await claim(winner, guideCard, await reservation(), 409, 'decision_pending');
  assert.deepEqual((await getWindow(w.id, 'preview')).packages[0].decisionIds, [second.id]);
  await owner.expect('resolve remaining card-scoped case', 201, answerPath(second.id),
    { expectedRevision: reopened.revision, choiceId: choice.id, scope: 'card' });
  assert.deepEqual(await owner.expect('replay reopen even after answer', 200, `${dPath}/reopen`, reopen, { key: reopenKey }), reopened);
  await claim(loser, guideCard, await reservation(), 403, 'forbidden');

  // Age only the independent lease, not the DB clock or the reservation.
  // Production expiry comparison and the stale-write paths remain unchanged.
  await transaction(f.pool, async client => {
    await client.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)", [f.workspaceId, f.projectId]);
    const update = await client.query("UPDATE rf_project SET value=jsonb_set(value, $1::text[], '0', false)",
      [['board', 'attempts', independent.id, 'expiresAt']]);
    assert.equal(update.rowCount, 1);
  });
  assert.equal((await card(markerCard)).state, 'ready');
  await heartbeat(winner, markerCard, lease(independent), 409, 'stale_lease');
  const resumed = await claim(winner, guideCard, await reservation());
  assert.equal(resumed.id, attempt.id);
  assert.ok(BigInt(resumed.fence) > BigInt(attempt.fence));
  await heartbeat(winner, guideCard, lease(attempt, resumed.cardRevision), 409, 'stale_lease');
  await claim(loser, markerCard, { expectedRevision: (await card(markerCard)).revision }, 409, 'window_claim_budget_exhausted');
  assert.deepEqual(await claim(winner, guideCard, raceBody, 201, undefined, keys[i]), attempt);
  const pauseBody = { expectedRevision: 4 }, pauseKey = randomUUID();
  const pause = () => owner.expect('pause without invalidating in-flight reservation', 200, `${api}/windows/${w.id}/pause`, pauseBody, { key: pauseKey });
  const paused = await pause();
  assert.equal(paused.state, 'paused');
  assert.deepEqual(await pause(), paused);
  assert.deepEqual(await open(), w);
  await claim(loser, markerCard, { expectedRevision: (await card(markerCard)).revision }, 403, 'window_not_active');
  const evidence = { headSha: 'a'.repeat(40), artifactIds: [checkpointId], requirements: ['quiet_path'],
    tests: [{ command: 'synthetic guide inspection', outcome: 'passed', artifactId: checkpointId }], risks: [] };
  const submit = (attempt, status, code) => winner.expect('submit exact fenced local evidence', status, `${cardPath(guideCard)}/submit`,
    { ...lease(attempt, resumed.cardRevision), evidence }, { code });
  await submit(attempt, 409, 'stale_lease');
  const submitted = await submit(resumed, 200);
  const h = await getWindow(w.id, 'handover');
  assert.equal(h.window.status, 'paused');
  assert.deepEqual(h.window.claims, { used: 3, remaining: 0 });
  assert.deepEqual(h.claims.map(c => [c.attemptId, c.fence, c.status]), [
    [attempt.id, attempt.fence, 'superseded'], [independent.id, independent.fence, 'expired'], [resumed.id, resumed.fence, 'submitted'],
  ]);
  assert.equal(h.claims[0].evidence, undefined);
  assert.equal(h.claims[2].submissionRevision, submitted.revision);
  assert.equal(h.claims[2].evidence.headSha, evidence.headSha);
  assert.deepEqual(h.claims[2].evidence.checks, [{ artifactId: checkpointId, outcome: 'passed' }]);
  assert.deepEqual(h.inFlight, []);
  assert.deepEqual(h.external, { actions: [], truncated: false });
  const events = await replay(owner, `${api}/events`, parkMark, h.window.watermark);
  assert.deepEqual(events.filter(e => e.type === 'decision.changed').map(e => [e.subjectId, e.subjectRevision]), [
    [second.id, snoozed.revision], [second.id, reopened.revision], [first.id, answered.revision], [second.id, reopened.revision + 1],
  ]);
  assert.deepEqual(events.filter(e => e.type === 'authorization.changed').map(e => e.subjectRevision), [4, 5]);
  assert.equal(events.at(-1).subjectId, guideCard);
  assert.equal(events.at(-1).subjectRevision, submitted.revision);
  await f.release(plan, 2, 409, 'wave_blocked');
  await owner.expect('revoke enrolled device', 200, `/internal/devices/${agents[i].me.deviceId}/revoke`, {});
  await claim(winner, guideCard, raceBody, 401, 'invalid_or_revoked_credential', keys[i]);
  assert.equal((await view()).watermark, h.window.watermark);
});

test('database-clock window expiry denies new claims without revoking live work', { skip: !enabled, timeout: 20000 }, async t => {
  const f = await workflow(t);
  const { owner, api, internal, view } = f;
  await f.seed();
  await f.approve();
  const batch = await f.release(await f.compile());
  const [workingCard, unusedCard] = batch.cardIds;
  const { instanceFingerprint } = await f.clients.anonymous.expect('read local protocol', 200, '/enroll/v1/protocol');
  const { client: agent, me } = await enrollDevice(f.clients, owner, instanceFingerprint,
    { displayName: 'Expiry fixture implementer', purpose: 'agent_device', role: 'implementer' });
  const before = (await view()).watermark;
  const w = await owner.expect('open short authorization', 201, `${api}/windows`, {
    startsAt: new Date(Date.now() - 250).toISOString(), endsAt: new Date(Date.now() + 2000).toISOString(),
    agentIds: [me.actorId], repositoryIds: [], batchIds: [batch.batchId], maxClaims: 2, mergeMode: 'none', policyVersion: 1,
  });
  const workingPath = `${api}/cards/${workingCard}`;
  const attempt = await agent.expect('claim within time bounds', 201, `${workingPath}/claim`, { expectedRevision: 1 });
  const handover = () => owner.expect('read expiry handover', 200, `${internal}/windows/${w.id}/handover`);
  const expired = await until('live window expiration', async () => { const h = await handover(); return h.window.status === 'expired' && h; });
  assert.deepEqual(expired.window.claims, { used: 1, remaining: 1 });
  assert.deepEqual(expired.claims.map(c => [c.cardId, c.status]), [[workingCard, 'active']]);
  const blocked = expired.upcoming.find(p => p.cardId === unusedCard);
  assert.equal(blocked.availability, 'authorization-gated', 'handover must not advertise an unauthorized new claim');
  assert.ok(blocked.reasons.includes('window_not_active_for_agents'));
  await agent.expect('deny new work after expiry', 403, `${api}/cards/${unusedCard}/claim`, { expectedRevision: 1 }, { code: 'window_not_active' });
  const renewed = await agent.expect('reconcile already authorized lease after expiry', 200, `${workingPath}/heartbeat`, lease(attempt));
  assert.equal(renewed.id, attempt.id);
  assert.equal(renewed.fence, attempt.fence);
  assert.ok(Date.parse(renewed.leaseExpiresAt) > Date.parse(attempt.leaseExpiresAt));
  const after = await handover();
  assert.deepEqual(after.external, { actions: [], truncated: false });
  const events = await replay(owner, `${api}/events`, before, after.window.watermark);
  assert.deepEqual(events.filter(e => e.type === 'authorization.changed').map(e => [e.subjectId, e.subjectRevision]), [[w.id, 1], [w.id, 2]]);
  assert.deepEqual(events.filter(e => e.type === 'card.changed').map(e => [e.subjectId, e.subjectRevision]), [[workingCard, 2], [workingCard, 3]]);
});
