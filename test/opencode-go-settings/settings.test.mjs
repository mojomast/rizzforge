import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { authenticate, initIdentity } from '../../apps/api/identity/index.mjs';
import { hash, secret, transcript } from '../../apps/api/identity/common.mjs';
import { initStore, runDomain, scope, transaction } from '../../apps/api/store.mjs';
import { initPiJobs, piJobs } from '../../apps/api/pi/jobs.mjs';
import { initPiSettings, piSettings, PI_GO_PROVIDER_ID, readPiGoSelection, readPiSummary } from '../../apps/api/pi/settings.mjs';
import { piSettingsWire } from '../../apps/api/pi/settings-wire.mjs';
import { GO_MODEL_IDS } from '../../apps/planner/opencode-go/models.mjs';

const pair = { providerId: PI_GO_PROVIDER_ID, modelId: 'kimi-k3' };
const goInput = { expectedRevision: 1, ...pair };
const testInput = { expectedRevision: 1, providerId: 'atlas-test', modelId: 'atlas-small-v1', credential: { action: 'unchanged' } };

test('Go wire accepts profile identity only; test credential management remains separate', () => {
  const { validateBody } = piSettingsWire.piSaveProfile;
  for (const modelId of GO_MODEL_IDS) assert(validateBody({ ...goInput, modelId }));
  assert(validateBody(testInput));
  assert(validateBody({ ...testInput, credential: { action: 'replace', value: 'synthetic-test-only' } }));
  for (const unknown of [{ key: 'synthetic' }, { credential: { action: 'replace', value: 'synthetic' } },
    { credential: { action: 'unchanged' } }, { credential: { action: 'unlink' } }, { endpoint: 'caller-chosen-endpoint' }]) {
    assert.equal(validateBody({ ...goInput, ...unknown }), false);
  }
  assert.equal(validateBody({ ...testInput, credential: undefined }), false);
  assert(piSettingsWire.piSelect.validateBody({ expectedRevision: 1, mode: 'go', profileId: 'profile', profileRevision: 1 }));
  assert.equal(piSettingsWire.piSelect.validateBody({ expectedRevision: 1, mode: 'go' }), false);
});

