import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { createDurablePi } from '../../apps/planner/index.mjs';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '../../apps/planner/node_modules/@earendil-works/pi-ai/dist/index.js';

const socket = process.env.PI_TEST_SOCKET;
const pgFixture = process.env.PI_TEST_CONTAINER_ADMIN;

test('Pi is disabled by default, including when supplied a transport', async () => {
  const off = createDurablePi({ streamFn: () => assert.fail('unexpected transport') });
  assert.equal(off.enabled, false);
  for (const api of ['enqueue', 'status', 'cancel', 'runNext']) await assert.rejects(off[api](), { code: 'pi_disabled' });
  assert.throws(() => createDurablePi({ enabled: true }), { code: 'invalid_policy' });
});

const output = { changes: [{ kind: 'set_requirement', id: 'req', value: { statement: 'Review the draft.', acceptanceIds: ['ac'] } }],
  sourceIds: ['note'], widget: { type: 'selection', label: 'Review draft', objectIds: ['req'] } };
const success = () => fauxAssistantMessage(JSON.stringify(output));
const seed = (w, p = 'project', actor = 'maker') => ({ workspaceId: w, projectId: p, actorId: actor });
const input = (id) => ({ id, traceId: `trace-${id}`, roomId: 'room', selectedIds: ['req', 'ac', 'note'], prompt: 'Synthetic private prompt' });
const expect = (promise, code) => assert.rejects(promise, { code });

