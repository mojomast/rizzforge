#!/usr/bin/env node
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { constants as f } from 'node:fs';
import { open, realpath, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

const fingerprint = /^[a-f0-9]{64}$/;
const id = /^[A-Za-z0-9_-]{1,96}$/;
const validId = (value) => typeof value === 'string' && id.test(value);
const secret = /^[A-Za-z0-9_-]{43}$/;
const max = 8192;
class Notice extends Error {}
const requireThat = (condition, message) => { if (!condition) throw new Notice(message); };
const proof = (key, value) => sign(null, Buffer.from(value), key).toString('base64url');

function originOf(raw) {
  requireThat(/^http:\/\/127\.0\.0\.1(?::[0-9]{1,5})?\/?$/.test(raw), 'Use an explicit 127.0.0.1 HTTP origin with no path, query or credentials.');
  const url = new URL(raw);
  requireThat(url.port !== '0', 'Invalid loopback port.');
  return url.origin;
}

async function privatePath(path) {
  const parent = await realpath(dirname(resolve(path)));
  const s = await stat(parent);
  requireThat(s.isDirectory() && s.uid === process.geteuid() && !(s.mode & 0o077), 'Use an owned private directory (mode 0700).');
  return join(parent, basename(resolve(path)));
}

async function readFile(path) {
  const file = await open(await privatePath(path), f.O_RDONLY | f.O_NOFOLLOW | f.O_NONBLOCK);
  const bytes = Buffer.alloc(max + 1);
  try {
    const s = await file.stat();
    requireThat(s.isFile() && s.uid === process.geteuid() && s.nlink === 1 && !(s.mode & 0o077) && s.size <= max,
      'Use an owned private regular file (mode 0600), without links.');
    let used = 0;
    while (used < bytes.length) {
      const { bytesRead } = await file.read(bytes, used, bytes.length - used, null);
      if (!bytesRead) return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used));
      used += bytesRead;
    }
    throw new Notice('Input is too large.');
  } finally { bytes.fill(0); await file.close(); }
}

async function readInput(path) {
  if (path !== '-') return readFile(path);
  requireThat(!process.stdin.isTTY, 'Refusing terminal input. Use an approved protected pipe or a private file.');
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
      size += chunk.length;
      requireThat(size <= max, 'Input is too large.');
    }
    const bytes = Buffer.concat(chunks);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    finally { bytes.fill(0); }
  } finally { for (const chunk of chunks) chunk.fill(0); }
}

async function output(path, generate) {
  const filename = await privatePath(path);
  const file = await open(filename, f.O_WRONLY | f.O_CREAT | f.O_EXCL | f.O_NOFOLLOW, 0o600);
  let done = false;
  try {
    await file.writeFile(await generate());
    await file.sync();
    done = true;
  } finally {
    try { await file.close(); } finally { if (!done) await unlink(filename); }
  }
}

