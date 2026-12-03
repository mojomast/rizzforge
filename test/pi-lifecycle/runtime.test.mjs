import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fixtureClients, enrollDevice, check } from '../e2e/device-helper.mjs';

// Destructive only to a freshly allocated helper installation. No SQL writes:
// all mutations go through shipped HTTP except the deliberate container crash.
const name = process.env.RF_PI_NAME, origin = process.env.RF_PI_ORIGIN;
function docker(args, input) {
  const r = spawnSync('docker', args, { encoding: 'utf8', input, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
  check(r.status === 0, 'disposable Docker operation failed');
  return r.stdout;
}
async function until(label, fn, ms = 15000) {
  const deadline = Date.now() + ms;
  do { const v = await fn(); if (v) return v; await sleep(50); } while (Date.now() < deadline);
  throw Error(`${label}: timed out`);
}

test('real HTTP, socket worker and crash recovery, synthetic data only', { timeout: 600000 }, async t => {
  check(/^rizzforge-pi-[a-z0-9-]+$/.test(name || ''), 'expected fresh helper installation');
  const clients = fixtureClients(origin);
  const setupSecret = clients.remember(docker(['exec', name, 'cat', '/data/setup-token']).trim());
  const setup = await clients.anonymous.send('bootstrap', '/internal/setup', {
    setupSecret, displayName: 'Synthetic owner', projectName: 'Synthetic garden',
  });
  assert.equal(setup.status, 201);
  const owner = clients.human(setup), { projectId: project, workspaceId: workspace } = setup.body.actor;
  check(/^[A-Za-z0-9_-]+$/.test(workspace) && /^[A-Za-z0-9_-]+$/.test(project), 'unexpected scope identifier');
  const base = `/internal/projects/${project}`, pi = `${base}/pi`, api = `/api/v1/projects/${project}`;
  const request = async (client, step, status, path, body, key, code) => {
    const reply = await client.send(step, path, body, key);
    assert.equal(reply.status, status, `${step}: HTTP status`);
    clients.assertNoSecrets(JSON.stringify(reply.body));
    if (code) check(reply.body?.code === code, `${step}: error code`);
    return reply.body;
  };
  const call = (step, status, path, body, key, code) => request(owner, step, status, path, body, key, code);
  const key1 = clients.remember(`synthetic-${randomBytes(32).toString('hex')}`);
  const key2 = clients.remember(`synthetic-${randomBytes(32).toString('hex')}`);
  for (const key of [key1, key2]) clients.remember(createHash('sha256').update(key).digest('hex'));
  const psql = sql => docker(['exec', '-e', `PGOPTIONS=-c rf.workspace=${workspace} -c rf.project=${project}`,
    name, 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-h', '/run/rizzforge-pg', '-U', 'rizzforge_admin', '-d', 'rizzforge', '-c', sql]);
  const scan = () => {
    // Inspect every public table, including action receipts and encrypted-key rows,
    // under the actual workspace/project RLS scope; do not persist or print rows.
    const tables = psql("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename").trim().split('\n').filter(Boolean);
    check(tables.length > 0, 'no database tables inspected');
    for (const table of tables) {
      check(/^[a-z][a-z0-9_]*$/.test(table), 'unexpected database table name');
      clients.assertNoSecrets(psql(`SELECT COALESCE(json_agg(t)::text,'[]') FROM public."${table}" t`));
    }
    for (const container of [name, `${name}-worker`]) {
      const logs = spawnSync('docker', ['logs', container], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      check(logs.status === 0, 'could not inspect logs');
      clients.assertNoSecrets(logs.stdout + logs.stderr);
    }
  };
  t.after(scan);
  await call('seed synthetic project', 201, `${base}/sample`, {});
  const view = () => call('read synthetic view', 200, `${base}/view`);
  const settings = () => call('read settings', 200, `${pi}/settings`);
  const status = id => call('read invocation', 200, `${pi}/invocations/${id}`);
  const final = id => until('terminal invocation', async () => { const j = await status(id); return ['proposed','failed','canceled'].includes(j.state) && j; });
  const ready = async () => { await until('API readiness', async () => { try { return (await fetch(`${origin}/readyz`)).ok; } catch { return false; } }, 45000); };
  const selected = async () => { const v = await view(); return ['quiet_path','field_check'].map(id => {
    const a = v.artifacts.find(a => a.id === id); check(!!a, 'synthetic selected artifact missing'); return { id, revision: a.revision };
  }); };
  let config = await settings();
  const replaceKey = randomUUID();
  const save = { expectedRevision: config.revision, providerId: 'atlas-test', modelId: 'atlas-small-v1', credential: { action: 'replace', value: key1 } };
  config = await call('store credential', 200, `${pi}/profiles`, save, replaceKey);
  const first = config.profiles[0];
  // Replacement retries with the same key cannot turn into a second mutation.
  const replay = await call('replay original replacement', 200, `${pi}/profiles`, save, replaceKey);
  assert.equal(replay.revision, config.revision);
  const rotated = await call('rotate credential', 200, `${pi}/profiles`, {
    expectedRevision: config.revision, profileId: first.id, providerId: first.providerId, modelId: first.modelId,
    credential: { action: 'replace', value: key2 },
  });
  assert.equal(rotated.profiles[0].credentialVersion, first.credentialVersion + 1);
  await call('old replacement replay does not undo rotation', 200, `${pi}/profiles`, save, replaceKey);
  config = await settings();
  assert.equal(config.profiles[0].credentialVersion, rotated.profiles[0].credentialVersion);
  const profile = config.profiles[0];
  const beforeJobs = await call('list before check', 200, `${pi}/invocations`);
  config = await call('explicit check', 200, `${pi}/profiles/${profile.id}/check`, { expectedRevision: config.revision, profileRevision: profile.revision });
  assert.equal(config.profiles[0].checkState, 'test_ok');
  const afterJobs = await call('list after check', 200, `${pi}/invocations`);
  assert.equal(afterJobs.items.length, beforeJobs.items.length, 'check must not create work');
  config = await call('activate', 200, `${pi}/selection`, { expectedRevision: config.revision, mode: 'test', profileId: profile.id, profileRevision: profile.revision });
  // SSE is inspected in memory from a pre-mutation watermark; never log frames.
  const watermark = (await view()).watermark;
  const stream = await owner.request('open scoped SSE', `${api}/events`, undefined, { headers: { 'last-event-id': watermark }, timeout: 12000 });
  assert.equal(stream.status, 200);
  const reader = stream.body.getReader();
  try {
    const v = await view();
    await call('produce synthetic SSE event', 201, `${base}/notes`, { expectedRevision: v.revision, title: 'Synthetic event', text: 'Synthetic garden observation.' });
    let bytes = '', event = false;
    for (let n = 0; n < 20 && !event; n++) {
      const chunk = await reader.read();
      check(!chunk.done, 'event stream ended before event');
      bytes += new TextDecoder().decode(chunk.value);
      clients.assertNoSecrets(bytes);
      check(bytes.length < 256 * 1024, 'event stream exceeded limit');
      event = bytes.includes('event: artifact.updated');
    }
    check(event, 'synthetic SSE event not observed');
  } finally { await reader.cancel().catch(() => {}); }
  const submit = async () => call('submit invocation', 202, `${pi}/invocations`, { expectedRevision: config.revision, selected: await selected(), prompt: 'Improve this synthetic garden requirement.' });
  const wallet = () => {
    const result = psql('SELECT row_to_json(t) FROM (SELECT remaining,pending FROM rf_pi_test_wallet) t').trim();
    const value = JSON.parse(result);
    check(Number.isInteger(value.remaining) && Number.isInteger(value.pending), 'wallet row missing');
    return value;
  };
  const running = async j => {
    check(/^[A-Za-z0-9_-]+$/.test(j.id), 'unexpected invocation identifier');
    return until('authorized backend turn', async () => {
      const row = JSON.parse(psql(`SELECT row_to_json(t) FROM (SELECT state,turns FROM rf_pi_test_job WHERE id='${j.id}') t`).trim());
      if (row.state !== 'running' || row.turns < 1) return false;
      const s = await status(j.id);
      return s.state === 'running' && s;
    }, 10000);
  };
  const cancel = j => call('cancel invocation', 200, `${pi}/invocations/${j.id}/cancel`, { expectedRevision: j.revision });
  // A successful result proves the real sidecar, proposal staging and settled
  // accounting, rather than interpreting every failure as sufficient evidence.
  const success = await submit();
  await running(success);
  const done = await final(success.id);
  assert.equal(done.state, 'proposed');
  assert.equal(done.accounting, 'settled_test');
  const proposal = (await view()).proposals.find(p => p.id === done.proposalId);
  check(!!proposal, 'worker proposal missing from project');
  assert.equal(proposal.changes[0].type, 'set_requirement');
  assert.equal(proposal.changes[0].provenance.invocationId, success.id);
  assert.equal(proposal.changes[0].provenance.mode, 'test');
  // Delay must be set on worker at start. A running turn occupies its slot so
  // the second invocation can be canceled before its handoff, without a race.
  const initialBalance = wallet();
  const blocker = await submit();
  const active = await running(blocker);
  const queued = await submit();
  assert.equal(queued.state, 'queued');
  const canceled = await cancel(queued);
  assert.equal(canceled.state, 'canceled');
  assert.equal(canceled.accounting, 'released_test');
  assert.equal(wallet().remaining, initialBalance.remaining - 1024, 'queued cancel restores only its own reservation');
  const stopped = await cancel(active);
  assert.equal(stopped.state, 'canceled');
  assert.equal(stopped.accounting, 'uncertain_test');
  assert.equal(wallet().remaining, initialBalance.remaining - 1024, 'handoff cancellation does not refund');
  await sleep(3500);
  assert.equal((await status(queued.id)).state, 'canceled');
  assert.equal((await status(blocker.id)).state, 'canceled');
  // Mutate a selected artifact while the worker is in its bounded turn.
  const stale = await submit();
  await running(stale);
  const v = await view(), a = v.artifacts.find(x => x.id === 'quiet_path');
  await call('revise selected source', 201, `${base}/graph`, { action: 'updateArtifact', artifactId: a.id, expectedRevision: v.revision, title: a.title, text: `${a.content.text} Synthetic revision.` });
  const staleResult = await final(stale.id);
  assert.notEqual(staleResult.state, 'proposed', 'stale result must not publish a proposal');
  assert.equal(staleResult.proposalId, null);
  assert.equal(staleResult.reason, 'stale_revision');
  // Superseding configuration must not migrate a reservation or reset wallet.
  const superseded = await submit(); await running(superseded);
  const supersededBalance = wallet();
  const oldRevision = config.revision;
  config = await call('supersede configuration', 200, `${pi}/selection`, { expectedRevision: config.revision, mode: 'demo' });
  const supersededResult = await final(superseded.id);
  assert.equal(supersededResult.configRevision, oldRevision);
  assert.notEqual(supersededResult.state, 'proposed');
  assert.equal(supersededResult.reason, 'pi_config_changed');
  assert.equal(wallet().remaining, supersededBalance.remaining, 'superseding must not reset or refund the in-flight reservation');
  config = await call('return to test mode', 200, `${pi}/selection`, { expectedRevision: config.revision, mode: 'test', profileId: profile.id, profileRevision: profile.revision });
  const crash = await submit(); await running(crash);
  docker(['kill', name]); docker(['start', name]); await ready();
  const recovered = await final(crash.id);
  assert.notEqual(recovered.state, 'proposed', 'uncertain handoff must not be retried after crash');
  assert.equal(recovered.accounting, 'uncertain_test', 'uncertain handoff cannot be refunded');
  assert.equal(recovered.reason, 'worker_restarted');
  // Consume the fixed wallet via actual jobs, never by updating DB. Bound the
  // loop so an unlimited or reset wallet fails rather than hanging forever.
  let exhausted = false;
  for (let n = 0; n < 20; n++) {
    const reply = await owner.send('consume test wallet', `${pi}/invocations`, { expectedRevision: config.revision, selected: await selected(), prompt: 'Synthetic wallet exercise.' });
    clients.assertNoSecrets(JSON.stringify(reply.body));
    if (reply.status === 429 && reply.body?.code === 'pi_budget_exceeded') { exhausted = true; break; }
    if (reply.status === 429 && reply.body?.code === 'rate_limited') { await sleep(1200); continue; }
    assert.equal(reply.status, 202, 'wallet exercise status');
    const dispatched = await running(reply.body);
    const cancelled = await cancel(dispatched);
    assert.equal(cancelled.accounting, 'uncertain_test');
  }
  assert.equal(exhausted, true, 'finite wallet must exhaust');
  const exhaustedBalance = wallet();
  config = await call('switch to demo after exhaustion', 200, `${pi}/selection`, { expectedRevision: config.revision, mode: 'demo' });
  config = await call('switch back after exhaustion', 200, `${pi}/selection`, { expectedRevision: config.revision, mode: 'test', profileId: profile.id, profileRevision: profile.revision });
  assert.deepEqual(wallet(), exhaustedBalance, 'configuration changes cannot reset exhausted wallet');
  docker(['restart', name]); await ready();
  assert.deepEqual(wallet(), exhaustedBalance, 'restart cannot reset exhausted wallet');
  await call('exhaustion survives config and restart', 429, `${pi}/invocations`, { expectedRevision: config.revision, selected: await selected(), prompt: 'Synthetic budget reset probe.' }, undefined, 'pi_budget_exceeded');
  const { instanceFingerprint } = await clients.anonymous.expect('enrollment protocol', 200, '/enroll/v1/protocol');
  const { client: reviewer, me } = await enrollDevice(clients, owner, instanceFingerprint, { role: 'reviewer', purpose: 'human_device', displayName: 'Synthetic reviewer' });
  await request(reviewer, 'reviewer cannot invoke', 403, `${pi}/invocations`, { expectedRevision: config.revision, selected: await selected(), prompt: 'Synthetic denial.' });
  await call('revoke reviewer', 200, `/internal/devices/${me.deviceId}/revoke`, {});
  await request(reviewer, 'revoked device denied', 401, '/api/v1/me');
  // Temporarily remove only this installation's master-key binding. The file
  // remains in the private named volume and is restored even on assertion failure.
  const workerImage = docker(['inspect', '-f', '{{.Image}}', `${name}-worker`]).trim();
  check(/^sha256:[0-9a-f]{64}$/.test(workerImage), 'unexpected worker image');
  const keyFile = command => docker(['run', '--rm', '--pull', 'never', '--network', 'none', '--user', '0:0', '--entrypoint', 'sh', '-v', `${name}-key:/key`, workerImage, '-c', command]);
  keyFile('test -f /key/rizzforge-pi-key && test ! -e /key/rizzforge-pi-key.saved && mv /key/rizzforge-pi-key /key/rizzforge-pi-key.saved');
  try {
    const missing = await settings();
    assert.equal(missing.profiles[0].credentialState, 'missing');
    assert.equal(missing.profiles[0].checkState, 'missing');
    await sleep(1100);
    const checkedMissing = await call('check missing binding', 200, `${pi}/profiles/${profile.id}/check`, { expectedRevision: missing.revision, profileRevision: profile.revision });
    assert.equal(checkedMissing.profiles[0].checkState, 'missing');
    await call('missing binding cannot activate', 503, `${pi}/selection`, { expectedRevision: missing.revision, mode: 'test', profileId: profile.id, profileRevision: profile.revision }, undefined, 'pi_credential_unavailable');
  } finally { keyFile('mv /key/rizzforge-pi-key.saved /key/rizzforge-pi-key'); }
  assert.equal((await settings()).profiles[0].credentialState, 'stored');
  await view(); await call('list invocations', 200, `${pi}/invocations`); scan();
});
