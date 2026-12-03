import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {Worker, parentPort, workerData} from 'node:worker_threads';
import {exact, isId, validateCandidate} from '../planner/domain.mjs';

const parsingWorker = workerData?.draftWorker && parentPort;
const {fail} = parsingWorker ? {} : await import('./store.mjs');

const maxUpdate = 32 * 1024;
const maxVector = 8 * 1024;
const maxLog = 512 * 1024;
const maxUpdates = 512;
const maxText = 65536;
const maxWorkers = 4;
const workerTimeout = 2500;
const editor = actor => actor.actorType === 'human' && ['owner', 'contributor', 'director'].includes(actor.role);
const readScope = actor => {
  if (!actor.scopes?.includes('workspace:read')) fail(403, 'scope_required');
};
const own = (map, id) => map && Object.hasOwn(map, id) ? map[id] : undefined;
const artifactInProject = (state, id) => {
  const artifact = isId(id) && own(state.artifacts, id);
  if (!artifact || artifact.deleted) fail(404, 'not_found');
  return artifact;
};

// Also call before runDomain: the C0 idempotency fast path precedes the handler.
export function authorizeDraft({op, actor, params}) {
  if (op !== 'studioDraftRead' && op !== 'studioDraftWrite') return;
  if (!actor?.workspaceId || !actor.projectId || params?.projectId !== actor.projectId || !isId(params.artifactId)) fail(404, 'not_found');
  readScope(actor);
  if (op === 'studioDraftWrite' && !editor(actor)) fail(403, 'editor_required');
}

function wireBytes(value, min, max) {
  if (typeof value !== 'string' || value.length > Math.ceil(max * 4 / 3) || !/^[\w-]+$/.test(value)) fail(422, 'invalid_draft');
  const buffer = Buffer.from(value, 'base64url');
  if (buffer.length < min || buffer.length > max || buffer.toString('base64url') !== value) fail(422, 'invalid_draft');
  return buffer;
}

/** C0 domain handler. runDomain provides the scoped state, row lock, receipt and event outbox. */
export async function handleDraft(ctx) {
  const {op, state, params, emit} = ctx;
  if (op !== 'studioDraftRead' && op !== 'studioDraftWrite') return;
  authorizeDraft(ctx);
  const {artifactId} = params;
  const artifact = artifactInProject(state, artifactId);
  const log = own(state.draftDocuments, artifactId) ?? [];
  if (op === 'studioDraftRead') {
    const vector = params.stateVector === undefined ? undefined : wireBytes(params.stateVector, 1, maxVector);
    const diff = await parseDraft({log, vector});
    return {sequence: log.length, ...diff};
  }

  if (!exact(ctx.body, ['update'])) fail(422, 'invalid_fields');
  const {update} = ctx.body;
  wireBytes(update, 2, maxUpdate);
  const index = log.indexOf(update);
  if (index !== -1) return {sequence: index + 1, duplicate: true};
  const next = [...log, update];
  if (next.length > maxUpdates || JSON.stringify(next).length > maxLog) fail(422, 'draft_full');
  await parseDraft({log: next, writing: true});
  state.draftDocuments ??= {};
  // Artifact IDs may collide with inherited object properties.
  Object.defineProperty(state.draftDocuments, artifactId, {value: next, enumerable: true, configurable: true, writable: true});
  // The existing signal is an invalidation, not a new semantic revision.
  emit('artifact.updated', artifactId, artifact.revision);
  return {sequence: next.length, duplicate: false};
}

let active = 0;
async function parseDraft(data) {
  if (active >= maxWorkers) fail(503, 'draft_busy');
  active++;
  let worker;
  let timer;
  try {
    worker = new Worker(new URL(import.meta.url), {
      execArgv: [], env: {}, workerData: {draftWorker: true, ...data},
      resourceLimits: {maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8, stackSizeMb: 2},
    });
    return await new Promise((resolve, reject) => {
      const rejectWith = (status, code) => reject(Object.assign(new Error(code), {status, code}));
      timer = setTimeout(() => rejectWith(503, 'draft_timeout'), workerTimeout);
      worker.once('message', ({ok, result}) => ok ? resolve(result) : rejectWith(422, 'invalid_draft'));
      worker.once('error', () => rejectWith(503, 'draft_worker_failed'));
      worker.once('exit', () => rejectWith(503, 'draft_worker_failed'));
    });
  } finally {
    clearTimeout(timer);
    try { await worker?.terminate(); } finally { active--; }
  }
}

