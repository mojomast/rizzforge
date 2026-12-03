import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ClientError, hasToken, id, identity, isEventHistory, object, readPrivate, resyncRequired, sequence, watermark } from './io.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

async function cursorFile(dir, scope) {
  try {
    try { await mkdir(dir, { mode: 0o700 }); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.uid !== process.geteuid() || (stat.mode & 0o077)) throw new Error();
    return join(dir, `${hash(scope)}.cursor`);
  } catch {
    throw new ClientError(5, 'Cannot use the private cursor directory.');
  }
}

async function loadCursor(file) {
  try {
    const raw = await readPrivate(file, 4096);
    // Retain the old cursor for an explicit resync, but never resume from it.
    if (watermark.test(raw.replace(/\n$/, ''))) return { raw };
    const cursor = JSON.parse(raw);
    if (!object(cursor) || !isWatermark(cursor.sequence) || !isEventHistory(cursor.history)) throw new Error();
    return { raw, sequence: cursor.sequence, history: cursor.history };
  } catch (err) {
    if (err.code === 'ENOENT') return undefined;
    throw new ClientError(5, 'Cannot read the stored cursor; no event request was sent.');
  }
}

async function putPrivate(file, text) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, text, { flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
  } catch (err) {
    await unlink(tmp).catch(() => {});
    throw err;
  }
}

async function saveCursor(file, sequence, history) {
  try {
    await putPrivate(file, `${JSON.stringify({ sequence, history })}\n`);
  } catch {
    throw new ClientError(5, 'Cannot save the event cursor; a delivered event may be replayed.');
  }
}

const isId = value => typeof value === 'string' && id.test(value);
const revision = value => Number.isSafeInteger(value) && value > 0;
const isWatermark = value => typeof value === 'string' && value.length <= 19 && watermark.test(value) && BigInt(value) <= 9223372036854775807n;
const text = (value, max) => typeof value === 'string' && value.length > 0 && [...value].length <= max;
const cardStates = ['draft', 'waiting', 'ready', 'active', 'parked', 'review', 'local_submitted', 'merge_eligible', 'integrated', 'accepted', 'canceled'];
const decisionStates = ['open', 'snoozed', 'answered', 'superseded', 'expired', 'canceled'];
const decisionKinds = ['clarification', 'product', 'technical', 'resource', 'access', 'scope', 'intervention', 'acceptance', 'batch_release', 'merge', 'external_action'];
const arrayOf = (value, check) => Array.isArray(value) && value.every(check);
const uniqueIds = entries => new Set(entries.map(entry => entry.id)).size === entries.length;
const only = (value, fields) => object(value) && Object.keys(value).every(key => fields.includes(key));

function validDecision(entry) {
  if (!only(entry, ['id', 'revision', 'state', 'request']) || !isId(entry.id) || !revision(entry.revision) || !decisionStates.includes(entry.state)) return false;
  const request = entry.request;
  return only(request, ['kind', 'title', 'context', 'affected', 'blockingCardIds', 'options', 'evidenceIds', 'ownerRole', 'deadline', 'recommendationId']) &&
    decisionKinds.includes(request.kind) && text(request.title, 256) && text(request.context, 16000) &&
    isId(request.ownerRole) && arrayOf(request.affected, x => only(x, ['type', 'id', 'revision']) && isId(x.type) && isId(x.id) && revision(x.revision)) &&
    arrayOf(request.options, x => only(x, ['id', 'label', 'consequence']) && isId(x.id) && text(x.label, 256) && text(x.consequence, 16000)) &&
    arrayOf(request.blockingCardIds, isId) && arrayOf(request.evidenceIds, isId) &&
    (request.recommendationId == null || isId(request.recommendationId)) &&
    (request.deadline == null || (typeof request.deadline === 'string' && Number.isFinite(Date.parse(request.deadline))));
}

function checkedSnapshot(snapshot, workspaceId, projectId) {
  if (!only(snapshot, ['workspaceId', 'projectId', 'sequence', 'cards', 'decisions']) ||
      snapshot.workspaceId !== workspaceId || snapshot.projectId !== projectId ||
      !isWatermark(snapshot.sequence) ||
      !arrayOf(snapshot.cards, c => only(c, ['id', 'projectId', 'packageId', 'revision', 'state', 'title', 'planDigest', 'activeAttemptId', 'requirementIds']) &&
        (!Object.hasOwn(c,'requirementIds') || arrayOf(c.requirementIds,isId)) &&
        c.projectId === projectId && isId(c.id) && isId(c.packageId) &&
        revision(c.revision) && cardStates.includes(c.state) && text(c.title, 256) &&
        typeof c.planDigest === 'string' && /^[a-f0-9]{64}$/.test(c.planDigest) && (c.activeAttemptId === null || isId(c.activeAttemptId))) ||
      !arrayOf(snapshot.decisions, validDecision) || !uniqueIds(snapshot.cards) || !uniqueIds(snapshot.decisions)) {
    throw new ClientError(5, 'Invalid event snapshot or watermark; cursor unchanged.');
  }
  return snapshot;
}

const digestPattern = /^[a-f0-9]{64}$/;
const rejected = () => new ClientError(4, 'No matching snapshot for the current cursor; fetch and apply a new snapshot. Cursor unchanged.');

