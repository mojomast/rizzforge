import { createHash, createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { open, opendir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { GO_GRAPH_OUTPUT_TOKENS, GO_MODEL_ID, GO_OUTPUT_TOKENS, GO_PROVIDER_ID, isGoModel } from './models.mjs';
import { consumeAttempt, settleAttempt } from './broker-ledger.mjs';

export const SOCKET = '/run/rizzforge-go-broker/broker.sock';
export const KEY_PATH = '/run/secrets/opencode-go-key';
export const GRANT_PATH = '/run/secrets/opencode-go-grant';
export const LEDGER = '/var/lib/rizzforge-go';
export const SELECTOR = '/run/rizzforge-go-selector/current';
export const GENERATIONS = '/run/rizzforge-go-generations';
export const MODEL = GO_MODEL_ID;
export const MAX_INPUT = 2048;
export const MAX_OUTPUT = GO_GRAPH_OUTPUT_TOKENS;
export const MAX_TIME = 30_000;
export const INPUT_RATE = 3;
export const OUTPUT_RATE = 15;
const DAY = 86_400_000;
const MAX_REQUESTS = 10_000;
const USD_UNITS = 100_000_000;
const LEDGER_DB = '.grant-ledger.sqlite3';
const SHA = /^[a-f0-9]{64}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ID_FIELDS = ['grantId', 'workspaceId', 'projectId', 'actorId', 'profileId'];
const SKOPED = [...ID_FIELDS, 'profileRevision', 'configRevision', 'modelId', 'promptSha256'];
const CONTROLS = ['dedicatedAccount', 'extraUsageDisabled', 'creditSpendingDisabled', 'autoRefillDisabled'];
const BASE_POLICY = [...CONTROLS, 'balanceUSD', 'verifiedAt', 'keySha256', 'maxAllowanceUSD',
  'worstInputUSDPerMTok', 'worstOutputUSDPerMTok', 'maxRequests', 'maxInputTokens', 'maxOutputTokens',
  'maxDurationMs'];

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
    isGoModel(GO_PROVIDER_ID, value.modelId) && typeof value.promptSha256 === 'string' && SHA.test(value.promptSha256);
}

export function validateBinding(binding) {
  const graph = binding != null && Object.hasOwn(binding, 'baseRevision');
  if (!exact(binding, [...SKOPED, 'turnId', ...(graph ? ['baseRevision'] : [])]) || !scope(binding) || !id(binding.turnId) ||
      (graph && !int(binding.baseRevision, 1))) fail('go_invalid_request');
}

function usdUnits(value, max) {
  if (!finite(value, 1 / USD_UNITS, max)) fail('go_grant_denied');
  const units = Math.round(value * USD_UNITS);
  if (units / USD_UNITS !== value) fail('go_grant_denied');
  return units;
}

export function matchGrant(grant, binding, key, now) {
  if (!exact(grant, [...SKOPED, 'policy', 'expiresAt']) || !scope(grant)) fail('go_grant_denied');
  const p = grant.policy;
  const broad = p?.promptScope === 'any';
  const explicitExact = p?.promptScope === 'exact';
  const fields = [...BASE_POLICY, ...(broad ? ['promptScope', 'maxTotalAllowanceUSD'] : explicitExact ? ['promptScope'] : [])];
  const expiresAt = timestamp(grant.expiresAt);
  if (!exact(p, fields) || !CONTROLS.every(k => p[k] === true) || p.balanceUSD !== 0 ||
      p.keySha256 !== sha256(key) || !int(p.maxRequests, 1, broad ? MAX_REQUESTS : 1) ||
      !int(p.maxInputTokens, 1, MAX_INPUT) || !int(p.maxOutputTokens, 1, MAX_OUTPUT) ||
      !int(p.maxDurationMs, 1, MAX_TIME) ||
      !finite(p.worstInputUSDPerMTok, INPUT_RATE, 1_000) || !finite(p.worstOutputUSDPerMTok, OUTPUT_RATE, 1_000)) {
    fail('go_grant_denied');
  }
  const requestUnits = usdUnits(p.maxAllowanceUSD, 1);
  const totalUnits = broad ? usdUnits(p.maxTotalAllowanceUSD, MAX_REQUESTS) : requestUnits;
  if (totalUnits > requestUnits * p.maxRequests) fail('go_grant_denied');
  const verifiedAt = timestamp(p.verifiedAt);
  if (!(verifiedAt <= now && now < expiresAt && expiresAt - verifiedAt <= (broad ? 30 : 1) * DAY &&
      expiresAt - now > p.maxDurationMs)) fail('go_grant_denied');
  const renewable = ['grantId', 'profileRevision', 'configRevision'];
  if (!SKOPED.every(k => renewable.includes(k) || (broad && k === 'promptSha256') || grant[k] === binding[k])) fail('go_grant_denied');
  if (renewable.some(k => grant[k] !== binding[k])) fail('go_grant_binding_stale');
  const fingerprint = sha256(JSON.stringify([SKOPED.map(k => grant[k]), grant.expiresAt,
    BASE_POLICY.map(k => p[k]), broad, totalUnits]));
  return { ...p, modelId: grant.modelId, expiresAt, totalUnits, requestUnits, fingerprint };
}

function chargeUnits(policy) {
  // Use the full authorized token limits, no cache discount, and add a conservative rounding margin.
  return Math.ceil((policy.maxInputTokens * policy.worstInputUSDPerMTok +
    policy.maxOutputTokens * policy.worstOutputUSDPerMTok) * 100 + 1);
}
export const allowanceBound = policy => chargeUnits(policy) / USD_UNITS;
// Derive only after authenticating the grant. Keep the fingerprint tied to the
// original grant, so ordinary and graph turns share the same cumulative ledger.
export const effectivePolicy = (policy, graph) => ({ ...policy,
  maxOutputTokens: Math.min(policy.maxOutputTokens, graph ? GO_GRAPH_OUTPUT_TOKENS : GO_OUTPUT_TOKENS),
});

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
export async function readPrivate(path, limit, uid = process.getuid(), gid = process.getgid()) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = await file.stat();
    if (!s.isFile() || s.uid !== uid || s.gid !== gid || s.nlink !== 1 || (s.mode & 0o7777) !== 0o400 ||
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

// Both the API and broker resolve one atomically replaced public ID. A managed
// install never falls back to an old environment ID or an old generation.
export function readSelector(path = SELECTOR) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.uid !== 0 || s.gid !== 0 || s.nlink !== 1 || (s.mode & 0o7777) !== 0o444 ||
        !int(s.size, 2, 97)) fail('go_unavailable');
    const buf = Buffer.alloc(98);
    if (readSync(fd, buf, 0, buf.length, 0) !== s.size) fail('go_unavailable');
    const text = decode(buf.subarray(0, s.size));
    if (!text.endsWith('\n') || !id(text.slice(0, -1))) fail('go_unavailable');
    return text.slice(0, -1);
  } finally {
    closeSync(fd);
  }
}

