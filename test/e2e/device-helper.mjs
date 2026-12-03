import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';

// Check predicates, not raw values: even a malformed credential reply must not
// be included in assertion diffs. Transport/parse errors get fixed diagnostics.
export function check(condition, message) {
  assert.equal(Boolean(condition), true, message);
}

export function expectReply(reply, status, step, code) {
  assert.equal(reply.status, status, `${step}: HTTP status`);
  if (code) check(reply.body?.code === code, `${step}: expected ${code}`);
  return reply.body;
}

export function fixtureClients(origin) {
  check(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin), 'expected runner loopback origin');
  const secrets = new Set();
  function remember(value) {
    check(typeof value === 'string' && value.length > 0, 'missing credential material');
    secrets.add(value);
    return value;
  }
  function client(credentials = {}) {
    async function request(step, path, value, { key = randomUUID(), headers = {}, timeout = 12000 } = {}) {
      const sending = value !== undefined;
      check(typeof path === 'string' && path.startsWith('/') && !path.startsWith('//'), 'expected fixture route');
      const requestHeaders = { origin, ...headers };
      if (credentials.cookie) requestHeaders.cookie = credentials.cookie;
      if (credentials.token) requestHeaders.authorization = `Bearer ${credentials.token}`;
      if (sending) {
        requestHeaders['idempotency-key'] = key;
        requestHeaders['content-type'] = 'application/json';
        if (credentials.csrf) requestHeaders['x-csrf-token'] = credentials.csrf;
      }
      try {
        return await fetch(origin + path, {
          method: sending ? 'POST' : 'GET', headers: requestHeaders,
          body: sending ? JSON.stringify(value) : undefined, redirect: 'error', signal: AbortSignal.timeout(timeout),
        });
      } catch {
        throw new Error(`${step}: HTTP transport failed`);
      }
    }
    async function send(step, path, value, key) {
      const response = await request(step, path, value, { key });
      try {
        return { status: response.status, headers: response.headers, body: await response.json() };
      } catch {
        throw new Error(`${step}: invalid JSON response (HTTP ${response.status})`);
      }
    }
    return { request, send, async expect(step, status, path, value, { key, code } = {}) {
      return expectReply(await send(step, path, value, key), status, step, code);
    } };
  }
  function human(reply) {
    const cookies = reply.headers.getSetCookie();
    check(cookies.length === 1, 'expected one human session cookie');
    const cookie = /^rizzforge_session=([A-Za-z0-9_-]{43});/.exec(cookies[0]);
    check(cookie !== null, 'expected session cookie format');
    remember(cookie[1]);
    return client({ cookie: cookie[0].slice(0, -1), csrf: remember(reply.body?.csrf) });
  }
  return {
    anonymous: client(), human, remember,
    agent: token => client({ token: remember(token) }),
    assertNoSecrets: text => check(![...secrets].some(secret => text.includes(secret)), 'fixture credential appeared in Docker logs'),
  };
}

export async function enrollDevice(clients, owner, instanceFingerprint, { role, purpose, displayName }) {
  const { anonymous, remember } = clients;
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ type: 'spki', format: 'der' });
  const deviceFingerprint = createHash('sha256').update(der).digest('hex');
  const proof = transcript => remember(sign(null, Buffer.from(transcript, 'utf8'), privateKey).toString('base64url'));
  const invited = await owner.expect('create local invitation', 201, '/api/v1/invitations', {
    displayName, role, purpose, expiresAt: new Date(Date.now() + 30 * 60000).toISOString(),
  });
  const started = await anonymous.expect('start enrollment', 201, '/enroll/v1/attempts', {
    inviteId: invited.invitation.id, inviteProof: remember(invited.redeemMaterial),
    applicationPublicKey: der.toString('base64url'), transportPublicKey: 'local-dev',
  });
  const pending = await owner.expect('list pending enrollment', 200, '/internal/enrollment-attempts');
  const match = pending.items.find(attempt => attempt.attemptId === started.attemptId);
  check(match?.deviceFingerprint === deviceFingerprint && match.role === role && match.purpose === purpose,
    'pending enrollment must match the intended device and role');
  const approved = await owner.expect('approve enrollment', 200, `/internal/enrollment-attempts/${started.attemptId}/approve`, { deviceFingerprint });
  const confirmed = await anonymous.expect('confirm enrollment', 201, `/enroll/v1/attempts/${started.attemptId}/confirm`, {
    possessionProof: proof(remember(started.challenge)), authorizationReceipt: remember(approved.authorizationReceipt),
  });
  check(confirmed.workspaceMaterial === 'local-dev:tailcat-disabled', 'expected local transport marker');
  const { deviceId } = confirmed;
  const activationGrant = remember(confirmed.activationGrant);
  const activated = await anonymous.expect('activate device', 200, '/api/v1/activation', {
    activationGrant,
    possessionProof: proof(JSON.stringify(['rizzforge-local-activation-v1', instanceFingerprint, deviceId, activationGrant])),
  });
  const { challenge } = await anonymous.expect('request device challenge', 200, '/internal/device-challenges', { deviceId });
  const exchange = purpose === 'human_device' ? '/internal/pair' : '/internal/agent-credential';
  const reply = await anonymous.send('exchange device proof', exchange, { deviceId, possessionProof: proof(remember(challenge)) });
  expectReply(reply, 200, 'exchange device proof');
  const client = purpose === 'human_device' ? clients.human(reply) : clients.agent(reply.body?.accessToken);
  const me = await client.expect('identify enrolled principal', 200, '/api/v1/me');
  check(me.actorId === activated.actorId && me.deviceId === deviceId, 'credential must match the activated principal and device');
  return { client, me };
}
