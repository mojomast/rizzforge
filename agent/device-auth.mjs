#!/usr/bin/env node
// Secure one-time device enrollment + credential renewal for the RizzForge
// read-only Operations package. Secrets are stored only in mode-0600 files;
// nothing sensitive is written to argv, stdout, logs or prompts.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { constants as f } from 'node:fs';
import { open, readFile, realpath, stat, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const fingerprintRe = /^[a-f0-9]{64}$/;
const idRe = /^[A-Za-z0-9_-]{1,96}$/;
const secretRe = /^[A-Za-z0-9_-]{43}$/;
const validId = (v) => typeof v === 'string' && idRe.test(v);
class Notice extends Error {}
const requireThat = (condition, message) => { if (!condition) throw new Notice(message); };
const proof = (key, value) => sign(null, Buffer.from(value), key).toString('base64url');

export function allowedOrigin(raw) {
  const url = new URL(String(raw || ''));
  if (!['http:', 'https:'].includes(url.protocol)) throw new Notice('Origin must be http(s).');
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) throw new Notice('Use an origin only (no path, query or credentials).');
  if (url.protocol === 'http:') {
    const host = url.hostname;
    const loopback = ['127.0.0.1', 'localhost', '::1'].includes(host);
    const tailnet = /(^|\.)ts\.net$/i.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host);
    if (!loopback && !tailnet) throw new Notice('Plain HTTP is allowed only on loopback or a private Tailscale address; use HTTPS otherwise.');
  }
  return url.origin;
}

async function privateDir(path) {
  const absolute = resolve(path);
  const s = await stat(absolute);
  requireThat(s.isDirectory() && s.uid === process.geteuid() && !(s.mode & 0o077), 'Use an owned private directory (mode 0700).');
  return absolute;
}
async function privateRead(path) {
  const dir = await privateDir(dirname(resolve(path)));
  const filename = join(dir, basename(resolve(path)));
  const file = await open(filename, f.O_RDONLY | f.O_NOFOLLOW | f.O_NONBLOCK);
  try {
    const s = await file.stat();
    requireThat(s.isFile() && s.uid === process.geteuid() && s.nlink === 1 && !(s.mode & 0o077) && s.size <= 16384, 'Use an owned private regular file (mode 0600, no links).');
    return await file.readFile({ encoding: 'utf8' });
  } finally { await file.close(); }
}
async function privateWriteNew(path, content) {
  const dir = await privateDir(dirname(resolve(path)));
  const filename = join(dir, basename(resolve(path)));
  const file = await open(filename, f.O_WRONLY | f.O_CREAT | f.O_EXCL | f.O_NOFOLLOW, 0o600);
  let done = false;
  try { await file.writeFile(content); await file.sync(); done = true; }
  finally { try { await file.close(); } finally { if (!done) await unlink(filename).catch(() => {}); } }
}
async function privateReplace(path, content) {
  const dir = await privateDir(dirname(resolve(path)));
  const filename = join(dir, basename(resolve(path)));
  const tmp = join(dir, `.${basename(filename)}.${randomUUID()}.tmp`);
  await privateWriteNew(tmp, content);
  const file = await open(filename, f.O_WRONLY | f.O_CREAT | f.O_NOFOLLOW, 0o600);
  try { await file.truncate(0); await file.writeFile(content); await file.sync(); }
  finally { await file.close(); await unlink(tmp).catch(() => {}); }
}

async function api(origin, path, body, expected = 200) {
  const headers = { Accept: 'application/json' };
  if (body) Object.assign(headers, { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() });
  const res = await fetch(`${origin}${path}`, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, redirect: 'error' });
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (res.status !== expected) {
    const err = new Notice(`RizzForge rejected the request (${res.status}${data?.code ? ` ${data.code}` : ''}).`);
    err.status = res.status; err.code = data?.code; throw err;
  }
  return data;
}
async function verifyProtocol(origin, instance) {
  requireThat(fingerprintRe.test(instance), 'Supply the independently verified instance fingerprint.');
  const protocol = await api(origin, '/enroll/v1/protocol');
  requireThat(Array.isArray(protocol?.versions) && protocol.versions.includes('1') && protocol.instanceFingerprint === instance, 'Instance fingerprint or protocol mismatch.');
}
function enrollmentChallenge(state, publicKey) {
  const parts = JSON.parse(state.challenge);
  requireThat(validId(state.attemptId) && validId(state.inviteId) && Array.isArray(parts) && parts.length === 12 &&
    parts[0] === 'rizzforge-local-enrollment-v1' && parts[1] === state.instance && parts[4] === state.inviteId &&
    parts[5] === state.attemptId && parts[8] === 'agent_device' && parts[9] === 'local-dev' && parts[10] === publicKey,
  'Not a valid agent enrollment challenge. Check the invitation device type.');
  const remaining = Date.parse(state.expiresAt) - Date.now();
  requireThat(remaining > 0 && remaining <= 601000, 'Enrollment attempt expired or has an invalid expiry.');
}