// Linux flock attaches to the open file description shared with the tiny
// helper, not its PID. Closing our descriptor (including on process death)
// releases it. Lock the stable mounted directory, not the replaceable file.
export function lockSelector(exclusive = false, path = SELECTOR) {
  const fd = openSync(dirname(path), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY);
  let retained = false;
  try {
    const s = fstatSync(fd);
    if (s.uid !== 0 || s.gid !== 0 || (s.mode & 0o7777) !== 0o755) fail('go_unavailable');
    const result = spawnSync('/usr/bin/flock', [exclusive ? '-x' : '-s', '-n', '-E', '75', '3'],
      { stdio: ['ignore', 'ignore', 'ignore', fd], timeout: 1000 });
    if (result.status === 75) return null;
    if (result.error || result.status !== 0) fail('go_unavailable');
    retained = true;
    return () => closeSync(fd);
  } finally {
    if (!retained) closeSync(fd);
  }
}

export function generationPaths(grantId, root = GENERATIONS) {
  if (!id(grantId)) fail('go_unavailable');
  return [join(root, grantId, 'key'), join(root, grantId, 'grant')];
}

export async function loadSecrets(keyPath, grantPath) {
  let selected;
  if (keyPath === undefined && grantPath === undefined && process.env.RIZZFORGE_GO_SELECTOR !== undefined) {
    try {
      if (process.env.RIZZFORGE_GO_SELECTOR !== 'managed') fail('go_unavailable');
      selected = readSelector();
      [keyPath, grantPath] = generationPaths(selected);
    } catch { fail('go_unavailable'); }
  }
  keyPath ??= KEY_PATH;
  grantPath ??= GRANT_PATH;
  let key;
  try {
    key = (await readPrivate(keyPath, 1024)).trim();
    if (!/^[A-Za-z0-9._~+/-]{16,512}={0,2}$/.test(key)) fail('go_unavailable');
  } catch (err) {
    fail(err.code === 'ENOENT' ? 'go_credential_missing' : 'go_unavailable');
  }
  try {
    const grant = JSON.parse(await readPrivate(grantPath, 8192));
    if (selected !== undefined && grant?.grantId !== selected) fail('go_unavailable');
    return { key, grant, selected };
  } catch {
    fail('go_unavailable');
  }
}

