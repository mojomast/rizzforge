import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const image = process.env.RIZZFORGE_OWNERSHIP_IMAGE;
const legacyImage = process.env.RIZZFORGE_OWNERSHIP_LEGACY_IMAGE;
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

async function fixture(t, initialImage = image) {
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
  async function start(target) {
    assert.ok(await docker('run', '-d', '--name', name, '--mount', `type=volume,src=${name},dst=/data`,
      '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--stop-timeout', '60',
      '-e', `RIZZFORGE_ORIGIN=${origin}`, '-p', `127.0.0.1:${port}:7410`, target), 'production container failed to start');
    let ready = false;
    for (let i = 0; i < 120 && !ready; i++) {
      ready = await fetch(`${origin}/readyz`, { signal: AbortSignal.timeout(1_000) }).then(r => r.ok, () => false);
      if (!ready) await delay(250);
    }
    assert.ok(ready, 'production server did not become ready');
  }
  await start(initialImage);
  async function upgrade() {
    assert.notEqual(await docker('stop', name), null, 'could not stop old container');
    assert.notEqual(await docker('rm', name), null, 'could not remove stopped container');
    await start(image);
  }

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
  const psql = role => ['exec', name, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1',
    '-h', '/run/rizzforge-pg', '-U', role, '-d', 'rizzforge'];
  const sql = (text, role = 'rizzforge_admin') => docker(...psql(role), '-c', text);
  async function holdWrite(statement, whileLocked) {
    const args = psql('rizzforge_admin');
    const child = spawn('docker', [args[0], '-i', ...args.slice(1)], { stdio: ['pipe', 'pipe', 'ignore'] });
    const lines = createInterface({ input: child.stdout });
    child.stdin.on('error', () => {});
    const finished = new Promise(resolve => {
      child.once('error', () => resolve(false));
      child.once('close', code => resolve(code === 0));
    });
    const locked = new Promise(resolve => lines.once('line', text => resolve(text === 'fixture-locked')));
    child.stdin.write(`BEGIN; SET LOCAL idle_in_transaction_session_timeout='8s';\n${statement}\n\\echo fixture-locked\n`);
    try {
      assert.ok(await Promise.race([locked, finished.then(() => false), delay(4_000, false, { ref: false })]),
        'fixture write did not acquire its lock');
      await whileLocked();
      child.stdin.end('COMMIT;\n');
      assert.ok(await finished, 'could not commit the held fixture write');
    } finally {
      if (!child.stdin.writableEnded) child.stdin.end('ROLLBACK;\n');
      await finished;
      lines.close();
    }
  }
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
  async function prepare({ auth, label, role = 'director' }) {
    const { invitation: grant, redeemMaterial } = expect(await invite(auth, invitation(role, label)), 201, `invite ${label}`);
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
    function activate({ deviceId, activationGrant }) {
      credentials.push(activationGrant);
      const transcript = JSON.stringify(['rizzforge-local-activation-v1', instanceFingerprint, deviceId, activationGrant]);
      const activation = { activationGrant, possessionProof: proof(transcript) };
      return request('/api/v1/activation', { body: activation });
    }
    async function pair(device) {
      const { deviceId } = device;
      const activated = expect(await activate(device), 200, `activate ${label}`);
      expect(await activate(device), 401, `spent activation ${label}`, 'invalid_activation_grant');
      const { challenge: pairingChallenge } = expect(await request('/internal/device-challenges', { body: { deviceId } }), 200, `challenge ${label}`);
      const paired = browser(await request('/internal/pair', { body: { deviceId, possessionProof: proof(pairingChallenge) } }), 200, `pair ${label}`);
      assert.equal(paired.actor.actorId, activated.actorId);
      assert.equal(paired.actor.deviceId, deviceId);
      return paired;
    }
    return { attemptId, approve, confirm, activate, pair };
  }
  async function enroll(label, auth = incumbent.auth) {
    const pending = await prepare({ auth, label });
    const approval = expect(await pending.approve(auth), 200, `approve ${label}`);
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
  return { request, expect, sql, holdWrite, mint, recovery, session, incumbent, browser, credentials,
    invitation, invite, prepare, enroll, assertRedacted, upgrade };
}

async function stageAdmission(f, approvalAuth, label) {
  const pending = await f.prepare({ auth: approvalAuth, label: `${label} pending`, role: 'observer' });
  const approval = f.expect(await pending.approve(approvalAuth), 200, `approve ${label} pending`);
  const confirmed = await f.prepare({ auth: approvalAuth, label: `${label} confirmed`, role: 'observer' });
  const receipt = f.expect(await confirmed.approve(approvalAuth), 200, `approve ${label} confirmed`);
  const device = f.expect(await confirmed.confirm(receipt), 201, `confirm ${label} before change`);
  return { pending, confirmed, approval, device };
}

async function expectAdmissionDenied(f, { pending, confirmed, approval, device }, label) {
  const attempt = uuid(pending.attemptId), pendingDevice = uuid(device.deviceId);
  // Prove these were still unspent and unexpired, and denial did not consume them.
  async function stillPending() {
    assert.equal(await f.sql(`SELECT count(*) FROM identity_attempts a JOIN identity_invites i ON i.id=a.invite_id
      WHERE a.id=${attempt} AND a.receipt_hash IS NOT NULL AND a.receipt_expires_at>clock_timestamp()
      AND a.expires_at>clock_timestamp() AND i.expires_at>clock_timestamp() AND i.redeemed_at IS NULL AND i.revoked_at IS NULL`), '1');
    assert.equal(await f.sql(`SELECT count(*) FROM identity_activations a JOIN identity_devices d ON d.id=a.device_id
      WHERE d.id=${pendingDevice} AND a.used_at IS NULL AND a.expires_at>clock_timestamp() AND d.activated_at IS NULL`), '1');
  }
  await stillPending();
  f.expect(await pending.confirm(approval), 401, `${label}: pending approval`, 'invalid_enrollment_proof');
  f.expect(await confirmed.activate(device), 401, `${label}: pending activation`, 'invalid_activation_grant');
  f.expect(await f.request('/internal/device-challenges', { body: { deviceId: device.deviceId } }), 401,
    `${label}: denied device cannot get credentials`, 'device_not_active');
  await stillPending();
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
  const admission = await stageAdmission(f, incumbent.auth, 'Incumbent');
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
  await expectAdmissionDenied(f, admission, 'after demotion');

  assert.equal(await sql(`BEGIN;
    UPDATE identity_actors SET role='owner' WHERE id=${next} AND role='director' RETURNING role;
    UPDATE identity_installation SET owner_id=${next} WHERE owner_id=${old} RETURNING owner_id;
    COMMIT;`), `owner\n${newId}`);
  await who(incumbent, 'director');
  await who(successor, 'owner');
  await assertOldGrantStillLive();
  expect(await recovery(oldGrant), 401, 'live recovery grant after owner pointer change', 'invalid_recovery_grant');
  expect(await successor.replay(), 401, 'old spent enrollment receipt after owner pointer change', 'invalid_enrollment_proof');
  await expectAdmissionDenied(f, admission, 'after owner pointer change');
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
  const fresh = await f.enroll('Fresh successor admission', replacement.auth);
  await who(fresh, 'director');
  assert.equal(await sql(`SELECT count(*) FROM identity_audit m JOIN identity_audit r USING (workspace_id, actor_id, subject_id)
    WHERE m.actor_id=${next} AND m.action='owner.recovery.mint' AND r.action='owner.recovery.redeem'`), '1');
  await f.assertRedacted();
});

