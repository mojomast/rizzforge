import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import pg from 'pg';
import { initIdentity, authenticate } from '../../apps/api/identity/index.mjs';
import { hash, secret, transcript } from '../../apps/api/identity/common.mjs';
import { initStore, runDomain, transaction } from '../../apps/api/store.mjs';
import { initPiSettings, piSettings } from '../../apps/api/pi/settings.mjs';
import { initPiJobs, piJobs, startPiScheduler } from '../../apps/api/pi/jobs.mjs';

const socket = process.env.PI_JOBS_TEST_SOCKET;
test('durable Pi jobs: split-role scope, reserves, read-only status, cancellation and restart quarantine', { skip: !socket }, async t => {
  const admin = new pg.Pool({ host: socket, user: 'pi_test_admin', database: 'postgres' });
  const api = new pg.Pool({ host: socket, user: 'rizzforge', database: 'postgres' });
  let stop;
  t.after(async () => { stop?.(); await api.end(); await admin.end(); });
  await admin.query('CREATE ROLE rizzforge LOGIN');
  process.env.MIGRATION_DATABASE_URL = 'enabled-for-integration-test';
  process.env.RIZZFORGE_PI_WORKER = 'socket';
  await initIdentity(api, admin);
  await initStore(admin);
  await initPiSettings(admin);
  await initPiJobs(admin);
  await initPiJobs(admin); // startup migration is replayable
  const token = secret();
  await admin.query(`INSERT INTO identity_workspaces VALUES('garden','Garden');
    INSERT INTO identity_projects(id,workspace_id,name) VALUES('dusk','garden','Dusk');
    INSERT INTO identity_actors(id,workspace_id,project_id,display_name,actor_type,role)
      VALUES('owner','garden','dusk','Owner','human','owner');
    INSERT INTO identity_devices(id,workspace_id,actor_id,activated_at) VALUES('device','garden','owner',now());
    UPDATE identity_installation SET owner_id='owner',setup_hash=NULL`);
  await admin.query(`INSERT INTO identity_credentials(token_hash,workspace_id,device_id,kind,expires_at)
    VALUES($1,'garden','device','human',now()+interval '1 hour')`, [hash(token)]);
  const invoke = (op, body, invocationId) => transaction(api, async client => {
    const ctx = { op, body, params: { projectId: 'dusk', invocationId }, client, requestId: randomUUID(),
      path: `/jobs-test/${op}/${invocationId ?? ''}`, method: body === undefined ? 'GET' : 'POST', req: { headers: {
        cookie: `rizzforge_session=${token}`, 'x-csrf-token': hash(transcript('rizzforge-local-csrf-v1', token)),
        'idempotency-key': randomUUID(),
      } } };
    ctx.actor = await authenticate(ctx);
    return runDomain(ctx, async scoped => {
      if (op === 'seed') {
        scoped.state.artifacts = {
          route: { id: 'route', type: 'requirement', revision: 1, title: 'Route', content: { text: 'A quiet path' } },
          walk: { id: 'walk', type: 'acceptance', revision: 1, title: 'Walk', content: { text: 'Find each marker' } },
        };
        return {};
      }
      return await piSettings(scoped) ?? await piJobs(scoped);
    });
  });
  const balance = async () => (await admin.query('SELECT remaining,pending FROM rf_pi_test_wallet WHERE w=$1', ['garden'])).rows[0];
  await invoke('seed', {});
  const saved = await invoke('piSaveProfile', { expectedRevision: 1, providerId: 'atlas-test', modelId: 'atlas-small-v1', credential: { action: 'unchanged' } });
  const [{ id: profileId, revision: profileRevision }] = saved.profiles;
  await transaction(api, async client => {
    await client.query("SELECT set_config('rf.workspace','garden',true)");
    await piSettings({ op: 'piCheckProfile', client, actor: { workspaceId: 'garden', projectId: 'dusk', actorType: 'human', role: 'owner' },
      params: { projectId: 'dusk', profileId }, body: { expectedRevision: saved.revision, profileRevision } });
  });
  const selected = await invoke('piSelect', { expectedRevision: saved.revision, mode: 'test', profileId, profileRevision });
  const spec = { expectedRevision: selected.revision, selected: [{ id: 'route', revision: 1 }, { id: 'walk', revision: 1 }], prompt: 'Clarify the quiet route.' };
  await assert.rejects(invoke('piCreateJob', { ...spec, selected: [{ id: 'route', revision: 1, text: 'client' }, spec.selected[1]] }), { code: 'invalid_selection' });
  await assert.rejects(invoke('piCreateJob', { ...spec, selected: [{ id: 'route', revision: 2 }, spec.selected[1]] }), { code: 'stale_revision' });
  const create = () => invoke('piCreateJob', spec);
  const first = await create();
  assert.equal(first.state, 'queued');
  assert.equal(first.accounting, 'reserved_test');
  assert.deepEqual(await balance(), { remaining: 7168, pending: 1 });
  assert.deepEqual(await invoke('piListJobs'), { items: [first] });
  assert.deepEqual(await invoke('piGetJob', undefined, first.id), first);
  for (const table of ['rf_pi_test_job', 'rf_pi_test_wallet', 'rf_pi_test_locator']) {
    assert.equal((await api.query(`SELECT * FROM ${table}`)).rowCount, 0);
  }
  assert.deepEqual((await api.query('SELECT * FROM rf_pi_test_candidates()')).rows, [{ w: 'garden', p: 'dusk', id: first.id, running: false }]);
  await assert.rejects(invoke('piCancelJob', { expectedRevision: 2 }, first.id), { code: 'stale_revision' });
  const cancel = await invoke('piCancelJob', { expectedRevision: 1 }, first.id);
  assert.equal(cancel.state, 'canceled');
  assert.equal(cancel.accounting, 'released_test');
  assert.deepEqual(await balance(), { remaining: 8192, pending: 0 });
  const queued = await Promise.all(Array.from({ length: 4 }, create));
  await assert.rejects(create(), { code: 'rate_limited' });
  const inherited = queued[0];
  for (const job of queued.slice(2)) await invoke('piCancelJob', { expectedRevision: 1 }, job.id);
  // Mimic a crash after the durable transition but without ever opening the product socket.
  await transaction(admin, async client => {
    await client.query(`UPDATE rf_pi_test_job SET state='running',revision=2,fence=$2,prompt=NULL WHERE id=$1`, [inherited.id, randomUUID()]);
    await client.query('UPDATE rf_pi_test_locator SET running=true WHERE id=$1', [inherited.id]);
    await client.query(`UPDATE identity_credentials SET expires_at=now()-interval '1 second' WHERE token_hash=$1`, [hash(token)]);
  });
  stop = startPiScheduler(api);
  const inspect = async id => (await admin.query('SELECT state,reason,accounting,session_hash,prompt,fence,proposal_id FROM rf_pi_test_job WHERE id=$1', [id])).rows[0];
  let quarantine, expired;
  for (let i = 0; i < 80; i++) {
    quarantine = await inspect(inherited.id);
    expired = await inspect(queued[1].id);
    if (quarantine.state === 'failed' && expired.state === 'failed') break;
    await delay(50);
  }
  const cleared = { state: 'failed', session_hash: null, prompt: null, fence: null, proposal_id: null };
  assert.deepEqual(quarantine, { ...cleared, reason: 'worker_restarted', accounting: 'uncertain_test' });
  assert.deepEqual(expired, { ...cleared, reason: 'authority_changed', accounting: 'released_test' });
  assert.deepEqual(await balance(), { remaining: 7168, pending: 0 });
  assert.equal((await admin.query('SELECT 1 FROM rf_event')).rowCount, 0);
});
