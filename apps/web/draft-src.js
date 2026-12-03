import {Y, decode, encode, projection, editRange, stageEdit, maxText, maxUpdate, maxVector, maxLog} from '../draft-client/model.mjs';

const area = document.querySelector('#draft-text');
const status = document.querySelector('#draft-status');
const retry = document.querySelector('#draft-retry');
const params = new URLSearchParams(location.search);
const id = key => params.getAll(key).length === 1 && /^[\w-]{1,96}$/.test(params.get(key)) ? params.get(key) : null;
const project = id('projectId'), artifact = id('artifactId');
const draft = `/internal/projects/${project}/artifacts/${artifact}/draft`;
const events = `/api/v1/projects/${project}`;
const historyHeader = 'Rizzforge-Event-History';
const maxQueue = 64, maxQueueBytes = 128 * 1024;
const streamTimeout = 8000, maxFrame = 16 * 1024;
const lifetime = new AbortController();
let doc = new Y.Doc({gc:false});
doc.getText('text');
let session, ready = false, stopped = false, blocked = false, disconnected = false;
let composing = false, selection;
let queue = [], queueBytes = 0;
let timer, due = Infinity, requested = Infinity, running = false, retryAt = 0, failures = 0;
let stream, checkpoint, streamRetryAt = 0, streamFailures = 0, streamPoll;

const announce = text => { if (status.textContent !== text) status.textContent = text; };
const canEdit = actor => actor.actorType === 'human' && ['owner','director','contributor'].includes(actor.role);
const buffered = update => ({update, key:crypto.randomUUID(), body:JSON.stringify({update:encode(update)}), sent:false});
const accessLost = error => [401,403,404].includes(error.status);
const clearAccess = () => clear('Draft access was lost. Local draft data was cleared. Reopen from Studio to continue.');
const validSequence = seq => typeof seq === 'string' && /^(0|[1-9]\d{0,18})$/.test(seq) && BigInt(seq) <= 9223372036854775807n;

function clear(message) {
  stopped = true;
  lifetime.abort();
  stopStream();
  checkpoint = null;
  clearTimeout(timer);
  clearInterval(streamPoll);
  session = null;
  queue = [];
  queueBytes = 0;
  selection = null;
  doc.destroy();
  doc = null;
  area.value = '';
  area.readOnly = area.disabled = retry.disabled = true;
  announce(message);
}

function getResponse(url, options, signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(8000)])) {
  return fetch(url, {...options, cache:'no-store', redirect:'error', credentials:'same-origin', signal});
}

async function request(url, options) {
  const response = await getResponse(url, options);
  if (!response.ok) throw Object.assign(Error('Draft request failed'), {status:response.status});
  return response.json();
}

async function checkSession() {
  const {actor, csrf} = await request('/internal/session');
  if (stopped) return false;
  if (!actor || actor.actorType !== 'human' || actor.projectId !== project || !actor.scopes?.includes('workspace:read') || typeof csrf !== 'string') {
    clear('This session does not have access to this draft.');
    return false;
  }
  const binding = JSON.stringify([actor.workspaceId, actor.projectId, actor.actorId, actor.deviceId, csrf]);
  const editable = canEdit(actor);
  if (session && (session.binding !== binding || (session.editable && !editable))) {
    clear('Draft access changed. Local draft data was cleared. Reopen from Studio to continue.');
    return false;
  }
  session = {binding, csrf, editable, workspaceId:actor.workspaceId};
  return true;
}

function schedule(delay = 0) {
  if (stopped) return;
  requested = Math.min(requested, Date.now() + delay);
  if (running) return;
  const next = Math.max(requested, retryAt);
  if (due === next) return;
  clearTimeout(timer);
  due = next;
  timer = setTimeout(() => {
    due = requested = Infinity;
    void sync();
  }, Math.max(0, next - Date.now()));
}

function stopStream() {
  const old = stream;
  stream = null; // Disown callbacks before aborting the read.
  old?.abort();
}

function backoffStream() {
  streamRetryAt = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(5, streamFailures++));
  schedule(streamRetryAt - Date.now());
}

async function snapshotCursor() {
  const response = await getResponse(`${events}/event-snapshot`);
  if (!response.ok) throw Object.assign(Error('Event snapshot failed'), {status:response.status});
  const history = response.headers.get(historyHeader);
  const snapshot = await response.json();
  if (stopped) return null;
  if (!history || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(history) ||
      snapshot?.workspaceId !== session.workspaceId || snapshot.projectId !== project || !validSequence(snapshot.sequence) ||
      !Array.isArray(snapshot.cards) || !Array.isArray(snapshot.decisions)) {
    throw Error('Invalid event snapshot');
  }
  return {history, cursor:snapshot.sequence};
}

