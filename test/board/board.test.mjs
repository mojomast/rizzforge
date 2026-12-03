import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { authorizeBoard, board, pendingReview } from '../../apps/api/board/index.mjs';
import { resolve as resolveRoute } from '../../apps/api/http.mjs';
import { authorizeWork, work } from '../../apps/api/work.mjs';
import { digest } from '../../packages/planner/index.mjs';
import { validate } from '../../packages/planner/schema.mjs';

const read = file => JSON.parse(readFileSync(new URL(`../../contracts/${file}.json`, import.meta.url), 'utf8'));
const api = read('openapi');
const fixture = read('examples/compiler-input');
const operations = Object.values(api.paths).flatMap(Object.values);
const scopes = operations.map(op => op['x-required-scope']).filter(Boolean);
const actor = (role, actorId = role) => ({ actorId, role, actorType: role === 'agent' ? 'agent' : 'human', scopes, workspaceId: 'workspace', projectId: 'demo' });
const owner = actor('owner');
const agent = actor('agent');
const other = actor('agent', 'other');
const reviewer = actor('reviewer');
const head = '1'.repeat(40);

function harness() {
  let state = { approvedDigest: fixture.specificationDigest, artifacts: {} };
  let now = Date.parse('2026-05-01T00:00:00Z');
  const events = [];
  const ctx = (op, params, body, auth = owner) => ({ op, params: { projectId: 'demo', ...params }, body, state, actor: auth, now, emit: (...event) => events.push(event) });
  const call = (...args) => {
    const out = board(ctx(...args));
    const op = operations.find(o => o.operationId === args[0]);
    if (out !== undefined && op) {
      const schema = (op.responses[200] ?? op.responses[201]).content['application/json'].schema;
      assert.equal(validate(schema, out, ref => ref.startsWith('./') ? read(ref.slice(2, -5)) : api.components.schemas[ref.split('/').at(-1)]), null);
    }
    return out;
  };
  const card = (cardId, auth = owner) => call('getCard', { cardId }, undefined, auth);
  const claim = (cardId, auth = agent, more = {}) => call('claimCard', { cardId }, { expectedRevision: card(cardId, auth).revision, ...more }, auth);
  const prepare = () => {
    const { planDigest } = call('compilePlan', {}, fixture);
    const [{ id: planId, revision: expectedRevision }] = call('listPlans').items;
    return (wave, batchId = `batch_${wave}`) => call('releaseBatch', { planId, batchId }, { planDigest, expectedRevision, wave });
  };
  const evidence = { headSha: head, artifactIds: ['report'], requirements: ['REQ-1'], tests: [{ command: 'fixture test', outcome: 'passed', artifactId: 'report' }], risks: [] };
  const submit = (attempt, auth = agent, refs = evidence) => call('submitCard', { cardId: attempt.cardId }, {
    attemptId: attempt.id, fence: attempt.fence, expectedRevision: attempt.cardRevision, evidence: refs,
  }, auth);
  const evidenceDigest = (refs = evidence) => digest({ evidence: refs, artifacts: { report: digest(state.artifacts.report) } });
  const review = (cardId, auth = reviewer, fields = {}) => call('reviewCard', { cardId }, {
    expectedRevision: card(cardId).revision, headSha: head, evidenceDigest: fields.evidenceDigest ?? evidenceDigest(), verdict: 'accept', findings: [], ...fields,
  }, auth);
  const assign = (cardId, auth = reviewer) => { (state.reviewAssignments ??= {})[cardId] = [auth.actorId]; };
  return { call, ctx, card, claim, prepare, evidence, evidenceDigest, submit, review, assign, events, get state() { return state; },
    advance: delta => { now += delta; }, restart: () => { state = JSON.parse(JSON.stringify(state)); } };
}

test('roles, live scopes, protected targets, and signed list cursors', () => {
  const h = harness();
  assert.equal(h.call('getBriefing'), undefined);
  assert.throws(() => h.call('compilePlan', {}, fixture, actor('observer')), { status: 403 });
  assert.throws(() => h.call('compilePlan', {}, fixture, { ...owner, scopes: ['workspace:read'] }), { status: 403 });
  assert.throws(() => h.call('compilePlan', {}, { ...fixture, projectId: 'foreign' }), { status: 404 });
  assert.throws(() => h.call('listPlans', { projectId: 'foreign' }), { status: 404 });
  assert.deepEqual(h.state, { approvedDigest: fixture.specificationDigest, artifacts: {} });
  const release = h.prepare();
  const items = release(1).cardIds;
  const page = h.call('listReadyCards', { limit: 1 });
  assert(page.nextCursor);
  assert.deepEqual([...page.items, ...h.call('listReadyCards', { cursor: page.nextCursor }).items].map(c => c.id).sort(), [...items].sort());
  assert.throws(() => h.call('listReadyCards', { cursor: page.nextCursor }, undefined, agent), { code: 'invalid_cursor' });
  assert.throws(() => h.call('listPlans', { cursor: page.nextCursor }), { code: 'invalid_cursor' });
  assert.throws(() => h.card('constructor'), { status: 404 });
  assert.throws(() => h.call('claimCard', { cardId: items[0] }, { expectedRevision: 1 }, reviewer), { status: 403 });
});

