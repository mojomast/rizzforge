import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { board } from '../../apps/api/board/index.mjs';
import { authorizeDecisionHttp, decisionHttp, resolveDecisionHttp } from '../../apps/api/decisions/index.mjs';

const compiler = JSON.parse(readFileSync(new URL('../../contracts/examples/compiler-input.json', import.meta.url), 'utf8'));
const owner = { actorId: 'owner', actorType: 'human', role: 'owner', workspaceId: 'garden', projectId: 'demo',
  scopes: ['workspace:read', 'decision:request', 'decision:answer', 'proposal:apply', 'plan:edit', 'batch:release'] };
const director = { ...owner, actorId: 'director', role: 'director' };
const agent = { ...owner, actorId: 'agent', actorType: 'agent', role: 'implementer', scopes: ['workspace:read', 'card:claim', 'decision:request'] };
const observer = { ...owner, actorId: 'observer', role: 'observer', scopes: ['workspace:read'] };
const basePath = '/internal/projects/demo/decision-inbox';
const url = path => new URL(path, 'http://localhost');
const route = (method, suffix = '') => resolveDecisionHttp({ method }, url(`${basePath}${suffix}`));

function fixture() {
  let state = { approvedDigest: compiler.specificationDigest,
    artifacts: { marker: { type: 'work_package', revision: 1 }, field_note: { type: 'note', revision: 1 } } };
  let now = Date.parse('2026-12-02T12:00:00.000Z');
  const events = [];
  const ctx = (op, params, body, actor = owner) => ({ op, params: { projectId: 'demo', ...params }, body, actor, state, now,
    emit: (...args) => events.push(args) });
  const api = (op, params, body, actor) => board(ctx(op, params, body, actor));
  const request = (suffix, body, actor, method = body === undefined ? 'GET' : 'POST') => {
    const { op, params } = route(method, suffix);
    return ctx(op, params, body, actor);
  };
  const call = (...args) => decisionHttp(request(...args));
  const build = () => {
    const { planDigest } = api('compilePlan', {}, compiler);
    const [{ id: planId, revision: expectedRevision }] = api('listPlans').items;
    return api('releaseBatch', { planId, batchId: 'initial' }, { expectedRevision, planDigest, wave: 1 }).cardIds;
  };
  return { api, call, request, build, get state() { return state; }, events,
    get now() { return now; }, advance: ms => { now += ms; }, restart: () => { state = JSON.parse(JSON.stringify(state)); } };
}

const sample = { kind: 'product', title: 'Which marker finish should the pilot use?', context: 'Choose a finish before the dusk field trial.',
  affected: [{ type: 'artifact', id: 'marker', revision: 1 }], blockingCardIds: [],
  evidenceIds: ['field_note'], ownerRole: 'owner', options: [
    { id: 'matte', label: 'Matte ceramic', consequence: 'Minimal glare.' },
    { id: 'reflective', label: 'Reflective stripe', consequence: 'Longer sightline.' },
  ] };
const answer = (d, scope = 'artifact') => ({ expectedRevision: d.revision, choiceId: 'matte', scope });
const lookup = (f, d) => f.call('').groups.flatMap(g => g.items).find(x => x.decision.id === d.id);

test('inbox route keeps project read ACL and deterministic exact-target candidate groups without collapsing sources', () => {
  const f = fixture();
  const first = f.api('createDecision', {}, sample);
  const second = f.api('createDecision', {}, { ...sample, title: 'What about the alternate finish?', ownerRole: 'director', recommendationId: 'reflective' }, director);
  const third = f.api('createDecision', {}, { ...sample, kind: 'technical' });
  f.state.artifacts.marker.revision++;
  const fourth = f.api('createDecision', {}, { ...sample, affected: [{ ...sample.affected[0], revision: 2 }] });

  const read = f.call('', undefined, observer);
  const group = read.groups.find(g => g.items.some(x => x.decision.id === first.id));
  assert.deepEqual(group.items.map(x => x.decision.id), [first.id, second.id].sort());
  assert.deepEqual(group.items.find(x => x.decision.id === second.id).decision, second);
  assert.equal(group.items.find(x => x.decision.id === second.id).sourceActorId, director.actorId);
  assert(read.groups.some(g => g.items.length === 1 && g.items[0].decision.id === third.id));
  assert(read.groups.some(g => g.items.length === 1 && g.items[0].decision.id === fourth.id));
  assert(read.groups.every(g => g.items.every(x => !x.canAnswerArtifact && !x.canSnooze)));
  f.restart();
  f.state.board.decisions = Object.fromEntries(Object.entries(f.state.board.decisions).reverse());
  assert.deepEqual(f.call('', undefined, observer), read);
  assert.throws(() => f.call('', undefined, { ...observer, projectId: 'elsewhere' }), { status: 404 });
  assert.throws(() => f.call('', undefined, { ...observer, scopes: ['decision:answer'] }), { status: 403 });
  assert.throws(() => route('POST'), { status: 405 });
  assert.throws(() => resolveDecisionHttp({ method: 'GET' }, url(`${basePath}?include=anything`)), { status: 400 });
  assert.equal(resolveDecisionHttp({ method: 'POST' }, url('/api/v1/projects/demo/decisions/first/answer')), undefined);
});