async function withLedger(directory, grantId, write, use) {
  let dir;
  let db;
  try {
    dir = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const s = await dir.stat();
    if (s.uid !== process.getuid() || s.gid !== process.getgid() || (s.mode & 0o7777) !== 0o700) fail('go_unavailable');
    const root = join('/proc/self/fd', String(dir.fd)); // anchored to the checked Linux directory
    // Legacy flat filenames were either the exact grant ID (even empty/partial
    // receipts count) or `${grantId}-${turnId}`, which is ambiguous. Never
    // grant capacity back to a legacy ID; favor refusal on prefix collisions.
    for await (const entry of await opendir(root)) {
      if (entry.name === grantId || entry.name.startsWith(`${grantId}-`)) fail('go_grant_consumed');
    }
    const path = join(root, LEDGER_DB);
    let file;
    try {
      file = await open(path, (write ? constants.O_RDWR | constants.O_CREAT : constants.O_RDONLY) |
        constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    } catch (e) {
      if (!write && e.code === 'ENOENT') return use(null);
      throw e;
    }
    try {
      const state = await file.stat();
      if (!state.isFile() || state.uid !== s.uid || state.gid !== s.gid || state.nlink !== 1 ||
          (state.mode & 0o7777) !== 0o600) fail('go_unavailable');
    } finally {
      await file.close();
    }
    const { DatabaseSync } = await import('node:sqlite');
    // Read/write open lets SQLite roll back a hot journal during isolated
    // offline preflight. It does not create a ledger or consume any requests.
    db = new DatabaseSync(path);
    db.exec('PRAGMA busy_timeout=1000; PRAGMA synchronous=EXTRA');
    if (db.prepare('PRAGMA journal_mode').get().journal_mode !== 'delete') fail('go_unavailable');
    const result = use(db);
    if (write) await dir.sync();
    return result;
  } catch (e) {
    if (e instanceof BrokerError) throw e;
    fail('go_unavailable');
  } finally {
    db?.close();
    await dir?.close();
  }
}

// Run only before initial attachment/rotation; no existing grant ID with a
// recorded attempt is allowed back into service by an operator renewal.
export async function assertUnusedGrant(directory, grantId) {
  if (!id(grantId)) fail('go_invalid_request');
  await withLedger(directory, grantId, false, db => {
    if (db && db.prepare('SELECT 1 FROM sqlite_schema WHERE name=\'attempts\' AND type=\'table\'').get() &&
        db.prepare('SELECT 1 FROM attempts WHERE grant_id=? LIMIT 1').get(grantId)) fail('go_grant_consumed');
  });
}

export async function consumeGrant(directory, grantId, turnId, policy) {
  if (!id(grantId) || !id(turnId)) fail('go_invalid_request');
  const charge = chargeUnits(policy);
  if (charge > policy.requestUnits || charge > policy.totalUnits) fail('go_allowance');
  await withLedger(directory, grantId, true, db => consumeAttempt(db, grantId, turnId, policy, charge, fail));
  // Historical attempts have no settlement capability, nor do single-use
  // exact grants (no future capacity to free). Only the broker with a freshly
  // committed reservation can settle, after it verifies the full provider SSE.
  if (policy.promptScope !== 'any') return;
  return async (verifiedAllowance, beforeCommit) => {
    if (!finite(verifiedAllowance, Number.MIN_VALUE, charge / USD_UNITS)) fail('go_invalid_usage');
    // Round upward, allowing for parse/multiplication imprecision. The full
    // reserved amount is already a verified upper bound, including at equality.
    const used = Math.min(charge, Math.ceil((verifiedAllowance + Number.EPSILON) * USD_UNITS));
    await withLedger(directory, grantId, true, db => {
      beforeCommit?.();
      settleAttempt(db, grantId, turnId, used, fail);
    });
  };
}
