import test from 'node:test';
import assert from 'node:assert/strict';
import { agent, fixture, headSha, owner, reviewer, stranger } from './fixture.mjs';

test('owner can see live review evidence and active device candidates but not an unassigned review tuple', async () => {
  const f = await fixture();
  f.live.delete(stranger.actorId);
  const v = await f.view(owner);
  assert.deepEqual(v.reviewers.map(r => r.id), ['owner', 'reviewer']);
  assert.equal(v.fixture, true);
  assert.equal(v.cards[0].submissions[0].evidence.headSha, headSha);
  assert.equal(v.cards[0].submissions[0].evidence.repository, null);
  assert.equal(v.cards[0].pending, null);
  assert.ok(!JSON.stringify(v).includes(f.lease.id));
  assert.ok(!JSON.stringify(v).includes('not-part-of-mission-projection'));
  assert.ok(!JSON.stringify(v).includes('evidenceDigest'));
  assert.ok(!JSON.stringify(v).includes('deviceId'));
  assert.deepEqual((await f.view(stranger)).cards, []);
  await assert.rejects(f.view(agent), { status: 403 });
  await assert.rejects(f.view({ ...owner, scopes: [] }), { status: 403 });
  await assert.rejects(f.send('studioMission', { projectId: 'other' }), { status: 404 });
  await assert.rejects(f.send('studioMission', {}, {}), { status: 405 });
});

for (const provider of [false, true]) test(`distinct assigned reviewer records exact ${provider ? 'repository-reported' : 'local'} head`, async () => {
  const f = await fixture({ provider });
  await f.assign();
  const v = await f.view(reviewer);
  assert.equal(v.reviewers, undefined);
  assert.equal(v.windows, null);
  assert.equal(v.cards[0].assignments, undefined);
  const { cardId, ...tuple } = v.cards[0].pending;
  assert.equal(tuple.headSha, headSha);
  assert.equal(v.cards[0].submissions[0].evidence.repository?.pullNumber, provider ? 42 : undefined);
  const body = { ...tuple, verdict: 'accept', findings: ['Contrast matches the requirement.'] };
  await assert.rejects(f.send('reviewCard', { cardId }, body, stranger), { status: 403 });
  await assert.rejects(f.send('reviewCard', { cardId }, { ...body, expectedRevision: tuple.expectedRevision - 1 }, reviewer), { status: 409, code: 'revision_conflict' });
  await assert.rejects(f.send('reviewCard', { cardId }, { ...body, headSha: 'd'.repeat(40) }, reviewer), { status: 409, code: 'submission_mismatch' });
  await f.send('reviewCard', { cardId }, body, reviewer);
  const after = (await f.view(reviewer)).cards[0];
  assert.equal(after.state, provider ? 'merge_eligible' : 'accepted');
  assert.equal(after.pending, null);
  assert.equal(after.awaiting, false);
  assert.deepEqual(after.submissions[0].review.findings, body.findings);
  await f.assign(stranger);
  assert.deepEqual((await f.view(reviewer)).cards, []);
});

test('failed or changed evidence blocks acceptance, not a rework verdict', async () => {
  const f = await fixture({ failed: true });
  await f.assign();
  f.state.artifacts.field_report.content.text += ' updated';
  const c = (await f.view(reviewer)).cards[0];
  assert.equal(c.acceptBlockers.length, 2);
  const { cardId, ...tuple } = c.pending;
  await assert.rejects(f.send('reviewCard', { cardId }, { ...tuple, verdict: 'accept', findings: [] }, reviewer), { status: 409 });
  await f.send('reviewCard', { cardId }, { ...tuple, verdict: 'rework', findings: ['Re-run the visibility test.'] }, reviewer);
  assert.equal((await f.view(reviewer)).cards[0].state, 'ready');
});

test('authorizer gets only released local batches and live agents; preview and handover use real window reducer', async () => {
  const f = await fixture();
  const v = (await f.view()).windows;
  assert.equal(v.policyVersion, 1);
  assert.deepEqual(v.agents.map(a => a.id), [agent.actorId]);
  assert.deepEqual(v.batches.map(b => b.id), [f.batchId]);
  const w = await f.open();
  const windowId = w.id;
  assert.equal((await f.view()).windows.items[0].state, 'active');
  const p = await f.send('previewWindow', { windowId });
  assert.deepEqual(p.forecast.unknownEffortPackageIds, ['guide']);
  const claim = await f.send('claimCard', { cardId: f.guideId }, { expectedRevision: 1 }, agent);
  const h = await f.send('windowHandover', { windowId });
  assert.equal(h.window.claims.remaining, 0);
  assert.equal(h.claims[0].attemptId, claim.id);
  assert.equal(h.claims[0].actorId, agent.actorId);
  await f.send('pauseAuthorizationWindow', { windowId }, { expectedRevision: h.window.revision });
  assert.equal((await f.view()).windows.items[0].state, 'paused');
  assert.equal((await f.send('windowHandover', { windowId })).claims[0].status, 'active');
  f.now = Date.parse(w.endsAt);
  assert.equal((await f.view()).windows.items[0].state, 'expired');
  f.state.windowProviderActions = {};
  assert.equal((await f.view()).windows.policyVersion, null);
  assert.deepEqual((await f.view()).windows.batches, []);
});
