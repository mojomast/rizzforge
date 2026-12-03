import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { schemas } from '../../packages/contracts/index.mjs';
import { enrollDevice } from '../e2e/device-helper.mjs';
import { enabled, workflow } from '../workflow/fixture.mjs';

async function cliFixture(t, origin) {
  const dir = await mkdtemp(join(process.env.RF_LOOP_TMPDIR || tmpdir(), 'rf-cli-loop-'));
  const tokenFile = join(dir, 'token');
  t.after(() => rm(dir, { recursive: true, force: true }));
  return {
    token: token => writeFile(tokenFile, token, { mode: 0o600 }),
    async run(args, body, key = randomUUID()) {
      const argv = ['--origin', origin, '--token-file', tokenFile, ...args];
      if (body !== undefined) argv.push('--body', '-', '--idempotency-key', key);
      const child = spawn(process.execPath, ['packages/client/rizzforge.mjs', ...argv], {
        cwd: new URL('../../', import.meta.url), stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '', stderr = '';
      child.stdout.on('data', bytes => { stdout += bytes; });
      child.stderr.on('data', bytes => { stderr += bytes; });
      child.stdin.end(body === undefined ? undefined : JSON.stringify(body));
      const [code] = await once(child, 'close');
      return { code, stdout, stderr };
    },
  };
}

test('public CLI claims, checkpoints, parks, reads a human answer, resumes and submits local-only', { skip: !enabled }, async t => {
  const f = await workflow(t);
  const { owner, api, projectId, internal } = f;
  const shell = await cliFixture(t, f.origin);
  const { instanceFingerprint } = await f.clients.anonymous.expect('local protocol', 200, '/enroll/v1/protocol');
  let saved;
  const { client: agent, me } = await enrollDevice({ ...f.clients, agent: token => {
    saved = shell.token(token);
    return f.clients.agent(token);
  } }, owner, instanceFingerprint, { role: 'implementer', purpose: 'agent_device', displayName: 'Fixture implementer' });
  await saved;
  const enroll = (role, displayName, purpose = 'agent_device') => enrollDevice(f.clients, owner, instanceFingerprint, { role, purpose, displayName });
  const { client: other } = await enroll('implementer', 'Second fixture implementer');
  const { client: observer } = await enroll('observer', 'Fixture observer');
  const { client: director } = await enroll('director', 'Fixture director', 'human_device');
  const human = await owner.expect('owner identity', 200, '/api/v1/me');
  await f.seed(); await f.approve();
  const plan = await f.compile();
  const { cardIds: [cardId] } = await f.release(plan);
  const cardPath = `${api}/cards/${cardId}`, decisions = `${api}/decisions`;
  const run = async (args, body, key) => {
    const r = await shell.run([...args, '--project', projectId], body, key);
    f.clients.assertNoSecrets(`${r.stdout}${r.stderr}`);
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const card = (op, body, key) => run(['card', op, '--card', cardId], body, key);
  const read = () => card('show');
  assert.ok((await run(['cards', 'ready'])).items.some(item => item.id === cardId));
  const { requirementIds, revision } = await read();
  assert.deepEqual(requirementIds, ['quiet_path']);
  const claim = await card('claim', { expectedRevision: revision });
  const lease = { attemptId: claim.id, fence: claim.fence, expectedRevision: claim.cardRevision };
  const checkpointBody = { ...lease, text: 'Synthetic draft work stopped before checking marker finish.' };
  const key = randomUUID();
  const { checkpointId } = await card('checkpoint', checkpointBody, key);
  assert.deepEqual(await card('checkpoint', checkpointBody, key), { checkpointId });
  await agent.expect('changed checkpoint with same key rejected', 409, `${cardPath}/checkpoint`, { ...checkpointBody, text: 'different' }, { key, code: 'idempotency_conflict' });
  await other.expect('other attempt owner cannot checkpoint or replay', 403, `${cardPath}/checkpoint`, checkpointBody, { key });
  await observer.expect('read-only grant cannot checkpoint', 403, `${cardPath}/checkpoint`, checkpointBody);
  await agent.expect('foreign project checkpoint denied', 404, `/api/v1/projects/foreign/cards/${cardId}/checkpoint`, checkpointBody);
  await agent.expect('checkpoint body is not a public artifact', 404, `${api}/artifacts/${checkpointId}`);
  const decisionBody = { kind: 'technical', title: 'Which finish should local verification cover?', context: 'There are two safe fixture options.',
    affected: [{ type: 'card', id: cardId, revision: lease.expectedRevision }], blockingCardIds: [cardId], evidenceIds: [checkpointId],
    ownerRole: 'owner', options: [{ id: 'matte', label: 'Matte', consequence: 'Check diffuse reflection.' }] };
  const bad = await agent.expect('missing decision kind gives field hint', 422, decisions, { ...decisionBody, kind: undefined });
  assert.ok(schemas.Problem(bad));
  assert.deepEqual(bad.fields.map(({ path, code }) => [path, code]), [['$/kind', 'required']]);
  assert.match(bad.fields[0].hint, /clarification/);
  const unknownKey = 'nonpublic_key_sentinel';
  const extra = await agent.expect('unknown request key stays out of problem', 422, decisions, { ...decisionBody, [unknownKey]: 'nonpublic_value_sentinel' });
  assert.deepEqual(extra.fields.map(({ path, code }) => [path, code]), [['$', 'unknown_field']]);
  assert.doesNotMatch(JSON.stringify(extra), /nonpublic_/);
  const { id, revision: decisionRevision } = await run(['decision', 'request'], decisionBody);
  const show = () => run(['decision', 'show', '--decision', id]);
  assert.equal((await show()).answer, undefined);
  assert.ok((await run(['decisions', 'list'])).items.some(item => item.id === id));
  const parked = await card('park', { ...lease, expectedRevision: (await read()).revision, decisionId: id, checkpointId });
  assert.equal(parked.state, 'parked');
  await agent.expect('cannot resume before answer', 409, `${cardPath}/claim`, { expectedRevision: parked.revision, resumeAttemptId: claim.id }, { code: 'decision_pending' });
  const answerBody = { expectedRevision: decisionRevision, choiceId: 'matte', scope: 'card', direction: 'Private inbox direction sentinel.' };
  await agent.expect('agent cannot answer', 403, `${decisions}/${id}/answer`, answerBody);
  await director.expect('wrong human role cannot answer', 403, `${decisions}/${id}/answer`, answerBody);
  const unknown = await owner.expect('unknown choice gives field hint', 422, `${decisions}/${id}/answer`, { ...answerBody, choiceId: 'missing' });
  assert.equal(unknown.fields[0].path, '$/choiceId');
  await owner.expect('owner answers', 201, `${decisions}/${id}/answer`, answerBody);
  const result = await show();
  assert.equal(result.state, 'answered');
  assert.deepEqual(result.answer, { choiceId: 'matte', actorId: human.actorId, answeredAt: new Date(result.answer.answeredAt).toISOString() });
  assert.ok(!JSON.stringify(result).includes(answerBody.direction));
  await agent.expect('cannot read decision under a foreign project', 404, `/api/v1/projects/foreign/decisions/${id}`);
  await f.clients.anonymous.expect('anonymous cannot read decision', 401, `${decisions}/${id}`);
  await other.expect('other agent cannot resume reservation', 403, `${cardPath}/claim`, { expectedRevision: (await read()).revision, resumeAttemptId: claim.id });
  const resumed = await card('claim', { expectedRevision: (await read()).revision, resumeAttemptId: claim.id });
  assert.equal(resumed.id, claim.id);
  assert.notEqual(resumed.fence, claim.fence);
  await agent.expect('old fence cannot create new checkpoint', 409, `${cardPath}/checkpoint`, { ...checkpointBody, expectedRevision: resumed.cardRevision }, { code: 'stale_lease' });
  const current = { attemptId: resumed.id, fence: resumed.fence, expectedRevision: resumed.cardRevision };
  const verification = await card('checkpoint', { ...current, text: 'Fixture verification checked the matte marker.' });
  const evidence = { artifactIds: [verification.checkpointId], requirements: requirementIds,
    tests: [{ command: 'Fixture verification', outcome: 'passed', artifactId: verification.checkpointId }], risks: [] };
  const rejected = await shell.run(['card', 'submit', '--project', projectId, '--card', cardId], { ...current, evidence });
  assert.equal(rejected.code, 4);
  assert.match(rejected.stderr, /\$\/evidence\/headSha:.*exact lowercase 40-hex commit SHA/);
  const missingHead = await agent.expect('repository tuple cannot replace exact head', 422, `${cardPath}/submit`, {
    ...current, evidence: { ...evidence, repositoryId: '12', baseRef: 'main', pullNumber: 3 },
  });
  assert.equal(missingHead.fields[0].path, '$/evidence/headSha');
  const shortHead = await agent.expect('short SHA cannot enter repository review', 422, `${cardPath}/submit`, {
    ...current, evidence: { ...evidence, repositoryId: '12', baseRef: 'main', pullNumber: 3, headSha: '0123456' },
  });
  assert.equal(shortHead.fields[0].path, '$/evidence/headSha');
  const mixed = await agent.expect('local-only cannot carry repository evidence', 422, `${cardPath}/submit`, {
    ...current, evidence: { ...evidence, mode: 'local-only', repositoryId: '12' },
  });
  assert.equal(mixed.fields[0].path, '$/evidence/repositoryId');
  const mismatch = await agent.expect('report requirements mismatch without echoing supplied value', 422, `${cardPath}/submit`, {
    ...current, evidence: { ...evidence, mode: 'local-only', requirements: ['not_the_fixture_requirement'] },
  });
  assert.equal(mismatch.fields[0].path, '$/evidence/requirements');
  assert.ok(!JSON.stringify(mismatch).includes('not_the_fixture_requirement'));
  const submitted = await card('submit', { ...current, evidence: { ...evidence, mode: 'local-only' } });
  assert.equal(submitted.state, 'local_submitted');
  assert.equal((await read()).activeAttemptId, null);
  await agent.expect('local-only card cannot be reclaimed as trusted work', 409, `${cardPath}/claim`, { expectedRevision: submitted.revision }, { code: 'card_not_claimable' });
  await owner.expect('assign live human for denial check', 200, `${internal}/cards/${cardId}/assign-review`, { reviewerId: human.actorId });
  await owner.expect('local-only has no review tuple', 409, `${internal}/cards/${cardId}/review`, undefined, { code: 'not_in_review' });
  assert.notEqual(me.actorId, result.answer.actorId);
});

test('client renders only allowlisted field hints, ignoring untrusted server text', async t => {
  const fake = `fake_${randomUUID()}`;
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(422, { 'content-type': 'application/problem+json' });
    res.end(JSON.stringify({ detail: 'untrusted detail', fields: [
      { path: '$/ownerRole', code: 'required', hint: 'untrusted hint' },
      { path: '$/options/sensitiveBadKey', code: 'required' },
      { path: '$/context', code: 'untrusted_code' },
    ] }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const shell = await cliFixture(t, `http://127.0.0.1:${server.address().port}`);
  await shell.token(fake);
  const result = await shell.run(['decision', 'request', '--project', 'fixture'], {});
  assert.equal(result.code, 4);
  assert.match(result.stderr, /\$\/ownerRole: Supply this required field/);
  assert.doesNotMatch(result.stderr, /untrusted|sensitiveBadKey/);
  assert.equal(result.stdout, '');
});
