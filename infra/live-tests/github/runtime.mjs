import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { tokenId, utc } from '../../../apps/api/github/values.mjs';
import { validateInventory } from './preflight.mjs';

const LIMIT = 16 * 1024; // Same per-file bound as inventory preflight.
const selector = ['workspaceId', 'projectId', 'principalId', 'repositoryId', 'purpose'];
const shape = (obj, keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const result = (ok, code) => Object.freeze({ ok, code, liveMerge: 'blocked' });
const failure = code => Object.freeze({ status: result(false, code), inputs: null });

function parseRuntime(text) {
  const obj = JSON.parse(text);
  // A valid shape has only named objects, each with unique keys. Reject duplicate
  // keys, including escapes, that JSON.parse would otherwise silently replace.
  const stack = [];
  for (const [part, colon] of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"\s*(:)?|[{}]/g)) {
    if (part === '{') stack.push(new Set());
    else if (part === '}') stack.pop();
    else if (colon) {
      const key = JSON.parse(part.slice(0, -1));
      if (stack.at(-1).has(key)) return null;
      stack.at(-1).add(key);
    }
  }
  return obj;
}

// Offline input materialization only. A registered-plan shape does not authorize
// a poll. No adapter, transport, signer, credential lookup, or DB wiring here.
export function validateRuntimeConfig(inventoryText, runtimeText, clock = Date.now) {
  if (typeof clock !== 'function') return failure('runtime_clock');
  let now;
  try { now = clock(); } catch { return failure('runtime_clock'); }
  if (!Number.isFinite(now)) return failure('runtime_clock');
  const preflight = validateInventory(inventoryText, now);
  if (!preflight.ok) return failure(preflight.code);
  const inventory = JSON.parse(inventoryText); // Already validated, including duplicate keys.
  if (typeof runtimeText !== 'string' || Buffer.byteLength(runtimeText) > LIMIT) return failure('runtime_size');
  let overlay;
  try { overlay = parseRuntime(runtimeText); } catch { return failure('runtime_json'); }
  if (!shape(overlay, ['schemaVersion', 'mode', 'dispatch', 'pollAllowlist']) || overlay.schemaVersion !== 1 ||
      overlay.mode !== inventory.mode || overlay.dispatch !== 'blocked') return failure('runtime_schema');

  const { workspaceId, projectId, workerPrincipalId, secondObserverPrincipalId } = inventory.scope;
  const { id: repositoryId, targetRef, alternateRef, method, policy } = inventory.repositories.positive;
  const { appId, installationId, actorId, attribution } = inventory.apps.observer;
  const trustedCheckAppIds = Object.freeze([inventory.apps.producer.appId]);
  const principals = new Set([workerPrincipalId, secondObserverPrincipalId]);
  if (!Array.isArray(overlay.pollAllowlist) || overlay.pollAllowlist.length !== principals.size) return failure('poll_allowlist');
  const rows = new Map();
  const revisions = new Set();
  for (const entry of overlay.pollAllowlist) {
    if (!shape(entry, [...selector, 'revision']) || entry.workspaceId !== workspaceId || entry.projectId !== projectId ||
        entry.repositoryId !== repositoryId || entry.purpose !== 'poll' || !principals.has(entry.principalId) ||
        rows.has(entry.principalId) || !tokenId(entry.revision) || revisions.has(entry.revision)) return failure('poll_allowlist');
    revisions.add(entry.revision);
    rows.set(entry.principalId, Object.freeze({ ...entry, active: true, appId, installationId, actorId,
      attribution, trustedCheckAppIds }));
  }

  const validUntil = inventory.controls.validUntil;
  const inputs = Object.freeze({
    mode: inventory.mode, restApiVersion: inventory.restApiVersion, validUntil,
    expected: Object.freeze({ repositoryId, targetRef, alternateRef, method,
      reviewerProviderId: inventory.people.reviewerProviderId,
      check: Object.freeze({ name: policy.protection.required_status_checks.checks[0].context, appId: trustedCheckAppIds[0] }),
    }),
    // Candidate mapping inputs only; active refers to a listed row in this
    // snapshot, not independently verified current authority or revocation.
    lookupPollMapping(query) {
      if (!shape(query, selector)) return null;
      const row = rows.get(query.principalId);
      if (!row || !selector.every(key => query[key] === row[key])) return null;
      if (validUntil !== null) {
        try {
          const at = clock();
          if (!Number.isFinite(at) || at >= utc(validUntil)) return null;
        } catch { return null; }
      }
      return row;
    },
  });
  return Object.freeze({ status: result(true, inventory.mode === 'synthetic' ?
    'synthetic_poll_inputs_valid' : 'registered_poll_input_shape_valid'), inputs });
}

async function readConfig(path) {
  if (typeof path !== 'string' || path.length === 0) throw Error();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > LIMIT) throw Error();
    const bytes = Buffer.alloc(LIMIT + 1);
    let count = 0;
    while (count < bytes.length) {
      const { bytesRead } = await file.read(bytes, count, bytes.length - count, count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    if (count !== stat.size || count > LIMIT) throw Error();
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count));
  } finally { await file.close(); }
}

export async function loadRuntimeConfig(inventoryPath, runtimePath, clock = Date.now) {
  let inventory, overlay;
  try {
    inventory = await readConfig(inventoryPath);
    overlay = await readConfig(runtimePath);
  } catch { return failure('runtime_input_unreadable'); }
  return validateRuntimeConfig(inventory, overlay, clock);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { status } = process.argv.length === 4 ?
    await loadRuntimeConfig(process.argv[2], process.argv[3]) : failure('runtime_usage');
  console.log(JSON.stringify(status));
  process.exitCode = status.ok ? 0 : 1;
}
