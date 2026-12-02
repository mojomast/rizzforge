import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { get } from 'node:http';
import test from 'node:test';
import { issueCredential } from '../../apps/api/identity/session.mjs';
import { transaction } from '../../apps/api/store.mjs';
import { enabled, replay, workflow } from './fixture.mjs';

// Setup is single-use. Seed only the second identity, using the production
// credential writer; its domain state is then produced entirely through HTTP.
async function otherTenant(f) {
  const actor = { actorId: randomUUID(), workspaceId: randomUUID(), projectId: randomUUID(), deviceId: randomUUID(),
    actorType: 'human', role: 'owner', displayName: 'Second owner' };
  const { workspaceId, projectId, actorId, deviceId, displayName } = actor;
  const result = await transaction(f.pool, async client => {
    await client.query('INSERT INTO identity_workspaces VALUES ($1,$2)', [workspaceId, 'Second workspace']);
    await client.query('INSERT INTO identity_projects VALUES ($1,$2,$3)', [projectId, workspaceId, 'Other garden']);
    await client.query("INSERT INTO identity_actors VALUES ($1,$2,$3,$4,'human','owner')", [actorId, workspaceId, projectId, displayName]);
    await client.query('INSERT INTO identity_devices (id,workspace_id,actor_id,activated_at) VALUES ($1,$2,$3,clock_timestamp())',
      [deviceId, workspaceId, actorId]);
    return issueCredential({ client }, actor);
  });
  return { ...actor, client: f.clients.human({ ...result, headers: { getSetCookie: () => [result.headers['Set-Cookie']] } }) };
}