test('clock-based reopen keeps duplicate blockers and parked reservation until individual answers, then resumes at a new fence', () => {
  const f = fixture();
  const [cardId] = f.build();
  const attempt = f.api('claimCard', { cardId }, { expectedRevision: 1 }, agent);
  const request = { ...sample, affected: [], blockingCardIds: [cardId] };
  const first = f.api('createDecision', {}, request, agent);
  const second = f.api('createDecision', {}, request, agent);
  const card = () => f.api('getCard', { cardId });
  const ready = () => f.api('listReadyCards', {}, undefined, agent).items.some(x => x.id === cardId);
  f.state.artifacts.saved = { type: 'checkpoint', revision: 1, content: { cardId, attemptId: attempt.id, fence: attempt.fence } };
  f.api('parkCard', { cardId }, { expectedRevision: card().revision, attemptId: attempt.id, fence: attempt.fence,
    decisionId: first.id, checkpointId: 'saved' }, agent);
  const until = new Date(f.now + 30_000).toISOString();
  const asSnooze = { expectedRevision: 1, until };
  const snooze = `/${first.id}/snooze`;
  const reopen = `/${first.id}/reopen`;
  const denied = f.request(snooze, asSnooze, director);
  assert.throws(() => authorizeDecisionHttp(denied), { status: 403 });
  assert.throws(() => f.call(snooze, asSnooze, { ...owner, actorType: 'agent' }), { status: 403 });
  assert.equal(f.call(snooze, asSnooze).state, 'snoozed');
  assert.throws(() => f.call(snooze, asSnooze), { code: 'revision_conflict' });
  assert.throws(() => f.call(reopen, { expectedRevision: 2 }), { code: 'snooze_not_due' });
  assert.equal(ready(), false);
  assert.deepEqual(lookup(f, first).otherBlockers, [{ cardId, count: 1 }]);
  f.restart();
  f.advance(30_000);
  const beforeRead = JSON.stringify(f.state);
  const projected = lookup(f, first);
  assert.equal(projected.decision.state, 'open');
  assert.equal(projected.persistedState, 'snoozed');
  assert.equal(projected.reopenDue, true);
  assert.equal(JSON.stringify(f.state), beforeRead);
  assert.equal(ready(), false);
  assert.equal(f.call(reopen, { expectedRevision: projected.decision.revision }).revision, 3);
  assert.equal(lookup(f, first).persistedState, 'open');
  assert.equal(ready(), false);
  assert.throws(() => f.api('answerDecision', { decisionId: first.id }, { ...answer({ revision: 3 }), scope: 'project' }), { code: 'scope_promotion_required' });
  f.api('answerDecision', { decisionId: first.id }, answer({ revision: 3 }, 'card'));
  assert.equal(lookup(f, second).decision.state, 'open');
  assert.equal(ready(), false);
  f.api('answerDecision', { decisionId: second.id }, answer(second, 'card'));
  assert.equal(ready(), true);
  const resumed = f.api('claimCard', { cardId }, { expectedRevision: card().revision, resumeAttemptId: attempt.id }, agent);
  assert.equal(resumed.id, attempt.id);
  assert(BigInt(resumed.fence) > BigInt(attempt.fence));
  assert.deepEqual(f.events.filter(([type, id]) => type === 'decision.changed' && id === first.id).map(e => e[2]), [1, 2, 3, 4]);
  assert(f.events.every(([type]) => ['decision.changed', 'card.changed', 'batch.released'].includes(type)));
});

