import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ClientError, hasToken, id, identity, object, readPrivate, sequence } from './io.mjs';

async function cursorFile(dir, scope) {
  try {
    try { await mkdir(dir, { mode: 0o700 }); } catch (err) { if (err.code !== 'EEXIST') throw err; }
    const stat = await lstat(dir);
    if (!stat.isDirectory() || stat.uid !== process.geteuid() || (stat.mode & 0o077)) throw new Error();
    return join(dir, `${createHash('sha256').update(JSON.stringify(scope)).digest('hex')}.cursor`);
  } catch {
    throw new ClientError(5, 'Cannot use the private cursor directory.');
  }
}

async function loadCursor(file) {
  try {
    const after = (await readPrivate(file, 4096)).replace(/\n$/, '');
    if (!sequence.test(after)) throw new Error();
    return after;
  } catch (err) {
    if (err.code === 'ENOENT') return undefined;
    throw new ClientError(5, 'Cannot read the stored cursor; no event request was sent.');
  }
}

async function saveCursor(file, after) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, `${after}\n`, { flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
  } catch {
    await unlink(tmp).catch(() => {});
    throw new ClientError(5, 'Cannot save the event cursor; a delivered event may be replayed.');
  }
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
      event.sequence !== frame.id || typeof frame.id !== 'string' || frame.id.length > 4095 || !sequence.test(frame.id) ||
      event.type !== frame.event || typeof event.type !== 'string' || !/^[a-z]+\.[a-z]+$/.test(event.type) ||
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
    let after = override ?? stored;
    stream = await call('streamEvents', { params: { projectId }, after, signal: stop.signal });
    let count = 0;
    for await (const frame of frames(stream)) {
      if (stop.signal.aborted) return;
      const event = checkedEvent(frame, workspaceId, projectId, token);
      if (!later(event.sequence, after)) continue;
      await write(event);
      await saveCursor(file, event.sequence);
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
