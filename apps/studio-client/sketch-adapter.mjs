// The Sketch UI accepts only the normalized Canvas projection. It never loads
// a vendor scene, HTML, attachment, embed, or destination from the projection.
export const TYPES = {note: 'Text note', rectangle: 'Rectangle', ellipse: 'Ellipse', arrow: 'Arrow'};
export const LIMIT = 100_000;
const placementGap = 24;
const shapeSize = type => ({width: type === 'note' ? 208 : 168, height: 96});
const coord = n => Number.isSafeInteger(n) && Math.abs(n) <= LIMIT;
const size = n => Number.isSafeInteger(n) && n > 0 && n <= 4096;
const id = s => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/.test(s);
const whole = n => Number.isSafeInteger(n) && n > 0;

export function sketchProjection(value) {
  if (value?.version !== 1 || !whole(value.revision) || !Array.isArray(value.elements) || !Array.isArray(value.history)) {
    throw new Error('Invalid Sketch projection');
  }
  return {
    revision: value.revision,
    elements: value.elements.filter(row => id(row?.id) && Object.hasOwn(TYPES, row.type) &&
      typeof row.text === 'string' && row.text.length <= 2000 && coord(row.x) && coord(row.y) &&
      size(row.width) && size(row.height) && whole(row.revision)).map(row => ({
        id: row.id, type: row.type, text: row.text, x: row.x, y: row.y, width: row.width, height: row.height,
        from: id(row.from) ? row.from : null, to: id(row.to) ? row.to : null, revision: row.revision,
      })),
    history: value.history.filter(row => id(row?.id) && id(row.actorId)).map(row => ({
      id: row.id, actorId: row.actorId, kind: row.kind, undoable: row.undoable === true,
    })),
    edit: value.capabilities?.edit === true,
    facilitate: value.capabilities?.facilitate === true,
  };
}

export function sketchCommand(revision, action, fields) {
  let command;
  switch (action) {
    case 'add': {
      const {type, text, x, y} = fields;
      if (!['note', 'rectangle', 'ellipse'].includes(type) || !coord(x) || !coord(y)) throw new Error('Invalid placement');
      command = {kind: 'add', type, text, x, y, ...shapeSize(type)};
      break;
    }
    case 'label':
      command = {kind: 'update', id: fields.id, patch: {text: fields.text}};
      break;
    case 'move':
      if (!coord(fields.x) || !coord(fields.y)) throw new Error('Enter whole coordinates from −100,000 to 100,000.');
      command = {kind: 'update', id: fields.id, patch: {x: fields.x, y: fields.y}};
      break;
    case 'remove':
    case 'promote':
      command = {kind: action, id: fields.id};
      break;
    case 'undo':
      command = {kind: 'undo', historyId: fields.historyId};
      break;
    default: throw new Error('Unsupported Sketch action');
  }
  const text = command.text ?? command.patch?.text;
  if ((action === 'add' || action === 'label') && (typeof text !== 'string' || text.length > 2000 ||
      /[<>\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F\uD800-\uDFFF]/u.test(text) ||
      /\/\/|\b(?:www\.|https?:|ftp:|file:|data:|javascript:|mailto:|tel:|blob:)/i.test(text))) {
    throw new Error('Use plain text, without markup or web addresses.');
  }
  if (!whole(revision) || (action !== 'add' && !id(command.id ?? command.historyId))) throw new Error('Invalid Sketch revision or item');
  return {expectedRevision: revision, via: 'human', command};
}

export function nextPlacement(items, type = 'note') {
  const {width, height} = shapeSize(type);
  const start = 32, dx = 232, dy = 120;
  const columns = Math.floor((LIMIT - width - start) / dx) + 1;
  const find = (first, last) => {
    const blocked = new Uint8Array(last - first);
    for (let y = start; y + height <= LIMIT; y += dy) {
      blocked.fill(0);
      for (const item of items) {
        if (y + height + placementGap <= item.y || item.y + item.height + placementGap <= y) continue;
        const lo = Math.max(first, Math.floor((item.x - width - placementGap - start) / dx) + 1);
        const hi = Math.min(last, Math.ceil((item.x + item.width + placementGap - start) / dx));
        if (lo < hi) blocked.fill(1, lo - first, hi - first);
      }
      const free = blocked.indexOf(0);
      if (free !== -1) return {x: start + (first + free) * dx, y};
    }
  };
  // Keep a compact three-column layout for ordinary sketches. Widen only
  // when the first three columns have no room within the coordinate limit.
  return find(0, 3) ?? find(3, columns);
}

export function viewBox(items) {
  let left = 0, top = 0, right = 360, bottom = 240;
  for (const {x, y, width, height} of items) {
    left = Math.min(left, x - 24); top = Math.min(top, y - 24);
    right = Math.max(right, x + width + 24); bottom = Math.max(bottom, y + height + 24);
  }
  return `${left} ${top} ${right - left} ${bottom - top}`;
}

// Invalidation is a fetch hint, not state. Writes are serialized and only sent
// once; a failed/ambiguous write always reconciles via an authorized read.
export function sketchSession(request, render) {
  let current = null, busy = false, stopped = false, generation = 0, dirty = false, highRevision = 0;
  let status = 'Loading Sketch…';
  const publish = () => { if (!stopped) render({current, busy, status}); };
  function accessError(error) { return [401, 403, 404].includes(error?.status); }
  async function read() {
    const ticket = ++generation;
    try {
      const next = sketchProjection(await request('canvas'));
      if (stopped || ticket !== generation) return;
      if (next.revision < highRevision) return;
      highRevision = next.revision;
      current = next;
      if (['Loading Sketch…', 'Could not load Sketch. Use Refresh to try again.', 'Sketch is not available to this session.'].includes(status)) status = '';
    } catch (error) {
      if (stopped || ticket !== generation) return;
      current = null;
      status = accessError(error) ? 'Sketch is not available to this session.' : 'Could not load Sketch. Use Refresh to try again.';
    }
    publish();
  }
  async function refresh() {
    if (stopped) return;
    if (busy) { dirty = true; return; }
    return read();
  }
  async function submit(action, fields) {
    if (stopped || busy || !current?.edit || (action === 'promote' && !current.facilitate)) return false;
    let body;
    try { body = sketchCommand(current.revision, action, fields); }
    catch (error) { status = error.message; publish(); return false; }
    ++generation;
    busy = true;
    status = 'Saving…';
    publish();
    let saved = false;
    try {
      const next = sketchProjection(await request('canvas/command', body));
      if (stopped) return false;
      if (next.revision < highRevision) throw new Error('Outdated Sketch receipt');
      highRevision = next.revision;
      current = next;
      status = action === 'promote' ? 'Requirement proposal staged for separate review. Nothing was approved.' : 'Sketch updated.';
      saved = true;
    } catch (error) {
      if (stopped) return false;
      if (accessError(error)) current = null;
      status = error?.status === 409 ? 'Sketch changed or the action is no longer valid. Review the refreshed Sketch before trying again.' :
        error?.status === 422 ? 'The server did not accept this Sketch action.' :
        accessError(error) ? 'This session could not complete the Sketch action.' : 'Could not confirm the Sketch action. Check the refreshed Sketch before retrying.';
      dirty = true;
    } finally {
      if (!stopped) {
        // Keep controls locked during reconciliation, including invalidations
        // that arrive while the authorized GET is in flight.
        while (dirty && !stopped) {
          dirty = false;
          await read();
        }
        busy = false;
        publish();
      }
    }
    return saved;
  }
  return {refresh, submit, publish, destroy() { stopped = true; ++generation; }};
}