test('materialized wave identity is durable; only settled prerequisites and passing gates advance', () => {
  const h = harness();
  const release = h.prepare();
  assert.throws(() => release(2), { code: 'wave_blocked' });
  const first = release(1);
  h.restart();
  assert.deepEqual(release(1), first);
  assert.throws(() => release(1, 'alias'), { code: 'batch_already_released' });
  assert.equal(h.events.filter(e => e[0] === 'batch.released').length, 1);
  assert.throws(() => release(2), { code: 'wave_blocked' });
  h.state.artifacts.report = { type: 'evidence', revision: 1 };
  const settle = cardId => {
    h.submit(h.claim(cardId));
    h.assign(cardId);
    assert.equal(h.review(cardId).state, 'accepted');
  };
  first.cardIds.forEach(settle);
  const second = release(2);
  const [gate] = h.call('listDecisions').items;
  const answer = choiceId => h.call('answerDecision', { decisionId: gate.id }, { expectedRevision: gate.revision, choiceId, scope: 'batch' });
  assert.throws(() => answer('pass'), { code: 'wave_blocked' });
  second.cardIds.forEach(settle);
  assert.throws(() => release(3), { code: 'wave_blocked' });
  answer('pass');
  assert.throws(() => answer('pass'), { code: 'revision_conflict' });
  assert.equal(release(3).cardIds.length, 1);
  h.state.approvedDigest = 'b'.repeat(64);
  assert.throws(() => release(3), { code: 'specification_not_current' });
});

test('rejected generated gate remains closed and cannot be bypassed by another request', () => {
  const h = harness();
  const release = h.prepare();
  h.state.artifacts.report = { type: 'evidence' };
  const settle = cardId => { h.submit(h.claim(cardId)); h.assign(cardId); h.review(cardId); };
  release(1).cardIds.forEach(settle);
  const second = release(2);
  second.cardIds.forEach(settle);
  const [gate] = h.call('listDecisions').items;
  const answer = (d, choiceId) => h.call('answerDecision', { decisionId: d.id }, { expectedRevision: d.revision, choiceId, scope: 'batch' });
  answer(gate, 'block');
  const imitation = h.call('createDecision', {}, gate.request);
  answer(imitation, 'pass');
  assert.throws(() => release(3), { code: 'wave_blocked' });
});

test('serialized contention has one winner and expired owners cannot renew or submit', () => {
  const h = harness();
  const [cardId] = h.prepare()(1).cardIds;
  const request = { expectedRevision: 1 };
  const attempt = h.call('claimCard', { cardId }, request, { ...agent, role: 'implementer' });
  assert.throws(() => h.call('claimCard', { cardId }, request, other), { code: 'revision_conflict' });
  assert.throws(() => h.claim(cardId, other), { code: 'card_not_claimable' });
  const lease = { expectedRevision: attempt.cardRevision, attemptId: attempt.id, fence: attempt.fence };
  assert.throws(() => h.call('heartbeatCard', { cardId }, lease, other), { status: 403 });
  h.advance(30_000);
  const renewed = h.call('heartbeatCard', { cardId }, lease, agent);
  assert.equal(Date.parse(renewed.leaseExpiresAt) - Date.parse(attempt.leaseExpiresAt), 30_000);
  assert.throws(() => h.call('heartbeatCard', { cardId }, lease, agent), { code: 'revision_conflict' });
  h.advance(120_000);
  assert.equal(h.card(cardId).state, 'ready');
  assert.throws(() => h.submit(renewed), { code: 'stale_lease' });
  assert.throws(() => h.call('heartbeatCard', { cardId }, { ...lease, expectedRevision: renewed.cardRevision }, agent), { code: 'stale_lease' });
  const reclaimed = h.claim(cardId, other);
  assert.notEqual(reclaimed.id, attempt.id);
  assert(BigInt(reclaimed.fence) > BigInt(attempt.fence));
  assert.notEqual(h.state.board.attempts[reclaimed.id].branch, h.state.board.attempts[attempt.id].branch);
});