test('pending admissions do not revive when the actor, owner pointer, or original device is restored', { skip, timeout: 180_000 }, async t => {
  const f = await fixture(t);
  const { incumbent, expect, sql, session } = f;
  const successor = await f.enroll('Fixture successor');
  const sibling = await f.enroll('Activated sibling');
  const old = uuid(incumbent.actor.actorId), next = uuid(successor.actor.actorId);
  const byRole = await stageAdmission(f, incumbent.auth, 'Role cycle');
  assert.equal(await sql(`BEGIN;
    UPDATE identity_actors SET role='director' WHERE id=${old} AND role='owner' RETURNING role;
    UPDATE identity_actors SET role='owner' WHERE id=${old} AND role='director' RETURNING role;
    COMMIT;`), 'director\nowner');
  await expectAdmissionDenied(f, byRole, 'after role loss and restoration alone');

  // Isolate the owner-pointer generation: keep the original actor and device
  // untouched. Only use this dual-owner-role state in the DB fixture.
  const byInstallation = await stageAdmission(f, incumbent.auth, 'Incumbency cycle');
  let confirming, activating;
  await f.holdWrite(`UPDATE identity_actors SET role='owner' WHERE id=${next} AND role='director';
    UPDATE identity_installation SET owner_id=${next} WHERE owner_id=${old};`, async () => {
    confirming = byInstallation.pending.confirm(byInstallation.approval);
    activating = byInstallation.confirmed.activate(byInstallation.device);
    // Both HTTP requests must wait on the real PostgreSQL installation row;
    // after commit they must reject rather than use the pre-change view.
    let waiting = false;
    for (let i = 0; i < 30 && !waiting; i++) {
      waiting = await sql(`SELECT count(*) FROM pg_stat_activity WHERE usename='rizzforge'
        AND cardinality(pg_blocking_pids(pid))>0`) === '2';
      if (!waiting) await delay(40);
    }
    assert.ok(waiting, 'confirmation and activation did not both wait on installation authority');
  });
  expect(await confirming, 401, 'racing confirmation after owner edit', 'invalid_enrollment_proof');
  expect(await activating, 401, 'racing activation after owner edit', 'invalid_activation_grant');
  assert.equal(await sql('SELECT owner_id FROM identity_installation'), successor.actor.actorId);
  await expectAdmissionDenied(f, byInstallation, 'after loss of incumbency alone');
  assert.equal(await sql(`UPDATE identity_installation SET owner_id=${old} WHERE owner_id=${next} RETURNING owner_id`), incumbent.actor.actorId);
  await expectAdmissionDenied(f, byInstallation, 'after restoration of incumbency alone');

  const byDevice = await stageAdmission(f, incumbent.auth, 'Original device');
  const grant = await f.mint();
  assert.ok(/^[\w-]{43}$/.test(grant ?? ''), 'owner local mint failed');
  f.credentials.push(grant);
  const replacement = f.browser(await f.recovery(grant), 200, 'recover same owner');
  assert.equal(replacement.actor.actorId, incumbent.actor.actorId);
  assert.notEqual(replacement.actor.deviceId, incumbent.actor.deviceId);
  expect(await session(incumbent.auth), 401, 'approving device revoked', 'invalid_or_revoked_credential');
  await expectAdmissionDenied(f, byDevice, 'after recovery revokes original approving device');
  const oldDevice = uuid(incumbent.actor.deviceId);
  // Restore the precise old row as a fixture only, to prove a device epoch
  // change cannot be ignored even if the original approved device is active.
  assert.equal(await sql(`UPDATE identity_devices SET revoked_at=NULL WHERE id=${oldDevice} AND revoked_at IS NOT NULL RETURNING id`),
    incumbent.actor.deviceId);
  expect(await session(incumbent.auth), 200, 'original device fixture reinstated');
  await expectAdmissionDenied(f, byDevice, 'after restoration of original approving device');

  const liveSibling = expect(await session(sibling.auth), 200, 'active sibling survives approval invalidation');
  assert.equal(liveSibling.actor.actorId, sibling.actor.actorId);
  const fresh = await f.enroll('Fresh approval from replacement device', replacement.auth);
  expect(await session(fresh.auth), 200, 'fresh approval from replacement device works');
  assert.equal(await sql(`SELECT has_column_privilege(current_user,'identity_installation','owner_generation','UPDATE'),
    has_column_privilege(current_user,'identity_actors','authority_generation','UPDATE'),
    has_column_privilege(current_user,'identity_devices','authority_generation','UPDATE'),
    has_table_privilege(current_user,'identity_attempts','UPDATE')`, 'rizzforge'), 'f|f|f|f');
  await f.assertRedacted();
});