export async function startEnrollmentFlow({ origin: rawOrigin, instance, invitePath, stateDir }) {
  const origin = allowedOrigin(rawOrigin);
  await verifyProtocol(origin, instance);
  const invite = JSON.parse(await privateRead(invitePath));
  requireThat(validId(invite?.inviteId) && secretRe.test(invite?.inviteProof || ''), 'Invite file must contain inviteId and inviteProof.');
  const dir = await privateDir(stateDir);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  const publicEncoded = spki.toString('base64url');
  let attempt;
  try {
    attempt = await api(origin, '/enroll/v1/attempts', { inviteId: invite.inviteId, inviteProof: invite.inviteProof, transportPublicKey: 'local-dev', applicationPublicKey: publicEncoded }, 201);
  } finally { delete invite.inviteProof; }
  const state = { origin, instance, inviteId: invite.inviteId, attemptId: attempt.attemptId, challenge: attempt.challenge, expiresAt: attempt.expiresAt };
  enrollmentChallenge(state, publicEncoded);
  const key = privateKey.export({ type: 'pkcs8', format: 'der' });
  try {
    await privateWriteNew(join(dir, 'pending.json'), `${JSON.stringify({ ...state, key: key.toString('base64url') })}\n`);
  } finally { key.fill(0); }
  return { fingerprint: createHash('sha256').update(spki).digest('hex'), pendingFile: join(dir, 'pending.json') };
}