// Draft events are invalidations only. Read the entire scoped stream so the
// resume point includes unrelated commits, not just this artifact's events.
async function watchProject() {
  const controller = new AbortController();
  stream = controller;
  const current = () => !stopped && stream === controller;
  const state = checkpoint;
  const decoder = new TextDecoder();
  let idle, pending = '', reader;
  const waitForBytes = () => {
    clearTimeout(idle);
    idle = setTimeout(() => controller.abort(), streamTimeout);
  };
  try {
    waitForBytes();
    const response = await getResponse(`${events}/events`, {headers:{Accept:'text/event-stream',
      'Last-Event-ID':state.cursor, [historyHeader]:state.history}}, controller.signal);
    if (!current()) return;
    if (accessLost(response)) return clearAccess();
    if (response.status === 410 || (response.ok && response.headers.get(historyHeader) !== state.history)) {
      checkpoint = null;
      throw Error('Event history requires resync');
    }
    if (!response.ok || !response.body || !response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
      throw Error('Event stream unavailable');
    }
    reader = response.body.getReader();
    while (current()) {
      const {value, done} = await reader.read();
      if (!current()) return;
      if (done) throw Error('Event stream closed');
      waitForBytes();
      pending += decoder.decode(value, {stream:true});
      let end;
      // The project endpoint emits LF frames (also accept CRLF).
      while ((end = /\r?\n\r?\n/.exec(pending))) {
        if (end.index > maxFrame) throw Error('Event frame too large');
        const lines = pending.slice(0, end.index).split(/\r?\n/);
        pending = pending.slice(end.index + end[0].length);
        if (lines.every(line => line.startsWith(':'))) { streamFailures = 0; continue; }
        const field = name => lines.filter(line => line.startsWith(`${name}:`)).map(line => line.slice(name.length + 1).replace(/^ /, '')).join('\n');
        const seq = field('id'), type = field('event'), event = JSON.parse(field('data'));
        if (!validSequence(seq) || event.sequence !== seq || event.type !== type ||
            event.projectId !== project || event.workspaceId !== session.workspaceId) throw Error('Invalid project event');
        streamFailures = 0;
        if (BigInt(seq) <= BigInt(state.cursor)) continue;
        if ((type === 'artifact.updated' && event.subjectId === artifact) || type === 'authorization.changed') schedule();
        state.cursor = seq;
      }
      if (pending.length > maxFrame) throw Error('Event frame too large');
    }
  } catch {
    if (!current()) return;
    stopStream();
    backoffStream();
    // EOF can mean an authorization change after headers were already sent.
    // Recheck the pinned session and catch up the Yjs doc without waiting.
    schedule();
  } finally {
    clearTimeout(idle);
    reader?.releaseLock();
  }
}

function applyDiff(update) {
  const text = doc.getText('text');
  const before = projection(text.toString());
  const start = Y.createRelativePositionFromTypeIndex(text, before.rawAt(area.selectionStart), -1);
  const end = Y.createRelativePositionFromTypeIndex(text, before.rawAt(area.selectionEnd), -1);
  const direction = area.selectionDirection;
  Y.applyUpdate(doc, update);
  const after = projection(text.toString());
  if (after.value === area.value) return;
  const locate = (position, fallback) => after.visibleAt(Y.createAbsolutePositionFromRelativePosition(position, doc)?.index ?? fallback);
  area.value = after.value;
  area.setSelectionRange(locate(start, 0), locate(end, 0), direction);
  selection = null;
}

function showState() {
  if (blocked) return announce('The server rejected an edit or the draft is full. Unsent text is shown for copying; reopen the draft to discard it.');
  if (disconnected) return announce(ready ? 'Connection interrupted. Edits stay in this page and will retry.' : 'Cannot connect yet. Retrying…');
  if (!session.editable) return announce('Read-only draft. This role cannot edit it.');
  if (queue.length) return announce('Saving draft…');
  announce('Draft up to date.');
}

