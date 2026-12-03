import { constants, createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { request } from 'node:http';
import { operations } from '../contracts/operations.mjs';

export const id = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
export const sequence = /^[1-9][0-9]*$/;
export const watermark = /^(0|[1-9][0-9]*)$/;
export const isEventHistory = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export class ClientError extends Error {
  constructor(exit, message) {
    super(message);
    this.exit = exit;
  }
}

export function originOf(raw) {
  if (!/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?\/?$/.test(raw ?? '')) {
    throw new ClientError(2, 'Use a literal loopback HTTP origin without a path, query, or credentials.');
  }
  try {
    const url = new URL(raw);
    if (url.port === '0') throw new Error();
    return url.origin;
  } catch {
    throw new ClientError(2, 'Invalid loopback port.');
  }
}

// Check the *opened* object, not a path stat followed by a second open.
// O_NONBLOCK prevents a FIFO from hanging before it can be rejected.
export async function readPrivate(path, max) {
  if (typeof process.geteuid !== 'function' || !constants.O_NOFOLLOW || !constants.O_NONBLOCK) {
    throw new Error('protected file checks unavailable');
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.uid !== process.geteuid() || stat.nlink !== 1 || (stat.mode & 0o077)) {
      throw new Error('not a private file');
    }
    const buf = Buffer.alloc(max + 1);
    let used = 0;
    while (used < buf.length) {
      const { bytesRead } = await file.read(buf, used, buf.length - used, null);
      if (bytesRead === 0) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf.subarray(0, used));
      used += bytesRead;
    }
    throw new Error('private file too large');
  } finally {
    await file.close();
  }
}

export async function loadToken(path) {
  try {
    const token = (await readPrivate(path, 4096)).replace(/\r?\n$/, '');
    if (!/^[A-Za-z0-9._~+/\-]{16,4096}=*$/.test(token)) throw new Error();
    return token;
  } catch {
    throw new ClientError(3, 'Cannot read a valid bearer token from a private, owned token file.');
  }
}

