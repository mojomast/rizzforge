import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { check, enrollDevice, fixtureClients } from '../e2e/device-helper.mjs';

async function docker(step, args) {
  try {
    return await promisify(execFile)('docker', args, { timeout: 12000, maxBuffer: 2 * 1024 * 1024 });
  } catch {
    // A failing subprocess can include the setup secret or raw logs.
    throw new Error(`${step}: Docker command failed`);
  }
}

export async function fixture(t) {
  const { RF_HANDOVER_CONTAINER: name, RF_HANDOVER_ORIGIN: origin } = process.env;
  const clients = fixtureClients(origin);
  check(/^rizzforge-handover-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(name), 'expected the disposable handover runner container');
  const { stdout } = await docker('inspect runner fixture', ['inspect', '--type', 'container', '--format',
    '{{.Id}}\n{{json .Mounts}}\n{{json .NetworkSettings.Ports}}', name]);
  const [id, mountJson, portJson] = stdout.trim().split('\n');
  const data = JSON.parse(mountJson).find(m => m.Destination === '/data');
  const port = JSON.parse(portJson)?.['7410/tcp'];
  check(/^[a-f0-9]{64}$/.test(id) && data?.Type === 'volume' && data.Name === name && port?.length === 1 &&
    port[0].HostIp === '127.0.0.1' && port[0].HostPort === new URL(origin).port, 'unexpected handover runner mounts or loopback binding');
  t.after(async () => {
    const { stdout, stderr } = await docker('capture fixture logs privately', ['logs', id]);
    clients.assertNoSecrets(stdout + stderr);
  });
  const token = await docker('read disposable setup token', ['exec', id, 'cat', '/data/setup-token']);
  const setup = await clients.anonymous.send('bootstrap handover workspace', '/internal/setup', {
    setupSecret: clients.remember(token.stdout.trim()), displayName: 'Handover owner', projectName: 'Handover garden',
  });
  assert.equal(setup.status, 201);
  const { projectId, workspaceId, actorId: ownerId } = setup.body.actor;
  const owner = clients.human(setup);
  const api = `/api/v1/projects/${projectId}`, internal = `/internal/projects/${projectId}`;
  const view = () => owner.expect('read Studio', 200, `${internal}/view`);
  await owner.expect('load sample DAG', 201, `${internal}/sample`, {});
  const studio = await view();
  const guide = studio.artifacts.find(a => a.id === 'guide');
  const { requirements, acceptance, ...work } = guide.content.work;
  await owner.expect('set known effort on guide; marker stays unknown', 201, `${internal}/graph`, {
    action: 'updateArtifact', artifactId: guide.id, expectedRevision: studio.revision,
    title: guide.title, text: guide.content.text, work: { ...work, effortMinutes: 1 },
  });
  const { specification: spec } = await view();
  await owner.expect('approve scope', 201, `${api}/specifications/${spec.id}/approve`, {
    expectedRevision: spec.revision, snapshotDigest: spec.digest,
  });
  const plan = await owner.expect('compile approved DAG', 201, `${internal}/plan`, {});
  assert.deepEqual(plan.waves.map(w => w.packages), [['guide', 'marker'], ['pilot']]);
  const release = (wave, status = 201, code, key) => owner.expect(`release wave ${wave}`, status,
    `${api}/plans/plan_${plan.planDigest}/batches/wave_${wave}/release`, { expectedRevision: 1, planDigest: plan.planDigest, wave }, { code, key });
  const { instanceFingerprint } = await clients.anonymous.expect('read enrollment protocol', 200, '/enroll/v1/protocol');
  const enroll = (displayName, purpose, role) => enrollDevice(clients, owner, instanceFingerprint, { displayName, purpose, role });
  const { client: agent, me: { actorId: agentId } } = await enroll('Handover implementer', 'agent_device', 'implementer');
  const { client: reviewer, me: { actorId: reviewerId } } = await enroll('Handover reviewer', 'human_device', 'reviewer');
  assert.equal(new Set([ownerId, agentId, reviewerId]).size, 3);

  const cardPath = id => `${api}/cards/${id}`;
  const card = id => owner.expect('read card', 200, cardPath(id));
  const open = (batchId, duration, maxClaims, asOf) => owner.expect('authorize a local window', 201, `${api}/windows`, {
    startsAt: new Date(Date.parse(asOf) - 250).toISOString(), endsAt: new Date(Date.parse(asOf) + duration).toISOString(),
    agentIds: [agentId], repositoryIds: [], batchIds: [batchId], maxClaims, mergeMode: 'none', policyVersion: 1,
  });
  const report = (w, name) => owner.expect(`read ${name}`, 200, `${internal}/windows/${w.id}/${name}`);
  const claim = (id, body, status = 201, code, key) => agent.expect('claim card', status, `${cardPath(id)}/claim`, body, { code, key });
  const checkpoint = async (id, attempt) => (await agent.expect('write fenced field report', 200,
    `${internal}/cards/${id}/checkpoint`, { ...lease(attempt), text: 'Synthetic fixture observation: inspect the dusk walking route.' })).checkpointId;
  async function submit(id, attempt, artifactId, headSha, outcome = 'passed') {
    const evidence = { headSha, artifactIds: [artifactId], requirements: ['quiet_path'],
      tests: [{ command: 'synthetic dusk-route inspection', outcome, artifactId }], risks: ['Fixture evidence; no provider checks.'] };
    const submitted = await agent.expect('submit local evidence', 200, `${cardPath(id)}/submit`, { ...lease(attempt), evidence });
    assert.equal(submitted.state, 'review');
    await owner.expect('assign distinct human reviewer', 200, `${internal}/cards/${id}/assign-review`, { reviewerId });
    const target = await reviewer.expect('read exact local review target', 200, `${internal}/cards/${id}/review`);
    assert.equal(target.expectedRevision, submitted.revision);
    assert.equal(target.headSha, headSha);
    assert.match(target.evidenceDigest, /^[a-f0-9]{64}$/);
    return { submitted, target, check: { artifactId, outcome } };
  }
  const review = ({ target }, verdict = 'accept', status = 201, code) => reviewer.expect('review exact local evidence', status,
    `${cardPath(target.cardId)}/reviews`, { expectedRevision: target.expectedRevision, headSha: target.headSha,
      evidenceDigest: target.evidenceDigest, verdict, findings: [] }, { code });
  const releaseFirst = async () => {
    // Anchor the first deadline to the database clock without a clock or
    // fixture-write backdoor. Subsequent windows can use handover.asOf.
    const before = (await view()).watermark;
    const batch = await release(1);
    const history = await replay(owner, `${api}/events`, before, (await view()).watermark);
    const released = history.find(e => e.type === 'batch.released' && e.subjectId === batch.batchId);
    assert.ok(released, 'wave release must appear in SSE');
    return { ...batch, releasedAt: released.occurredAt, before };
  };
  return { owner, ownerId, agent, agentId, reviewerId, workspaceId, projectId, api, internal, view, release, releaseFirst,
    cardPath, card, open, report, claim, checkpoint, submit, review };
}

