import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';
import { digest, initStore, runDomain, scope, transaction } from '../../apps/api/store.mjs';
import { credentialAvailable, sealCredential } from '../../apps/api/pi/secrets-local.mjs';
import { initPiSettings, piSettings, readPiSettings } from '../../apps/api/pi/settings.mjs';

const fixture = JSON.parse(await readFile(new URL('../../contracts/examples/pi-settings.json', import.meta.url)));
// OpenCode Go is opt-in: an installation without a provisioned grant does not
// advertise the broker-backed provider at all.
const initial = { ...fixture, catalog: fixture.catalog.filter(p => p.providerId !== 'opencode-go'), goEnabled: false };
const rejected = (status, code) => e => e.status === status && e.code === code;

test('AES-GCM binds workspace, profile and version, and rejects a wrong key or corrupt envelope', () => {
  const key = randomBytes(32), binding = { workspaceId: 'a', profileId: 'p', credentialVersion: 1 };
  const first = sealCredential(key, binding, 'synthetic'), second = sealCredential(key, binding, 'synthetic');
  assert.notDeepEqual(first, second);
  assert(credentialAvailable(key, binding, first));
  for (const change of [{ workspaceId: 'b' }, { profileId: 'other' }, { credentialVersion: 2 }]) {
    assert.equal(credentialAvailable(key, { ...binding, ...change }, first), false);
  }
  assert.equal(credentialAvailable(randomBytes(32), binding, first), false);
  first[12] ^= 255;
  assert.equal(credentialAvailable(key, binding, first), false);
});