test('park survives restart, frees slot, groups without cascading, and resumes same reservation', () => {
  const h = harness();
  const [cardId, independentId] = h.prepare()(1).cardIds;
  const attempt = h.claim(cardId);
  assert.throws(() => h.claim(independentId), { code: 'capacity_exhausted' });
  const request = { kind: 'clarification', title: 'Blocked', context: 'Which result?', affected: [], blockingCardIds: [cardId],
    options: [{ id: 'continue', label: 'Continue', consequence: 'Use the selected answer.' }], evidenceIds: [], ownerRole: 'owner' };
  assert.throws(() => h.call('createDecision', {}, request, other), { status: 403 });
  const decision = h.call('createDecision', {}, request, agent);
  const duplicate = h.call('createDecision', {}, request, agent);
  assert.equal(h.state.board.decisions[decision.id].group, h.state.board.decisions[duplicate.id].group);
  const park = () => h.call('parkCard', { cardId }, { expectedRevision: h.card(cardId).revision, attemptId: attempt.id,
    fence: attempt.fence, checkpointId: 'saved', decisionId: decision.id }, agent);
  assert.throws(park, { status: 404 });
  h.state.artifacts.saved = { type: 'checkpoint', content: { cardId, attemptId: attempt.id, fence: '2' } };
  assert.throws(park, { code: 'invalid_checkpoint' });
  h.state.artifacts.saved.content.fence = attempt.fence;
  assert.equal(park().activeAttemptId, attempt.id);
  const independent = h.claim(independentId);
  h.restart();
  h.advance(120_000);
  const answer = (d, auth = owner, scope = 'card') => h.call('answerDecision', { decisionId: d.id }, { expectedRevision: d.revision, choiceId: 'continue', scope }, auth);
  assert.throws(() => answer(decision, reviewer), { status: 403 });
  assert.throws(() => answer(decision, owner, 'project'), { code: 'scope_promotion_required' });
  answer(decision, owner, 'attempt');
  const resume = () => h.claim(cardId, agent, { resumeAttemptId: attempt.id });
  assert.throws(resume, { code: 'decision_pending' });
  answer(duplicate);
  assert.throws(() => h.claim(cardId, other, { resumeAttemptId: attempt.id }), { status: 403 });
  assert.equal(h.call('listReadyCards', {}, undefined, agent).items.find(item => item.id === cardId).activeAttemptId, attempt.id);
  assert(!h.call('listReadyCards', {}, undefined, other).items.some(item => item.id === cardId));
  h.state.artifacts.saved.content.untrustedChange = true;
  assert.throws(resume, { code: 'checkpoint_changed' });
  delete h.state.artifacts.saved.content.untrustedChange;
  const resumed = resume();
  assert.equal(resumed.id, attempt.id);
  assert.equal(BigInt(resumed.fence), BigInt(attempt.fence) + 1n);
  assert.throws(() => h.submit(attempt), { code: 'stale_lease' });
  assert.throws(() => h.submit(independent), { code: 'stale_lease' });
});

test('submission review checks assignment, independence, exact head and frozen evidence without granting provider authority', () => {
  const h = harness();
  const [cardId] = h.prepare()(1).cardIds;
  const attempt = h.claim(cardId, owner);
  assert.throws(() => h.submit(attempt, owner), { status: 404 });
  h.state.artifacts.report = { type: 'evidence', projectId: 'outside' };
  assert.throws(() => h.submit(attempt, owner), { status: 404 });
  h.state.artifacts.report.projectId = 'demo';
  assert.throws(() => h.submit(attempt, owner, { ...h.evidence, headSha: undefined }), { code: 'invalid_input' });
  assert.throws(() => h.submit(attempt, owner, { ...h.evidence, repositoryId: '1' }), { code: 'incomplete_repository_tuple' });
  const evidence = { ...h.evidence, repositoryId: '1', baseRef: 'main', pullNumber: 7 };
  const frozenDigest = h.evidenceDigest(evidence);
  assert.equal(h.submit(attempt, owner, evidence).state, 'review');
  assert.throws(() => h.review(cardId), { status: 403 });
  h.assign(cardId, owner);
  assert.throws(() => h.review(cardId, owner, { evidenceDigest: frozenDigest }), { status: 403 });
  h.assign(cardId);
  const target = pendingReview(h.ctx('reviewCard', { cardId }, undefined, reviewer));
  assert.equal(target.evidenceDigest, frozenDigest);
  assert.throws(() => h.review(cardId, reviewer, { evidenceDigest: frozenDigest, headSha: '2'.repeat(40) }), { code: 'submission_mismatch' });
  assert.throws(() => h.review(cardId), { code: 'submission_mismatch' });
  h.state.artifacts.report.revision = 2;
  assert.throws(() => h.review(cardId, reviewer, { evidenceDigest: frozenDigest }), { code: 'evidence_changed' });
  delete h.state.artifacts.report.revision;
  assert.equal(h.review(cardId, reviewer, { evidenceDigest: frozenDigest, verdict: 'rework' }).state, 'ready');
  const next = h.claim(cardId);
  const amended = { ...evidence, headSha: '3'.repeat(40) };
  h.submit(next, agent, amended);
  assert.throws(() => h.review(cardId, reviewer, { evidenceDigest: frozenDigest }), { code: 'submission_mismatch' });
  const reviewCtx = h.ctx('reviewCard', { cardId }, undefined, reviewer);
  assert.equal(authorizeBoard(reviewCtx), true);
  assert.equal(h.review(cardId, reviewer, { evidenceDigest: h.evidenceDigest(amended), headSha: amended.headSha }).state, 'merge_eligible');
  h.state.reviewAssignments[cardId] = [];
  assert.throws(() => authorizeBoard(reviewCtx), { status: 403 });
  assert.equal(h.call('authorizeMerge'), undefined);
});