export const lease = (attempt, expectedRevision = attempt.cardRevision) => ({ attemptId: attempt.id, fence: attempt.fence, expectedRevision });

export async function until(label, probe, timeout = 15000) {
  const deadline = performance.now() + timeout;
  do {
    const found = await probe();
    if (found) return found;
    await delay(100);
  } while (performance.now() < deadline);
  throw Error(`${label}: timed out`);
}

// Compare only committed SSE envelopes, ending at a read-model watermark.
export async function replay(client, path, after, through) {
  assert.notEqual(after, through);
  const res = await client.request('open event replay', path, undefined, { headers: { 'last-event-id': after }, timeout: 8000 });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  const reader = res.body.getReader(), decoder = new TextDecoder();
  const events = [];
  let buffer = '', previous = BigInt(after);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      assert.equal(done, false, 'stream closed before handover watermark');
      buffer += decoder.decode(value, { stream: true });
      assert.ok(buffer.length < 128 * 1024, 'event buffer exceeded the fixture limit');
      for (let end; (end = buffer.indexOf('\n\n')) !== -1;) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (frame.startsWith(':')) continue;
        const match = /^id: (\d+)\nevent: ([\w.]+)\ndata: (.+)$/.exec(frame);
        assert.ok(match, 'expected an SSE envelope');
        const [, sequence, type, body] = match;
        const event = JSON.parse(body);
        assert.equal(event.sequence, sequence);
        assert.equal(event.type, type);
        assert.ok(BigInt(sequence) > previous && BigInt(sequence) <= BigInt(through));
        previous = BigInt(sequence);
        events.push(event);
        if (sequence === through) return events;
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
}
