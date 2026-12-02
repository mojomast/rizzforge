import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const image = process.env.RIZZFORGE_OWNERSHIP_IMAGE;
const skip = image ? false : 'set RIZZFORGE_OWNERSHIP_IMAGE to the production image built from this checkout';
const digest = value => createHash('sha256').update(value).digest('hex');

// Child output can contain credentials. Never attach it (or the child error) to an assertion.
async function docker(...args) {
  try {
    const { stdout, stderr } = await exec('docker', args, { timeout: 60_000 });
    return (args[0] === 'logs' ? `${stdout}\n${stderr}` : stdout).trim();
  }
  catch { return null; }
}

async function fixture(t) {
  const name = `rizzforge-ownership-${randomUUID()}`;
  const listener = createServer();
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await docker('rm', '-fv', name);
    await docker('volume', 'rm', name);
  });
  assert.ok(await docker('run', '-d', '--name', name, '--mount', `type=volume,src=${name},dst=/data`,
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--stop-timeout', '60',
    '-e', `RIZZFORGE_ORIGIN=${origin}`, '-p', `127.0.0.1:${port}:7410`, image), 'production container failed to start');
  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) {
    ready = await fetch(`${origin}/readyz`, { signal: AbortSignal.timeout(1_000) }).then(r => r.ok, () => false);
    if (!ready) await delay(250);
  }
  assert.ok(ready, 'production server did not become ready');

  async function request(path, { body, auth, key = randomUUID() } = {}) {
    try {
      const res = await fetch(origin + path, {
        method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
        headers: { Origin: origin, ...auth, ...(body === undefined ? {} : {
          'Content-Type': 'application/json', 'Idempotency-Key': key,
        }) }, body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0], body: await res.json() };
    } catch { assert.fail(`fixture request or JSON decode failed: ${path}`); }
  }
  function expect(reply, status, label, code) {
    assert.equal(reply.status, status, `${label}: unexpected HTTP status`);
    if (code !== undefined) assert.ok(reply.body.code === code, `${label}: expected ${code}`);
    if (status >= 400) assert.ok(!reply.cookie, `${label}: denied request issued a cookie`);
    return reply.body;
  }
  const sql = text => docker('exec', name, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
    '-h', '/run/rizzforge-pg', '-U', 'rizzforge_admin', '-d', 'rizzforge', '-c', text);
  const mint = () => docker('exec', '-t', name, 'node', '/app/apps/api/identity/recovery.mjs', 'mint');
  const recovery = recoveryGrant => request('/internal/recover', { body: { recoveryGrant } });
  const session = auth => request('/internal/session', { auth });
  const credentials = [];
  function browser(reply, status, label) {
    const { actor, csrf } = expect(reply, status, label);
    assert.ok(/^rizzforge_session=[\w-]{43}$/.test(reply.cookie) && /^[a-f0-9]{64}$/.test(csrf), `${label}: malformed session`);
    credentials.push(reply.cookie.slice('rizzforge_session='.length), csrf);
    return { actor, auth: { Cookie: reply.cookie, 'X-CSRF-Token': csrf } };
  }
  const setupSecret = await docker('exec', name, 'cat', '/data/setup-token');
  assert.ok(setupSecret, 'setup token unavailable');
  credentials.push(setupSecret);
  const incumbent = browser(await request('/internal/setup', {
    body: { setupSecret, displayName: 'Fixture incumbent', projectName: 'Fixture project' },
  }), 201, 'setup');
  const { instanceFingerprint } = expect(await request('/enroll/v1/protocol'), 200, 'enrollment protocol');
  const invitation = (role, displayName) => ({ role, purpose: 'human_device', displayName,
    expiresAt: new Date(Date.now() + 60 * 60_000).toISOString() });
  async function invite(auth, body) {
    const reply = await request('/api/v1/invitations', { auth, body });
    if (reply.status === 201) credentials.push(reply.body.redeemMaterial);
    return reply;
  }
  async function prepare({ auth, label, role = 'director', issued }) {
    const { invitation: grant, redeemMaterial } = issued ?? expect(await invite(auth, invitation(role, label)), 201, `invite ${label}`);
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const der = publicKey.export({ format: 'der', type: 'spki' });
    const proof = challenge => sign(null, Buffer.from(challenge), privateKey).toString('base64url');
    const { attemptId, challenge } = expect(await request('/enroll/v1/attempts', { body: { inviteId: grant.id,
      inviteProof: redeemMaterial, applicationPublicKey: der.toString('base64url'), transportPublicKey: 'local-dev',
    } }), 201, `start ${label}`);
    const approve = approver => request(`/internal/enrollment-attempts/${attemptId}/approve`, {
      auth: approver, body: { deviceFingerprint: digest(der) },
    });
    const confirm = confirmation => {
      credentials.push(confirmation.authorizationReceipt);
      return request(`/enroll/v1/attempts/${attemptId}/confirm`, { body: {
        authorizationReceipt: confirmation.authorizationReceipt, possessionProof: proof(challenge),
      } });
    };
    async function pair({ deviceId, activationGrant }) {
      credentials.push(activationGrant);
      const transcript = JSON.stringify(['rizzforge-local-activation-v1', instanceFingerprint, deviceId, activationGrant]);
      const activation = { activationGrant, possessionProof: proof(transcript) };
      const activated = expect(await request('/api/v1/activation', { body: activation }), 200, `activate ${label}`);
      expect(await request('/api/v1/activation', { body: activation }), 401, `spent activation ${label}`, 'invalid_activation_grant');
      const { challenge: pairingChallenge } = expect(await request('/internal/device-challenges', { body: { deviceId } }), 200, `challenge ${label}`);
      const paired = browser(await request('/internal/pair', { body: { deviceId, possessionProof: proof(pairingChallenge) } }), 200, `pair ${label}`);
      assert.equal(paired.actor.actorId, activated.actorId);
      assert.equal(paired.actor.deviceId, deviceId);
      return paired;
    }
    return { approve, confirm, pair };
  }
  async function enroll(label) {
    const pending = await prepare({ auth: incumbent.auth, label });
    const approval = expect(await pending.approve(incumbent.auth), 200, `approve ${label}`);
    const result = await pending.pair(expect(await pending.confirm(approval), 201, `confirm ${label}`));
    expect(await pending.confirm(approval), 401, `spent enrollment receipt ${label}`, 'invalid_enrollment_proof');
    return { ...result, replay: () => pending.confirm(approval) };
  }
  async function assertRedacted() {
    const logs = await docker('logs', name);
    const audit = await sql('SELECT row_to_json(identity_audit) FROM identity_audit');
    assert.ok(logs && audit, 'could not inspect process logs and identity audit');
    assert.ok(credentials.every(value => !logs.includes(value) && !audit.includes(value)),
      'fixture secret found in process logs or identity audit');
  }
  return { request, expect, sql, mint, recovery, session, incumbent, browser, credentials, invitation, invite, prepare, enroll, assertRedacted };
}

