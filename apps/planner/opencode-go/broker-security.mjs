import { createHash, createHmac } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

export const SOCKET = '/run/rizzforge-go-broker/broker.sock';
export const KEY_PATH = '/run/secrets/opencode-go-key';
export const GRANT_PATH = '/run/secrets/opencode-go-grant';
export const LEDGER = '/var/lib/rizzforge-go';
export const MODEL = 'deepseek-v4.1-flash';
export const MAX_INPUT = 2048;
export const MAX_OUTPUT = 512;
export const MAX_TIME = 30_000;
export const INPUT_RATE = 3;
export const OUTPUT_RATE = 15;
// Operator-controlled installs may issue a long-lived grant; the account audit
// behind it is re-attested on each renewal, so cap the window rather than the
// original 24h one-shot assumption.
const MAX_GRANT_AGE = 90 * 86_400_000;
const MINUTE = 60_000;
const SHA = /^[a-f0-9]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ID_FIELDS = ['grantId', 'workspaceId', 'projectId', 'actorId', 'profileId'];
const SKOPED = [...ID_FIELDS, 'profileRevision', 'configRevision', 'modelId', 'promptSha256'];
const CONTROLS = ['dedicatedAccount', 'extraUsageDisabled', 'creditSpendingDisabled', 'autoRefillDisabled'];
const POLICY = [...CONTROLS, 'balanceUSD', 'verifiedAt', 'keySha256', 'maxAllowanceUSD',
  'worstInputUSDPerMTok', 'worstOutputUSDPerMTok', 'maxRequests', 'maxInputTokens', 'maxOutputTokens',
  'maxDurationMs', 'promptScope'];
// 'exact' binds one prompt hash (upstream review model); 'any' lets the operator
// ask anything until the grant expires, still inside the per-request envelope.
const PROMPT_SCOPES = ['exact', 'any'];

export class BrokerError extends Error {}
export const fail = code => { throw new BrokerError(code); };
export const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
export const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length &&
  keys.every(k => Object.hasOwn(value, k));
