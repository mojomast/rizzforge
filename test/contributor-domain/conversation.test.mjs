import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {test} from 'node:test';
import {runDomain} from '../../apps/api/store.mjs';

// Exercise the domain and the receipt boundary while isolating the Pi scheduler.
const turnModule = new URL('../../apps/api/pi/chat-turns.mjs', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../pi/chat-turns.mjs' && context.parentURL?.endsWith('/contributor/conversation.mjs')) {
      return {url: turnModule, shortCircuit: true};
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url !== turnModule) return next(url, context);
    return {format: 'module', shortCircuit: true, source: `
      export const admitChat = (ctx, input) => ctx.testPi.admit(input, ctx.state.conversation.turn);
      export const admitGoPlan = () => { throw new Error('unexpected plan admission in interview fixture'); };
      export const cancelChat = (ctx, id) => ctx.testPi.cancel(id);
    `};
  },
});
const {authorizeConversation, readConversation, mutateConversation, verifyInterviewSource} =
  await import('../../apps/api/contributor/conversation.mjs');
hooks.deregister();

const actor = (actorId, role = 'contributor', actorType = 'human') => ({actorId, role, actorType, displayName: actorId.toUpperCase(),
  projectId: 'sample_project', workspaceId: 'sample_workspace', scopes: ['workspace:read']});
const owner = actor('owner', 'owner');
const author = actor('ada');
const other = actor('reese');
const now = Date.parse('2026-01-02T03:04:05.000Z');
const failed = (status, code) => ({status, code});

function fixture() {
  let state = {revision: 17, approvedDigest: 'example', snapshots: {example: {revision: 17}}};
  let seq = '0', next = 0;
  const events = [], receipts = new Map();
  const testPi = {admit: () => assert.fail('unexpected chat admission'), cancel: () => assert.fail('unexpected chat cancel')};
  async function request(principal, body, key = `request-key-${++next}`, projectId = principal.projectId) {
    // SQL calls reflect runDomain's reads/writes. It defers all durable writes
    // until after the handler resolves; emulate the JSON isolation of row.value.
    const client = {async query(sql, args) {
      if (/^(SELECT set_config|INSERT INTO rf_project|DELETE FROM rf_)/.test(sql)) return {rows: []};
      if (sql.startsWith('SELECT value,seq')) {
        assert.equal(sql.includes('FOR UPDATE'), body !== undefined);
        return {rows: [{value: structuredClone(state), seq}]};
      }
      if (sql.startsWith('SELECT extract')) return {rows: [{ms: now}]};
      if (sql.startsWith('SELECT digest,result')) return {rows: [receipts.get(JSON.stringify(args))].filter(Boolean)};
      if (sql.startsWith('UPDATE rf_project')) [state, seq] = [structuredClone(args[2]), args[3]];
      else if (sql.startsWith('INSERT INTO rf_event')) events.push(structuredClone(args[3]));
      else if (sql.startsWith('INSERT INTO rf_receipt')) receipts.set(JSON.stringify(args.slice(0, 5)),
        {digest: args[5], result: structuredClone(args[6])});
      else assert.fail('unexpected query');
      return {rows: []};
    }};
    const method = body === undefined ? 'GET' : 'POST';
    return runDomain({actor: principal, client, method, params: {projectId}, path: `/internal/projects/${projectId}/conversation${body === undefined ? '' : '/action'}`,
      body, requestId: 'example-request', req: {headers: {'idempotency-key': key}}, testPi},
    body === undefined ? readConversation : mutateConversation, authorizeConversation);
  }
  return {request, events, testPi, state: () => structuredClone(state)};
}