function decodeDraft({log, vector, writing}) {
  // Resolve the pinned F3 dependency; no Yjs code runs in the request thread.
  const Y = createRequire(new URL('../planner/package.json', import.meta.url))('yjs');
  const doc = new Y.Doc({gc: false});
  const text = doc.getText('text');
  const clock = value => Number.isSafeInteger(value) && value >= 0;
  for (const encoded of log) {
    const update = Buffer.from(encoded, 'base64url');
    let cursor;
    class ExactV1Decoder extends Y.UpdateDecoderV1 {
      constructor(decoder) { super(decoder); cursor = decoder; }
    }
    const {structs, ds} = Y.decodeUpdateV2(update, ExactV1Decoder);
    if (cursor.pos !== update.length) throw Error();
    // Inspect pending structs too: their root may not resolve until another update arrives.
    // The only allowed origins in this doc are plain text items; no other root or type can be created.
    for (const item of structs) {
      if (!clock(item.id.client) || !clock(item.id.clock) || !clock(item.id.clock + item.length) || item.length < 1) throw Error();
      if (item instanceof Y.Skip) continue;
      if (!(item instanceof Y.Item) || (item.parent !== null && item.parent !== 'text') ||
          item.parentSub !== null || !(item.content instanceof Y.ContentString || item.content instanceof Y.ContentDeleted)) throw Error();
    }
    for (const [client, ranges] of ds.clients) {
      if (!clock(client) || ranges.some(({clock: start, len}) => !clock(start) || len < 1 || !clock(start + len))) throw Error();
    }
    Y.applyUpdate(doc, update);
    if (doc.share.size !== 1 || text.length > maxText) throw Error();
  }
  if (vector !== undefined) {
    const decoded = Y.decodeStateVector(vector);
    if ([...decoded].some(([client, at]) => !clock(client) || !clock(at)) ||
        !Buffer.from(Y.encodeStateVector(decoded)).equals(vector)) throw Error();
  }
  const serverVector = Y.encodeStateVector(doc);
  const diff = Y.encodeStateAsUpdate(doc, vector);
  if (serverVector.length > maxVector || diff.length > maxLog) throw Error();
  return writing ? undefined : {vector: Buffer.from(serverVector).toString('base64url'), update: Buffer.from(diff).toString('base64url')};
}

if (parsingWorker) {
  try { parentPort.postMessage({ok: true, result: decodeDraft(workerData)}); }
  catch { parentPort.postMessage({ok: false}); }
}

/** Construct the existing Studio proposal shape. Studio stages it and owns revision/apply checks. */
export async function buildFixtureProposal({actor, state, params, body}) {
  if (!actor?.workspaceId || !actor.projectId || params?.projectId !== actor.projectId) fail(404, 'not_found');
  readScope(actor);
  if (!editor(actor)) fail(403, 'editor_required');
  if (!exact(body, ['artifactId', 'expectedRevision'])) fail(422, 'invalid_fields');
  const source = artifactInProject(state, body.artifactId);
  if (body.expectedRevision !== state.revision) fail(409, 'stale_revision');
  const {createFixtureAdapter} = await import('../planner/adapters.mjs');
  const {candidate} = await createFixtureAdapter({sourceId: source.id}).run({signal: new AbortController().signal});
  const {changes, sourceIds} = validateCandidate(candidate);
  if (changes.length !== 1 || changes[0].kind !== 'set_requirement' ||
      sourceIds.length !== 1 || sourceIds[0] !== source.id) fail(500, 'invalid_fixture');
  // Studio derives a new requirement instead of editing the F3 synthetic requirement/criterion.
  return {id: randomUUID(), revision: 1, state: 'open', changes: [{type: 'derive_requirement', sourceId: source.id,
    title: `Clarify: ${source.title}`.slice(0, 256), text: changes[0].value.statement, provider: 'deterministic-fixture', requestedBy: actor.actorId}],
    baseRevisions: [{id: source.id, revision: source.revision}, {id: 'brief', revision: state.revision}], sourceIds};
}
