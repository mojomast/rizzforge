import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const image = process.env.RIZZFORGE_OWNER_RECOVERY_IMAGE;
const skip = image ? false : 'set RIZZFORGE_OWNER_RECOVERY_IMAGE to a production image built from this checkout';
const secret = () => randomBytes(32).toString('base64url');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const cookie = (reply) => reply.cookie?.split(';')[0];

// No raw Docker diagnostic (including exec stdout) should enter test output.
async function docker(args) {
  try {
    const { stdout, stderr } = await run('docker', args, { timeout: 90_000 });
    return { ok: true, output: (args[0] === 'logs' ? `${stdout}\n${stderr}` : stdout).trim() };
  } catch {
    return { ok: false };
  }
}

async function fixture(t) {
  const name = `rizzforge-owner-recovery-${randomUUID()}`;
  const listener = createServer();
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await docker(['rm', '-fv', name]);
    await docker(['volume', 'rm', name]);
  });
  const started = await docker(['run', '-d', '--name', name, '--mount', `type=volume,src=${name},dst=/data`,
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--stop-timeout', '60',
    '-e', `RIZZFORGE_ORIGIN=${origin}`, '-p', `127.0.0.1:${port}:7410`, image]);
  assert.ok(started.ok, 'production container failed to start');
  function http(path, headers = {}, payload, timeout = 10_000) {
    return new Promise((resolve, reject) => {
      const req = httpRequest(`${origin}${path}`, { method: payload === undefined ? 'GET' : 'POST', headers }, (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (chunk) => { text += chunk; });
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
      });
      const timer = setTimeout(() => req.destroy(new Error('fixture HTTP timeout')), timeout);
      req.on('close', () => clearTimeout(timer));
      req.on('error', reject);
      req.end(payload);
    });
  }
  async function ready() {
    for (let i = 0; i < 120; i++) {
      const status = await http('/readyz', {}, undefined, 1000).then((r) => r.status, () => 0);
      if (status === 200) return;
      await delay(250);
    }
    assert.fail('production server did not become ready');
  }
  await ready();

  async function request(path, body, headers = {}) {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload),
      'Idempotency-Key': randomUUID(), Origin: origin, ...headers };
    let response;
    try { response = await http(path, headers, payload); } catch { assert.fail('fixture HTTP request failed'); }
    let result;
    try { result = JSON.parse(response.text); } catch { assert.fail('non-JSON fixture response'); }
    return { status: response.status, cookie: response.headers['set-cookie']?.[0] ?? null,
      cache: response.headers['cache-control'], body: result };
  }

  const sql = (text, { role = 'rizzforge_admin' } = {}) => docker(['exec', name, 'psql', '-XAtq', '-v',
    'ON_ERROR_STOP=1', '-h', '/run/rizzforge-pg', '-U', role, '-d', 'rizzforge', '-c', text]);
  const mint = ({ tty = true } = {}) => docker(['exec', ...(tty ? ['-t'] : []), name, 'node', '/app/apps/api/identity/recovery.mjs', 'mint']);
  const session = (value) => request('/internal/session', undefined, { Cookie: value });
  const redeem = (recoveryGrant, headers) => request('/internal/recover', { recoveryGrant }, headers);
  return { name, ready, request, sql, mint, session, redeem };
}