test('read is inert, writes are closed and server-authored, authorization precedes receipt replay', async () => {
  const f = fixture();
  const viewer = actor('ada', 'observer');
  assert.deepEqual(await f.request(viewer), {revision: 1, messages: [], interview: null, turn: null,
    capabilities: {post: false, facilitate: false}});
  assert.equal(f.state().conversation, undefined);
  for (const input of [null, [], {kind: 'constructor'}, {kind: 'post', text: '  '},
    {kind: 'post', text: 'bad\u0000'}, {kind: 'post', text: 'bad\uD800'}, {kind: 'post', text: 'x'.repeat(4001)},
    {kind: 'post', text: 'hello', at: 'yesterday'}, {kind: 'post', text: 'hello', authorId: 'owner'},
    {kind: 'post', text: 'hello', sourceIds: []}, {kind: 'start', template: 'arbitrary', topic: 'path'}]) {
    await assert.rejects(f.request(owner, input), failed(422, 'invalid_fields'));
  }
  await assert.rejects(f.request(author, undefined, undefined, 'another_project'), failed(404, 'not_found'));
  await assert.rejects(f.request(actor('svc', 'contributor', 'agent')), failed(403, 'human_session_required'));
  const body = {kind: 'post', text: '  A path for all visitors  🌱  '};
  const posted = await f.request(author, body, 'same-post');
  assert.deepEqual(await f.request(author, body, 'same-post'), posted);
  await assert.rejects(f.request(viewer, body, 'same-post'), failed(403, 'editor_required'));
  await assert.rejects(f.request(author, {...body, text: 'different'}, 'same-post'), failed(409, 'idempotency_conflict'));
  const {id, ...message} = posted.messages[0];
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(message, {seq: 1, authorId: 'ada', authorName: 'ADA', kind: 'team',
    text: 'A path for all visitors  🌱', at: new Date(now).toISOString(), sourceIds: []});
  const start = {kind: 'start', template: 'design', topic: 'Garden route'};
  await f.request(owner, start, 'same-start');
  await assert.rejects(f.request(actor('owner'), start, 'same-start'), failed(403, 'facilitator_required'));
  assert.deepEqual(f.events.map(e => [e.type, e.subjectId, e.subjectRevision]), [
    ['artifact.updated', 'conversation', 2], ['artifact.updated', 'conversation', 3],
  ]);
  assert.equal(f.state().revision, 17);
});

test('interview selects current revisions explicitly, preserves corrected sources past the thread window, and stages only', async () => {
  const f = fixture();
  const start = {kind: 'start', template: 'design', topic: 'Garden route'};
  let {interview: i} = await f.request(owner, start);
  await assert.rejects(f.request(owner, start), failed(409, 'interview_active'));
  const initialQuestionId = i.question.id;
  const answer = (principal, text, expectedRevision = 0) => f.request(principal,
    {kind: 'answer', questionId: i.question.id, expectedRevision, text});
  const advance = (answerIds, expectedRevision = i.revision, principal = owner) => f.request(principal,
    {kind: 'advance', expectedRevision, questionId: i.question.id, answerIds});
  ({interview: i} = await answer(author, 'Old answer'));
  const old = i.answers[0].id, oldInterviewRevision = i.revision;
  ({interview: i} = await answer(other, 'Not sure'));
  await assert.rejects(answer(author, 'Stale own write'), failed(409, 'stale_revision'));
  ({interview: i} = await answer(author, 'Quiet paths', 1));
  const current = i.answers.find(a => a.actorId === author.actorId);
  assert.notEqual(current.id, old);
  assert.equal(current.revision, 2);
  await assert.rejects(advance([old]), failed(409, 'stale_answer'));
  await assert.rejects(advance([current.id], oldInterviewRevision), failed(409, 'stale_revision'));
  await assert.rejects(advance([current.id], i.revision, author), failed(403, 'facilitator_required'));
  await assert.rejects(advance([current.id, current.id]), failed(422, 'invalid_fields'));
  await assert.rejects(advance([]), failed(422, 'invalid_fields'));
  ({interview: i} = await advance([current.id]));
  await assert.rejects(f.request(author, {kind: 'answer', questionId: initialQuestionId, expectedRevision: 2, text: 'Later'}),
    failed(409, 'stale_question'));
  ({interview: i} = await answer(other, 'Skip'));
  ({interview: i} = await advance([i.answers[0].id]));
  ({interview: i} = await answer(other, 'Walk the path without missing markers'));
  ({interview: i} = await advance([i.answers[0].id]));
  assert.equal(i.state, 'review_recap');
  assert.match(i.recap, /Quiet paths/);
  assert.doesNotMatch(i.recap, /Old answer|Not sure/);
  assert.ok(i.sourceIds.includes(current.id));
  assert.ok(!i.sourceIds.includes(old));
  const recapId = i.sourceIds.at(-1), recapRevision = i.revision;
  ({interview: i} = await f.request(owner, {kind: 'correct', expectedRevision: i.revision, text: 'Mark a quiet, walkable garden path.'}));
  assert.notEqual(i.sourceIds.at(-1), recapId);
  await assert.rejects(f.request(owner, {kind: 'stage', expectedRevision: recapRevision}), failed(409, 'stale_revision'));
  ({interview: i} = await f.request(owner, {kind: 'stage', expectedRevision: i.revision}));
  assert.equal(i.state, 'complete');
  const p = f.state().proposals[i.proposalId];
  assert.deepEqual(p, {id: i.proposalId, revision: 1, state: 'open', baseRevisions: [], sourceIds: i.sourceIds,
    changes: [{type: 'add_requirement', title: 'Garden route', text: i.recap, sourceIds: i.sourceIds, sourceKind: 'interview',
      sourceId: i.id, sourceRevision: i.revision}]});
  assert.equal(f.state().artifacts, undefined);
  assert.equal(f.state().revision, 17);
  assert.deepEqual(f.state().snapshots, {example: {revision: 17}});
  assert.deepEqual(verifyInterviewSource(f.state(), p, p.changes[0]), {actorId: 'owner', at: new Date(now).toISOString(), revision: i.revision});
  await assert.rejects(f.request(owner, {kind: 'correct', expectedRevision: i.revision, text: 'Alter reviewed history'}),
    failed(409, 'recap_not_in_review'));
  await f.request(owner, {...start, template: 'decision'});
  for (let n = 0; n < 102; n++) await f.request(other, {kind: 'post', text: `Maintenance note ${n}`});
  const view = await f.request(other);
  assert.equal(view.messages.length, 100);
  assert.equal(view.messages[0].text, 'Maintenance note 2');
  assert.equal(view.messages.at(-1).seq - view.messages[0].seq, 99);
  const history = f.state().conversation.history[0];
  assert.equal(history.questions[0].answers[0].message.id, old);
  assert.equal(history.questions[0].answers[0].message.text, 'Old answer');
  assert.equal(history.recaps[0].id, recapId);
  assert.equal(verifyInterviewSource(f.state(), p, p.changes[0]).revision, i.revision);
  for (const change of [{sourceRevision: i.revision + 1}, {sourceIds: []}, {text: 'Changed'}]) {
    assert.throws(() => verifyInterviewSource(f.state(), p, {...p.changes[0], ...change}), failed(409, 'stale_interview_source'));
  }
});