test('alternating tenants on one HTTP pool backend isolates artifacts, inbox, receipts and SSE', { skip: !enabled }, async t => {
  const f = await workflow(t);
  const second = await otherTenant(f);
  const { owner, internal, api, view } = f;
  const otherInternal = `/internal/projects/${second.projectId}`, otherApi = `/api/v1/projects/${second.projectId}`;
  const serverPids = async () => (await f.pool.query('SELECT pid FROM pg_stat_activity WHERE application_name=$1 ORDER BY pid', [f.schema])).rows;
  const pids = await serverPids();
  assert.equal(pids.length, 1, 'serialized HTTP requests start with one PostgreSQL backend');
  await f.seed();
  await second.client.expect('seed same named fixtures in second tenant', 201, `${otherInternal}/sample`, {});
  const key = randomUUID();
  const firstView = await view();
  const otherView = () => second.client.expect('read second Studio', 200, `${otherInternal}/view`);
  const secondView = await otherView();
  const body = { expectedRevision: firstView.revision, title: 'Tenant-specific note', text: 'First fixture text' };
  const a = await owner.expect('create first note', 201, `${internal}/notes`, body, { key });
  const b = await second.client.expect('same key in second tenant is independent', 201, `${otherInternal}/notes`,
    { ...body, text: 'Second fixture text' }, { key });
  assert.notEqual(a.id, b.id);
  await second.client.expect('deny replay against foreign project', 404, `${internal}/notes`, body, { key, code: 'project_not_found' });
  await second.client.expect('deny foreign artifact under own project', 404, `${otherApi}/artifacts/${a.id}`, undefined, { code: 'not_found' });
  await owner.expect('deny foreign artifact under foreign project', 404, `${otherApi}/artifacts/${b.id}`, undefined, { code: 'project_not_found' });
  assert.equal((await owner.expect('read first overlapping artifact ID', 200, `${api}/artifacts/marker`)).content.author, firstView.artifacts.find(a => a.id === 'marker').content.author);
  assert.equal((await second.client.expect('read second overlapping artifact ID', 200, `${otherApi}/artifacts/marker`)).content.author, second.actorId);
  const inbox = (client, path) => client.expect('read project inbox', 200, `${path}/decision-inbox`);
  const x = (await inbox(owner, internal)).groups[0], y = (await inbox(second.client, otherInternal)).groups[0];
  assert.notEqual(x.id, y.id);
  assert.notEqual(x.items[0].decision.id, y.items[0].decision.id);
  await second.client.expect('deny foreign decision under own project', 404,
    `${otherInternal}/decision-inbox/${x.items[0].decision.id}/snooze`,
    { expectedRevision: 1, until: new Date(Date.now() + 60_000).toISOString() }, { code: 'not_found' });
  const denial = async (label, status, code, path, value, headers) => {
    const response = await owner.request(label, path, value, { headers });
    assert.equal(response.status, status, label);
    assert.equal((await response.json()).code, code, label);
  };
  // Fetch normalizes Host; use an explicit HTTP request to test the boundary.
  const host = await new Promise((resolve, reject) => {
    const req = get(f.origin + '/readyz', { headers: { host: 'invalid.example' }, signal: AbortSignal.timeout(5000) }, res => {
      res.resume(); resolve(res.statusCode);
    });
    req.once('error', reject);
  });
  assert.equal(host, 403);
  const csrf = await f.missingCsrf(`${internal}/notes`, body, key);
  assert.equal(csrf.status, 403);
  assert.equal((await csrf.json()).code, 'invalid_csrf');
  await denial('reject mismatched Origin', 403, 'origin_mismatch', `${internal}/notes`, body, { origin: 'http://invalid.example' });
  assert.deepEqual(await owner.expect('first note receipt after tenant switch', 201, `${internal}/notes`, body, { key }), a);
  assert.deepEqual(await serverPids(), pids, 'alternating HTTP identities reused the original database backend');
  const wrongStream = await second.client.request('deny foreign SSE', `${api}/events`);
  assert.equal(wrongStream.status, 404);
  await wrongStream.body.cancel();
  const first = await replay(owner, `${api}/events`, firstView.watermark, (await view()).watermark);
  const other = await replay(second.client, `${otherApi}/events`, secondView.watermark, (await otherView()).watermark);
  for (const [events, workspaceId, projectId, artifact] of [[first, f.workspaceId, f.projectId, a], [other, second.workspaceId, second.projectId, b]]) {
    assert.deepEqual(events.map(e => [e.workspaceId, e.projectId, e.subjectId]), [[workspaceId, projectId, artifact.id]]);
  }

  // A separate max-one connection tests the RLS policy itself with queries
  // that deliberately omit WHERE predicates, including after a rollback.
  const inspect = (w, p, rollback = false) => transaction(f.pool, async client => {
    if (w) await client.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)", [w, p]);
    const data = {};
    for (const table of ['rf_project', 'rf_event', 'rf_receipt']) data[table] = (await client.query(`SELECT DISTINCT w,p FROM ${table}`)).rows;
    const { pid } = (await client.query('SELECT pg_backend_pid() AS pid')).rows[0];
    if (rollback) throw Object.assign(Error('synthetic rollback'), { pid });
    return { data, pid };
  });
  const rlsA = await inspect(f.workspaceId, f.projectId);
  for (const rows of Object.values(rlsA.data)) assert.deepEqual(rows, [{ w: f.workspaceId, p: f.projectId }]);
  const rlsB = await inspect(second.workspaceId, second.projectId);
  for (const rows of Object.values(rlsB.data)) assert.deepEqual(rows, [{ w: second.workspaceId, p: second.projectId }]);
  assert.equal(rlsA.pid, rlsB.pid);
  await assert.rejects(inspect(f.workspaceId, f.projectId, true), { message: 'synthetic rollback', pid: rlsA.pid });
  for (const [w, p] of [[undefined, undefined], [second.workspaceId, f.projectId], [f.workspaceId, second.projectId]]) {
    const result = await inspect(w, p);
    assert.equal(result.pid, rlsA.pid);
    for (const rows of Object.values(result.data)) assert.deepEqual(rows, []);
  }
});
