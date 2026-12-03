import { parentPort, workerData } from 'node:worker_threads';
import * as Y from 'yjs';
import { isId, exact } from './domain.mjs';

try {
  const doc = new Y.Doc({ gc: false });
  const text = doc.getText('text');
  const layout = doc.getMap('layout');
  for (const update of workerData.updates) {
    // Inspect even pending structs before applying out-of-order updates.
    for (const item of Y.decodeUpdate(update).structs) {
      if (!(item instanceof Y.Item)) continue;
      const { parent, parentSub, content } = item;
      const point = (p) => exact(p, ['x', 'y']) && ['x', 'y'].every((k) => Number.isFinite(p[k]) && Math.abs(p[k]) <= 1e6);
      if (parent !== null && typeof parent === 'string' && !['text', 'layout'].includes(parent)) throw Error();
      if (parentSub !== null && !isId(parentSub)) throw Error();
      if (content instanceof Y.ContentString) {
        if (parent === 'layout' || parentSub !== null) throw Error();
      } else if (content instanceof Y.ContentAny) {
        if (parent === 'text' || content.arr.length !== 1 || !point(content.arr[0])) throw Error();
      } else if (!(content instanceof Y.ContentDeleted)) throw Error();
    }
    Y.applyUpdate(doc, update);
  }
  const value = text.toDelta();
  if (value.some((part) => !exact(part, ['insert']) || typeof part.insert !== 'string') || text.length > 65536 || layout.size > 1024) throw Error();
  for (const [key, point] of layout) {
    if (!isId(key) || !exact(point, ['x', 'y']) || !['x', 'y'].every((k) => Number.isFinite(point[k]) && Math.abs(point[k]) <= 1e6)) throw Error();
  }
  parentPort.postMessage({ vector: Y.encodeStateVector(doc), update: Y.encodeStateAsUpdate(doc, workerData.vector) });
} catch {
  parentPort.postMessage(null);
}