async function sync() {
  if (stopped) return;
  running = true;
  try {
    if (!await checkSession()) return;
    let seed;
    if (!checkpoint && Date.now() >= streamRetryAt) {
      try { seed = await snapshotCursor(); }
      catch (error) {
        if (stopped) return;
        if (accessLost(error)) throw error;
        // An unavailable snapshot must not prevent normal draft reads/writes.
        backoffStream();
      }
      if (stopped) return;
    }
    const vector = ready ? Y.encodeStateVector(doc) : null;
    const suffix = vector && vector.length <= maxVector ? `?stateVector=${encode(vector)}` : '';
    const response = await request(draft + suffix);
    // GET has no CSRF check. Check the browser session again before displaying
    // data; POST below is also bound by server-checked CSRF for the pinned cookie.
    if (!await checkSession()) return;
    if (!composing) {
      applyDiff(decode(response.update, maxLog));
      // Always hydrate from a normal draft GET taken after the snapshot cut.
      // Never replace the live doc or the queued/in-flight local updates.
      if (seed) checkpoint = seed;
    }
    ready = true;
    disconnected = false;
    area.disabled = false;
    area.readOnly = !session.editable || blocked;
    if (!stream && checkpoint && Date.now() >= streamRetryAt) void watchProject();
    if (!stream && Date.now() < streamRetryAt) schedule(streamRetryAt - Date.now());
    const item = queue[0];
    if (item && !blocked) {
      if (!session.editable) return clear('Editing access was lost. Local draft data was cleared.');
      try {
        item.sent = true;
        const ack = await request(draft, {method:'POST', headers:{'Content-Type':'application/json',
          'Idempotency-Key':item.key, 'X-CSRF-Token':session.csrf}, body:item.body});
        if (stopped) return;
        if (!Number.isInteger(ack.sequence) || ack.sequence < 1 || typeof ack.duplicate !== 'boolean') throw Error('Invalid draft receipt');
        queue.shift();
        queueBytes -= item.update.length;
        schedule(40);
      } catch (error) {
        if (![400,409,413,415,422].includes(error.status)) throw error;
        // Don't send dependent edits if a prerequisite was definitively refused.
        blocked = area.readOnly = true;
      }
    }
    failures = retryAt = 0;
    showState();
  } catch (error) {
    if (stopped) return;
    if (accessLost(error)) return clearAccess();
    disconnected = true;
    retryAt = Date.now() + Math.min(15000, 500 * 2 ** Math.min(5, failures++));
    showState();
    schedule();
  } finally {
    running = false;
    if (requested < Infinity) schedule(Math.max(0, requested - Date.now()));
  }
}

function captureEdit() {
  if (stopped) return;
  const before = projection(doc.getText('text').toString());
  // Yjs encodes text as UTF-8. Match its wire form if native input left a
  // lone surrogate at the length boundary; valid astral characters survive.
  const normalized = area.value.replace(/[\uD800-\uDFFF]/gu, '\uFFFD');
  if (normalized !== area.value) {
    const {selectionStart, selectionEnd, selectionDirection} = area;
    area.value = normalized;
    area.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
  }
  const after = normalized;
  const captured = selection;
  selection = null;
  if (after === before.value) return;
  const [start, end, added] = editRange(before.value, after, captured, area.selectionStart);
  const from = before.rawAt(start), to = before.rawAt(end);
  const reject = message => {
    area.value = before.value;
    area.setSelectionRange(...(captured ?? [start,start]));
    announce(message);
  };
  if (!ready || area.readOnly) return reject('This draft cannot be edited right now.');
  if (doc.getText('text').length - (to - from) + added.length > maxText) return reject('Draft limit: 65,536 UTF-16 code units. Shorten the text before adding more.');
  try {
    const staged = stageEdit(doc, from, to, added, maxQueue - queue.length, maxQueueBytes - queueBytes);
    if (!staged) return reject('Edit did not fit in the sync buffer. Wait for sync, then retry or make a smaller edit.');
    const tail = queue.at(-1);
    const pending = staged.updates.map(buffered);
    let extraBytes = staged.bytes;
    let replaceTail = false;
    if (tail && !tail.sent && pending.length) {
      // Coalesce nearby keystrokes without consuming a server log entry per key.
      // Once any send was attempted, leave its body and retry key immutable.
      const first = pending[0].update;
      const merged = Y.mergeUpdates([tail.update, first]);
      if (merged.length <= maxUpdate && merged.length <= tail.update.length + first.length) {
        pending[0] = buffered(merged);
        extraBytes += merged.length - tail.update.length - first.length;
        replaceTail = true;
      }
    }
    doc.destroy();
    doc = staged.next;
    if (replaceTail) queue.pop();
    queue.push(...pending);
    queueBytes += extraBytes;
    showState();
    schedule(80);
  } catch { reject('This edit could not be queued. Try a smaller edit.'); }
}

if (!project || !artifact) {
  clear('Choose an artifact in Studio to open its draft.');
} else {
  document.querySelector('#draft-scope').textContent = `Artifact: ${artifact}`;
  document.querySelector('#studio').href = `/#studio/${artifact}`;
  retry.disabled = false;
  area.addEventListener('beforeinput', () => { if (!composing) selection = [area.selectionStart, area.selectionEnd]; });
  area.addEventListener('input', event => { if (!composing && !event.isComposing) captureEdit(); });
  area.addEventListener('compositionstart', () => {
    selection = [area.selectionStart, area.selectionEnd];
    composing = true;
  });
  area.addEventListener('compositionend', () => {
    composing = false;
    captureEdit();
    schedule();
  });
  const reconnect = () => {
    failures = streamFailures = retryAt = streamRetryAt = 0;
    schedule();
  };
  retry.addEventListener('click', () => { stopStream(); reconnect(); });
  window.addEventListener('online', reconnect);
  window.addEventListener('offline', () => { stopStream(); schedule(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reconnect(); });
  window.addEventListener('beforeunload', event => { if (queue.length) { event.preventDefault(); event.returnValue = true; } });
  window.addEventListener('pagehide', () => { if (!stopped) clear('Reopen this draft to reconnect.'); });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  streamPoll = setInterval(() => schedule(), 12000);
  schedule();
}
