import {fail} from '../store.mjs';

export const own = (map, id) => map && Object.hasOwn(map, id) ? map[id] : undefined;
export const byId = (map, id) => own(map, id) ?? fail(404, 'not_found');
export const values = map => Object.values(map ?? {});
export const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const MAX_ELEMENTS = 256;
export const MAX_POSITIONS = 4096;
export const MAX_HISTORY = 100;
export const MAX_HISTORY_BYTES = 1_500_000;
export const MAX_UNDO_PREVIEW_BYTES = 2_000_000;
const types = new Set(['note', 'rectangle', 'ellipse', 'arrow']);
const properties = ['text', 'x', 'y', 'width', 'height', 'group'];
const invalid = () => fail(422, 'invalid_canvas_command');
const record = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
export function fields(value, keys) {
  if (!record(value) || Object.keys(value).length !== keys.length || !keys.every(k => Object.hasOwn(value, k))) invalid();
}
export function id(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value) ||
      ['__proto__', 'constructor', 'prototype'].includes(value)) invalid();
  return value;
}
function integer(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid();
  return value === 0 ? 0 : value;
}
const coord = n => integer(n, -100_000, 100_000);
const size = n => integer(n, 1, 4096);
export const revision = n => integer(n, 1, Number.MAX_SAFE_INTEGER);
const bool = v => typeof v === 'boolean' ? v : invalid();
// Plain labels only: no markup, C0 controls other than whitespace, lone
// surrogates, or link targets (including protocol-relative destinations).
export function label(value) {
  if (typeof value !== 'string' || value.length > 2000 ||
      /[<>\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F\uD800-\uDFFF]/u.test(value) ||
      /\/\/|\b(?:www\.|https?:|ftp:|file:|data:|javascript:|mailto:|tel:|blob:)/i.test(value)) invalid();
  return value;
}
const xy = ({x, y}) => ({x: coord(x), y: coord(y)});
const geometry = row => ({...xy(row), width: size(row.width), height: size(row.height)});
export const relation = value => {
  if (!['depends_on', 'implements', 'verifies', 'derived_from', 'decorative'].includes(value)) invalid();
  return value;
};

// Leave the closed per-action fields (including work metadata) to graph().
export function graphAction(value) {
  if (!record(value) || !Object.hasOwn(value, 'action') || !Object.hasOwn(value, 'expectedRevision') ||
      !['createArtifact', 'updateArtifact', 'addEdge', 'removeEdge'].includes(value.action)) invalid();
  revision(value.expectedRevision);
  return value;
}

export function parseCanvas(body) {
  const graphBound = record(body) && Object.hasOwn(body, 'expectedGraphRevision');
  fields(body, ['expectedRevision', 'via', 'command', ...(graphBound ? ['expectedGraphRevision'] : [])]);
  const {via, command: c} = body;
  if (!['human', 'pi'].includes(via) || !record(c) || !Object.hasOwn(c, 'kind')) invalid();
  const {kind} = c;
  const expectedRevision = revision(body.expectedRevision);
  let data;
  switch (kind) {
    case 'add': {
      const arrow = c.type === 'arrow';
      fields(c, ['kind', 'type', 'text', 'x', 'y', 'width', 'height', ...(arrow ? ['from', 'to'] : [])]);
      if (!types.has(c.type)) invalid();
      data = {type: c.type, text: label(c.text), ...geometry(c), group: null,
        from: arrow ? id(c.from) : null, to: arrow ? id(c.to) : null};
      if (arrow && data.from === data.to) invalid();
      break;
    }
    case 'update': {
      fields(c, ['kind', 'id', 'patch']);
      if (!record(c.patch)) invalid();
      const keys = Object.keys(c.patch);
      if (!keys.length || keys.some(key => !properties.includes(key))) invalid();
      const parse = {text: label, x: coord, y: coord, width: size, height: size, group: v => v === null ? null : id(v)};
      data = {id: id(c.id), patch: Object.fromEntries(keys.map(k => [k, parse[k](c.patch[k])]))};
      break;
    }
    case 'remove':
    case 'promote':
      fields(c, ['kind', 'id']);
      data = {id: id(c.id)};
      break;
    case 'position':
      fields(c, ['kind', 'id', 'x', 'y', 'pinned']);
      data = {id: id(c.id), ...xy(c), pinned: bool(c.pinned)};
      break;
    case 'arrange': {
      fields(c, ['kind', 'positions']);
      if (!Array.isArray(c.positions) || !c.positions.length || c.positions.length > MAX_POSITIONS) invalid();
      const positions = Array.from(c.positions, row => {
        fields(row, ['id', 'x', 'y']);
        return {id: id(row.id), ...xy(row)};
      });
      if (new Set(positions.map(p => p.id)).size !== positions.length) invalid();
      data = {positions};
      break;
    }
    case 'undo':
      fields(c, ['kind', 'historyId', ...(via === 'pi' ? ['inverseDigest'] : [])]);
      data = {historyId: id(c.historyId)};
      if (via === 'pi') {
        if (!graphBound || typeof c.inverseDigest !== 'string' || !/^[0-9a-f]{64}$/.test(c.inverseDigest)) invalid();
        data.inverseDigest = c.inverseDigest;
      }
      break;
    case 'proposeEdge':
      fields(c, ['kind', 'from', 'to', 'type', 'graphRevision']);
      data = {from: id(c.from), to: id(c.to), type: relation(c.type), graphRevision: revision(c.graphRevision)};
      break;
    case 'proposeGraph':
      fields(c, ['kind', 'action']);
      data = {action: graphAction(c.action)};
      break;
    default: invalid();
  }
  return {expectedRevision, ...(graphBound ? {expectedGraphRevision: revision(body.expectedGraphRevision)} : {}), via, command: {kind, ...data}};
}
