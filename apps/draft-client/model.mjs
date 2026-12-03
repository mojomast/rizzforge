import * as Y from 'yjs';
export {Y};
export const maxText = 65536;
export const maxUpdate = 32 * 1024;
export const maxVector = 8 * 1024;
export const maxLog = 512 * 1024;

export function encode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}

export function decode(value, limit) {
  if (typeof value !== 'string' || value.length > Math.ceil(limit * 4 / 3) || !/^[\w-]+$/.test(value)) throw Error('Invalid draft response');
  return Uint8Array.from(atob(value.replaceAll('-','+').replaceAll('_','/')), c => c.charCodeAt(0));
}

// Textarea normalizes CRLF/CR. Preserve untouched CRLF from other clients and
// translate selection and edit boundaries into the Y.Text's UTF-16 offsets.
export function projection(raw) {
  const omitted = [];
  const value = raw.replace(/\r\n|\r/g, (line, offset) => {
    if (line.length === 2) omitted.push(offset);
    return '\n';
  });
  return {
    value,
    rawAt(index) { for (const i of omitted) { if (i >= index) break; index++; } return index; },
    visibleAt(index) { let n = index; for (const i of omitted) { if (i + 1 >= index) break; n--; } return n; },
  };
}

const splitsPair = (text, i) => /[\uD800-\uDBFF]/.test(text[i - 1] || '') && /[\uDC00-\uDFFF]/.test(text[i] || '');

export function editRange(before, after, selection, caret) {
  let start = 0, end = before.length, nextEnd = after.length;
  if (selection) {
    let [a, b] = selection;
    if (a === b && before.length > after.length) {
      a = caret;
      b = caret + before.length - after.length;
    }
    // Prefer the known selection (e.g. insert "a" before another "a").
    const c = after.length - (before.length - b);
    if (c >= a && after.slice(0, a) === before.slice(0, a) && after.slice(c) === before.slice(b)) {
      [start, end, nextEnd] = [a, b, c];
    } else selection = null;
  }
  if (!selection) {
    while (start < end && start < nextEnd && before[start] === after[start]) start++;
    while (end > start && nextEnd > start && before[end - 1] === after[nextEnd - 1]) { end--; nextEnd--; }
  }
  if (splitsPair(before, start) || splitsPair(after, start)) start--;
  if (splitsPair(before, end) || splitsPair(after, nextEnd)) { end++; nextEnd++; }
  return [start, end, after.slice(start, nextEnd)];
}

export function fork(doc) {
  const next = new Y.Doc({gc: false});
  next.getText('text');
  Y.applyUpdate(next, Y.encodeStateAsUpdate(doc));
  return next;
}

// Stage edits before they affect the live doc or queue. A rejected paste is
// atomic locally. Split text into Yjs transactions, never split encoded bytes.
export function stageEdit(doc, start, end, added, maxCount, maxBytes) {
  const next = fork(doc);
  next.clientID = doc.clientID;
  const text = next.getText('text');
  const updates = [];
  let bytes = 0;
  next.on('update', collect);
  function collect(update) { updates.push(update); bytes += update.length; }
  try {
    let offset = 0;
    do {
      let until = Math.min(added.length, offset + 8000);
      if (splitsPair(added, until)) until--;
      next.transact(() => {
        if (offset === 0 && end > start) text.delete(start, end - start);
        if (until > offset) text.insert(start + offset, added.slice(offset, until));
      });
      offset = until;
    } while (offset < added.length);
    if (updates.length > maxCount || bytes > maxBytes || updates.some(u => u.length > maxUpdate)) {
      next.destroy();
      return null;
    }
    return {next, updates, bytes};
  } catch (error) {
    next.destroy();
    throw error;
  } finally { next.off('update', collect); }
}
