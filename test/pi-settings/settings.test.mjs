import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';
import { digest, initStore, runDomain, scope, transaction } from '../../apps/api/store.mjs';
import { credentialAvailable, sealCredential } from '../../apps/api/pi/secrets-local.mjs';
import { initPiSettings, piSettings, readPiGoSelection, readPiSettings, readPiSummary, PI_GO_PROVIDER_ID } from '../../apps/api/pi/settings.mjs';
import { piSettingsWire } from '../../apps/api/pi/settings-wire.mjs';

const example = async name => JSON.parse(await readFile(new URL(`../../contracts/examples/${name}.json`, import.meta.url)));
const initial = await example('pi-settings');
const goInitial = await example('pi-settings-go');
const rejected = (status, code) => e => e.status === status && e.code === code;

test('settings snapshots selector availability once per read', async () => {
  const env = process.env;
  let reads = 0;
  process.env = new Proxy(env, { get(target, key) {
    if (key === 'RIZZFORGE_GO_SELECTOR') return undefined;
    if (key === 'RIZZFORGE_GO_GRANT_ID') return reads++ === 0 ? 'synthetic-selector' : undefined;
    return Reflect.get(target, key);
  } });
  try {
    const ctx = { client: { query: async () => ({ rows: [] }) }, actor: { workspaceId: 'test', projectId: 'test' } };
    assert.deepEqual(await readPiSettings(ctx), goInitial);
    assert.equal(reads, 1);
    assert.deepEqual(await readPiSettings(ctx), initial);
    assert.equal(reads, 2);
  } finally { process.env = env; }
});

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
  for (const key of ['RIZZFORGE_GO_SELECTOR', 'RIZZFORGE_GO_GRANT_ID']) {
    const prior = process.env[key];
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
    delete process.env[key];
  }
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

  await t.test('Go preparation is local-only; restored profiles are inert without a selector', async t => {
    const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network request'); });
    const optIn = { ...a, workspaceId: `workspace-${randomUUID()}` };
    const pair = { providerId: PI_GO_PROVIDER_ID, modelId: 'deepseek-v4.1-flash' };
    const saveGo = { expectedRevision: 1, ...pair };
    const noGo = rejected(422, 'pi_go_not_enabled');
    const selection = lock => scoped(optIn, client => readPiGoSelection({ client, actor: optIn }, { lock }));
    assert.deepEqual(await get(optIn), initial);
    await assert.rejects(call('piSaveProfile', optIn, saveGo), noGo);

    // Exercise the legacy fixed-ID selector without a worker, broker or grant.
    process.env.RIZZFORGE_GO_GRANT_ID = 'synthetic-selector';
    t.after(() => { delete process.env.RIZZFORGE_GO_GRANT_ID; delete process.env.RIZZFORGE_GO_SELECTOR; });
    assert.deepEqual(await get(optIn), goInitial);
    const saved = await call('piSaveProfile', optIn, saveGo);
    const [profile] = saved.profiles;
    assert.deepEqual(profile, { id: profile.id, revision: 1, ...pair, credentialVersion: 0,
      credentialState: 'broker_managed', checkState: 'unchecked', entitlementState: 'not_verified' });
    assert.equal(saved.mode, 'demo');
    const checked = await check(optIn, 2, profile);
    assert.equal(checked.mode, 'demo');
    assert.deepEqual(checked.profiles, [{ ...profile, checkState: 'local_only' }]);
    const selectGo = { expectedRevision: 2, mode: 'go', profileId: profile.id, profileRevision: profile.revision };
    const active = await call('piSelect', optIn, selectGo);
    assert.equal(active.mode, 'go');
    assert.deepEqual(await selection(true), { mode: 'go', configRevision: 3, profileId: profile.id,
      profileRevision: profile.revision, ...pair });
    assert.equal(await scoped(optIn, async c => (await c.query('SELECT 1 FROM rf_pi_secret')).rowCount), 0);

    // An invalid managed selector never falls back to the legacy environment ID.
    process.env.RIZZFORGE_GO_SELECTOR = 'invalid';
    assert.equal((await get(optIn)).goEnabled, false);
    assert.equal(await selection(false), null);
    delete process.env.RIZZFORGE_GO_SELECTOR;
    delete process.env.RIZZFORGE_GO_GRANT_ID;
    const restored = { ...active, goEnabled: false, catalog: initial.catalog };
    assert.deepEqual(await get(optIn), restored);
    assert(piSettingsWire.piGetSettings.output(restored));
    assert.deepEqual(await scoped(optIn, client => readPiSummary({ client, actor: optIn })), { mode: 'go', revision: 3, ...pair });
    assert.equal(await selection(true), null);
    await assert.rejects(call('piSaveProfile', optIn, { ...saveGo, expectedRevision: 3, profileId: profile.id }), noGo);
    await assert.rejects(check(optIn, 3, profile), noGo);
    await assert.rejects(call('piSelect', optIn, { ...selectGo, expectedRevision: 3 }), noGo);
    assert.deepEqual(await get(optIn), restored); // no mutation or silent fallback
    const demo = await call('piSelect', optIn, { mode: 'demo', expectedRevision: 3 });
    assert.deepEqual(demo, { ...restored, mode: 'demo', activeProfileId: null, revision: 4 });
    assert.equal(fetch.mock.callCount(), 0);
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