// Only generated IDs returned by this fresh fixture may be used in fixture SQL.
function uuid(value) {
  assert.ok(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value), 'invalid fixture ID');
  return `'${value}'`;
}

test('live role checks, decision receipts, and recovery follow the committed DB fixture transition', { skip, timeout: 180_000 }, async t => {
  const f = await fixture(t);
  const { request, expect, sql, mint, recovery, session, incumbent, invitation, invite } = f;
  const successor = await f.enroll('Fixture successor');
  const sibling = await f.enroll('Fixture sibling director');
  const { actorId: oldId, projectId, workspaceId } = incumbent.actor;
  const { actorId: newId } = successor.actor;
  const actors = [incumbent, successor, sibling].map(({ actor }) => actor.actorId);
  assert.equal(new Set(actors).size, 3);
  for (const person of [incumbent, successor, sibling]) {
    assert.equal(person.actor.actorType, 'human');
    assert.equal(person.actor.projectId, projectId);
    assert.equal(person.actor.workspaceId, workspaceId);
  }
  const old = uuid(oldId), next = uuid(newId);
  const who = async (person, role) => {
    const { actor } = expect(await session(person.auth), 200, `session as ${role}`);
    assert.equal(actor.actorId, person.actor.actorId);
    assert.equal(actor.deviceId, person.actor.deviceId);
    assert.equal(actor.role, role);
    assert.equal(actor.scopes.includes('tenant:invite'), role === 'owner');
  };
  await who(incumbent, 'owner');
  await who(successor, 'director');
  await who(sibling, 'director');
  const originPath = `/internal/projects/${projectId}`;
  const inbox = `${originPath}/decision-inbox`;
  const readInbox = async auth => expect(await request(inbox, { auth }), 200, 'read decision inbox').groups.flatMap(group => group.items);
  const lookup = async (auth, entry) => (await readInbox(auth)).find(item => item.decision.id === entry.id);
  const answer = (entry, auth, key = randomUUID()) => request(`${inbox}/${entry.id}/answer`, {
    auth, key, body: { expectedRevision: entry.revision, choiceId: 'matte', scope: 'artifact' },
  });
  expect(await request(`${originPath}/sample`, { auth: incumbent.auth, body: {} }), 201, 'install synthetic project');
  const [sample] = await readInbox(incumbent.auth);
  assert.equal(sample.decision.request.ownerRole, 'owner');
  async function decision(ownerRole, title) {
    return expect(await request(`/api/v1/projects/${projectId}/decisions`, {
      auth: incumbent.auth, body: { ...sample.decision.request, ownerRole, title },
    }), 201, 'open role-routed decision');
  }
  const ownerAnswered = sample.decision;
  const ownerOpen = await decision('owner', 'Owner handoff');
  const directorAnswered = await decision('director', 'Incumbent director decision');
  const directorOpen = await decision('director', 'Sibling director decision');
  const ownerKey = randomUUID(), directorKey = randomUUID();
  const previous = expect(await answer(ownerAnswered, incumbent.auth, ownerKey), 200, 'answer as incumbent owner');
  assert.equal(previous.revision, ownerAnswered.revision + 1);
  assert.deepEqual(expect(await answer(ownerAnswered, incumbent.auth, ownerKey), 200, 'authorized owner receipt replay'), previous);
  expect(await answer(ownerOpen, successor.auth), 403, 'director cannot answer owner decision', 'forbidden');
  expect(await answer(directorAnswered, incumbent.auth), 403, 'owner cannot answer director decision', 'forbidden');

  const oldGrant = await mint();
  assert.ok(/^[\w-]{43}$/.test(oldGrant ?? ''), 'incumbent local mint failed');
  f.credentials.push(oldGrant);
  const assertOldGrantStillLive = async () => assert.ok(await sql(`SELECT grant_hash FROM identity_owner_recovery
    WHERE owner_id=${old} AND expires_at>clock_timestamp()`) === digest(oldGrant), 'old recovery grant is absent, different or expired');

  // These are intentionally DB-only fixture changes on an isolated volume, not an operator workflow.
  assert.equal(await sql(`UPDATE identity_actors SET role='director' WHERE id=${old} AND role='owner' RETURNING role`), 'director');
  await who(incumbent, 'director');
  assert.ok(await mint() === null, 'local mint succeeded without a live installation owner');
  await assertOldGrantStillLive();
  expect(await recovery(oldGrant), 401, 'live recovery grant after incumbent demotion', 'invalid_recovery_grant');
  expect(await invite(incumbent.auth, invitation('observer', 'Denied incumbent invite')), 403, 'demoted owner cannot issue invite', 'owner_required');
  expect(await answer(ownerAnswered, incumbent.auth, ownerKey), 403, 'demoted owner cannot replay stored answer', 'forbidden');
  expect(await answer(ownerOpen, incumbent.auth), 403, 'demoted owner cannot answer open owner decision', 'forbidden');

  assert.equal(await sql(`BEGIN;
    UPDATE identity_actors SET role='owner' WHERE id=${next} AND role='director' RETURNING role;
    UPDATE identity_installation SET owner_id=${next} WHERE owner_id=${old} RETURNING owner_id;
    COMMIT;`), `owner\n${newId}`);
  await who(incumbent, 'director');
  await who(successor, 'owner');
  await assertOldGrantStillLive();
  expect(await recovery(oldGrant), 401, 'live recovery grant after owner pointer change', 'invalid_recovery_grant');
  expect(await successor.replay(), 401, 'old spent enrollment receipt after owner pointer change', 'invalid_enrollment_proof');
  expect(await answer(ownerAnswered, incumbent.auth, ownerKey), 403, 'incumbent still cannot replay prior owner receipt', 'forbidden');
  expect(await answer(ownerAnswered, successor.auth, ownerKey), 409, 'successor cannot inherit incumbent receipt', 'revision_conflict');
  expect(await answer(ownerOpen, { ...successor.auth, 'X-CSRF-Token': incumbent.auth['X-CSRF-Token'] }), 403,
    'incumbent CSRF with successor cookie', 'invalid_csrf');
  assert.equal((await lookup(successor.auth, ownerOpen)).decision.state, 'open');
  expect(await answer(ownerOpen, successor.auth), 200, 'existing successor session answers owner decision');
  assert.equal((await lookup(successor.auth, ownerOpen)).answer.actorId, newId);
  assert.equal((await lookup(successor.auth, ownerAnswered)).answer.actorId, oldId);

  const directed = expect(await answer(directorAnswered, incumbent.auth, directorKey), 200, 'incumbent still has director authority');
  assert.deepEqual(expect(await answer(directorAnswered, incumbent.auth, directorKey), 200, 'authorized director receipt replay'), directed);
  expect(await answer(directorOpen, successor.auth), 403, 'promoted owner cannot answer director decision', 'forbidden');
  assert.equal(await sql(`UPDATE identity_actors SET role='observer' WHERE id=${old} AND role='director' RETURNING role`), 'observer');
  await who(incumbent, 'observer');
  expect(await answer(directorAnswered, incumbent.auth, directorKey), 403, 'former director cannot replay stored answer', 'scope_required');
  expect(await answer(directorOpen, incumbent.auth), 403, 'former director cannot answer open decision', 'scope_required');
  await who(sibling, 'director');
  expect(await answer(directorOpen, sibling.auth), 200, 'sibling director remains authorized');
  assert.equal((await lookup(sibling.auth, directorOpen)).answer.actorId, sibling.actor.actorId);

  const newGrant = await mint();
  assert.ok(/^[\w-]{43}$/.test(newGrant ?? ''), 'successor local mint failed');
  f.credentials.push(newGrant);
  assert.equal(await sql('SELECT owner_id FROM identity_owner_recovery'), newId);
  expect(await request('/internal/recover', { body: { recoveryGrant: newGrant }, auth: incumbent.auth }), 403,
    'other authenticated actor cannot consume successor grant', 'separate_recovery_browser_required');
  const replacement = f.browser(await recovery(newGrant), 200, 'recover successor');
  assert.equal(replacement.actor.actorId, newId);
  assert.notEqual(replacement.actor.deviceId, successor.actor.deviceId);
  assert.equal(replacement.actor.workspaceId, workspaceId);
  assert.equal(replacement.actor.projectId, projectId);
  await who(replacement, 'owner');
  expect(await session(successor.auth), 401, 'recovery revokes successor previous session', 'invalid_or_revoked_credential');
  expect(await recovery(newGrant), 401, 'replayed successor grant', 'invalid_recovery_grant');
  await who(incumbent, 'observer');
  await who(sibling, 'director');
  expect(await invite(replacement.auth, invitation('observer', 'Fresh owner invite')), 201, 'recovered session issues invite');
  assert.equal(await sql(`SELECT count(*) FROM identity_audit m JOIN identity_audit r USING (workspace_id, actor_id, subject_id)
    WHERE m.actor_id=${next} AND m.action='owner.recovery.mint' AND r.action='owner.recovery.redeem'`), '1');
  await f.assertRedacted();
});