test('exact sample answer records only an artifact choice; ACL is rechecked independently of replay preconditions', () => {
  const f = fixture();
  const d = f.api('createDecision', {}, sample);
  const duplicate = f.api('createDecision', {}, sample);
  const suffix = `/${d.id}/answer`;
  const payload = { ...answer(d), direction: 'Use this finish in this draft.' };
  assert.equal(route('POST', suffix).route.input(payload), true);
  assert.equal(route('POST', suffix).route.input({ ...payload, scope: 'workspace' }), false);
  assert.equal(route('POST', suffix).route.input({ ...payload, approveMerge: true }), false);
  assert.throws(() => f.api('answerDecision', { decisionId: d.id }, payload), { code: 'invalid_input' });
  assert.throws(() => f.api('answerDecision', { decisionId: d.id }, { ...payload, scope: 'workspace' }), { code: 'scope_promotion_required' });
  assert.throws(() => f.call(suffix, payload, director), { status: 403 });
  assert.throws(() => f.call(suffix, { ...payload, choiceId: 'missing' }), { code: 'unknown_choice' });
  f.state.artifacts.marker.revision = 2;
  assert.equal(lookup(f, d).canAnswerArtifact, false);
  assert.throws(() => f.call(suffix, payload), { code: 'revision_conflict' });
  f.state.artifacts.marker.revision = 1;
  const artifactsBefore = structuredClone(f.state.artifacts);
  const resolution = f.call(suffix, payload);
  assert.equal(resolution.state, 'answered');
  assert.deepEqual(lookup(f, d).answer.target, sample.affected[0]);
  assert.equal(lookup(f, duplicate).decision.state, 'open');
  assert.deepEqual(f.state.artifacts, artifactsBefore);
  assert.equal(f.state.decisionKnowledge, undefined);
  assert.equal(f.state.board.cards && Object.keys(f.state.board.cards).length, 0);
  f.restart();
  f.state.artifacts.marker.revision++;
  assert.equal(authorizeDecisionHttp(f.request(suffix, payload)), true, 'eligible to return an existing receipt');
  assert.throws(() => f.call(suffix, payload), { code: 'revision_conflict' }, 'ineligible for first execution');
  assert.throws(() => authorizeDecisionHttp(f.request(suffix, payload, { ...owner, scopes: [] })), { status: 403 });
  f.state.artifacts.marker.workspaceId = 'foreign';
  assert.throws(() => authorizeDecisionHttp(f.request(suffix, payload)), { status: 404 });
});

test('knowledge is an explicit proposal and separately authorized approval with optimistic supersession', () => {
  const f = fixture();
  const d = f.api('createDecision', {}, sample);
  const propose = `/${d.id}/propose-knowledge`;
  const payload = { expectedRevision: d.revision, text: 'Prefer low glare in dusk garden pilots.' };
  assert.throws(() => f.call(propose, payload), { code: 'knowledge_source_unavailable' });
  const answered = f.call(`/${d.id}/answer`, answer(d));
  payload.expectedRevision = answered.revision;
  const boardBefore = structuredClone(f.state.board);
  const proposed = f.call(propose, payload);
  assert.equal(proposed.state, 'proposed');
  assert.deepEqual(proposed.source, { decisionId: d.id, revision: answered.revision, choiceId: 'matte' });
  const approvePath = x => `/knowledge/${x.id}/approve`;
  const approve = (x, auth = director) => f.call(approvePath(x), { expectedRevision: x.revision }, auth);
  assert.throws(() => approve(proposed, { ...director, scopes: ['workspace:read', 'decision:answer'] }), { status: 403 });
  assert.throws(() => approve(proposed, { ...director, role: 'contributor' }), { status: 403 });
  assert.throws(() => approve(proposed, { ...director, actorType: 'agent' }), { status: 403 });
  f.restart();
  const approved = approve(proposed);
  assert.equal(approved.approvedBy, director.actorId);
  assert.equal(approved.state, 'approved');
  assert.throws(() => approve(proposed), { code: 'revision_conflict' });

  const next = { ...payload, text: 'Prefer low-glare finishes only where visitors can get close.', supersedes: { id: approved.id, revision: approved.revision } };
  const replacement = f.call(propose, next);
  const competing = f.call(propose, next);
  const successor = approve(replacement);
  assert.throws(() => approve(competing), { code: 'revision_conflict' });
  const items = f.call('').knowledge;
  assert.equal(items.find(item => item.id === approved.id).supersededBy, successor.id);
  assert.equal(items.find(item => item.id === approved.id).state, 'superseded');
  assert.deepEqual(f.state.board, boardBefore);
  assert.deepEqual(Object.keys(f.state).sort(), ['approvedDigest', 'artifacts', 'board', 'decisionKnowledge']);
  assert(f.events.every(([type]) => type === 'decision.changed'));
});
