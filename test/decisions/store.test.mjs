import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { authorizeDecisionHttp, decisionHttp, resolveDecisionHttp } from '../../apps/api/decisions/index.mjs';

const connectionString = process.env.RF_DECISIONS_TEST_DB;
test('project store locks concurrent answers, preserves receipts across reconnect, and checks ACL before replay', { skip: !connectionString }, async () => {
  const { default: pg } = await import('pg');
  const { initStore, runDomain, transaction } = await import('../../apps/api/store.mjs');
  const { studio } = await import('../../apps/api/studio.mjs');
  const admin = new pg.Pool({ connectionString });
  const schema = `decision_test_${randomUUID().replaceAll('-', '')}`;
  const poolForSchema = () => new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
  let pool;
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = poolForSchema();
    await initStore(pool);
    const owner = { projectId: 'demo', workspaceId: 'garden', actorId: 'owner', actorType: 'human', role: 'owner',
      scopes: ['workspace:read', 'decision:request', 'decision:answer'] };
    const path = '/internal/projects/demo/decision-inbox';
    const invoke = (method, path, body, key, actor = owner, handler = decisionHttp, fallback) => {
      const matched = resolveDecisionHttp({ method }, new URL(path, 'http://localhost')) ?? fallback;
      if (matched.route?.input) assert.equal(matched.route.input(body), true);
      return transaction(pool, client => runDomain({ ...matched, method, path, actor, body, client, requestId: randomUUID(),
        req: { headers: { 'idempotency-key': key } } }, handler, authorizeDecisionHttp));
    };
    await invoke('POST', '/internal/projects/demo/sample', {}, randomUUID(), owner, studio, { op: 'studioSample', params: { projectId: 'demo' } });
    const list = (actor = owner) => invoke('GET', path, undefined, undefined, actor);
    const [item] = (await list()).groups[0].items;
    const d = item.decision;
    assert.equal(item.canAnswerArtifact, true);
    const answer = (key, actor, choiceId = 'matte') => invoke('POST', `${path}/${d.id}/answer`,
      { expectedRevision: d.revision, choiceId, scope: 'artifact' }, key, actor);
    const keys = [randomUUID(), randomUUID()];
    const outcomes = await Promise.allSettled(keys.map(key => answer(key)));
    const success = outcomes.findIndex(r => r.status === 'fulfilled');
    assert.notEqual(success, -1);
    assert.equal(outcomes[1 - success].reason?.code, 'revision_conflict');

    await pool.end();
    pool = poolForSchema();
    assert.deepEqual(await answer(keys[success]), outcomes[success].value);
    assert.equal((await list()).groups[0].items[0].answer.target.id, 'marker');
    await assert.rejects(answer(keys[success], { ...owner, scopes: ['workspace:read'] }), { status: 403 });
    await assert.rejects(answer(keys[success], { ...owner, role: 'director' }), { status: 403 });
    await assert.rejects(answer(keys[success], owner, 'reflective'), { code: 'idempotency_conflict' });
    const state = await transaction(pool, async client => {
      await client.query("SELECT set_config('rf.workspace','garden',true),set_config('rf.project','demo',true)");
      return (await client.query('SELECT value FROM rf_event ORDER BY seq')).rows.map(row => row.value);
    });
    assert.deepEqual(state.filter(event => event.type === 'decision.changed').map(event => [event.subjectId, event.subjectRevision]), [[d.id, 1], [d.id, 2]]);
  } finally {
    await pool?.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});