test('Pi settings in a disposable PostgreSQL database (set PI_SETTINGS_TEST_DATABASE=1)', {
  skip: process.env.PI_SETTINGS_TEST_DATABASE !== '1',
}, async t => {
  const migrations = new pg.Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  t.after(async () => { await pool.end(); await migrations.end(); });
  await initStore(migrations);
  await initPiSettings(migrations);
  await initPiSettings(migrations);
  const a = { workspaceId: `workspace-${randomUUID()}`, projectId: 'a', actorId: 'owner-a', actorType: 'human', role: 'owner' };
  const b = { ...a, projectId: 'b' };
  const foreign = { ...a, workspaceId: `workspace-${randomUUID()}` };
  const save = (expectedRevision, credential = { action: 'unchanged' }, profileId) => ({
    expectedRevision, providerId: 'atlas-test', modelId: 'atlas-small-v1', credential,
    ...(profileId ? { profileId } : {}),
  });
  const call = (op, actor, body, options = {}) => transaction(pool, async client => {
    const opts = { actor, client, path: `/synthetic/${op}`, op, body, method: op === 'piGetSettings' ? 'GET' : 'POST',
      params: { projectId: actor.projectId, ...options.params }, piCredentialValue: options.value,
      req: { headers: { 'idempotency-key': options.receipt ?? randomUUID() } } };
    const result = await runDomain(opts, piSettings);
    if (options.rollback) throw Error('rollback probe');
    return result;
  });
  const scoped = (actor, fn) => transaction(pool, async client => {
    await scope({ actor, client, params: { projectId: actor.projectId } });
    return fn(client);
  });
  const get = actor => call('piGetSettings', actor);
  const check = (actor, expectedRevision, p, profileRevision = p.revision) =>
    call('piCheckProfile', actor, { expectedRevision, profileRevision }, { params: { profileId: p.id } });
  const select = (actor, expectedRevision, p, profileRevision = p.revision) =>
    call('piSelect', actor, { expectedRevision, mode: 'test', profileId: p.id, profileRevision });

  await t.test('default is fixture, scoped read does not materialize or lock a singleton', async () => {
    assert.deepEqual(await get(a), initial);
    assert.equal(await scoped(a, async c => (await c.query('SELECT 1 FROM rf_pi_settings')).rowCount), 0);
    await scoped(a, async client => {
      assert.deepEqual(await readPiSettings({ client, actor: a }, { lock: true }), initial);
      assert.deepEqual(await scoped(b, c => readPiSettings({ client: c, actor: b })), initial);
    });
  });

  await t.test('OpenCode Go is opt-in and absent without a provisioned grant', async () => {
    const settings = await get(a);
    assert.equal(settings.goEnabled, false);
    assert.equal(settings.catalog.some(p => p.providerId === 'opencode-go'), false);
    // The broker-backed provider takes no credential, so no credential field is sent.
    await assert.rejects(call('piSaveProfile', a, { expectedRevision: settings.revision,
      providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash' }), rejected(422, 'pi_go_not_enabled'));
  });

  let profile;
  await t.test('closed shapes, owner, workspace scope, revision and check behavior', async () => {
    await assert.rejects(call('piSaveProfile', { ...a, role: 'director' }, save(1)), rejected(403, 'owner_required'));
    await assert.rejects(call('piSaveProfile', a, { ...save(1), other: true }), rejected(422, 'invalid_input'));
    await assert.rejects(call('piSaveProfile', a, save(1, { action: 'replace', value: 'synthetic' })), rejected(422, 'invalid_input'));
    await assert.rejects(call('piSaveProfile', a, { ...save(1), providerId: 'other' }), rejected(422, 'pi_model_unavailable'));
    const stale = await Promise.allSettled([call('piSaveProfile', a, save(1)), call('piSaveProfile', b, save(1))]);
    assert.equal(stale.filter(x => x.status === 'fulfilled').length, 1);
    assert(stale.filter(x => x.status === 'rejected').every(x => rejected(409, 'pi_config_changed')(x.reason)));
    const settings = await get(b);
    [profile] = settings.profiles;
    assert.deepEqual(profile, { id: profile.id, revision: 1, providerId: 'atlas-test', modelId: 'atlas-small-v1',
      credentialVersion: 0, credentialState: 'none', checkState: 'unchecked' });
    assert.deepEqual(await get(foreign), initial);
    await assert.rejects(select(foreign, 1, profile), rejected(404, 'not_found'));
    await assert.rejects(select(a, 2, profile, 2), rejected(409, 'stale_revision'));
    assert.equal((await select(a, 2, profile)).mode, 'test');
    const checked = await check(a, 3, profile);
    assert.equal(checked.revision, 3);
    assert.equal(checked.profiles[0].checkState, 'test_ok');
    await assert.rejects(check(b, 3, profile), rejected(429, 'rate_limited'));
    await assert.rejects(call('piSelect', a, { expectedRevision: 3, mode: 'demo', profileId: profile.id }), rejected(422, 'invalid_input'));
  });

  await t.test('external key, rollback, sanitized receipt, and recovery from lost binding', {
    skip: process.env.PI_SETTINGS_TEST_MASTER_TMPFS !== '1',
  }, async () => {
    const keyFile = '/run/secrets/rizzforge-pi-key'; // isolated tmpfs only
    const sample = randomBytes(40).toString('hex'), key = randomBytes(32);
    const body = save(3, { action: 'replace' }, profile.id);
    await assert.rejects(call('piSaveProfile', a, body, { value: sample }), rejected(503, 'pi_credential_unavailable'));
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
    try {
      await assert.rejects(call('piSaveProfile', a, body, { value: sample, rollback: true }), /rollback probe/);
      assert.equal((await get(a)).revision, 3);
      assert.equal(await scoped(a, async c => (await c.query('SELECT 1 FROM rf_pi_secret')).rowCount), 0);
      const receipt = randomUUID();
      const stored = await call('piSaveProfile', a, body, { value: sample, receipt });
      assert.equal(stored.profiles[0].credentialState, 'stored');
      assert.equal(stored.profiles[0].credentialVersion, 1);
      assert.equal(stored.profiles[0].checkState, 'unchecked');
      assert(!JSON.stringify(stored).includes(sample));
      const receiptRow = await scoped(a, async c => (await c.query('SELECT digest,result FROM rf_receipt WHERE k=$1', [receipt])).rows[0]);
      assert.equal(receiptRow.digest, digest(body));
      assert(!JSON.stringify(receiptRow).includes(sample));
      const sealed = await scoped(a, async c => (await c.query('SELECT sealed FROM rf_pi_secret')).rows[0].sealed);
      assert(!sealed.includes(Buffer.from(sample)));
      assert.equal(await scoped(foreign, async c => (await c.query('SELECT 1 FROM rf_pi_secret')).rowCount), 0);
      assert.equal(await scoped(foreign, async c => (await c.query('SELECT 1 FROM rf_pi_profile')).rowCount), 0);
      await writeFile(keyFile, randomBytes(32));
      assert.equal((await get(a)).profiles[0].credentialState, 'missing');
      await writeFile(keyFile, key);
      assert.equal((await get(a)).profiles[0].credentialState, 'stored');
      await scoped(a, async c => {
        await c.query('DELETE FROM rf_pi_secret'); // simulate metadata-only restore
        await c.query('UPDATE rf_pi_settings SET last_check_at=NULL');
      });
      const missing = await check(a, 4, stored.profiles[0]);
      assert.equal(missing.profiles[0].credentialState, 'missing');
      assert.equal(missing.profiles[0].checkState, 'missing');
      await assert.rejects(select(a, 4, stored.profiles[0]), rejected(503, 'pi_credential_unavailable'));
      const replaced = await call('piSaveProfile', a, save(4, { action: 'replace' }, profile.id), { value: sample });
      assert.equal(replaced.profiles[0].credentialState, 'stored');
      assert.equal(replaced.profiles[0].credentialVersion, 2);
      const unlinked = await call('piSaveProfile', a, save(5, { action: 'unlink' }, profile.id));
      assert.equal(unlinked.profiles[0].credentialState, 'none');
      assert.equal(unlinked.profiles[0].credentialVersion, 3);
      assert.equal(await scoped(a, async c => (await c.query('SELECT 1 FROM rf_pi_secret')).rowCount), 0);
    } finally { await unlink(keyFile); }
  });
});