test('production upgrade denies unbound legacy pending admissions but preserves active sessions', {
  skip: skip || (legacyImage ? false : 'set RIZZFORGE_OWNERSHIP_LEGACY_IMAGE to the pre-binding production image'), timeout: 180_000,
}, async t => {
  const f = await fixture(t, legacyImage);
  const sibling = await f.enroll('Activated before upgrade');
  const legacy = await stageAdmission(f, f.incumbent.auth, 'Legacy');
  assert.equal(await f.sql(`SELECT count(*) FROM information_schema.columns
    WHERE table_name='identity_attempts' AND column_name='approval_owner_id'`), '0');
  await f.assertRedacted();
  await f.upgrade();
  assert.equal(await f.sql(`SELECT count(*) FROM identity_attempts WHERE approval_owner_id IS NULL
    AND id IN (${uuid(legacy.pending.attemptId)},${uuid(legacy.confirmed.attemptId)})`), '2');
  await expectAdmissionDenied(f, legacy, 'after additive migration');
  f.expect(await f.session(sibling.auth), 200, 'activated legacy sibling survives upgrade');
  const reissued = await f.enroll('Reissued after upgrade');
  f.expect(await f.session(reissued.auth), 200, 'reissued approval works after upgrade');
  await f.assertRedacted();
});
