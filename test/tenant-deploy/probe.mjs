import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { check, enrollDevice, expectReply, fixtureClients } from '../e2e/device-helper.mjs';

const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('DOCKER_')));
const target = ['--host', 'unix:///var/run/docker.sock'];
const docker = (...args) => execFileSync('docker', [...target, ...args],
  { encoding: 'utf8', env, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] });
const report = step => console.log(`PASS: ${step}`);
let phase;
try {
  phase = 'distinct receipts, socket-only PostgreSQL and setup credentials';
  const tenants = process.argv.slice(2).map((path) => {
    const r = JSON.parse(readFileSync(path, 'utf8'));
    const clients = fixtureClients(`http://127.0.0.1:${r.port}`);
    const token = clients.remember(docker('exec', r.containerId, 'cat', '/data/setup-token').trim());
    check(/^[A-Za-z0-9_-]{43}$/.test(token), 'setup token format');
    check(docker('exec', r.containerId, 'stat', '-c', '%a', '/run/rizzforge-pg/.s.PGSQL.5432').trim() === '700',
      'private PostgreSQL socket');
    const pg = docker('exec', r.containerId, 'psql', '-XAtqc', 'SHOW listen_addresses',
      'postgresql://rizzforge@localhost/rizzforge?host=%2Frun%2Frizzforge-pg');
    check(pg.trim() === '', 'PostgreSQL has no TCP listener');
    return { ...r, clients, anon: clients.anonymous, token };
  });
  const [a, b] = tenants;
  for (const key of ['tenant', 'port', 'containerId', 'allocation', 'networkId', 'fingerprint', 'pgSystemId', 'token']) {
    check(a[key] !== b[key], `distinct ${key}`);
  }
  const pairs = [[a, b], [b, a]];
  for (const [t, other] of pairs) {
    const protocol = await t.anon.expect('protocol identity', 200, '/enroll/v1/protocol');
    check(t.fingerprint === protocol.instanceFingerprint, 'published endpoint matches receipt');
    t.setup = { setupSecret: t.token, displayName: `Owner ${t.tenant}`, projectName: `Project ${t.tenant}` };
    await t.anon.expect('sibling setup secret', 401, '/internal/setup', { ...t.setup, setupSecret: other.token }, { code: 'invalid_setup_secret' });
  }
  report(phase);

  const cookieHeaders = r => ({ cookie: r.headers.getSetCookie()[0].split(';', 1)[0], 'x-csrf-token': r.body.csrf });
  const invitation = { displayName: 'Synthetic browser', role: 'observer', purpose: 'human_device', expiresAt: new Date(Date.now() + 600000).toISOString() };
  const deny = async (client, name, status, path, value, headers, code) => {
    const response = await client.request(name, path, value, { headers });
    expectReply({ status: response.status, body: await response.json() }, status, name, code);
  };
  phase = 'single owner per deployment and cross-instance admin denial';
  for (const t of tenants) {
    t.ownerReply = await t.anon.send('local setup', '/internal/setup', t.setup);
    t.identity = expectReply(t.ownerReply, 201, 'local setup').actor;
    check(t.identity.role === 'owner', 'setup created the owner');
    t.owner = t.clients.human(t.ownerReply);
    await t.anon.expect('second owner blocked', 409, '/internal/setup', t.setup, { code: 'setup_already_completed' });
    check(docker('exec', t.containerId, 'test', '!', '-e', '/data/setup-token') === '', 'setup token spent');
  }
  for (const key of ['actorId', 'workspaceId', 'projectId', 'deviceId']) {
    check(a.identity[key] !== b.identity[key], `distinct owner ${key}`);
  }
  for (const [t, other] of pairs) {
    await deny(other.anon, 'foreign browser owner', 401, '/internal/session', undefined,
      cookieHeaders(t.ownerReply), 'invalid_or_revoked_credential');
    await deny(other.anon, 'foreign owner cannot invite', 401, '/api/v1/invitations', invitation,
      cookieHeaders(t.ownerReply), 'invalid_or_revoked_credential');
    await t.owner.expect('owner still local', 200, '/internal/session');
    await t.owner.expect('local owner cannot revoke foreign device', 404, `/internal/devices/${other.identity.deviceId}/revoke`, {},
      { code: 'device_not_found' });
    await t.owner.expect('seed local project', 201, `/internal/projects/${t.identity.projectId}/sample`, {});
  }
  report(phase);

  phase = 'real browser invitations, approval, activation and pairing stay local';
  for (const [t, other] of pairs) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const der = publicKey.export({ type: 'spki', format: 'der' });
    const deviceFingerprint = createHash('sha256').update(der).digest('hex');
    const remember = t.clients.remember;
    const proof = transcript => remember(sign(null, Buffer.from(transcript), privateKey).toString('base64url'));
    const invite = await t.owner.expect('invite browser', 201, '/api/v1/invitations', invitation);
    const start = { inviteId: invite.invitation.id, inviteProof: remember(invite.redeemMaterial),
      applicationPublicKey: der.toString('base64url'), transportPublicKey: 'local-dev' };
    await other.anon.expect('deny foreign invite', 401, '/enroll/v1/attempts', start, { code: 'invalid_invitation_proof' });
    const attempt = await t.anon.expect('redeem local invite', 201, '/enroll/v1/attempts', start);
    const approve = `/internal/enrollment-attempts/${attempt.attemptId}/approve`;
    await deny(t.anon, 'foreign owner cannot approve local attempt', 401, approve, { deviceFingerprint },
      cookieHeaders(other.ownerReply), 'invalid_or_revoked_credential');
    await other.owner.expect('deny approving foreign attempt', 404, approve, { deviceFingerprint }, { code: 'enrollment_attempt_not_found' });
    const pending = await t.owner.expect('show local enrollment', 200, '/internal/enrollment-attempts');
    check(pending.items.some(x => x.attemptId === attempt.attemptId && x.deviceFingerprint === deviceFingerprint
      && x.purpose === invitation.purpose && x.role === invitation.role), 'specific device, purpose and role match');
    const approved = await t.owner.expect('approve local browser', 200, approve, { deviceFingerprint });
    const confirm = `/enroll/v1/attempts/${attempt.attemptId}/confirm`;
    const confirmation = { authorizationReceipt: remember(approved.authorizationReceipt), possessionProof: proof(remember(attempt.challenge)) };
    await other.anon.expect('deny foreign receipt', 401, confirm, confirmation, { code: 'invalid_enrollment_proof' });
    const local = await t.anon.expect('confirm local enrollment', 201, confirm, confirmation);
    t.browserDevice = local.deviceId;
    const activationGrant = remember(local.activationGrant);
    const activate = { activationGrant, possessionProof: proof(JSON.stringify(['rizzforge-local-activation-v1', t.fingerprint, local.deviceId, activationGrant])) };
    await other.anon.expect('deny foreign grant', 401, '/api/v1/activation', activate, { code: 'invalid_activation_grant' });
    await t.anon.expect('activate local browser', 200, '/api/v1/activation', activate);
    t.pairProof = async () => {
      const { challenge } = await t.anon.expect('local device challenge', 200, '/internal/device-challenges', { deviceId: local.deviceId });
      return { deviceId: local.deviceId, possessionProof: proof(remember(challenge)) };
    };
    const pair = await t.pairProof();
    await other.anon.expect('deny foreign pairing', 401, '/internal/pair', pair, { code: 'device_not_active' });
    const paired = await t.anon.send('pair local browser', '/internal/pair', pair);
    expectReply(paired, 200, 'pair local browser');
    t.browser = t.clients.human(paired);
    await deny(other.anon, 'foreign enrolled cookie', 401, '/internal/session', undefined,
      cookieHeaders(paired), 'invalid_or_revoked_credential');
    const me = await t.browser.expect('verify local enrolled cookie', 200, '/api/v1/me');
    check(me.workspaceId === t.identity.workspaceId && me.deviceId === t.browserDevice && me.actorType === 'human', 'local browser scope');
    await t.browser.expect('observer cannot invite', 403, '/api/v1/invitations', invitation, { code: 'owner_required' });
  }
  report(phase);

  phase = 'independent enrolled agents, data scope, revocation and sibling survival';
  for (const [t, other] of pairs) {
    const clients = { ...t.clients, agent: (token) => {
      t.agentToken = token;
      return t.clients.agent(token);
    } };
    t.agent = await enrollDevice(clients, t.owner, t.fingerprint, { role: 'observer', purpose: 'agent_device', displayName: 'Synthetic agent' });
    await deny(other.anon, 'foreign agent token', 401, '/api/v1/me', undefined,
      { authorization: `Bearer ${t.agentToken}` }, 'invalid_or_revoked_credential');
    const marker = await t.agent.client.expect('read local sample artifact', 200, `/api/v1/projects/${t.identity.projectId}/artifacts/marker`);
    check(marker.content.author === t.identity.actorId, 'artifact is local');
    await t.agent.client.expect('deny same artifact ID in foreign project', 404, `/api/v1/projects/${other.identity.projectId}/artifacts/marker`,
      undefined, { code: 'project_not_found' });
  }
  const stale = await a.pairProof();
  const revoke = (owner, device) => owner.expect('revoke local device', 200, `/internal/devices/${device}/revoke`, {});
  await revoke(a.owner, a.browserDevice);
  await revoke(a.owner, a.agent.me.deviceId);
  await a.browser.expect('revoked browser session', 401, '/internal/session', undefined, { code: 'invalid_or_revoked_credential' });
  await a.anon.expect('revoked outstanding proof', 401, '/internal/pair', stale, { code: 'device_not_active' });
  await a.agent.client.expect('revoked agent token', 401, '/api/v1/me', undefined, { code: 'invalid_or_revoked_credential' });
  await a.owner.expect('local owner still active', 200, '/internal/session');
  const { actor } = await b.owner.expect('sibling owner still active', 200, '/internal/session');
  check(actor.actorId === b.identity.actorId, 'same sibling owner');
  await b.browser.expect('sibling browser still active', 200, '/api/v1/me');
  await b.anon.expect('sibling can still pair', 200, '/internal/pair', await b.pairProof());
  await b.agent.client.expect('sibling agent still active', 200, '/api/v1/me');
  report(phase);

  phase = 'known fixture credential scan of service logs';
  for (const t of tenants) {
    // Docker may deliver container stderr through the client's stderr.
    const result = spawnSync('docker', [...target, 'logs', t.containerId],
      { encoding: 'utf8', env, timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] });
    check(result.status === 0, 'capture service logs for private scan');
    for (const x of tenants) x.clients.assertNoSecrets(result.stdout + result.stderr);
    docker('exec', t.containerId, 'test', '!', '-e', '/data/setup-token');
  }
  report(phase);
} catch (error) {
  // Never print HTTP bodies, cookie/token material, subprocess output, or a raw exception.
  console.error(`FAIL: ${phase}${error?.code === 'ERR_ASSERTION' ? ` (${error.message})` : ''}`);
  process.exitCode = 1;
}