export const id = x => typeof x === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(x);
export const int = (x, min, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(x) && x >= min && x <= max;
export const finite = (x, min, max) => Number.isFinite(x) && x >= min && x <= max;
export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const decode = bytes => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
export const session = (binding, key) => createHmac('sha256', key).update('rizzforge-go-session-v1\0')
  .update(JSON.stringify([binding.workspaceId, binding.projectId, binding.actorId, binding.profileId])).digest('hex');

function timestamp(x) {
  if (typeof x !== 'string' || !ISO.test(x)) return NaN;
  const t = Date.parse(x);
  return Number.isFinite(t) && new Date(t).toISOString() === x ? t : NaN;
}

function scope(value) {
  return ID_FIELDS.every(k => id(value[k])) && int(value.profileRevision, 1) && int(value.configRevision, 1) &&
    value.modelId === MODEL && typeof value.promptSha256 === 'string' && SHA.test(value.promptSha256);
}

export function validateBinding(binding) {
  if (!exact(binding, [...SKOPED, 'turnId']) || !scope(binding) || !id(binding.turnId)) fail('go_invalid_request');
}

export function matchGrant(grant, binding, key, now) {
  if (!exact(grant, [...SKOPED, 'policy', 'expiresAt']) || !scope(grant)) fail('go_grant_denied');
  const p = grant.policy;
  const compared = exact(p, POLICY) && p.promptScope === 'any'
    ? SKOPED.filter(k => k !== 'promptSha256') : SKOPED;
  if (!compared.every(k => grant[k] === binding[k])) fail('go_grant_denied');
  const expiresAt = timestamp(grant.expiresAt);
  if (!exact(p, POLICY) || !CONTROLS.every(k => p[k] === true) || p.balanceUSD !== 0 ||
      p.keySha256 !== sha256(key) || !PROMPT_SCOPES.includes(p.promptScope) ||
      !int(p.maxRequests, 1, 100_000) ||
      !int(p.maxInputTokens, 1, MAX_INPUT) || !int(p.maxOutputTokens, 1, MAX_OUTPUT) ||
      !int(p.maxDurationMs, 1, MAX_TIME) || !finite(p.maxAllowanceUSD, Number.MIN_VALUE, 1) ||
      !finite(p.worstInputUSDPerMTok, INPUT_RATE, 1_000) || !finite(p.worstOutputUSDPerMTok, OUTPUT_RATE, 1_000)) {
    fail('go_grant_denied');
  }
  const verifiedAt = timestamp(p.verifiedAt);
  if (!(verifiedAt <= now && now < expiresAt && expiresAt - verifiedAt <= MAX_GRANT_AGE &&
      expiresAt - now > p.maxDurationMs)) fail('go_grant_denied');
  return { ...p, expiresAt };
}

export function allowanceBound(policy) {
  // Use the full authorized token limits, no cache discount, and add a conservative rounding margin.
  return Math.ceil((policy.maxInputTokens * policy.worstInputUSDPerMTok +
    policy.maxOutputTokens * policy.worstOutputUSDPerMTok) * 100 + 1) / 100_000_000;
}

export function validateEntitlement(payload, worstAllowance, now) {
  if (!object(payload) || !object(payload.usage)) fail('go_entitlement');
  // Go's $10 plan is the minimum plan. Treat whole percentages as rounded down and
  // reserve an extra point of uncertainty. The check is a snapshot, not a reservation.
  const budgetUSD = { rolling: 2, weekly: 5, monthly: 10 };
  for (const [name, budget] of Object.entries(budgetUSD)) {
    const meter = payload.usage[name];
    if (!object(meter) || !int(meter.percent, 0, 100) || !['ok', 'rate-limited'].includes(meter.status) ||
        !(timestamp(meter.resetsAt) > now)) fail('go_entitlement');
    if (meter.status !== 'ok' || ((99 - meter.percent) * budget) / 100 < worstAllowance) fail('go_allowance');
  }
}

// Open first, then fstat the same descriptor; no symlinks, FIFOs or group-readable secrets.
export async function readPrivate(path, limit) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await file.stat();
    if (!s.isFile() || s.uid !== process.getuid() || s.nlink !== 1 || (s.mode & 0o7777) !== 0o400 ||
        s.size < 1 || s.size > limit) fail('go_unavailable');
    const bytes = Buffer.alloc(limit + 1);
    let n = 0;
    while (n < bytes.length) {
      const { bytesRead } = await file.read(bytes, n, bytes.length - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    if (n !== s.size) fail('go_unavailable');
    return decode(bytes.subarray(0, n));
  } finally {
    await file.close();
  }
}

export async function loadSecrets(keyPath = KEY_PATH, grantPath = GRANT_PATH) {
  let key;
  try {
    key = (await readPrivate(keyPath, 1024)).trim();
    if (!/^[A-Za-z0-9._~+/-]{16,512}={0,2}$/.test(key)) fail('go_unavailable');
  } catch (err) {
    fail(err.code === 'ENOENT' ? 'go_credential_missing' : 'go_unavailable');
  }
  try {
    return { key, grant: JSON.parse(await readPrivate(grantPath, 8192)) };
  } catch {
    fail('go_unavailable');
  }
}

export async function consumeGrant(directory, grantId, turnId) {
  if (!id(grantId) || !id(turnId)) fail('go_invalid_request');
  let dir;
  try {
    dir = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const s = await dir.stat();
    if (s.uid !== process.getuid() || (s.mode & 0o7777) !== 0o700) fail('go_unavailable');
    // Anchor the creation at the checked directory even if its path is replaced. Linux only.
    // One receipt per (grant, turn): a repeated turn is refused, a new turn is allowed.
    const path = join('/proc/self/fd', String(dir.fd), `${grantId}-${turnId}`);
    let receipt;
    try {
      receipt = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    } catch (e) {
      if (e.code === 'EEXIST') fail('go_grant_consumed');
      throw e;
    }
    // Existence, even with truncated contents, always means consumed. Never unlink on failure.
    try {
      await receipt.writeFile(JSON.stringify({ v: 1, turnId, consumedAt: new Date().toISOString() }) + '\n');
      await receipt.sync();
    } finally {
      await receipt.close();
    }
    await dir.sync();
  } catch (e) {
    if (e instanceof BrokerError) throw e;
    fail('go_unavailable');
  } finally {
    await dir?.close();
  }
}
