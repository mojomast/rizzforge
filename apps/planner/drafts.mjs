import { createHash, randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { fail, isId, PlannerError } from './domain.mjs';

const maxUpdate = 32 * 1024;
const maxVector = 8 * 1024;
const maxLog = 512 * 1024;
const maxUpdates = 512;
const hash = (x) => createHash('sha256').update(x).digest('hex');

function parseDraft(updates, vector) {
  return new Promise((accept, reject) => {
    const worker = new Worker(new URL('./draft-worker.mjs', import.meta.url), {
      execArgv: [], workerData: { updates, vector }, resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8, stackSizeMb: 2 },
    });
    const rejection = (code) => reject(new PlannerError(code));
    const timer = setTimeout(() => { rejection('draft_timeout'); void worker.terminate(); }, 2500);
    worker.once('message', (message) => message ? accept(message) : rejection('invalid_draft'));
    worker.once('error', () => rejection('invalid_draft'));
    worker.once('exit', () => { clearTimeout(timer); rejection('invalid_draft'); });
  });
}

/** Isolated local proof store. One instance owns an existing private directory on a local filesystem. */
export function createFileDraftStore({ directory, authorize }) {
  directory = resolve(directory);
  let tail = Promise.resolve();
  let outstanding = 0;
  function schedule(ctx, target, action, callback) {
    const principal = { actorId: ctx?.actorId, workspaceId: ctx?.workspaceId, projectId: ctx?.projectId };
    const bound = { workspaceId: target?.workspaceId, projectId: target?.projectId, documentId: target?.documentId };
    const check = () => {
      if (![...Object.values(principal), ...Object.values(bound)].every(isId) || principal.workspaceId !== bound.workspaceId ||
          principal.projectId !== bound.projectId || authorize(principal, action, bound.documentId) !== true) fail('not_found');
    };
    check();
    if (outstanding >= 32) fail('queue_full');
    const path = resolve(directory, `${hash(JSON.stringify(bound))}.json`);
    outstanding++;
    const operation = tail.then(async () => {
      check();
      return callback(path, await readLog(path), check);
    }).finally(() => { outstanding--; });
    tail = operation.catch(() => {});
    return operation;
  }

  return Object.freeze({
    sync(ctx, target, clientVector) {
      if (clientVector !== undefined && (!(clientVector instanceof Uint8Array) || clientVector.byteLength > maxVector)) fail('invalid_draft');
      const vector = clientVector === undefined ? undefined : Uint8Array.from(clientVector);
      return schedule(ctx, target, 'read_draft', async (_path, log, check) => {
        const diff = await parseDraft(log.map(bytes), vector);
        check();
        return diff;
      });
    },
    submit(ctx, target, data) {
      if (!(data instanceof Uint8Array) || data.byteLength < 2 || data.byteLength > maxUpdate) fail('invalid_draft');
      const update = Uint8Array.from(data);
      return schedule(ctx, target, 'write_draft', async (path, log, check) => {
        const encoded = Buffer.from(update).toString('base64');
        const existing = log.indexOf(encoded);
        if (existing >= 0) return { sequence: existing + 1, duplicate: true };
        if (log.length >= maxUpdates) fail('draft_full');
        const next = [...log, encoded];
        const json = JSON.stringify(next);
        if (Buffer.byteLength(json) > maxLog) fail('draft_full');
        await parseDraft([...log.map(bytes), update]);
        check();
        await commit(path, json);
        return { sequence: next.length, duplicate: false };
      });
    },
  });

  async function commit(path, json) {
    const temporary = `${path}.${randomUUID()}.tmp`;
    const file = await open(temporary, 'wx', 0o600);
    try {
      try { await file.writeFile(json); await file.sync(); } finally { await file.close(); }
      await rename(temporary, path);
      const dir = await open(directory, 'r');
      try { await dir.sync(); } finally { await dir.close(); }
    } finally { await unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error; }); }
  }
}

function bytes(encoded) { return Uint8Array.from(Buffer.from(encoded, 'base64')); }

async function readLog(path) {
  let file;
  try { file = await open(path, 'r'); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  try {
    if ((await file.stat()).size > maxLog) fail('draft_full');
    const log = JSON.parse(await file.readFile('utf8'));
    if (!Array.isArray(log) || log.length > maxUpdates || log.some((e) => typeof e !== 'string')) fail('invalid_draft');
    return log;
  } finally { await file.close(); }
}