async function api(origin, path, body, expected = 200) {
  const headers = { Accept: 'application/json' };
  if (body) Object.assign(headers, { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() });
  const res = await fetch(`${origin}${path}`, {
    method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (res.status !== expected || res.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    await res.body?.cancel();
    throw new Notice(`Unexpected enrollment response (HTTP ${res.status}).`);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      requireThat(size <= max, 'Enrollment response is too large.');
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally { await reader.cancel(); }
}

async function verifyProtocol(origin, instance) {
  requireThat(fingerprint.test(instance), 'Supply the independently verified instance fingerprint.');
  const protocol = await api(origin, '/enroll/v1/protocol');
  requireThat(Array.isArray(protocol.versions) && protocol.versions.includes('1') && protocol.instanceFingerprint === instance,
    'Instance fingerprint or protocol mismatch.');
}

function enrollmentChallenge(state, publicKey) {
  const parts = JSON.parse(state.challenge);
  requireThat(validId(state.attemptId) && validId(state.inviteId) && Array.isArray(parts) && parts.length === 12 &&
    parts[0] === 'rizzforge-local-enrollment-v1' && parts[1] === state.instance && parts[4] === state.inviteId &&
    parts[5] === state.attemptId && parts[8] === 'agent_device' && parts[9] === 'local-dev' && parts[10] === publicKey,
  'Not a valid local agent enrollment challenge. Check the invitation device type.');
  const remaining = Date.parse(state.expiresAt) - Date.now();
  requireThat(remaining > 0 && remaining <= 601000, 'Enrollment attempt has expired or has an invalid expiry.');
}

async function start(origin, instance, inputPath, statePath) {
  const invite = JSON.parse(await readInput(inputPath));
  requireThat(validId(invite?.inviteId) &&
    typeof invite.inviteProof === 'string' && secret.test(invite.inviteProof), 'Input must be JSON containing inviteId and inviteProof.');
  await verifyProtocol(origin, instance);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const applicationPublicKey = spki.toString('base64url');
  let expiry;
  await output(statePath, async () => {
    let attempt;
    try {
      attempt = await api(origin, '/enroll/v1/attempts', { inviteId: invite.inviteId, inviteProof: invite.inviteProof,
        transportPublicKey: 'local-dev', applicationPublicKey }, 201);
    } finally { delete invite.inviteProof; }
    const state = { origin, instance, inviteId: invite.inviteId, attemptId: attempt.attemptId,
      challenge: attempt.challenge, expiresAt: attempt.expiresAt };
    enrollmentChallenge(state, applicationPublicKey);
    const key = privateKey.export({ type: 'pkcs8', format: 'der' });
    try { return `${JSON.stringify({ ...state, key: key.toString('base64url') })}\n`; }
    finally { key.fill(0); }
  });
  // Only a derived public fingerprint is emitted, never invite proof, challenge or key.
  console.log(`Device fingerprint: ${createHash('sha256').update(spki).digest('hex')}`);
  console.log('Ask the owner to verify this fingerprint independently and issue a separate one-use authorization receipt.');
}

async function confirm(statePath, receiptPath, tokenPath) {
  const filename = await privatePath(statePath);
  const state = JSON.parse(await readFile(filename));
  const origin = originOf(state.origin);
  const bytes = Buffer.from(state.key, 'base64url');
  delete state.key;
  let key;
  try { key = createPrivateKey({ key: bytes, type: 'pkcs8', format: 'der' }); }
  finally { bytes.fill(0); }
  requireThat(key.asymmetricKeyType === 'ed25519', 'Pending state has an invalid key.');
  enrollmentChallenge(state, createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64url'));
  let receipt = (await readInput(receiptPath)).replace(/\r?\n$/, '');
  requireThat(secret.test(receipt), 'Use the separate authorization receipt (one line of text).');
  await verifyProtocol(origin, state.instance);
  let consumed = false;
  try {
    await output(tokenPath, async () => {
      // Only one confirm process can consume the private pending state.
      await unlink(filename);
      consumed = true;
      let activation;
      try {
        activation = await api(origin, `/enroll/v1/attempts/${state.attemptId}/confirm`, {
          possessionProof: proof(key, state.challenge), authorizationReceipt: receipt,
        }, 201);
      } finally { receipt = ''; }
      const { deviceId, workspaceMaterial } = activation;
      requireThat(validId(deviceId) && workspaceMaterial === 'local-dev:tailcat-disabled' && secret.test(activation.activationGrant), 'Invalid local activation response.');
      try {
        await api(origin, '/api/v1/activation', { activationGrant: activation.activationGrant, possessionProof: proof(key,
          JSON.stringify(['rizzforge-local-activation-v1', state.instance, deviceId, activation.activationGrant])) });
      } catch {
        // The response may be lost after commit. Test via a fresh challenge instead of retrying the grant.
      } finally { delete activation.activationGrant; }
      const { challenge } = await api(origin, '/internal/device-challenges', { deviceId });
      const parts = JSON.parse(challenge);
      requireThat(Array.isArray(parts) && parts.length === 6 && parts[0] === 'rizzforge-local-credential-v1' &&
        parts[1] === state.instance && parts[3] === deviceId && parts[4] === 'agent', 'Invalid agent credential challenge.');
      const credential = await api(origin, '/internal/agent-credential', { deviceId, possessionProof: proof(key, challenge) });
      requireThat(credential.tokenType === 'Bearer' && secret.test(credential.accessToken), 'Invalid agent credential response.');
      return `${credential.accessToken}\n`;
    });
  } catch (err) {
    if (consumed) throw new Notice('Enrollment did not finish. Pending state was consumed; ask the owner to revoke any enrolled device and reissue the invitation.');
    throw err;
  } finally { receipt = ''; }
  console.log('Short-lived bearer written to the protected token file.');
}

const usage = `Usage:
  node packages/enroll/agent.mjs start ORIGIN INSTANCE_FINGERPRINT INVITE_FILE|- PENDING_FILE
  node packages/enroll/agent.mjs confirm PENDING_FILE RECEIPT_FILE|- TOKEN_FILE`;
try {
  const [command, ...args] = process.argv.slice(2);
  requireThat(!process.env.NODE_DEBUG && !process.env.NODE_DEBUG_NATIVE, 'Disable Node debug logging before using enrollment credentials.');
  if (command === 'start' && args.length === 4) await start(originOf(args[0]), ...args.slice(1));
  else if (command === 'confirm' && args.length === 3) await confirm(...args);
  else if (command === '--help' && !args.length) console.log(usage);
  else throw new Notice(usage);
} catch (err) {
  // Do not print fs paths, JSON parse errors, raw HTTP bodies or exception stacks.
  console.error(err instanceof Notice ? err.message : 'Enrollment failed. Check the private paths, input format and local service.');
  process.exitCode = 1;
}
