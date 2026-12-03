import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { hash, secret, one, transcript } from '../../apps/api/identity/common.mjs';
import { authenticate } from '../../apps/api/identity/session.mjs';
import { initStore, runDomain, scope, transaction } from '../../apps/api/store.mjs';
import { initPiSettings } from '../../apps/api/pi/settings.mjs';
import { initPiJobs, piJobs } from '../../apps/api/pi/jobs.mjs';
import { admitChat, cancelChat, initChatTurns, startChatScheduler } from '../../apps/api/pi/chat-turns.mjs';
import { runTestWorker } from '../../apps/api/pi/test-client.mjs';
import { SOCKET_PATH } from '../../apps/planner/test-worker/protocol.mjs';
import { workerChat } from '../../apps/planner/test-worker/chat.mjs';
import { chatResult } from '../../apps/planner/test-worker/chat-protocol.mjs';
import { suggestCanvasRequest } from '../../apps/planner/test-worker/chat-canvas.mjs';

const project = 'paper-garden', workspace = 'garden-workshop';
const actors = ['owner', 'director', 'contributor', 'reviewer'];
const signal = () => new AbortController().signal;

test('the chat branch admits only closed synthetic pairs and gates its sole faux stream', async () => {
  const input = { type: 'chat', providerId: 'atlas-test', modelId: 'atlas-precise-v1', text: 'Synthetic ask' };
  let gates = 0;
  const actual = await workerChat(input, signal(), () => { gates++; });
  assert.match(actual.text, /^PI sandbox \(Atlas Precise\)/);
  assert.equal(Object.hasOwn(actual, 'canvasRequest'), false);
  assert.equal(gates, 1);
  const gate = () => { assert.fail('unauthorized invocation reached the gate'); };
  await assert.rejects(workerChat({ ...input, tools: [] }, signal(), gate), { code: 'invalid_invocation' });
  await assert.rejects(workerChat({ ...input, modelId: 'cedar-planner-v1' }, signal(), gate), { code: 'pi_model_unavailable' });
});

test('V3: typed canvas suggestions are exact bounded asks, not model-authored commands', async () => {
  const providerId = 'atlas-test', modelId = 'atlas-small-v1';
  const ask = 'add note: Review the paper prototype';
  const result = await workerChat({ type: 'chat', providerId, modelId, text: ask }, signal(), () => {});
  assert.equal(result.canvasRequest, ask);
  assert.match(result.text, /Review this canvas suggestion/);
  for (const request of ['arrange map', 'pin path_1', 'label marker: Ready for review', 'move node path_1 to 30, 40',
    'resize marker to 160x90', 'arrow A to B: Before', 'group A as kickoff', 'undo', 'propose A depends_on B']) {
    assert.equal(suggestCanvasRequest(request), request);
  }
  for (const request of ['add note: <img>', 'add note: https://example.invalid', 'add note: a\nremove marker',
    'add note: a\u202eb', 'add note: '+ 'x'.repeat(1200), 'pin node/other', 'arrange map then undo',
    'move node A to 100001, 1', 'resize A to 0x90', 'arrow A to A', 'propose A unknown B', 'export canvas']) {
    assert.equal(suggestCanvasRequest(request), undefined);
    assert.throws(() => chatResult({ ...result, canvasRequest: request }, providerId, modelId, request), { code: 'invalid_output' });
  }
  assert.throws(() => chatResult(result, providerId, modelId, 'Please check the prototype'), { code: 'invalid_output' });
  assert.throws(() => chatResult({ ...result, canvasRequest: 'arrange map' }, providerId, modelId, ask), { code: 'invalid_output' });
  assert.throws(() => chatResult({ ...result, canvasRequest: { kind: 'add' } }, providerId, modelId, ask), { code: 'invalid_output' });
  assert.throws(() => chatResult({ ...result, expectedRevision: 1 }, providerId, modelId, ask), { code: 'invalid_output' });
});