async function readBytes(stream, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new Error('input too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parse(bytes) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
}

// Also checks decoded JSON strings/keys, including when the server escaped
// individual token bytes. This is not a scanner for unrelated credentials.
export function hasToken(value, token) {
  const encoded = encodeURIComponent(token);
  const contains = text => text.includes(token) || (encoded !== token && text.includes(encoded));
  const pending = [value];
  while (pending.length) {
    const next = pending.pop();
    if (typeof next === 'string' && contains(next)) return true;
    if (next !== null && typeof next === 'object') {
      for (const key of Object.keys(next)) {
        if (contains(key)) return true;
        pending.push(next[key]);
      }
    }
  }
  return false;
}

export async function inputBody(path, token) {
  try {
    const bytes = await readBytes(path === '-' ? process.stdin : createReadStream(path), 256 * 1024);
    const value = parse(bytes);
    if (!object(value) || bytes.includes(token) || hasToken(value, token)) throw new Error();
    return bytes;
  } catch {
    throw new ClientError(2, 'Use a readable JSON object (up to 256 KiB) without credentials as mutation input.');
  }
}

export const resyncRequired = reason => new ClientError(4,
  `${reason}; use events resync with the same project and cursor directory. Cursor unchanged.`);

function checkStatus(got, expected, events) {
  if (got === expected) return;
  if (got >= 300 && got <= 399) throw new ClientError(5, 'Redirect refused.');
  if ([401, 403, 404].includes(got)) throw new ClientError(3, `Authentication, access, or resource unavailable (HTTP ${got}).`);
  if (events && got === 410) throw resyncRequired('Event cursor or snapshot cannot resume (HTTP 410)');
  if (got === 429 || got === 503) throw new ClientError(5, `Service temporarily unavailable (HTTP ${got}); back off before retrying.`);
  if (got >= 400 && got < 500) throw new ClientError(4, `API rejected the request (HTTP ${got}); check input and current state.`);
  throw new ClientError(5, 'Unexpected response status from the workspace API.');
}

const workflowProblems = new Set(['checkpointCard', 'createDecision', 'submitCard']);
const fieldNames = new Set('expectedRevision attemptId fence text kind title context affected blockingCardIds options evidenceIds ownerRole deadline recommendationId evidence artifactIds requirements tests risks headSha mode repositoryId baseRef pullNumber outcome command artifactId revision type id label consequence'.split(' '));
const corrections = new Map(Object.entries({
  required: 'Supply this required field; consult rizzforge openapi for its shape.',
  invalid_value: 'Use the value type and format in rizzforge openapi.',
  unknown_field: 'Remove unknown keys; consult rizzforge openapi.',
  local_evidence_only: 'Remove commit and repository fields from local-only evidence.',
  incomplete_repository_tuple: 'Supply repositoryId, baseRef and pullNumber together.',
  requirements_mismatch: 'Copy the exact requirementIds from card show.',
  evidence_required: 'Attach distinct evidence artifact IDs and report at least one test result.',
  missing_test_artifact: 'Reference an ID listed in evidence.artifactIds.',
  invalid_options: 'Provide distinct options with id, label and consequence; any recommended ID must be listed.',
  invalid_owner_role: 'Choose the eligible human role that owns this decision.',
  target_required: 'Include a current affected target or a blocking card.',
  invalid_blockers: 'List each blocking card once.',
  duplicate_target: 'List each affected target once.',
  unsupported_target: 'Use a card, attempt, batch or artifact target.',
  invalid_checkpoint: 'Write a nonblank checkpoint without NUL characters.',
}));
const valueHints = new Map(Object.entries({
  '$/evidence/headSha': 'Provide the exact lowercase 40-hex commit SHA, or explicitly use evidence.mode=local-only without repository fields.',
  '$/evidence/requirements': 'Copy the exact requirementIds from card show.',
  '$/evidence/artifactIds': 'Attach evidence artifact IDs, such as the verification checkpoint ID.',
  '$/evidence/tests': 'Provide test objects with command, outcome and artifactId.',
  '$/evidence/risks': 'Use a list of remaining risks, or [].',
  '$/fence': 'Copy the latest fence as a JSON string, not a number.',
  '$/expectedRevision': 'Read the card again and use its current integer revision.',
}));
async function workflowDiagnostic(response, op, token) {
  if (!workflowProblems.has(op) || response.statusCode !== 422 ||
      response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/problem+json') return;
  try {
    const problem = parse(await readBytes(response, 8192));
    if (!Array.isArray(problem?.fields) || hasToken(problem, token)) return;
    const messages = [];
    for (const field of problem.fields.slice(0, 4)) {
      const path = field?.path;
      if (typeof path !== 'string' || path.length > 128 || !/^\$(?:\/[a-zA-Z0-9]+)*$/.test(path) ||
          !path.split('/').slice(1).every(part => fieldNames.has(part) || /^[0-9]{1,6}$/.test(part))) continue;
      const hint = (['required', 'invalid_value'].includes(field.code) && valueHints.get(path)) || corrections.get(field.code);
      if (hint && !hasToken([path, hint], token)) messages.push(`${path}: ${hint}`);
    }
    if (messages.length) return new ClientError(4, `API rejected the request (HTTP 422). ${messages.join(' ')}`);
  } catch { /* Unrecognized or oversized problem; fall back to the status. */ }
}

export function api(origin, token) {
  return async (op, { params = {}, query = {}, body, key, after, history, signal } = {}) => {
    const { path, method, status } = operations[op];
    const url = new URL(path.replace(/\{([^}]+)\}/g, (_, name) => {
      if (typeof params[name] !== 'string' || !id.test(params[name])) throw new ClientError(2, 'Invalid project, card or decision ID.');
      return params[name];
    }), origin);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    const stream = op === 'streamEvents';
    const events = stream || op === 'getEventSnapshot';
    const mime = stream ? 'text/event-stream' : 'application/json';
    const headers = { Accept: mime, Authorization: `Bearer ${token}` };
    if (body) Object.assign(headers, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Idempotency-Key': key });
    if (after) headers['Last-Event-ID'] = after;
    if (history) headers['Rizzforge-Event-History'] = history;
    if (hasToken([decodeURIComponent(url.pathname), Array.from(url.searchParams.values()), key, after, history], token)) {
      throw new ClientError(2, 'Keep credentials out of request parameters.');
    }
    const deadline = AbortSignal.timeout(stream ? 30_000 : 15_000);
    let response;
    try {
      // No redirects, global agent, proxy configuration, or cookie jar.
      response = await new Promise((resolve, reject) => {
        const req = request(url, { method, headers, agent: false }, incoming => {
          if (stream) deadline.removeEventListener('abort', cancel);
          resolve(incoming);
        });
        const cancel = () => req.destroy(new Error('request aborted'));
        req.on('error', reject);
        req.on('upgrade', (_message, socket) => {
          socket.destroy();
          reject(new Error('unexpected protocol upgrade'));
        });
        req.on('close', () => {
          deadline.removeEventListener('abort', cancel);
          signal?.removeEventListener('abort', cancel);
          reject(new Error('request closed without response'));
        });
        deadline.addEventListener('abort', cancel, { once: true });
        signal?.addEventListener('abort', cancel, { once: true });
        req.setTimeout(stream ? 30_000 : 15_000, cancel);
        if (signal?.aborted || deadline.aborted) cancel();
        req.end(body);
      });
      const diagnostic = await workflowDiagnostic(response, op, token);
      if (diagnostic) throw diagnostic;
      checkStatus(response.statusCode, status, events);
      if (response.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== mime) {
        throw new ClientError(5, 'Unexpected response content type from the workspace API.');
      }
      let receivedHistory;
      if (events) {
        receivedHistory = response.headers['rizzforge-event-history'];
        if (!isEventHistory(receivedHistory) || hasToken(receivedHistory, token)) {
          throw new ClientError(5, 'Missing or invalid event history in the workspace response. Cursor unchanged.');
        }
        if (history && receivedHistory !== history) throw resyncRequired('Event history changed');
      }
      if (stream) return { stream: response, history: receivedHistory };
      const result = parse(await readBytes(response, 8 * 1024 * 1024));
      if (!object(result) || hasToken(result, token)) throw new Error();
      return events ? { snapshot: result, history: receivedHistory } : result;
    } catch (err) {
      response?.destroy();
      if (err instanceof ClientError) throw err;
      throw new ClientError(5, 'Workspace request failed or returned an invalid response.');
    }
  };
}

export async function identity(call, signal) {
  const result = await call('getMe', { signal });
  if (result.protocolVersion !== '1') throw new ClientError(5, 'Unsupported workspace protocol version; expected v1.');
  if (![result.workspaceId, result.actorId].every(value => typeof value === 'string' && id.test(value)) ||
      !['human', 'agent', 'service'].includes(result.actorType) ||
      (result.deviceId !== null && !(typeof result.deviceId === 'string' && id.test(result.deviceId))) ||
      !Array.isArray(result.scopes) || !result.scopes.every(value => typeof value === 'string' && /^[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*$/.test(value))) {
    throw new ClientError(5, 'Invalid workspace identity response.');
  }
  return result;
}
