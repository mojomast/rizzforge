import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fixtureClients, enrollDevice, check } from '../e2e/device-helper.mjs';

// This is deliberately a black-box client of the shipped container, not a
// substitute implementation. Never print replies, Docker output, or secrets.
test('disposable deployment: settings authorization and explicit local check', async t => {
  const name = process.env.RF_PI_NAME, origin = process.env.RF_PI_ORIGIN;
  check(/^rizzforge-pi-[a-z0-9-]+$/.test(name || ''), 'expected disposable deployment name');
  const clients = fixtureClients(origin);
  let token;
  try { token = execFileSync('docker', ['exec', name, 'cat', '/data/setup-token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch { throw Error('could not read disposable setup token'); }
  const setup = await clients.anonymous.send('bootstrap', '/internal/setup', {
    setupSecret: clients.remember(token), displayName: 'Synthetic owner', projectName: 'Synthetic garden',
  });
  assert.equal(setup.status, 201, 'bootstrap status');
  const owner = clients.human(setup), project = setup.body.actor.projectId;
  const base = `/internal/projects/${project}/pi`;
  const secret = clients.remember(`synthetic-${randomBytes(24).toString('hex')}`);
  const safe = async (client, step, status, path, body, opts) => {
    const result = await client.send(step, path, body, opts?.key);
    assert.equal(result.status, status, `${step}: HTTP status`);
    clients.assertNoSecrets(JSON.stringify(result.body));
    if (opts?.code) check(result.body?.code === opts.code, `${step}: error code`);
    return result.body;
  };
  t.after(() => {
    for (const container of [name, `${name}-worker`]) {
      const logs = spawnSync('docker', ['logs', container], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      check(logs.status === 0, 'could not inspect disposable container logs');
      clients.assertNoSecrets(logs.stdout + logs.stderr);
    }
  });
  const initial = await safe(owner, 'initial settings', 200, `${base}/settings`);
  assert.equal(initial.mode, 'demo');
  assert.equal(initial.profiles.length, 0);
  const { instanceFingerprint } = await clients.anonymous.expect('enrollment protocol', 200, '/enroll/v1/protocol');
  const { client: reviewer } = await enrollDevice(clients, owner, instanceFingerprint,
    { displayName: 'Synthetic reviewer', purpose: 'human_device', role: 'reviewer' });
  await safe(reviewer, 'reviewer denied settings', 403, `${base}/settings`);
  await safe(clients.anonymous, 'anonymous denied settings', 401, `${base}/settings`);
  const saved = await safe(owner, 'store write-only credential', 200, `${base}/profiles`, {
    expectedRevision: initial.revision, providerId: 'atlas-test', modelId: 'atlas-small-v1',
    credential: { action: 'replace', value: secret },
  });
  assert.equal(saved.profiles.length, 1);
  const profile = saved.profiles[0];
  assert.equal(profile.credentialState, 'stored');
  assert.equal(profile.checkState, 'unchecked');
  await safe(owner, 'stale selection rejected', 409, `${base}/selection`, {
    expectedRevision: initial.revision, mode: 'test', profileId: profile.id, profileRevision: profile.revision,
  }, { code: 'pi_config_changed' });
  const checked = await safe(owner, 'explicit check', 200, `${base}/profiles/${profile.id}/check`, {
    expectedRevision: saved.revision, profileRevision: profile.revision,
  });
  assert.equal(checked.profiles[0].checkState, 'test_ok');
  await safe(owner, 'list does not initiate work', 200, `${base}/invocations`);
});