export async function resync({ call, origin, projectId, dir, accept, write }) {
  const { workspaceId, actorId, actorType } = await identity(call);
  const scope = [origin, workspaceId, actorType, actorId, projectId];
  const scopeDigest = hash(scope);
  const file = await cursorFile(dir, scope);
  const pendingFile = `${file}.resync`;
  const previous = (await loadCursor(file))?.raw ?? null;
  const fetchSnapshot = async history => {
    const result = await call('getEventSnapshot', { params: { projectId }, history });
    return { snapshot: checkedSnapshot(result.snapshot, workspaceId, projectId), history: result.history };
  };

  if (!accept) {
    const { snapshot, history } = await fetchSnapshot();
    const acceptanceDigest = hash([scope, previous, history, randomUUID(), snapshot]);
    // Do not stage a receipt for a snapshot we could not deliver. The receipt
    // stores only enough information to commit the watermark, not project data.
    await write({ snapshot, acceptanceDigest });
    try {
      await putPrivate(pendingFile, JSON.stringify({ acceptanceDigest, scopeDigest, previous, sequence: snapshot.sequence, history }));
    } catch {
      throw new ClientError(5, 'Cannot stage the snapshot acknowledgement; cursor unchanged.');
    }
    return;
  }

  const readPending = async () => {
    try { return await readPrivate(pendingFile, 8192); }
    catch (err) {
      if (err.code === 'ENOENT') throw rejected();
      throw new ClientError(5, 'Cannot read the private snapshot acknowledgement; cursor unchanged.');
    }
  };
  const staged = await readPending();
  let receipt;
  try { receipt = JSON.parse(staged); } catch { throw rejected(); }
  if (!object(receipt) || receipt.acceptanceDigest !== accept || !digestPattern.test(receipt.acceptanceDigest) ||
      receipt.scopeDigest !== scopeDigest || receipt.previous !== previous ||
      !isWatermark(receipt.sequence) || !isEventHistory(receipt.history)) throw rejected();
  // Check live project authorization again; a newer snapshot does not replace
  // what the caller applied. A different process cannot validate the receipt,
  // even when its current watermark equals or exceeds the old watermark.
  if (later(receipt.sequence, (await fetchSnapshot(receipt.history)).snapshot.sequence)) throw rejected();
  await write({ workspaceId, projectId, sequence: receipt.sequence });
  if (((await loadCursor(file))?.raw ?? null) !== previous || await readPending() !== staged) throw rejected();
  await saveCursor(file, receipt.sequence, receipt.history);
  await unlink(pendingFile).catch(() => {});
}

// Handle UTF-8, LF, CR and CRLF across arbitrary chunk boundaries. Ignore
// comments, unknown fields and frames without data; never emit partial frames.
async function* frames(stream) {
  const max = 64 * 1024;
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  let frame = { data: [] }, size = 0, line = '', skipLF = false;
  for await (const chunk of stream) {
    const text = utf8.decode(chunk, { stream: true });
    for (const char of text) {
      if (skipLF) {
        skipLF = false;
        if (char === '\n') continue;
      }
      if (char !== '\r' && char !== '\n') {
        line += char;
        if (line.length > max) throw new Error('SSE line too long');
        continue;
      }
      skipLF = char === '\r';
      if (line === '') {
        if (frame.data.length) yield frame;
        frame = { data: [] };
        size = 0;
      } else {
        const colon = line.indexOf(':');
        const field = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'data') {
          size += value.length + 1;
          if (size > max) throw new Error('SSE data too large');
          frame.data.push(value);
        } else if (field === 'id' || field === 'event') frame[field] = value;
      }
      line = '';
    }
  }
  utf8.decode();
}

function checkedEvent(frame, workspaceId, projectId, token) {
  const event = JSON.parse(frame.data.join('\n'));
  if (!object(event) || event.schemaVersion !== 1 || event.workspaceId !== workspaceId || event.projectId !== projectId ||
      event.sequence !== frame.id || !isWatermark(frame.id) || !sequence.test(frame.id) ||
      event.type !== frame.event || typeof event.type !== 'string' ||
      (event.type !== 'graph.plan.applied' && !/^[a-z]+\.[a-z]+$/.test(event.type)) ||
      ![event.eventId, event.subjectId, event.correlationId].every(value => typeof value === 'string' && id.test(value)) ||
      (event.actorId !== null && !(typeof event.actorId === 'string' && id.test(event.actorId))) ||
      !Number.isSafeInteger(event.subjectRevision) || event.subjectRevision < 1 ||
      typeof event.occurredAt !== 'string' || !Number.isFinite(Date.parse(event.occurredAt)) || hasToken(event, token)) {
    throw new Error('invalid event');
  }
  return event;
}

const later = (next, after) => !after || next.length > after.length || (next.length === after.length && next > after);

export async function watch({ call, origin, projectId, dir, token, limit, after: override, write }) {
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.on('SIGINT', abort);
  process.on('SIGTERM', abort);
  let stream;
  try {
    const { workspaceId, actorId, actorType } = await identity(call, stop.signal);
    const file = await cursorFile(dir, [origin, workspaceId, actorType, actorId, projectId]);
    const stored = await loadCursor(file);
    if (stored && !stored.history) throw resyncRequired('Stored event cursor has no history binding');
    let after = override ?? stored?.sequence;
    const opened = await call('streamEvents', { params: { projectId }, after, history: stored?.history, signal: stop.signal });
    stream = opened.stream;
    let count = 0;
    for await (const frame of frames(stream)) {
      if (stop.signal.aborted) return;
      const event = checkedEvent(frame, workspaceId, projectId, token);
      if (!later(event.sequence, after)) continue;
      await write(event);
      await saveCursor(file, event.sequence, opened.history);
      after = event.sequence;
      if (++count === limit) return;
    }
    throw new ClientError(5, 'Event stream closed; rerun the watch to resume from the saved cursor.');
  } catch (err) {
    if (stop.signal.aborted) return;
    if (err instanceof ClientError) throw err;
    throw new ClientError(5, 'Event stream failed or returned invalid data; rerun to resume from the saved cursor.');
  } finally {
    stream?.destroy();
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
  }
}
