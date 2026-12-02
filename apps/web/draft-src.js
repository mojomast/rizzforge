import {Y, decode, encode, projection, editRange, stageEdit, maxText, maxUpdate, maxVector, maxLog} from '../draft-client/model.mjs';

const area = document.querySelector('#draft-text');
const status = document.querySelector('#draft-status');
const retry = document.querySelector('#draft-retry');
const params = new URLSearchParams(location.search);
const id = key => params.getAll(key).length === 1 && /^[\w-]{1,96}$/.test(params.get(key)) ? params.get(key) : null;
const project = id('projectId'), artifact = id('artifactId');
const draft = `/internal/projects/${project}/artifacts/${artifact}/draft`;
const maxQueue = 64, maxQueueBytes = 128 * 1024;
const lifetime = new AbortController();
let doc = new Y.Doc({gc:false});
doc.getText('text');
let session, ready = false, stopped = false, blocked = false, disconnected = false;
let composing = false, selection;
let queue = [], queueBytes = 0;
let timer, due = Infinity, requested = Infinity, running = false, retryAt = 0, failures = 0;
let stream, streamRetryAt = 0, streamFailures = 0, streamPoll;

const announce = text => { if (status.textContent !== text) status.textContent = text; };
const canEdit = actor => actor.actorType === 'human' && ['owner','director','contributor'].includes(actor.role);
const buffered = update => ({update, key:crypto.randomUUID(), body:JSON.stringify({update:encode(update)}), sent:false});

function clear(message) {
  stopped = true;
  lifetime.abort();
  stream?.close();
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

async function request(url, options) {
  const response = await fetch(url, {...options, cache:'no-store', redirect:'error', credentials:'same-origin',
    signal:AbortSignal.any([lifetime.signal, AbortSignal.timeout(8000)])});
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
  session = {binding, csrf, editable};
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

function watchProject() {
  if (stream || Date.now() < streamRetryAt) return;
  const events = new EventSource(`/api/v1/projects/${project}/events`);
  stream = events;
  events.onopen = () => schedule();
  events.addEventListener('artifact.updated', event => {
    streamFailures = 0;
    try { if (JSON.parse(event.data).subjectId === artifact) schedule(); }
    catch { schedule(); }
  });
  events.onerror = () => {
    if (stopped || stream !== events) return;
    events.close();
    stream = null;
    // A 410/expired cursor is opaque to EventSource. The GET below catches up
    // anyway; throttle fresh subscriptions and keep the periodic diff fallback.
    streamRetryAt = Date.now() + Math.min(30000, 1000 * 2 ** Math.min(5, streamFailures++));
    schedule();
  };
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
    const vector = ready ? Y.encodeStateVector(doc) : null;
    const suffix = vector && vector.length <= maxVector ? `?stateVector=${encode(vector)}` : '';
    const response = await request(draft + suffix);
    // GET has no CSRF check. Check the browser session again before displaying
    // data; POST below is also bound by server-checked CSRF for the pinned cookie.
    if (!await checkSession()) return;
    if (!composing) applyDiff(decode(response.update, maxLog));
    ready = true;
    disconnected = false;
    area.disabled = false;
    area.readOnly = !session.editable || blocked;
    watchProject();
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
    if ([401,403,404].includes(error.status)) return clear('Draft access was lost. Local draft data was cleared. Reopen from Studio to continue.');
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
    retryAt = streamRetryAt = 0;
    schedule();
  };
  retry.addEventListener('click', reconnect);
  window.addEventListener('online', reconnect);
  window.addEventListener('offline', () => schedule());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reconnect(); });
  window.addEventListener('beforeunload', event => { if (queue.length) { event.preventDefault(); event.returnValue = true; } });
  window.addEventListener('pagehide', () => { if (!stopped) clear('Reopen this draft to reconnect.'); });
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
  streamPoll = setInterval(() => schedule(), 12000);
  schedule();
}