test('real PostgreSQL durable Pi with constrained pinned agent and synthetic transport', { skip: !socket && !pgFixture, timeout: 45_000 }, async (t) => {
  const conn = { host: socket, database: 'postgres', port: 5432, connectionTimeoutMillis: 2000 };
  // Optional TCP profile is only for the disposable loopback DB created by
  // test/sync/run.sh. The runtime pools login as the restricted SQL role.
  let runtimeConfig={...conn,user:'pi_test_runtime'};
  if(pgFixture){
    const url=new URL(pgFixture);
    assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/pi_fixture');
    url.username='pi_test_runtime';runtimeConfig={connectionString:url.href};
  }
  const admin = new pg.Pool(pgFixture?{connectionString:pgFixture}:{ ...conn, user: 'pi_test_admin' });
  const pool = new pg.Pool(runtimeConfig);
  const other = new pg.Pool(runtimeConfig);
  t.after(async () => Promise.all([pool.end(), other.end(), admin.end()]));
  await admin.query(await readFile(new URL('../../apps/planner/pi-schema.sql', import.meta.url), 'utf8'));
  if(!pgFixture)await admin.query('CREATE ROLE pi_test_runtime LOGIN');
  await admin.query(`GRANT SELECT,UPDATE(remaining,admitted) ON rf_pi_budget TO pi_test_runtime;
    GRANT SELECT,INSERT,UPDATE(status,deadline,prompt,fence,charged,code,result) ON rf_pi_invocation TO pi_test_runtime;
    CREATE TABLE membership(w text,p text,a text,room text,PRIMARY KEY(w,p,a,room));
    CREATE TABLE selected(w text,p text,id text,revision int,type text,PRIMARY KEY(w,p,id));
    GRANT SELECT ON membership,selected TO pi_test_runtime;
    -- Row-share locks for test host ACL/revision checks; production grants belong to the host.
    GRANT UPDATE(room) ON membership TO pi_test_runtime;
    GRANT UPDATE(revision) ON selected TO pi_test_runtime;`);

  const authorize = async (c, actor, _action, room) => (await c.query(
    'SELECT 1 FROM membership WHERE w=$1 AND p=$2 AND a=$3 AND room=$4 FOR SHARE',
    [actor.workspaceId, actor.projectId, actor.actorId, room])).rowCount === 1;
  const prepare = async (c, actor, _room, ids) => {
    const rows = (await c.query(`SELECT id,revision,type FROM selected WHERE w=$1 AND p=$2 AND id=ANY($3) FOR SHARE`,
      [actor.workspaceId, actor.projectId, ids])).rows;
    return ids.map((id) => ({ ...rows.find((r) => r.id === id), text: 'Untrusted workshop note', providerSecret: 'never-forward-this' }));
  };
  const create = ({ steps = [], observe = () => {}, ...opts } = {}) => {
    const faux = fauxProvider({ api: 'synthetic-fixed' });
    faux.setResponses(steps);
    const cfg = { enabled: true, pool, model: faux.getModel(), deploymentId: 'synthetic-test', authorize, prepare,
      checkProposal: async () => true, timeoutMs: 1500, maxOutputTokens: 128, ...opts };
    cfg.streamFn = (model, ctx, options) => {
      observe(ctx, options);
      return faux.provider.streamSimple(model, ctx, options);
    };
    return { faux, worker: createDurablePi(cfg) };
  };
  async function workspace(w, policyKey, limit, projects = ['project']) {
    await admin.query('INSERT INTO rf_pi_budget(w,policy_key,allocation,remaining) VALUES($1,$2,$3,$3)', [w, policyKey, limit]);
    for (const p of projects) {
      await admin.query("INSERT INTO membership VALUES($1,$2,'maker','room'),($1,$2,'other','room')", [w, p]);
      await admin.query(`INSERT INTO selected VALUES($1,$2,'req',1,'requirement'),($1,$2,'ac',1,'acceptance_criterion'),($1,$2,'note',1,'note')`, [w, p]);
    }
    return seed(w);
  }
  const remaining = async (w) => (await admin.query('SELECT remaining FROM rf_pi_budget WHERE w=$1', [w])).rows[0].remaining;

  await t.test('scope, policy binding, concurrency, reservation, recovery and validated proposal', async () => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const { worker, faux } = create({ steps: [async () => {
      entered.resolve(); await release.promise;
      return fauxAssistantMessage(fauxToolCall('project_context', {}));
    }, success()], observe(ctx, opts) {
      assert.equal(opts.maxTokens, 128);
      assert.doesNotMatch(JSON.stringify(ctx), /never-forward-this/);
      const tools = ctx.messages.filter((m) => m.role === 'system').flatMap((m) => m.toolsAdded ?? []);
      assert.deepEqual(tools.map((tool) => tool.name), ['project_context']);
    } });
    const { worker: fresh, faux: idle } = create({ pool: other });
    assert.equal(fresh.policyKey, worker.policyKey);
    const principal = await workspace('budget', worker.policyKey, 256, ['project', 'second']);
    const second = seed('budget', 'second');
    await expect(create({ deploymentId: 'unapproved' }).worker.enqueue(principal, input('x')), 'pi_disabled');
    await expect(worker.enqueue(principal, { ...input('x'), model: 'unapproved' }), 'invalid_invocation');
    await expect(worker.enqueue(principal, { ...input('x'), selectedIds: ['req', , 'note'] }), 'invalid_invocation');
    await expect(worker.enqueue(principal, { ...input('x'), roomId: 'outside' }), 'not_found');
    assert.equal((await worker.enqueue(principal, input('first'))).status, 'queued');
    await expect(fresh.enqueue(principal, input('first')), 'conflict');
    await fresh.enqueue(principal, input('fifo'));
    await fresh.enqueue(principal, input('last'));
    await expect(fresh.enqueue(principal, input('overflow')), 'queue_full');
    await fresh.enqueue(second, input('first'));
    const run = worker.runNext(principal);
    try {
      await Promise.race([entered.promise, run.then((r) => assert.fail(`not dispatched: ${r?.code}`))]);
      assert.equal(await fresh.runNext(principal), null);
      assert.equal(await remaining('budget'), 0);
      assert.equal((await fresh.runNext(second)).code, 'budget_exhausted');
      assert.equal((await fresh.status(principal, 'first')).status, 'running');
      await expect(fresh.status(seed('budget', 'project', 'other'), 'first'), 'not_found');
      await expect(fresh.cancel(seed('budget', 'project', 'other'), 'first'), 'not_found');
      assert.equal(idle.state.callCount, 0);
      assert.equal((await pool.query('SELECT * FROM rf_pi_invocation')).rowCount, 0, 'RLS outside transaction');
    } finally { release.resolve(); }
    const resolved = await run;
    assert.equal(resolved.status, 'proposed', resolved.code);
    assert.equal(faux.state.callCount, 2);
    assert.deepEqual(await fresh.status(principal, 'first'), resolved);
    assert.equal(resolved.traceId, 'trace-first');
    assert.equal(resolved.actorId, 'maker');
    assert.deepEqual(resolved.proposal.sourceIds, ['note']);
    assert.deepEqual(resolved.baseRevisions, [{ id: 'req', revision: 1 }, { id: 'ac', revision: 1 }, { id: 'note', revision: 1 }]);
    assert.equal(await remaining('budget'), 256 - resolved.outputTokens);
    assert.equal(await fresh.cancel(principal, 'first'), false);
    assert.equal((await fresh.runNext(principal)).id, 'fifo');
    assert.equal(await admin.query("SELECT 1 FROM rf_pi_invocation WHERE status<>'queued' AND (prompt IS NOT NULL OR fence IS NOT NULL) AND status<>'running'").then((r) => r.rowCount), 0);
    await admin.query("DELETE FROM membership WHERE w='budget' AND a='maker' AND p='project'");
    await expect(fresh.status(principal, 'first'), 'not_found');
  });

  await t.test('cancel queued/running through another pool; noncooperative late success cannot stage or refund', async () => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const aborted = Promise.withResolvers();
    const { worker, faux } = create({ steps: [async (_ctx, opts) => {
      opts.signal.addEventListener('abort', aborted.resolve, { once: true });
      entered.resolve(); await release.promise; return success();
    }] });
    const { worker: fresh } = create({ pool: other });
    const principal = await workspace('cancel', worker.policyKey, 512);
    await worker.enqueue(principal, input('running'));
    await worker.enqueue(principal, input('queued'));
    assert.equal(await fresh.cancel(principal, 'queued'), true);
    assert.equal((await fresh.status(principal, 'queued')).outputTokens, 0);
    assert.equal(await remaining('cancel'), 512);
    const run = worker.runNext(principal);
    try {
      await Promise.race([entered.promise, run.then((r) => assert.fail(`not dispatched: ${r?.code}`))]);
      assert.equal(await fresh.cancel(principal, 'running'), true);
      assert.equal(await fresh.cancel(principal, 'running'), false);
      const terminal = await run;
      assert.equal(terminal.status, 'cancelled');
      assert.equal(terminal.outputTokens, 256);
      assert.equal(terminal.proposal, undefined);
      await aborted.promise;
    } finally { release.resolve(); }
    await sleep(50);
    assert.equal((await fresh.status(principal, 'running')).status, 'cancelled');
    assert.equal(await remaining('cancel'), 256);
    assert.equal(faux.state.callCount, 1);
  });

  await t.test('queue staleness, stale stream, revocation before tool continuation, and invalid server outcomes', async () => {
    const { worker, faux } = create({ steps: [async () => {
      await admin.query("UPDATE selected SET revision=2 WHERE w='validation' AND id='req'");
      return success();
    }, async () => {
      await admin.query("DELETE FROM membership WHERE w='validation' AND a='maker'");
      return fauxAssistantMessage(fauxToolCall('project_context', {}));
    }, fauxAssistantMessage(JSON.stringify({ ...output, sourceIds: ['foreign'] })),
    fauxAssistantMessage(JSON.stringify({ ...output, widget: { ...output.widget, label: '<b>Apply</b>' } })),
    fauxAssistantMessage(JSON.stringify({ ...output, approver: 'owner' })),
    fauxAssistantMessage(fauxToolCall('approve', {})),
    fauxAssistantMessage('', { stopReason: 'error', errorMessage: 'private-provider-error' }), success()], checkProposal: () => false });
    const principal = await workspace('validation', worker.policyKey, 2560);
    await worker.enqueue(principal, input('stream-stale'));
    await worker.enqueue(principal, input('queue-stale'));
    assert.equal((await worker.runNext(principal)).code, 'stale');
    const notSent = await worker.runNext(principal);
    assert.equal(notSent.code, 'stale');
    assert.equal(notSent.outputTokens, 0);
    assert.equal(faux.state.callCount, 1);
    await worker.enqueue(principal, input('revoked'));
    assert.equal((await worker.runNext(principal)).code, 'not_found');
    assert.equal(faux.state.callCount, 2);
    await admin.query("INSERT INTO membership VALUES('validation','project','maker','room')");
    const errors = ['invalid_link', 'invalid_output', 'invalid_output', 'blocked_tool', 'provider_error', 'invalid_link'];
    for (const [i, expected] of errors.entries()) {
      await worker.enqueue(principal, input(`invalid-${i}`));
      const r = await worker.runNext(principal);
      assert.equal(r.code, expected);
      assert.equal(r.proposal, undefined);
      assert.equal(r.outputTokens, 256);
      assert.doesNotMatch(JSON.stringify(r), /private-provider-error|Synthetic private prompt/);
    }
    assert.equal(faux.state.callCount, 8);
    assert.equal(await remaining('validation'), 512);
    assert.deepEqual((await admin.query("SELECT id,revision FROM selected WHERE w='validation' ORDER BY id")).rows,
      [{id: 'ac', revision: 1}, {id: 'note', revision: 1}, {id: 'req', revision: 2}]);
  });

  await t.test('database deadline fences late output even after server validation begins', async () => {
    const cfg = { timeoutMs: 350, queueTtlMs: 800 };
    const { worker, faux } = create({ ...cfg, steps: [success()], async checkProposal(c) {
      await c.query('SELECT pg_sleep(0.44)');
      return true;
    } });
    const { worker: fresh } = create({ ...cfg, pool: other });
    const principal = await workspace('deadline', worker.policyKey, 256);
    await worker.enqueue(principal, input('too-late'));
    const result = await worker.runNext(principal);
    assert.equal(result.code, 'timeout');
    assert.equal(result.outputTokens, 256);
    assert.equal(result.proposal, undefined);
    assert.deepEqual(await fresh.status(principal, 'too-late'), result);
    await expect(fresh.enqueue(principal, input('capacity')), 'budget_exhausted');
    assert.equal(faux.state.callCount, 1);
  });

  await t.test('replacement instances reap persisted abandoned claims and queued TTL without retries', async () => {
    const cfg = { timeoutMs: 100, queueTtlMs: 100 };
    const { worker } = create(cfg);
    const { worker: fresh, faux } = create({ ...cfg, pool: other });
    const principal = await workspace('crashed', worker.policyKey, 256);
    await worker.enqueue(principal, input('abandoned'));
    await worker.enqueue(principal, input('expired'));
    // Persist the exact state left by atomic claim + worker loss. No provider invoked by this fixture.
    await admin.query(`BEGIN; UPDATE rf_pi_budget SET remaining=0 WHERE w='crashed';
      UPDATE rf_pi_invocation SET status='running',prompt=NULL,charged=256,fence=gen_random_uuid(),deadline=clock_timestamp()-interval '1ms'
      WHERE w='crashed' AND id='abandoned';
      UPDATE rf_pi_invocation SET deadline=clock_timestamp()-interval '1ms' WHERE w='crashed' AND id='expired'; COMMIT;`);
    assert.equal(await fresh.runNext(principal), null);
    assert.equal((await fresh.status(principal, 'abandoned')).outputTokens, 256);
    assert.equal((await fresh.status(principal, 'expired')).outputTokens, 0);
    assert.equal((await fresh.status(principal, 'expired')).code, 'timeout');
    assert.equal(faux.state.callCount, 0);
  });
});