test('retiring a superseded parked reservation frees the new plan without settling the old card', async () => {
  const h = harness();
  const oldSpecDigest = h.state.approvedDigest;
  const releaseOld = h.prepare();
  const [cardId] = releaseOld(1).cardIds;
  const attempt = h.claim(cardId);
  const decision = h.call('createDecision', {}, {
    kind: 'clarification', title: 'Confirm the approach', context: 'The planned design is expected to change.',
    affected: [], blockingCardIds: [cardId], evidenceIds: [], ownerRole: 'owner',
    options: [{ id: 'continue', label: 'Continue', consequence: 'Resume the existing approach.' }],
  }, agent);
  h.state.artifacts.saved = { type: 'checkpoint', content: { cardId, attemptId: attempt.id, fence: attempt.fence } };
  h.call('parkCard', { cardId }, { expectedRevision: h.card(cardId).revision, attemptId: attempt.id,
    fence: attempt.fence, checkpointId: 'saved', decisionId: decision.id }, agent);

  const url = new URL(`http://localhost/internal/projects/demo/cards/${cardId}/retire`);
  const route = resolveRoute({ method: 'POST', headers: {} }, url);
  assert.equal(route.route.scope, 'batch:release');
  const archived = [];
  const retirement = { expectedRevision: h.card(cardId).revision, reason: ' Use the revised design. ' };
  const retireContext = (auth, body) => ({
    ...h.ctx(route.op, route.params, body, auth),
    client: { query: async (_sql, args) => { archived.push(args); } },
  });
  const retire = (auth = owner, body = retirement) => {
    const ctx = retireContext(auth, body);
    return Promise.resolve().then(() => {
      authorizeWork(ctx);
      return work(ctx);
    });
  };
  await assert.rejects(retire(), { code: 'plan_not_superseded' });
  const specificationDigest = 'b'.repeat(64);
  h.state.approvedDigest = specificationDigest;
  const { planDigest } = h.call('compilePlan', {}, { ...fixture, specificationDigest });
  const releaseNew = () => h.call('releaseBatch', { planId: `plan_${planDigest}`, batchId: 'new_batch' },
    { planDigest, expectedRevision: 1, wave: 1 });
  assert.throws(releaseNew, { code: 'prior_work_reserved' });
  assert.throws(() => h.claim(cardId, agent, { resumeAttemptId: attempt.id }), { code: 'specification_not_current' });
  await assert.rejects(retire(agent), { status: 403 });
  await assert.rejects(retire(owner, { ...retirement, expectedRevision: retirement.expectedRevision - 1 }), { code: 'revision_conflict' });
  assert.equal(archived.length, 0);

  const retired = await retire();
  assert.equal(retired.state, 'canceled');
  assert.equal(retired.activeAttemptId, null);
  assert.equal(retired.revision, retirement.expectedRevision + 1);
  h.restart();
  assert.equal(h.card(cardId).state, 'canceled');
  assert.equal(h.state.board.attempts[attempt.id].status, 'superseded');
  assert.equal(h.state.board.attempts[attempt.id].checkpoints[0].id, 'saved');
  assert.equal(h.state.board.cards[cardId].retirement.reason, 'Use the revised design.');
  assert.deepEqual(archived, [['workspace', 'owner', 'card.reservation_retired', cardId]]);
  assert.deepEqual(h.events.at(-1), ['card.changed', cardId, retired.revision]);
  assert.equal(releaseNew().cardIds.length, 2);
  h.state.approvedDigest = oldSpecDigest;
  assert.throws(() => releaseOld(2), { code: 'wave_blocked' });
});