const url = process.env.RF_CHAT_TEST_DATABASE_URL;
test('V3 disposable PG and real socket: durable preview-only chat, authority/config fences, shared budget and PR4 parity',
  { skip: !url, timeout: 35_000 }, async t => {
    const schema = `chat_${randomUUID().replaceAll('-', '')}`;
    const admin = new pg.Pool({ connectionString: url });
    await admin.query(`DO $$ BEGIN CREATE ROLE rizzforge NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    await admin.query(`CREATE SCHEMA ${schema}; GRANT USAGE ON SCHEMA ${schema} TO rizzforge`);
    const migrations = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
    // Distinct, non-owner application role (no RLS bypass). Test URL is for an
    // isolated disposable PG instance with a role allowed to SET ROLE.
    const runtime = new pg.Pool({ connectionString: url, options: `-c search_path=${schema} -c role=rizzforge` });
    let stop, worker;
    t.after(async () => {
      stop?.();
      if (worker?.exitCode === null) { const ended = once(worker, 'exit'); worker.kill(); await ended; }
      await runtime.end();
      await migrations.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
      delete process.env.MIGRATION_DATABASE_URL;
      delete process.env.RIZZFORGE_PI_WORKER;
    });
    process.env.MIGRATION_DATABASE_URL = 'test-migrations';
    await migrations.query(await readFile(new URL('../../apps/api/identity/schema.sql', import.meta.url), 'utf8'));
    await migrations.query('GRANT SELECT,UPDATE ON identity_installation,identity_projects,identity_actors,identity_devices,identity_credentials TO rizzforge');
    await initStore(migrations);
    await initPiSettings(migrations);
    await initPiJobs(migrations);
    await initChatTurns(migrations);
    await migrations.query('ALTER TABLE rf_pi_chat_turn DROP COLUMN demo_canvas_request'); // prior queue schema
    await initChatTurns(migrations);
    const tokens = Object.fromEntries(actors.map(role => [role, secret()]));
    await migrations.query(`INSERT INTO identity_workspaces VALUES($1,'Workshop');`, [workspace]);
    await migrations.query(`INSERT INTO identity_projects VALUES($1,$2,'Garden');`, [project, workspace]);
    for (const role of actors) {
      await migrations.query(`INSERT INTO identity_actors VALUES($1,$2,$3,$1,'human',$1)`, [role, workspace, project]);
      await migrations.query(`INSERT INTO identity_devices(id,workspace_id,actor_id,activated_at) VALUES($1,$2,$3,now())`, [role + '-device', workspace, role]);
      await migrations.query(`INSERT INTO identity_credentials VALUES($1,$2,$3,'human',now()+interval '1 hour')`, [hash(tokens[role]), workspace, role + '-device']);
    }
    await migrations.query(`INSERT INTO identity_installation(fingerprint,owner_id) VALUES('fixture','owner')`);
    const context = { actor: { workspaceId: workspace, projectId: project }, params: {} };
    const scoped = fn => transaction(runtime, async c => { await scope({ ...context, client: c }); return fn(c); });
    const req = (role, body, fn) => transaction(runtime, async client => {
      const ctx = { ...context, client, req: { headers: { cookie: `rizzforge_session=${tokens[role]}`,
        'x-csrf-token': hash(transcript('rizzforge-local-csrf-v1', tokens[role])), 'idempotency-key': randomUUID() } },
      path: '/conversation/action', method: 'POST', requestId: randomUUID(), body };
      ctx.actor = await authenticate(ctx);
      return runDomain(ctx, fn);
    });
    const write = fn => req('owner', {}, ({ state }) => { fn(state); return {}; });
    const read = () => scoped(async c => (await one(c, 'SELECT value,seq FROM rf_project')).value.conversation);
    const balance = () => scoped(c => one(c, 'SELECT remaining,pending FROM rf_pi_test_wallet'));
    const ask = (role = 'contributor', text = 'How should we validate a paper prototype?') => req(role, { kind: 'ask', text }, async ctx => {
      const c = ctx.state.conversation;
      const id = randomUUID();
      c.messages = [...c.messages, { id, seq: (c.messages.at(-1)?.seq ?? 0) + 1, authorId: role, authorName: role,
        kind: 'ask', text, at: new Date(ctx.now).toISOString(), sourceIds: [] }].slice(-100);
      c.turn = await admitChat(ctx, { text: c.messages.at(-1).text, sourceIds: [id] });
      ctx.emit('artifact.updated', 'conversation', ++c.revision);
      return c.turn;
    });
    const cancel = (turn, role = 'contributor') => req(role, { kind: 'cancel' }, async ctx => {
      const c = ctx.state.conversation;
      c.turn = await cancelChat(ctx, turn.id);
      ctx.emit('artifact.updated', 'conversation', ++c.revision);
      return c.turn;
    });
    const waitFor = async fn => {
      for (let i = 0; i < 250; ++i) { const value = await fn(); if (value) return value; await sleep(20); }
      assert.fail('bounded scheduler wait expired');
    };
    const terminal = async () => waitFor(async () => { const c = await read(); return c.turn.state !== 'queued' && c; });
    const setMode = mode => scoped(c => c.query(`UPDATE rf_pi_settings SET mode=$1,revision=revision+1,
      active_profile_id=CASE WHEN $1='test' THEN 'cedar' ELSE NULL END`, [mode]));

    await write(s => { s.conversation = { revision: 1, messages: [], interview: null, turn: null }; });
    await assert.rejects(ask('reviewer'), { code: 'contributor_required' });
    const demo = await ask();
    assert.equal(demo.modelId, 'local-demo');
    assert.equal(await balance(), undefined);
    assert.equal((await read()).turn.state, 'queued');
    assert.equal((await runtime.query('SELECT * FROM rf_pi_chat_turn')).rowCount, 0);
    await assert.rejects(ask('director'), { code: 'turn_active' });
    stop = startChatScheduler(runtime);
    const done = await terminal();
    assert.equal(done.turn.state, 'completed');
    assert.match(done.messages.at(-1).text, /^Local demo \(no provider\)/);
    assert.deepEqual(done.messages.at(-1).sourceIds, [done.messages.at(-2).id]);
    assert.equal(Object.hasOwn(done.messages.at(-1), 'canvasRequest'), false);
    const event = await scoped(c => one(c, 'SELECT value FROM rf_event ORDER BY seq DESC LIMIT 1'));
    assert.deepEqual([event.value.type, event.value.subjectId, event.value.subjectRevision], ['artifact.updated', 'conversation', done.revision]);
    assert.equal(await balance(), undefined);
    const canvas = () => scoped(c => one(c, `SELECT value->'canvas' AS canvas,value->'fixture' AS fixture FROM rf_project`));
    const demoAsk = 'add note: A paper prototype';
    await ask('contributor', demoAsk);
    const demoSuggestion = (await terminal()).messages.at(-1);
    assert.equal(demoSuggestion.canvasRequest, demoAsk);
    assert.equal(demoSuggestion.authorName, 'Pi local demo');
    assert.deepEqual(await canvas(), { canvas: null, fixture: null });
    assert.equal(await balance(), undefined);
    stop();

    await setMode('disabled');
    await assert.rejects(ask(), { code: 'pi_disabled' });
    await scoped(c => c.query(`INSERT INTO rf_pi_profile VALUES($1,'cedar',1,'cedar-test','cedar-planner-v1',0,false,false)`, [workspace]));
    await setMode('test');
    await assert.rejects(ask(), { code: 'pi_worker_unavailable' });
    process.env.RIZZFORGE_PI_WORKER = 'socket';
    const canceled = await ask();
    assert.deepEqual(await balance(), { remaining: 7168, pending: 1 });
    await write(s => {
      s.artifacts = { req: { id: 'req', revision: 1, type: 'requirement' }, check: { id: 'check', revision: 1, type: 'acceptance' } };
    });
    const { revision } = await scoped(c => one(c, 'SELECT revision FROM rf_pi_settings'));
    const pr4 = await req('owner', { expectedRevision: Number(revision), selected: [{ id: 'req', revision: 1 }, { id: 'check', revision: 1 }],
      prompt: 'Review the synthetic requirement.' }, ctx => piJobs({ ...ctx, op: 'piCreateJob' }));
    assert.deepEqual(await balance(), { remaining: 6144, pending: 2 });
    await req('owner', { expectedRevision: pr4.revision }, ctx => piJobs({ ...ctx, op: 'piCancelJob', params: { invocationId: pr4.id } }));
    assert.deepEqual(await balance(), { remaining: 7168, pending: 1 });
    assert.equal((await cancel(canceled)).state, 'canceled');
    assert.deepEqual(await balance(), { remaining: 8192, pending: 0 });
    const stale = await ask('director');
    await setMode('disabled');
    stop = startChatScheduler(runtime);
    assert.deepEqual((await terminal()).turn, { ...stale, state: 'failed', reason: 'pi_config_changed' });
    assert.deepEqual(await balance(), { remaining: 8192, pending: 0 });

    // Avoid modifying an existing installation's socket.
    await assert.rejects(stat(SOCKET_PATH), { code: 'ENOENT' });
    await mkdir(dirname(SOCKET_PATH), { recursive: true });
    worker = spawn(process.execPath, ['apps/planner/test-worker/server.mjs'], {
      env: { RIZZFORGE_PI_TEST_TURN_DELAY_MS: '700' }, stdio: 'ignore',
    });
    await waitFor(() => stat(SOCKET_PATH).catch(() => false));
    await setMode('test');
    await write(s => {
      s.conversation.messages = Array.from({ length: 100 }, (_, n) => ({ ...done.messages[0], id: randomUUID(), seq: n + 10 }));
    });
    const turn = await ask('director');
    assert.equal(turn.modelId, 'cedar-planner-v1');
    const launched = () => scoped(c => one(c, 'SELECT permitted FROM rf_pi_chat_turn WHERE permitted'));
    await waitFor(launched);
    assert.deepEqual((await read()).turn, turn); // no intermediate conversation mutation
    const completed = await terminal();
    assert.equal(completed.turn.state, 'completed');
    assert.equal(completed.messages.length, 100);
    assert.equal(completed.messages.at(-1).seq, 111);
    assert.match(completed.messages.at(-1).text, /Cedar Planner/);
    assert.equal(Object.hasOwn(completed.messages.at(-1), 'canvasRequest'), false);
    assert.deepEqual(await balance(), { remaining: 8192 - 27, pending: 0 });

    const runningCanceled = await ask('director', 'arrange map');
    await waitFor(launched);
    assert.equal((await cancel(runningCanceled, 'director')).state, 'canceled');
    assert.deepEqual(await balance(), { remaining: 8192 - 27 - 1024, pending: 0 });
    await ask('director', 'pin synthetic_node');
    await waitFor(launched);
    assert.equal((await read()).messages.filter(m => m.kind === 'pi').length, 1);
    await write(s => { s.conversation.interview = { id: randomUUID(), revision: 1, state: 'awaiting_answer' }; });
    assert.equal((await terminal()).turn.reason, 'turn_superseded');
    assert.deepEqual(await balance(), { remaining: 8192 - 27 - 2048, pending: 0 });
    await assert.rejects(ask('director'), { code: 'interview_active' });
    await write(s => { s.conversation.interview = null; });

    await ask();
    await waitFor(launched);
    await migrations.query(`UPDATE identity_credentials SET expires_at=clock_timestamp() WHERE token_hash=$1`, [hash(tokens.contributor)]);
    assert.equal((await terminal()).turn.reason, 'authority_changed');
    assert.deepEqual(await balance(), { remaining: 8192 - 27 - 3072, pending: 0 });
    await ask('director');
    await waitFor(launched);
    stop(); // persisted handoff survives coordinator shutdown
    stop = startChatScheduler(runtime);
    assert.equal((await terminal()).turn.reason, 'worker_restarted');
    assert.deepEqual(await balance(), { remaining: 8192 - 27 - 4096, pending: 0 });

    const sandboxAsk = 'label marker: Ready for review';
    await ask('director', sandboxAsk);
    const suggestion = await terminal();
    assert.equal(suggestion.turn.state, 'completed');
    assert.equal(suggestion.messages.at(-1).authorName, 'Pi sandbox');
    assert.equal(suggestion.messages.at(-1).canvasRequest, sandboxAsk);
    assert.deepEqual(suggestion.messages.at(-1).sourceIds, [suggestion.messages.at(-2).id]);
    assert.deepEqual(await canvas(), { canvas: null, fixture: null }); // marker lookup belongs to preview

    // The original, unchanged PR4 coordinator client still speaks its distinct
    // proposal protocol and gets two independently gated turns on this socket.
    let turns = 0;
    const proposal = await runTestWorker({ providerId: 'atlas-test', modelId: 'atlas-small-v1', selection: [
      { id: 'req', type: 'requirement', revision: 1, title: 'Prototype', text: 'Keep the paper dry.' },
      { id: 'check', type: 'acceptance_criterion', revision: 1, title: 'Check', text: 'Inspect the prototype.' },
    ], request: { prompt: 'Review this prototype.', locale: 'en' }, signal: signal(), beforeTurn: () => { turns++; } });
    assert.equal(turns, 2);
    assert.equal(proposal.candidate.changes[0].kind, 'set_requirement');
  });
