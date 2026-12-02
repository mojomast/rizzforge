import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

export const minute = 60_000;
export const day = 1440 * minute;
export const id = randomUUID;
export const secret = () => randomBytes(32).toString('base64url');
export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const transcript = (...parts) => JSON.stringify(parts);
export const tokenFormat = /^[A-Za-z0-9_-]{43}$/;
export const has = (actual, expected) => typeof actual === 'string' && typeof expected === 'string' &&
  actual.length === expected.length && Buffer.byteLength(actual) === Buffer.byteLength(expected) &&
  timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
export const one = async (client, query, values = []) => (await client.query(query, values)).rows[0];
export const future = (ms) => new Date(Date.now() + ms);
export const live = (date) => date != null && date > Date.now();
export const json = (status, body, headers) => ({ status, body, headers: { 'Cache-Control': 'no-store', ...headers } });

export function fail(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

export function fields(body, keys) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== keys.length ||
      !keys.every((k) => typeof body[k] === 'string' && body[k].length > 0 && body[k].length <= 2048 && !body[k].includes('\0'))) {
    fail(400, 'invalid_identity_input');
  }
  return body;
}

export function name(value) {
  const normalized = value.trim();
  if (!normalized || normalized.length > 256 || /[\x00-\x1f\x7f]/.test(normalized)) fail(400, 'invalid_identity_name');
  return normalized;
}

export async function audit(client, workspaceId, actorId, action, subjectId) {
  await client.query(`INSERT INTO identity_audit (workspace_id, actor_id, action, subject_id) VALUES ($1,$2,$3,$4)`,
    [workspaceId, actorId, action, subjectId]);
}

export async function instanceFingerprint(client) {
  const instance = await one(client, 'SELECT fingerprint FROM identity_installation');
  if (!instance) fail(503, 'identity_not_ready');
  return instance.fingerprint;
}

export function requestKey(ctx) {
  const key = ctx.req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 16 || key.length > 128) fail(400, 'invalid_idempotency_key');
  return hash(key);
}