const socket = process.env.PI_GO_SETTINGS_TEST_SOCKET;
test('old selection upgrades unchanged; Go save, local check, select, restart, and legacy refusal', { skip: !socket }, async t => {
  const pool = user => new pg.Pool({ host: socket, user, database: 'postgres' });
  const admin = pool('pi_test_admin');
  let api = pool('rizzforge');
  t.after(async () => { await api.end(); await admin.end(); });
  // All database traffic uses a private Unix socket. Settings must not fetch
  // the provider or even probe the broker during save, check or activation.
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network request'); });
  await admin.query('CREATE ROLE rizzforge LOGIN');
  process.env.MIGRATION_DATABASE_URL = 'enabled-for-integration-test';
  process.env.RIZZFORGE_PI_WORKER = 'socket';
  process.env.RIZZFORGE_GO_GRANT_ID = 'settings-fixture';
  delete process.env.RIZZFORGE_GO_SELECTOR;
  await initIdentity(api, admin);
  await initStore(admin);
  await initPiJobs(admin);
  // The actual unnamed checks created by the pre-Go settings migration.
  await admin.query(`CREATE TABLE rf_pi_settings (
    w text PRIMARY KEY,
    revision bigint NOT NULL DEFAULT 1 CHECK (revision > 0),
    mode text NOT NULL DEFAULT 'demo' CHECK (mode IN ('demo','test','disabled')),
    active_profile_id text, last_check_at timestamptz,
    CHECK ((mode='test') = (active_profile_id IS NOT NULL))
  ); INSERT INTO rf_pi_settings(w,revision,mode,active_profile_id)
     VALUES('garden',5,'test','old-profile')`);
  await initPiSettings(admin);
  const token = secret();
  await admin.query(`INSERT INTO rf_pi_profile(w,id,revision,provider_id,model_id,credential_version,expects_credential,checked)
    VALUES ('garden','old-profile',3,'atlas-test','atlas-small-v1',0,false,true);
    INSERT INTO identity_workspaces VALUES('garden','Garden');
    INSERT INTO identity_projects(id,workspace_id,name) VALUES('dusk','garden','Dusk');
    INSERT INTO identity_actors(id,workspace_id,project_id,display_name,actor_type,role)
      VALUES('owner','garden','dusk','Owner','human','owner');
    INSERT INTO identity_devices(id,workspace_id,actor_id,activated_at) VALUES('device','garden','owner',now());
    UPDATE identity_installation SET owner_id='owner',setup_hash=NULL`);
  await admin.query(`INSERT INTO identity_credentials(token_hash,workspace_id,device_id,kind,expires_at)
    VALUES($1,'garden','device','human',now()+interval '1 hour')`, [hash(token)]);
  const actor = { workspaceId: 'garden', projectId: 'dusk', actorType: 'human', role: 'owner' };
  const params = { projectId: 'dusk' };
  const invoke = (op, body, profileId) => transaction(api, async client => {
    const ctx = { op, body, params: { ...params, profileId }, client, requestId: randomUUID(),
      path: `/settings-test/${op}/${profileId ?? ''}`, method: body === undefined ? 'GET' : 'POST', req: { headers: {
        cookie: `rizzforge_session=${token}`, 'x-csrf-token': hash(transcript('rizzforge-local-csrf-v1', token)),
        'idempotency-key': randomUUID(),
      } } };
    ctx.actor = await authenticate(ctx);
    const result = await runDomain(ctx, async scoped => await piSettings(scoped) ?? await piJobs(scoped));
    if (piSettingsWire[op]) assert(piSettingsWire[op].output(result));
    return result;
  });
  const scoped = fn => transaction(api, async client => {
    const ctx = { client, actor, params };
    await scope(ctx);
    return fn(ctx);
  });
  const original = await invoke('piGetSettings');
  assert.deepEqual([original.mode, original.revision, original.activeProfileId], ['test', 5, 'old-profile']);
  assert.deepEqual(original.catalog.find(p => p.providerId === pair.providerId)?.modelIds, GO_MODEL_IDS);
  assert.equal(await scoped(readPiGoSelection), null);
  await assert.rejects(invoke('piSaveProfile', { ...goInput, expectedRevision: 5, modelId: 'not-supported' }), { code: 'pi_model_unavailable' });
  await assert.rejects(invoke('piSaveProfile', { ...goInput, expectedRevision: 5, credential: { action: 'replace', value: 'synthetic' } }),
    { code: 'pi_go_broker_credential' });
  await assert.rejects(invoke('piSaveProfile', { ...goInput, expectedRevision: 5, profileId: 'old-profile' }), { code: 'pi_profile_mode_mismatch' });
  const saved = await invoke('piSaveProfile', { ...goInput, expectedRevision: 5 });
  const profile = saved.profiles.find(p => p.providerId === pair.providerId);
  assert.deepEqual(profile, { id: profile.id, revision: 1, ...pair, credentialState: 'broker_managed', credentialVersion: 0,
    checkState: 'unchecked', entitlementState: 'not_verified' });
  assert.deepEqual([saved.mode, saved.activeProfileId], [original.mode, original.activeProfileId]);
  const checked = await invoke('piCheckProfile', { expectedRevision: 6, profileRevision: 1 }, profile.id);
  assert.equal(checked.mode, 'test');
  assert.deepEqual(checked.profiles.find(p => p.id === profile.id), { ...profile, checkState: 'local_only' });
  assert.equal(piSettingsWire.piGetSettings.output({ ...checked, profiles: [{ ...profile, entitlementState: 'verified' }] }), false);
  assert.equal(piSettingsWire.piGetSettings.output({ ...checked, profiles: [{ ...profile, key: 'synthetic' }] }), false);
  for (const body of [{ mode: 'go', profileId: 'old-profile', profileRevision: 3 }, { mode: 'test', profileId: profile.id, profileRevision: 1 }]) {
    await assert.rejects(invoke('piSelect', { expectedRevision: 6, ...body }), { code: 'pi_profile_mode_mismatch' });
  }
  const active = await invoke('piSelect', { expectedRevision: 6, mode: 'go', profileId: profile.id, profileRevision: 1 });
  assert.equal(active.mode, 'go');
  assert.equal((await admin.query('SELECT 1 FROM rf_pi_secret')).rowCount, 0);
  await assert.rejects(invoke('piCreateJob', { expectedRevision: 7, selected: [{ id: 'route', revision: 1 }, { id: 'walk', revision: 1 }],
    prompt: 'Synthetic planning request' }), { status: 409 });
  assert.equal((await admin.query('SELECT 1 FROM rf_pi_test_wallet')).rowCount, 0);
  await api.end();
  await initPiSettings(admin);
  api = pool('rizzforge');
  assert.deepEqual(await invoke('piGetSettings'), active);
  assert.deepEqual(await scoped(readPiSummary), { mode: 'go', revision: 7, ...pair });
  assert.deepEqual(await scoped(ctx => readPiGoSelection(ctx, { lock: true })),
    { mode: 'go', configRevision: 7, profileId: profile.id, profileRevision: 1, ...pair });
  await assert.rejects(admin.query(`UPDATE rf_pi_profile SET expects_credential=true,credential_version=1 WHERE id=$1`, [profile.id]),
    { constraint: 'pi_go_no_local_credential' });
  const restored = await invoke('piSelect', { expectedRevision: 7, mode: 'test', profileId: 'old-profile', profileRevision: 3 });
  assert.deepEqual(restored.profiles.find(p => p.id === 'old-profile'), original.profiles[0]);
  assert.equal(await scoped(readPiGoSelection), null);
  const flash = { ...pair, modelId: 'deepseek-v4.1-flash' };
  const savedFlash = await invoke('piSaveProfile', { ...flash, expectedRevision: 8 });
  const flashProfile = savedFlash.profiles.find(p => p.modelId === flash.modelId);
  await invoke('piSelect', { expectedRevision: 9, mode: 'go', profileId: flashProfile.id, profileRevision: 1 });
  assert.deepEqual(await scoped(readPiGoSelection),
    { mode: 'go', configRevision: 10, profileId: flashProfile.id, profileRevision: 1, ...flash });
  assert.deepEqual(savedFlash.profiles.find(p => p.id === profile.id), { ...profile, checkState: 'local_only' });
  assert.equal(fetch.mock.callCount(), 0);
});