test('production owner recovery is local, scoped, atomic and single-use', { skip, timeout: 180_000 }, async (t) => {
  const { name, ready, request, sql, mint, session, redeem } = await fixture(t);
  assert.equal((await mint()).ok, false, 'minted without an installation owner');
  assert.equal((await redeem(secret())).status, 401);
  const setupToken = await docker(['exec', name, 'cat', '/data/setup-token']);
  assert.ok(setupToken.ok, 'setup token unavailable');
  const owner = await request('/internal/setup', { setupSecret: setupToken.output, displayName: 'Fixture owner', projectName: 'Fixture project' });
  assert.equal(owner.status, 201);
  const { actorId, workspaceId, projectId } = owner.body.actor;
  assert.equal((await mint({ tty: false })).ok, false, 'non-TTY mint succeeded');
  assert.equal((await request('/internal/recover/mint', {}, { Cookie: cookie(owner), 'X-CSRF-Token': owner.body.csrf })).status, 404);
  assert.equal((await request('/internal/recover')).status, 404);
  const privilege = await sql(`SELECT has_table_privilege(current_user,'identity_owner_recovery','INSERT,UPDATE,TRUNCATE')`, { role: 'rizzforge' });
  assert.ok(privilege.ok);
  assert.equal(privilege.output, 'f');
  const mintGrant = async () => {
    const result = await mint();
    assert.ok(result.ok && /^[A-Za-z0-9_-]{43}$/.test(result.output), 'local mint failed');
    return result.output;
  };

  const expired = await mintGrant();
  assert.ok((await sql("UPDATE identity_owner_recovery SET expires_at=clock_timestamp()-interval '1 second'")).ok);
  assert.equal((await redeem(expired)).status, 401);
  const superseded = await mintGrant();
  const grant = await mintGrant();
  assert.equal((await redeem(superseded)).status, 401);
  const stored = await sql('SELECT grant_hash FROM identity_owner_recovery');
  assert.ok(stored.ok && stored.output === hash(grant), 'database must only store the grant digest');
  assert.equal((await redeem(grant, { Origin: 'http://example.invalid' })).status, 403);
  assert.equal((await redeem(grant, { Origin: '' })).status, 403);
  assert.equal((await redeem(grant, { Host: 'example.invalid' })).status, 403);
  assert.equal((await redeem(grant, { Authorization: `Bearer ${secret()}` })).status, 403);
  assert.equal((await request('/internal/recover', { recoveryGrant: grant, role: 'owner', workspaceId })).status, 400);

  const memberToken = secret(), otherTenantToken = secret(), siblingOwnerToken = secret();
  const [memberId, memberDevice, otherWorkspace, otherProject, otherActor, otherDevice, oldDevice] = Array.from({ length: 7 }, () => randomUUID());
  const seeded = await sql(`INSERT INTO identity_workspaces VALUES ('${otherWorkspace}','Fixture second tenant');
    INSERT INTO identity_projects VALUES ('${otherProject}','${otherWorkspace}','Fixture second project');
    INSERT INTO identity_actors (id,workspace_id,project_id,display_name,actor_type,role) VALUES
      ('${memberId}','${workspaceId}','${projectId}','Fixture member','human','director'),
      ('${otherActor}','${otherWorkspace}','${otherProject}','Fixture second owner','human','owner');
    INSERT INTO identity_devices (id,workspace_id,actor_id,activated_at) VALUES
      ('${memberDevice}','${workspaceId}','${memberId}',clock_timestamp()),
      ('${otherDevice}','${otherWorkspace}','${otherActor}',clock_timestamp()),
      ('${oldDevice}','${workspaceId}','${actorId}',clock_timestamp());
    INSERT INTO identity_credentials (token_hash,workspace_id,device_id,kind,expires_at) VALUES
      ('${hash(memberToken)}','${workspaceId}','${memberDevice}','human',clock_timestamp()+interval '1 hour'),
      ('${hash(otherTenantToken)}','${otherWorkspace}','${otherDevice}','human',clock_timestamp()+interval '1 hour'),
      ('${hash(siblingOwnerToken)}','${workspaceId}','${oldDevice}','human',clock_timestamp()+interval '1 hour');`);
  assert.ok(seeded.ok, 'synthetic tenant fixture failed');
  const memberCookie = `rizzforge_session=${memberToken}`, otherCookie = `rizzforge_session=${otherTenantToken}`;
  assert.equal((await redeem(grant, { Cookie: memberCookie })).status, 403);
  assert.equal((await redeem(grant, { Cookie: otherCookie })).status, 403);
  assert.ok((await sql(`UPDATE identity_owner_recovery SET owner_id='${otherActor}',workspace_id='${otherWorkspace}'`)).ok);
  assert.equal((await redeem(grant)).status, 401);
  assert.ok((await sql(`UPDATE identity_owner_recovery SET owner_id='${actorId}',workspace_id='${workspaceId}';
    UPDATE identity_actors SET role='director' WHERE id='${actorId}'`)).ok);
  assert.equal((await mint()).ok, false, 'minted for a demoted installation actor');
  assert.equal((await redeem(grant)).status, 401);
  assert.ok((await sql(`UPDATE identity_actors SET role='owner' WHERE id='${actorId}'`)).ok);

  // Failure after consuming the grant and replacing the device, but before
  // inserting the final credential, must roll back every change.
  assert.ok((await sql(`CREATE FUNCTION fixture_reject_credential() RETURNS trigger LANGUAGE plpgsql AS
    $$BEGIN RAISE EXCEPTION 'fixture'; END$$;
    CREATE TRIGGER fixture_reject_credential BEFORE INSERT ON identity_credentials
    FOR EACH ROW EXECUTE FUNCTION fixture_reject_credential();`)).ok);
  const failed = await redeem(grant, { Cookie: cookie(owner) });
  assert.equal(failed.status, 500);
  assert.equal(failed.cookie, null);
  assert.equal((await session(cookie(owner))).status, 200);
  assert.ok((await sql('DROP TRIGGER fixture_reject_credential ON identity_credentials')).ok);

  const concurrent = await Promise.all([redeem(grant, { Cookie: cookie(owner) }), redeem(grant)]);
  assert.deepEqual(concurrent.map(({ status }) => status).sort(), [200, 401]);
  const replacement = concurrent.find(({ status }) => status === 200);
  assert.ok(replacement.cookie.includes('Path=/; HttpOnly; SameSite=Strict'), 'replacement cookie flags missing');
  assert.equal(replacement.cache, 'no-store');
  assert.equal(replacement.body.actor.actorId, actorId);
  assert.equal(replacement.body.actor.workspaceId, workspaceId);
  assert.equal(replacement.body.actor.projectId, projectId);
  assert.equal(replacement.body.actor.role, 'owner');
  assert.notEqual(replacement.body.actor.deviceId, owner.body.actor.deviceId);
  assert.equal((await session(cookie(owner))).status, 401);
  assert.equal((await session(`rizzforge_session=${siblingOwnerToken}`)).status, 401);
  assert.equal((await session(cookie(replacement))).status, 200);
  assert.equal((await session(memberCookie)).body.actor.role, 'director');
  assert.equal((await session(otherCookie)).body.actor.workspaceId, otherWorkspace);
  assert.equal((await redeem(grant)).status, 401);
  assert.equal((await sql(`SELECT count(*) FROM identity_actors WHERE workspace_id='${workspaceId}' AND role='owner'`)).output, '1');
  assert.equal((await sql(`SELECT count(*) FROM identity_devices WHERE actor_id='${actorId}' AND revoked_at IS NULL`)).output, '1');
  assert.equal((await sql(`SELECT count(*) FROM identity_audit m JOIN identity_audit r USING (workspace_id, actor_id, subject_id)
    WHERE m.actor_id='${actorId}' AND m.action='owner.recovery.mint' AND r.action='owner.recovery.redeem'`)).output, '1');
  assert.equal((await sql('SELECT count(*) FROM identity_owner_recovery')).output, '0');

  assert.ok((await docker(['restart', name])).ok, 'production container restart failed');
  await ready();
  assert.equal((await session(cookie(replacement))).status, 200);
  assert.equal((await session(cookie(owner))).status, 401);
  assert.equal((await redeem(grant)).status, 401);

  const audit = await sql('SELECT row_to_json(identity_audit) FROM identity_audit');
  const logs = await docker(['logs', name]);
  assert.ok(audit.ok && logs.ok, 'audit and process logs unavailable');
  const credentials = [setupToken.output, expired, superseded, grant, memberToken, otherTenantToken, siblingOwnerToken,
    ...[owner, replacement].flatMap((reply) => [cookie(reply).slice('rizzforge_session='.length), reply.body.csrf])];
  assert.ok(credentials.every((value) => !audit.output.includes(value) && !logs.output.includes(value)), 'credential in audit or logs');
});
