import dagre from '@dagrejs/dagre';

export const NODE_WIDTH = 216;
export const NODE_HEIGHT = 88;
export const MAP_LAYOUT_VERSION = 'map-v1';
export const MAX_COORD = 100_000;
export const MAX_ARRANGE_NODES = 256;
export const compareId = (a, b) => a < b ? -1 : a > b ? 1 : 0;

export function orderedNodes(projection) {
  return [...projection.nodes].sort((a, b) => compareId(a.id, b.id));
}

export function orderedEdges(projection) {
  const nodes = new Set(projection.nodes.map(({id}) => id));
  return projection.edges.filter(({from, to}) => nodes.has(from) && nodes.has(to)).sort((a, b) =>
    compareId(a.from, b.from) || compareId(a.to, b.to) || compareId(a.type, b.type));
}

function hash(id) {
  let value = 2166136261;
  for (let i = 0; i < id.length; i++) value = Math.imul(value ^ id.charCodeAt(i), 16777619);
  return value >>> 0;
}

// Stable-ID fallback cells do not depend on titles, statuses, edge order or
// viewport. An exact cell collision probes forward in canonical ID order.
export function geometry(projection) {
  const saved = new Map(projection.positions.map(p => [p.id, p]));
  const used = new Set();
  return orderedNodes(projection).map(({id}) => {
    let cell = hash(id) % 128;
    while (used.has(cell)) cell++;
    used.add(cell); // Saved nodes still reserve a fallback cell.
    const {x, y, pinned = false} = saved.get(id) ?? {x: (cell % 8) * 280, y: Math.floor(cell / 8) * 128};
    return {id, x, y, pinned, width: NODE_WIDTH, height: NODE_HEIGHT};
  });
}

const overlaps = (a, b) => Math.abs(a.x - b.x) < NODE_WIDTH + 16 && Math.abs(a.y - b.y) < NODE_HEIGHT + 16;
const snap = (value) => Math.round(value / 4) * 4;

// A read-only suggestion. The caller must preview and explicitly submit it.
// Stored endpoints are dependent→prerequisite; rank by prerequisite→dependent.
export function planArrangement(projection) {
  if (projection.nodes.length > MAX_ARRANGE_NODES) throw new RangeError('Map exceeds the arrangement limit');
  const current = geometry(projection);
  const occupied = current.filter(p => p.pinned);
  const graph = new dagre.graphlib.Graph().setGraph({rankdir: 'LR', ranksep: 108, nodesep: 48, marginx: 32, marginy: 32});
  graph.setDefaultEdgeLabel(() => ({}));
  for (const {id} of current) graph.setNode(id, {width: NODE_WIDTH, height: NODE_HEIGHT});
  for (const {from, to, type} of orderedEdges(projection)) {
    if (type !== 'decorative' && from !== to) {
      if (['depends_on', 'implements', 'verifies', 'derived_from'].includes(type)) graph.setEdge(to, from);
      else graph.setEdge(from, to);
    }
  }
  dagre.layout(graph);
  const positions = [];
  for (const original of current) {
    if (original.pinned) continue;
    const center = graph.node(original.id);
    const next = {id: original.id, x: snap(center.x - NODE_WIDTH / 2), y: snap(center.y - NODE_HEIGHT / 2)};
    while (occupied.some(other => overlaps(next, other))) next.y += NODE_HEIGHT + 16;
    if (next.x > MAX_COORD || next.y > MAX_COORD) throw new RangeError('Map exceeds coordinate bounds');
    occupied.push(next);
    if (next.x !== original.x || next.y !== original.y) positions.push(next);
  }
  return positions;
}

export function branchIds(projection, id, prerequisitesOnly = false) {
  const adjacent = new Map();
  const add = (from, to) => {
    if (!adjacent.has(from)) adjacent.set(from, []);
    adjacent.get(from).push(to);
  };
  for (const {from, to, type} of orderedEdges(projection)) {
    if (type === 'decorative' || (prerequisitesOnly && !['depends_on', 'blocks', 'materializes'].includes(type))) continue;
    if (prerequisitesOnly && type === 'blocks') {add(to, from); continue;}
    if (prerequisitesOnly && type === 'materializes') {add(to, from); continue;}
    add(from, to);
    if (!prerequisitesOnly) add(to, from);
  }
  // A branch shows direct neighbors; "why this is blocked" follows the whole
  // prerequisite chain. Visit each ID once even with a malformed fixture cycle.
  const ids = new Set([id, ...(adjacent.get(id) ?? [])]);
  if (prerequisitesOnly) for (const from of ids) for (const to of adjacent.get(from) ?? []) ids.add(to);
  return ids;
}