test('characterization only: outstanding local enrollment approval survives the DB fixture transition', { skip, timeout: 180_000 }, async t => {
  const f = await fixture(t);
  const { incumbent, expect, sql, invitation, invite } = f;
  const successor = await f.enroll('Fixture successor');
  const pending = await f.prepare({ auth: incumbent.auth, label: 'Fixture approved before transition', role: 'observer' });
  const approval = expect(await pending.approve(incumbent.auth), 200, 'approve before transition');
  const issued = expect(await invite(incumbent.auth, invitation('observer', 'Fixture issued but not approved')), 201, 'issue before transition');

  const old = uuid(incumbent.actor.actorId), next = uuid(successor.actor.actorId);
  assert.equal(await sql(`BEGIN;
    UPDATE identity_actors SET role='director' WHERE id=${old} AND role='owner' RETURNING role;
    UPDATE identity_actors SET role='owner' WHERE id=${next} AND role='director' RETURNING role;
    UPDATE identity_installation SET owner_id=${next} WHERE owner_id=${old} RETURNING owner_id;
    COMMIT;`), `director\nowner\n${successor.actor.actorId}`);

  const unapproved = await f.prepare({ issued, label: 'Fixture issued but not approved' });
  expect(await unapproved.approve(incumbent.auth), 403, 'incumbent cannot approve after transition', 'owner_required');
  expect(await unapproved.confirm(approval), 401, 'approval for a different attempt is invalid', 'invalid_enrollment_proof');

  // Pin the observed carry-over as evidence, not as the desired transfer policy.
  const device = expect(await pending.confirm(approval), 201, 'pre-transition approval is still consumable');
  const paired = await pending.pair(device);
  assert.equal(paired.actor.role, 'observer');
  assert.equal(paired.actor.workspaceId, incumbent.actor.workspaceId);
  assert.equal(paired.actor.projectId, incumbent.actor.projectId);
  expect(await f.session(paired.auth), 200, 'device admitted under earlier approval');
  expect(await pending.confirm(approval), 401, 'consumed approval cannot be replayed', 'invalid_enrollment_proof');
  t.diagnostic('Observed carry-over: a pre-transition enrollment approval admitted its bound observer after the DB fixture change; not an invalidation pass.');
  await f.assertRedacted();
});
