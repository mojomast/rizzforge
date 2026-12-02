import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { authenticate, handleIdentity, initIdentity } from '../../apps/api/identity/index.mjs';

const database = process.env.IDENTITY_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
const skip = database ? false : 'provide IDENTITY_TEST_DATABASE_URL to run the real PostgreSQL fixture';
const contract = JSON.parse(await readFile(new URL('../../contracts/openapi.json', import.meta.url)));
const hash = (value) => createHash('sha256').update(value).digest('hex');
const later = () => new Date(Date.now() + 60 * 60_000).toISOString();
const cookie = (response) => ({ cookie: response.headers['Set-Cookie'].split(';')[0] });
const admin = (response) => ({ ...cookie(response), 'x-csrf-token': response.body.csrf });
const bearer = (response) => ({ authorization: `Bearer ${response.body.accessToken}` });
const wrong = () => randomBytes(32).toString('base64url');

async function fixture(t, { init = true, split = false } = {}) {
  const { Pool } = createRequire(import.meta.url)('pg');
  const schema = `t01_${randomUUID().replaceAll('-', '')}`;
  const root = await mkdtemp(join(tmpdir(), 'rizzforge-identity-'));
  const old = process.env.RIZZFORGE_DATA;
  process.env.RIZZFORGE_DATA = root;
  const options = { connectionString: database, options: `-c search_path=${schema} -c statement_timeout=7000` };
  const migration = new Pool(options);
  let pool = migration;
  const role = `${schema}_runtime`;
  t.after(async () => {
    if (pool !== migration) await pool.end();
    await migration.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    if (split) await migration.query(`DROP ROLE IF EXISTS ${role}`);
    await migration.end();
    await rm(root, { recursive: true, force: true });
    if (old === undefined) delete process.env.RIZZFORGE_DATA;
    else process.env.RIZZFORGE_DATA = old;
  });
  await migration.query(`CREATE SCHEMA ${schema}`);
  if (split) {
    await migration.query(`CREATE ROLE ${role} NOLOGIN; GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
    pool = new Pool({ ...options, options: `${options.options} -c role=${role}` });
  }
  const initialize = () => initIdentity(pool, migration);
  if (init) await initialize();
  const tx = async (fn) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  };
  const call = async (method, path, body, headers = {}, extra = {}) => {
    try {
      return await tx((client) => handleIdentity({ method, path, body, params: {}, origin: 'http://127.0.0.1:8080',
        req: { headers: { 'idempotency-key': randomUUID(), ...headers } }, client, pool, ...extra }));
    } catch (err) {
      if (!err.status) throw err;
      return { status: err.status, body: { code: err.code } };
    }
  };
  const readToken = async () => (await readFile(join(root, 'setup-token'), 'utf8')).trim();
  const setup = async () => call('POST', '/internal/setup', { setupSecret: await readToken(), displayName: 'Fixture Owner', projectName: 'Fixture Project' });
  return { pool, migration, call, setup, tx, initialize, readToken, root };
}

async function invite(call, owner, purpose = 'agent_device', headers = {}) {
  return call('POST', '/api/v1/invitations', { displayName: 'Fixture member', role: purpose === 'agent_device' ? 'implementer' : 'observer',
    purpose, expiresAt: later() }, { ...admin(owner), ...headers });
}

function device() {
  const keys = generateKeyPairSync('ed25519');
  const der = keys.publicKey.export({ format: 'der', type: 'spki' });
  return { applicationPublicKey: der.toString('base64url'), deviceFingerprint: hash(der),
    proof: (challenge) => sign(null, Buffer.from(challenge), keys.privateKey).toString('base64url') };
}

const start = (call, i, d, extra) => call('POST', '/enroll/v1/attempts', { inviteId: i.body.invitation.id, inviteProof: i.body.redeemMaterial,
  applicationPublicKey: d.applicationPublicKey, transportPublicKey: 'local-dev', ...extra });
const approve = (call, owner, a, d) => call('POST', `/internal/enrollment-attempts/${a.body.attemptId}/approve`,
  { deviceFingerprint: d.deviceFingerprint }, admin(owner));
const confirm = (call, a, d, approval) => call('POST', `/enroll/v1/attempts/${a.body.attemptId}/confirm`,
  { possessionProof: d.proof(a.body.challenge), authorizationReceipt: approval.body.authorizationReceipt });
const activate = (call, enrollment, device, fingerprint) => call('POST', '/api/v1/activation', {
  activationGrant: enrollment.body.activationGrant, possessionProof: device.proof(JSON.stringify(['rizzforge-local-activation-v1',
    fingerprint, enrollment.body.deviceId, enrollment.body.activationGrant])),
});

async function provision(call, owner, purpose) {
  const d = device();
  const i = await invite(call, owner, purpose);
  assert.equal(i.status, 201);
  assert.equal(typeof i.body.invitation.expiresAt, 'string');
  const a = await start(call, i, d);
  assert.equal(a.status, 201);
  assert.equal(typeof a.body.expiresAt, 'string');
  const approval = await approve(call, owner, a, d);
  assert.equal(approval.status, 200);
  const result = await confirm(call, a, d, approval);
  assert.equal(result.status, 201);
  assert.equal(typeof result.body.expiresAt, 'string');
  const { body: { instanceFingerprint } } = await call('GET', '/enroll/v1/protocol');
  assert.equal((await activate(call, result, d, instanceFingerprint)).status, 200);
  const { deviceId } = result.body;
  const challenge = await call('POST', '/internal/device-challenges', { deviceId });
  assert.equal(challenge.status, 200);
  const exchange = { deviceId, possessionProof: d.proof(challenge.body.challenge) };
  const sessionPath = purpose === 'human_device' ? '/internal/pair' : '/internal/agent-credential';
  const credential = await call('POST', sessionPath, exchange);
  assert.equal(credential.status, 200);
  assert.equal((await call('POST', sessionPath, exchange)).status, 401);
  return { credential, deviceId };
}

test('setup file is private, survives initialization, and only one concurrent owner commits', { skip }, async (t) => {
  const { readToken, root, call, pool, initialize, setup } = await fixture(t, { init: false });
  await Promise.all([initialize(), initialize()]);
  const token = await readToken();
  assert.equal((await stat(join(root, 'setup-token'))).mode & 0o777, 0o600);
  const protocol = (await call('GET', '/enroll/v1/protocol')).body;
  await initialize();
  assert.ok(token === await readToken(), 'setup credential must not change');
  const attempts = await Promise.all([setup(), setup()]);
  assert.deepEqual(attempts.map((r) => r.status).sort(), [201, 409]);
  const owner = attempts.find((r) => r.status === 201);
  assert.ok(/HttpOnly; SameSite=Strict/.test(owner.headers['Set-Cookie']), 'owner session cookie restrictions');
  assert.equal((await pool.query('SELECT count(*)::integer AS n FROM identity_actors')).rows[0].n, 1);
  assert.equal((await pool.query('SELECT setup_hash FROM identity_installation')).rows[0].setup_hash, null);
  await initialize();
  await assert.rejects(readToken, { code: 'ENOENT' });
  assert.deepEqual((await call('GET', '/enroll/v1/protocol')).body, protocol);
  const session = await call('GET', '/internal/session', undefined, cookie(owner));
  assert.deepEqual(session.body.actor, owner.body.actor);
  assert.ok(session.body.csrf===owner.body.csrf, 'owner CSRF binding survives restart');
  assert.equal((await call('POST', '/internal/setup', { setupSecret: token, displayName: 'Again', projectName: 'Again' })).status, 409);
  assert.equal(await call('GET', '/arbitrary'), null);
});

test('bootstrap refuses symlinks and setup throttles invalid submissions', { skip }, async (t) => {
  const { readToken, root, call, initialize } = await fixture(t, { init: false });
  await symlink('/dev/null', join(root, 'setup-token'));
  await assert.rejects(initialize, { code: 'ELOOP' });
  await rm(join(root, 'setup-token'));
  await initialize();
  for (let n = 0; n < 5; n++) {
    assert.equal((await call('POST', '/internal/setup', { setupSecret: wrong(), displayName: 'Owner', projectName: 'Project' })).status, 401);
  }
  const limited = await call('POST', '/internal/setup', { setupSecret: await readToken(), displayName: 'Owner', projectName: 'Project' });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers['Retry-After']) > 0);
});

test('enrollment checks approval, key possession and replays; human and agent credentials are separate', { skip }, async (t) => {
  const { call, setup, pool } = await fixture(t);
  const owner = await setup();
  const key = randomUUID();
  const i = await invite(call, owner, 'agent_device', { 'idempotency-key': key });
  assert.equal(i.status, 201);
  assert.equal((await invite(call, owner, 'agent_device', { 'idempotency-key': key })).status, 409);
  assert.equal((await invite(call, owner, 'agent_device', { 'x-csrf-token': wrong() })).status, 403);
  assert.equal((await call('GET', '/internal/welcome-packet', undefined, cookie(owner))).body.tailcat, 'disabled');
  const d = device(), other = device();
  assert.equal((await start(call, i, d, { transportPublicKey: 'not-local' })).status, 400);
  assert.equal((await start(call, i, d, { inviteProof: wrong() })).status, 401);
  const a = await start(call, i, d);
  const rival = await start(call, i, other);
  const approvePath = `/internal/enrollment-attempts/${a.body.attemptId}/approve`;
  assert.equal((await confirm(call, a, d, { body: { authorizationReceipt: wrong() } })).status, 401);
  assert.equal((await call('GET', '/internal/enrollment-attempts', undefined, cookie(owner))).body.items.length, 2);
  assert.equal((await call('POST', approvePath, { deviceFingerprint: other.deviceFingerprint }, admin(owner))).status, 409);
  const approval = await approve(call, owner, a, d);
  const rivalApproval = await approve(call, owner, rival, other);
  assert.equal((await confirm(call, a, other, approval)).status, 401);
  const concurrent = await Promise.all([confirm(call, a, d, approval), confirm(call, rival, other, rivalApproval)]);
  assert.deepEqual(concurrent.map((r) => r.status).sort(), [201, 401]);
  const enrolled = concurrent[0].status === 201 ? d : other;
  const rejected = enrolled === d ? other : d;
  const result = concurrent.find((r) => r.status === 201);
  assert.equal((await confirm(call, enrolled === d ? a : rival, enrolled, enrolled === d ? approval : rivalApproval)).status, 401);
  const { deviceId } = result.body;
  const { body: { instanceFingerprint } } = await call('GET', '/enroll/v1/protocol');
  assert.equal((await call('POST', '/internal/device-challenges', { deviceId })).status, 401);
  assert.equal((await activate(call, result, rejected, instanceFingerprint)).status, 401);
  assert.equal((await activate(call, result, enrolled, instanceFingerprint)).status, 200);
  assert.equal((await activate(call, result, enrolled, instanceFingerprint)).status, 401);
  assert.equal((await start(call, i, other)).status, 401);
  const challenge = await call('POST', '/internal/device-challenges', { deviceId });
  const exchange = { deviceId, possessionProof: enrolled.proof(challenge.body.challenge) };
  assert.equal((await call('POST', '/internal/pair', exchange)).status, 401);
  const agent = await call('POST', '/internal/agent-credential', exchange);
  const human = (await provision(call, owner, 'human_device')).credential;
  assert.notEqual(human.body.actor.deviceId, deviceId);
  const agentMe = await call('GET', '/api/v1/me', undefined, bearer(agent));
  assert.equal(agentMe.body.actorType, 'agent');
  assert.equal(agentMe.body.workspaceId, human.body.actor.workspaceId);
  assert.equal((await call('GET', '/api/v1/me', undefined, cookie(human))).body.actorType, 'human');
  assert.equal((await call('GET', '/api/v1/me', undefined, { cookie: `rizzforge_session=${agent.body.accessToken}` })).status, 401);
  assert.equal((await call('GET', '/api/v1/me', undefined, { authorization: `Bearer ${cookie(human).cookie.split('=')[1]}` })).status, 401);
  assert.equal((await call('GET', '/api/v1/me', undefined, { ...cookie(human), ...bearer(agent) })).status, 401);
  assert.equal((await call('GET', '/internal/invitations', undefined, bearer(agent))).status, 403);
  const audits = JSON.stringify((await pool.query('SELECT * FROM identity_audit')).rows);
  assert.ok([i.body.redeemMaterial, approval.body.authorizationReceipt, result.body.activationGrant, agent.body.accessToken]
    .every((s) => !audits.includes(s)), 'audit contained credential material');
  const revoked = await invite(call, owner);
  assert.equal((await call('POST', `/internal/invitations/${revoked.body.invitation.id}/revoke`, {}, admin(owner))).status, 200);
  assert.equal((await start(call, revoked, device())).status, 401);
  const expired = await invite(call, owner);
  await pool.query(`UPDATE identity_invites SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1`, [expired.body.invitation.id]);
  assert.equal((await start(call, expired, device())).status, 401);
});

test('tenant isolation on a reused pool and revocation ordering under concurrent transactions', { skip }, async (t) => {
  const { call, setup, tx, pool } = await fixture(t);
  const owner = await setup();
  // Create a synthetic second tenant directly in the shared database. Setup is terminal, not a tenant provisioning API.
  const [workspace, project, actor, deviceId] = Array.from({ length: 4 }, () => randomUUID());
  const secondToken = wrong();
  await tx(async (c) => {
    await c.query('INSERT INTO identity_workspaces (id,name) VALUES ($1,$2)', [workspace, 'Second tenant']);
    await c.query('INSERT INTO identity_projects (id,workspace_id,name) VALUES ($1,$2,$3)', [project, workspace, 'Second project']);
    await c.query(`INSERT INTO identity_actors (id,workspace_id,project_id,display_name,actor_type,role) VALUES ($1,$2,$3,'Second owner','human','owner')`, [actor, workspace, project]);
    await c.query('INSERT INTO identity_devices (id,workspace_id,actor_id,activated_at) VALUES ($1,$2,$3,clock_timestamp())', [deviceId, workspace, actor]);
    await c.query(`INSERT INTO identity_credentials (token_hash,workspace_id,device_id,kind,expires_at) VALUES ($1,$2,$3,'human',$4)`, [hash(secondToken), workspace, deviceId, later()]);
  });
  const second = { cookie: `rizzforge_session=${secondToken}` };
  const secondSession = await call('GET', '/internal/session', undefined, second);
  const secondAdmin = { ...second, 'x-csrf-token': secondSession.body.csrf };
  const member = await provision(call, owner, 'agent_device');
  const sibling = await provision(call, owner, 'agent_device');
  const pending = await invite(call, owner);
  const otherDevice = device();
  const attempt = await start(call, pending, otherDevice);
  assert.equal((await call('GET', '/api/v1/projects', undefined, second)).body.items[0].id, project);
  assert.equal((await call('GET', '/api/v1/projects', undefined, bearer(member.credential))).body.items[0].id, owner.body.actor.projectId);
  assert.deepEqual((await call('GET', '/internal/invitations', undefined, second)).body.items, []);
  assert.deepEqual((await call('GET', '/internal/enrollment-attempts', undefined, second)).body.items, []);
  assert.equal((await call('POST', `/internal/enrollment-attempts/${attempt.body.attemptId}/approve`, { deviceFingerprint: otherDevice.deviceFingerprint }, secondAdmin)).status, 404);
  assert.equal((await call('POST', `/internal/devices/${member.deviceId}/revoke`, {}, secondAdmin)).status, 404);
  const op = contract.paths['/api/v1/projects/{projectId}/cards/{cardId}/claim'].post;
  const ctx = { method: 'POST', req: { headers: bearer(member.credential) }, op, params: { projectId: project } };
  await assert.rejects(tx((client) => authenticate({ ...ctx, client })), { status: 404, code: 'project_not_found' });
  const authCtx = { ...ctx, params: { projectId: owner.body.actor.projectId } };
  await assert.rejects(tx((client) => authenticate({ ...authCtx, client, op: { 'x-required-scope': 'merge:authorize' } })), { status: 403 });
  const held = await pool.connect();
  let revocation;
  try {
    await held.query('BEGIN');
    assert.equal((await authenticate({ ...authCtx, client: held })).deviceId, member.deviceId);
    revocation = call('POST', `/internal/devices/${member.deviceId}/revoke`, {}, admin(owner));
    // Observe a real database lock wait before allowing the authorized operation to commit.
    let blocked = false;
    for (let n = 0; n < 100 && !blocked; n++) {
      const { rows } = await pool.query(`SELECT count(*)::integer AS n FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))`, [held.processID]);
      blocked = rows[0].n > 0;
      if (!blocked) await delay(10);
    }
    assert.ok(blocked, 'device denial did not wait for the protected transaction');
    await held.query('COMMIT');
  } finally {
    await held.query('ROLLBACK');
    held.release();
    if (revocation) assert.equal((await revocation).status, 200);
  }
  await assert.rejects(tx((client) => authenticate({ ...authCtx, client })), { status: 401 });
  assert.equal((await call('GET', '/api/v1/me', undefined, bearer(sibling.credential))).status, 200);
  assert.equal((await call('POST', '/internal/device-challenges', { deviceId: member.deviceId })).status, 401);

  const denying = await pool.connect();
  let recheck;
  try {
    await denying.query('BEGIN');
    const path = `/internal/devices/${sibling.deviceId}/revoke`;
    assert.equal((await handleIdentity({ client: denying, method: 'POST', path, req: { headers: admin(owner) } })).status, 200);
    recheck = assert.rejects(tx((client) => authenticate({ ...authCtx, req: { headers: bearer(sibling.credential) }, client })),
      { status: 401, code: 'invalid_or_revoked_credential' });
    let blocked = false;
    for (let n = 0; n < 100 && !blocked; n++) {
      const { rows } = await pool.query(`SELECT count(*)::integer AS n FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))`, [denying.processID]);
      blocked = rows[0].n > 0;
      if (!blocked) await delay(10);
    }
    assert.ok(blocked, 'reauthorization did not wait for the uncommitted denial');
    await denying.query('COMMIT');
  } finally {
    await denying.query('ROLLBACK');
    denying.release();
    await recheck;
  }
});

test('F0-style split owner/runtime role permits lifecycle without runtime DDL', { skip: skip || (process.env.IDENTITY_TEST_SPLIT_ROLE !== '1' && 'set IDENTITY_TEST_SPLIT_ROLE=1 with a disposable role-capable database') }, async (t) => {
  const { setup, call, pool } = await fixture(t, { split: true });
  const owner = await setup();
  assert.equal(owner.status, 201);
  const member = await provision(call, owner, 'agent_device');
  assert.equal((await call('GET', '/api/v1/me', undefined, bearer(member.credential))).status, 200);
  assert.equal((await call('POST', `/internal/devices/${member.deviceId}/revoke`, {}, admin(owner))).status, 200);
  await assert.rejects(pool.query('CREATE TABLE unexpected_ddl (id int)'), { code: '42501' });
});