export async function confirmEnrollmentFlow({ stateDir, receiptPath, tokenFile }) {
  const dir = await privateDir(stateDir);
  const pendingFile = join(dir, 'pending.json');
  const state = JSON.parse(await privateRead(pendingFile));
  const origin = allowedOrigin(state.origin);
  const keyBytes = Buffer.from(state.key, 'base64url'); delete state.key;
  let key;
  try { key = createPrivateKey({ key: keyBytes, type: 'pkcs8', format: 'der' }); } finally { keyBytes.fill(0); }
  requireThat(key.asymmetricKeyType === 'ed25519', 'Invalid pending key.');
  enrollmentChallenge(state, createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64url'));
  let receipt = (await privateRead(receiptPath)).replace(/\r?\n$/, '');
  requireThat(secretRe.test(receipt), 'Use the separate one-line authorization receipt.');
  await verifyProtocol(origin, state.instance);
  let consumed = false;
  try {
    await unlink(pendingFile); consumed = true;
    let activation;
    try { activation = await api(origin, `/enroll/v1/attempts/${state.attemptId}/confirm`, { possessionProof: proof(key, state.challenge), authorizationReceipt: receipt }, 201); }
    finally { receipt = ''; }
    const { deviceId, workspaceMaterial } = activation;
    requireThat(validId(deviceId) && workspaceMaterial === 'local-dev:tailcat-disabled' && secretRe.test(activation.activationGrant || ''), 'Invalid activation response.');
    try {
      await api(origin, '/api/v1/activation', { activationGrant: activation.activationGrant, possessionProof: proof(key, JSON.stringify(['rizzforge-local-activation-v1', state.instance, deviceId, activation.activationGrant])) });
    } catch { /* response may be lost after commit; exchange proof is authoritative */ } finally { delete activation.activationGrant; }
    const { challenge } = await api(origin, '/internal/device-challenges', { deviceId });
    const parts = JSON.parse(challenge);
    requireThat(Array.isArray(parts) && parts.length === 6 && parts[0] === 'rizzforge-local-credential-v1' && parts[1] === state.instance && parts[3] === deviceId && parts[4] === 'agent', 'Invalid agent credential challenge.');
    const credential = await api(origin, '/internal/agent-credential', { deviceId, possessionProof: proof(key, challenge) });
    requireThat(credential.tokenType === 'Bearer' && secretRe.test(credential.accessToken), 'Invalid agent credential response.');
    const keyDer = key.export({ type: 'pkcs8', format: 'der' });
    try { await privateWriteNew(join(dir, 'device-key.json'), `${JSON.stringify({ origin, instance: state.instance, deviceId, actorId: activation.actorId || null, key: keyDer.toString('base64url') })}\n`); } finally { keyDer.fill(0); }
    await privateWriteNew(tokenFile, `${credential.accessToken}\n`);
    return { deviceId, tokenFile, expiresAt: credential.expiresAt || null, deviceKeyFile: join(dir, 'device-key.json') };
  } catch (error) {
    if (consumed) throw new Notice('Enrollment did not finish. Pending state was consumed; ask the owner to revoke the device if present and issue a replacement invitation.');
    throw error;
  } finally { receipt = ''; }
}

export async function renewDeviceToken({ deviceKeyPath, tokenFile }) {
  const state = JSON.parse(await privateRead(deviceKeyPath));
  const origin = allowedOrigin(state.origin);
  requireThat(validId(state.deviceId), 'Invalid stored device state.');
  const keyBytes = Buffer.from(state.key, 'base64url'); delete state.key;
  let key;
  try { key = createPrivateKey({ key: keyBytes, type: 'pkcs8', format: 'der' }); } finally { keyBytes.fill(0); }
  requireThat(key.asymmetricKeyType === 'ed25519', 'Invalid stored device key.');
  try {
    await verifyProtocol(origin, state.instance);
    const { challenge } = await api(origin, '/internal/device-challenges', { deviceId: state.deviceId });
    const parts = JSON.parse(challenge);
    requireThat(Array.isArray(parts) && parts.length === 6 && parts[0] === 'rizzforge-local-credential-v1' && parts[1] === state.instance && parts[3] === state.deviceId && parts[4] === 'agent', 'Invalid credential renewal challenge.');
    const credential = await api(origin, '/internal/agent-credential', { deviceId: state.deviceId, possessionProof: proof(key, challenge) });
    requireThat(credential.tokenType === 'Bearer' && secretRe.test(credential.accessToken), 'Invalid renewed credential response.');
    await privateReplace(tokenFile, `${credential.accessToken}\n`);
    return { deviceId: state.deviceId, tokenFile, expiresAt: credential.expiresAt || null };
  } finally { keyBytes.fill(0); }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!process.env.NODE_DEBUG && !process.env.NODE_DEBUG_NATIVE) { /* safe default */ } else { throw new Notice('Disable Node debug logging before credential operations.'); }
  if (command === 'start' && args.length === 4) {
    const [origin, instance, invitePath, stateDir] = args;
    const result = await startEnrollmentFlow({ origin, instance, invitePath, stateDir });
    console.log(`Device fingerprint: ${result.fingerprint}`);
    console.log('Ask the owner to approve this fingerprint in People & devices and deliver the separate one-use receipt file.');
  } else if (command === 'confirm' && args.length === 3) {
    const [stateDir, receiptPath, tokenFile] = args;
    const result = await confirmEnrollmentFlow({ stateDir, receiptPath, tokenFile });
    console.log(`Enrolled device ${result.deviceId}. Short-lived bearer written to protected token file; device key retained for renewal in ${result.deviceKeyFile}.`);
  } else if (command === 'renew' && args.length === 2) {
    const [deviceKeyPath, tokenFile] = args;
    const result = await renewDeviceToken({ deviceKeyPath, tokenFile });
    console.log(`Renewed bearer for device ${result.deviceId}, expires ${result.expiresAt || 'per server policy'}.`);
  } else if (command === '--help' || command === 'help') {
    console.log(`Usage:
  node agent/device-auth.mjs start ORIGIN INSTANCE_FP INVITE_FILE PRIVATE_STATE_DIR
  node agent/device-auth.mjs confirm PRIVATE_STATE_DIR RECEIPT_FILE TOKEN_FILE
  node agent/device-auth.mjs renew DEVICE_KEY_FILE TOKEN_FILE
Private state dir must be owned 0700; files are 0600. Never pass secrets in argv or prompts.`);
  } else throw new Notice('Invalid usage. Run with --help.');
}
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((error) => { console.error(error instanceof Notice ? error.message : 'Device credential operation failed. Check private paths, origin policy, invitation/receipt validity and device revocation state.'); process.exitCode = 1; });
