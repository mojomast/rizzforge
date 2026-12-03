import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { fixtureClients, check } from '../e2e/device-helper.mjs';

const name = process.env.RF_GO_NAME, origin = process.env.RF_GO_ORIGIN;
function docker(args, input) {
  const result = spawnSync('docker', args, { input, encoding: 'utf8', timeout: 30000 });
  check(result.status === 0, 'disposable Docker operation failed');
  return result.stdout;
}
test('offline real API, Go worker and grant broker: explicit Ask and confirmation', { timeout: 120000 }, async () => {
  check(/^rizzforge-go-test-[a-f0-9-]{36}$/.test(name || ''), 'dedicated fixture required');
  const info = JSON.parse(docker(['inspect', `${name}-sidecar`]))[0];
  assert.equal(info.HostConfig.NetworkMode, 'none');
  const worker = JSON.parse(docker(['inspect', `${name}-worker`]))[0];
  assert.equal(worker.HostConfig.NetworkMode, 'none');
  assert.ok(!worker.Mounts.some(m => ['/run/secrets', '/var/lib/rizzforge-go'].includes(m.Destination)));
  const clients = fixtureClients(origin);
  const token = clients.remember(execFileSync('docker', ['exec', name, 'cat', '/data/setup-token'], { encoding: 'utf8' }).trim());
  const setup = await clients.anonymous.send('bootstrap', '/internal/setup', { setupSecret: token,
    displayName: 'Synthetic owner', projectName: 'Synthetic garden' });
  assert.equal(setup.status, 201);
  const owner = clients.human(setup), { projectId, workspaceId, actorId } = setup.body.actor;
  check(/^[A-Za-z0-9_-]+$/.test(workspaceId) && /^[A-Za-z0-9_-]+$/.test(projectId), 'fixture scope format');
  const base = `/internal/projects/${projectId}`, pi = `${base}/pi`;
  const call = (label, status, path, body, options) => owner.expect(label, status, path, body, options);
  const counts = () => JSON.parse(docker(['exec', `${name}-sidecar`, 'cat', '/test-control/calls.json']));
  const allowance = () => JSON.parse(docker(['exec', '-e', `PGOPTIONS=-c rf.workspace=${workspaceId} -c rf.project=${projectId}`,
    name, 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-h', '/run/rizzforge-pg', '-U', 'rizzforge_admin', '-d', 'rizzforge',
    '-c', "SELECT coalesce(json_agg(t),'[]') FROM (SELECT grant_id,turn_id,provider_id,model_id,profile_id,profile_revision,config_revision,source_ids,phase,charged_input,charged_output,billing_source,used_allowance_usd FROM rf_pi_go_allowance) t"]));
  await call('seed project', 201, `${base}/sample`, {});
  const view = await call('view', 200, `${base}/view`);
  const approved = await call('approve synthetic baseline', 201, `/api/v1/projects/${projectId}/specifications/brief/approve`,
    { expectedRevision: view.specification.revision, snapshotDigest: view.specification.digest });
  const snapshot = async () => { const r = await owner.request('approved snapshot', `${base}/snapshots/${approved.digest}`); assert.equal(r.status, 200); return r.text(); };
  const immutable = await snapshot();
  let settings = await call('settings', 200, `${pi}/settings`);
  settings = await call('save Go profile', 200, `${pi}/profiles`, { expectedRevision: settings.revision,
    providerId: 'opencode-go', modelId: 'kimi-k3' });
  const profile = settings.profiles.find(p => p.providerId === 'opencode-go');
  assert.ok(profile);
  settings = await call('check Go profile', 200, `${pi}/profiles/${profile.id}/check`,
    { expectedRevision: settings.revision, profileRevision: profile.revision });
  settings = await call('activate Go profile', 200, `${pi}/selection`, { expectedRevision: settings.revision,
    mode: 'go', profileId: profile.id, profileRevision: profile.revision });
  assert.equal(settings.mode, 'go');
  assert.deepEqual(counts(), { usage: 0, chat: 0 }, 'save/check/activate never infer');
  const text = 'add note: Synthetic acceptance criterion';
  docker(['exec', '-i', `${name}-sidecar`, 'node', '/opt/go-test/grant.mjs'], JSON.stringify({ workspaceId, projectId,
    actorId, profileId: profile.id, profileRevision: profile.revision, configRevision: settings.revision, text }));
  const before = await call('canvas before Ask', 200, `${base}/canvas`);
  const key = randomUUID(), payload = { kind: 'ask', text };
  const submitted = await call('explicit Ask', 200, `${base}/conversation/action`, payload, { key });
  assert.ok(submitted.turn?.id);
  const replay = await call('replay Ask', 200, `${base}/conversation/action`, payload, { key });
  assert.equal(replay.turn.id, submitted.turn.id);
  let conversation;
  for (let i = 0; i < 150; i++) {
    conversation = await call('conversation', 200, `${base}/conversation`);
    if (!['queued', 'running'].includes(conversation.turn?.state)) break;
    await sleep(100);
  }
  docker(['exec', `${name}-sidecar`, 'test', '-f', '/var/lib/rizzforge-go/.grant-ledger.sqlite3']);
  if (process.env.RF_GO_SCENARIO === 'bad-billing') {
    assert.equal(conversation.turn.state, 'failed');
    assert.equal(conversation.turn.reason, 'go_invalid_usage');
    assert.equal(conversation.messages.filter(m => m.kind === 'pi').length, 0);
    assert.deepEqual(counts(), { usage: 1, chat: 1 });
    const [receipt] = allowance();
    assert.deepEqual([receipt.phase, receipt.charged_input, receipt.charged_output, receipt.billing_source], ['uncertain', 2048, 512, null]);
    const duplicate = await owner.send('second Ask after failure', `${base}/conversation/action`, payload);
    assert.equal(duplicate.status, 429);
    assert.deepEqual(counts(), { usage: 1, chat: 1 });
    const afterFailure = await call('canvas after failure', 200, `${base}/canvas`);
    assert.equal(afterFailure.revision, before.revision);
    assert.deepEqual(afterFailure.elements, before.elements);
    assert.equal(await snapshot(), immutable);
    return;
  }
  assert.equal(conversation.turn.state, 'completed');
  const suggestion = conversation.messages.at(-1);
  assert.equal(suggestion.kind, 'pi');
  assert.equal(suggestion.canvasRequest, text);
  assert.ok(suggestion.sourceIds.includes(conversation.messages.find(m => m.kind === 'ask' && m.text === text).id));
  const afterAsk = await call('canvas after Ask', 200, `${base}/canvas`);
  // Conversation events advance the shared project watermark, not the canvas.
  const { watermark: _beforeWatermark, ...beforeCanvas } = before;
  const { watermark: _afterWatermark, ...afterCanvas } = afterAsk;
  assert.deepEqual(afterCanvas, beforeCanvas, 'Ask only proposes');
  assert.deepEqual(counts(), { usage: 1, chat: 1 });
  const receipts = allowance();
  assert.equal(receipts.length, 1);
  const receipt = receipts[0];
  assert.equal(receipt.grant_id, 'synthetic-grant');
  assert.equal(receipt.turn_id, submitted.turn.id);
  assert.equal(receipt.provider_id, 'opencode-go');
  assert.equal(receipt.model_id, 'kimi-k3');
  assert.equal(receipt.profile_id, profile.id);
  assert.equal(Number(receipt.profile_revision), profile.revision);
  assert.equal(Number(receipt.config_revision), settings.revision);
  assert.deepEqual(receipt.source_ids, suggestion.sourceIds);
  assert.deepEqual([receipt.phase, receipt.charged_input, receipt.charged_output, receipt.billing_source, Number(receipt.used_allowance_usd)],
    ['settled', 120, 24, 'go', 0.00072]);
  // Simulate an explicit human confirmation through the same canvas command
  // route used by the UI. This is not a browser confirmation test.
  const command = { kind: 'add', type: 'note', text: 'Synthetic acceptance criterion', x: 0, y: 0, width: 160, height: 96 };
  const after = await call('confirm preview', 200, `${base}/canvas/command`, { expectedRevision: before.revision, via: 'pi', command });
  assert.ok(after.elements.some(e => e.text === command.text));
  assert.equal(after.approvedDigest, approved.digest);
  assert.equal(await snapshot(), immutable, 'approved record remains byte-identical');
  const duplicate = await owner.send('second Ask', `${base}/conversation/action`, payload);
  assert.equal(duplicate.status, 200);
  assert.notEqual(duplicate.body.turn.id,submitted.turn.id);
  for (let i=0;i<150;i++) {
    conversation=await call('read second turn',200,`${base}/conversation`);
    if (conversation.turn?.state==='failed') break;
    await sleep(100);
  }
  assert.equal(conversation.turn?.reason,'go_grant_consumed');
  assert.deepEqual(counts(), { usage: 1, chat: 1 }, 'duplicate cannot spend again');
  assert.deepEqual(allowance().find(r=>r.turn_id===submitted.turn.id),receipt,'first settlement remains immutable');
});