test('only explicit ask/cancel delegate to Pi, using the server-authored ask ID', async () => {
  const f = fixture();
  let lastInput;
  f.testPi.admit = (input, prior) => {
    if (prior?.state === 'queued') throw Object.assign(new Error('turn_active'), failed(409, 'turn_active'));
    if (input.text === 'Unavailable') throw Object.assign(new Error('pi_unavailable'), failed(503, 'pi_unavailable'));
    lastInput = input;
    return {id: 'turn1', state: 'queued', reason: null, modelId: 'local-test', privateField: 'not exposed'};
  };
  f.testPi.cancel = id => ({id, state: 'canceled', reason: 'user_canceled', modelId: 'local-test'});
  await assert.rejects(f.request(author, {kind: 'ask', text: 'Unavailable'}), failed(503, 'pi_unavailable'));
  assert.equal(f.state().conversation, undefined);
  const asked = await f.request(author, {kind: 'ask', text: '  Clarify the next step  '}, 'ask-once');
  assert.deepEqual(lastInput, {text: 'Clarify the next step', sourceIds: [asked.messages[0].id]});
  assert.deepEqual(await f.request(author, {kind: 'ask', text: '  Clarify the next step  '}, 'ask-once'), asked);
  assert.equal(asked.messages[0].kind, 'ask');
  assert.deepEqual(asked.turn, {id: 'turn1', state: 'queued', reason: null, modelId: 'local-test'});
  await assert.rejects(f.request(author, {kind: 'ask', text: 'Another question'}), failed(409, 'turn_active'));
  assert.equal(f.state().conversation.messages.length, 1);
  await assert.rejects(f.request(author, {kind: 'cancel', turnId: 'turn2'}), failed(409, 'stale_turn'));
  const canceled = await f.request(author, {kind: 'cancel', turnId: 'turn1'});
  assert.equal(canceled.turn.state, 'canceled');
  assert.equal(f.state().conversation.turn.state, 'canceled');
  assert.deepEqual(await f.request(other), {...canceled, capabilities: {post: true, facilitate: false}});
});

test('per-actor answer history is capped without consuming everyone else’s budget', async () => {
  const f = fixture();
  const {interview: {question}} = await f.request(owner, {kind: 'start', template: 'decision', topic: 'Route signage'});
  const answer = (principal, expectedRevision) => f.request(principal,
    {kind: 'answer', text: `Version ${expectedRevision + 1}`, questionId: question.id, expectedRevision});
  for (let n = 0; n < 8; n++) await answer(author, n);
  await assert.rejects(answer(author, 8), failed(422, 'interview_capacity'));
  const {interview} = await answer(other, 0);
  assert.deepEqual(interview.answers.map(a => [a.actorId, a.revision]), [['ada', 8], ['reese', 1]]);
  assert.equal(f.state().conversation.interview.questions[0].answers.length, 9);
});
