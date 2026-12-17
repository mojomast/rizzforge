// Interactive dependency / operations graph for the Rizzforge Operations view.
// Deterministic hierarchical layout: layer assignment, barycentric crossing
// reduction, wrapped grid layers so the default fits the viewport. No network.

const SVG_NS = 'http://www.w3.org/2000/svg';
const NODE_W = 214;
const NODE_H = 64;
const COL_GAP = 26;
const ROW_GAP = 18;
const LAYER_GAP = 82;
const PAD = 44;

const TONE = { danger: '#b42318', warn: '#b54708', ok: '#027a48', info: '#175cd3', neutral: '#475467' };

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) if (value !== null && value !== undefined) node.setAttribute(key, String(value));
  return node;
}

function textValue(value, fallback = '—') {
  if (value === null || value === undefined || value === '') return fallback;
  if (Array.isArray(value)) return value.length ? value.map((item) => textValue(item, '')).filter(Boolean).join(', ') : fallback;
  if (typeof value === 'object') return fallback;
  return String(value);
}

function truncate(value, max) {
  const text = textValue(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function renderNodes(SVG_NS, tag, attrs) { return svgEl(tag, attrs); }

function edgeStyle(type, provenance) {
  const stroke = /blocks|requires_verification|blocks_release|blocked/.test(type) ? '#b42318'
    : /has_evidence|related|grouped/.test(type) ? '#7c3aed'
      : /uses_shared|consumes|consumes_contract/.test(type) ? '#175cd3'
        : /owns|dispatches|governs/.test(type) ? '#027a48'
          : /historical/.test(type) ? '#98a2b3' : '#667085';
  return { stroke, dash: provenance === 'inferred' ? '6 4' : provenance === 'configured' ? '2 4' : null };
}

function chooseColumns(count, ratioTarget = 1.55) {
  if (count <= 1) return 1;
  let best = 1;
  let bestScore = Infinity;
  const maxCols = Math.min(count, 7);
  for (let cols = 1; cols <= maxCols; cols += 1) {
    const rows = Math.ceil(count / cols);
    const width = cols * NODE_W + (cols - 1) * COL_GAP;
    const height = rows * NODE_H + (rows - 1) * ROW_GAP;
    const ratio = width / height;
    const score = Math.abs(Math.log(ratio / ratioTarget));
    if (score < bestScore) { bestScore = score; best = cols; }
  }
  return best;
}

function buildLayers(nodes, edges) {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const uniqueLayers = new Set(nodes.map((node) => Number.isFinite(node.layer) ? node.layer : null));
  let assigned = new Map();
  if (!uniqueLayers.has(null)) {
    for (const node of nodes) assigned.set(node.id, node.layer);
  } else {
    // Compute longest-path layers for graphs that did not supply hints.
    const incoming = new Map(nodes.map((node) => [node.id, []]));
    const outgoing = new Map(nodes.map((node) => [node.id, []]));
    for (const edge of edges) {
      if (!nodeMap.has(edge.from) || !nodeMap.has(edge.to)) continue;
      outgoing.get(edge.from).push(edge.to);
      incoming.get(edge.to).push(edge.from);
    }
    const layer = new Map(nodes.map((node) => [node.id, Number.isFinite(node.layer) ? node.layer : 0]));
    const order = [];
    const visited = new Set();
    const queue = nodes.filter((node) => incoming.get(node.id).length === 0).map((node) => node.id);
    while (queue.length) {
      const id = queue.shift();
      if (visited.has(id)) continue;
      visited.add(id); order.push(id);
      for (const next of outgoing.get(id)) queue.push(next);
    }
    for (const node of nodes) if (!visited.has(node.id)) order.push(node.id);
    const rank = new Map(order.map((id, index) => [id, index]));
    for (let pass = 0; pass < Math.min(nodes.length, 80); pass += 1) {
      let changed = false;
      for (const edge of edges) {
        if (!nodeMap.has(edge.from) || !nodeMap.has(edge.to)) continue;
        if (edge.from === edge.to) continue;
        const forward = (rank.get(edge.from) ?? 0) <= (rank.get(edge.to) ?? 0);
        if (forward && layer.get(edge.to) < layer.get(edge.from) + 1) {
          layer.set(edge.to, layer.get(edge.from) + 1); changed = true;
        }
      }
      if (!changed) break;
    }
    assigned = layer;
  }
  return { nodeMap, assigned };
}

function optimizeOrder(nodes, edges, assigned) {
  const layers = new Map();
  for (const node of nodes) {
    const layer = assigned.get(node.id) ?? 0;
    if (!layers.has(layer)) layers.set(layer, []);
    layers.get(layer).push(node);
  }
  const orderedLayers = [...layers.keys()].sort((a, b) => a - b);
  const order = new Map();
  // Initial order: stable by group then insertion index.
  for (const layer of orderedLayers) {
    const groupOrder = new Map();
    const list = layers.get(layer);
    list.forEach((node, index) => { if (!groupOrder.has(node.group || '')) groupOrder.set(node.group || '', index); });
    list.sort((a, b) => (groupOrder.get(a.group || '') - groupOrder.get(b.group || '')) || 0);
    order.set(layer, list.map((node) => node.id));
  }
  const neighbors = new Map(nodes.map((node) => [node.id, []]));
  for (const edge of edges) {
    if (!neighbors.has(edge.from) || !neighbors.has(edge.to)) continue;
    neighbors.get(edge.from).push(edge.to);
    neighbors.get(edge.to).push(edge.from);
  }
  const crossingCount = () => {
    let crossings = 0;
    for (let i = 0; i < orderedLayers.length - 1; i += 1) {
      const upper = order.get(orderedLayers[i]);
      const lower = order.get(orderedLayers[i + 1]);
      const upperIndex = new Map(upper.map((id, idx) => [id, idx]));
      const lowerIndex = new Map(lower.map((id, idx) => [id, idx]));
      const pairs = [];
      for (const edge of edges) {
        const a = upperIndex.get(edge.from); const b = lowerIndex.get(edge.to);
        const c = upperIndex.get(edge.to); const d = lowerIndex.get(edge.from);
        if (a !== undefined && b !== undefined) pairs.push([a, b]);
        else if (c !== undefined && d !== undefined) pairs.push([c, d]);
      }
      for (let x = 0; x < pairs.length; x += 1) {
        for (let y = x + 1; y < pairs.length; y += 1) {
          if ((pairs[x][0] - pairs[y][0]) * (pairs[x][1] - pairs[y][1]) < 0) crossings += 1;
        }
      }
    }
    return crossings;
  };
  let best = new Map([...order.entries()].map(([layer, ids]) => [layer, [...ids]]));
  let bestCrossings = crossingCount();
  for (let iteration = 0; iteration < 6; iteration += 1) {
    const forward = iteration % 2 === 0;
    const seq = forward ? orderedLayers : [...orderedLayers].reverse();
    for (const layer of seq) {
      const refLayer = forward ? layer - 1 : layer + 1;
      const refOrder = order.get(refLayer);
      if (!refOrder) continue;
      const index = new Map(refOrder.map((id, idx) => [id, idx]));
      const original = new Map(order.get(layer).map((id, idx) => [id, idx]));
      const current = order.get(layer).slice();
      current.sort((a, b) => {
        const score = (id) => {
          const positions = neighbors.get(id).map((other) => index.get(other)).filter((value) => value !== undefined);
          return positions.length ? positions.reduce((sum, value) => sum + value, 0) / positions.length : Infinity;
        };
        const sa = score(a); const sb = score(b);
        if (sa === sb) return (original.get(a) ?? 0) - (original.get(b) ?? 0);
        return sa - sb;
      });
      order.set(layer, current);
    }
    const crossings = crossingCount();
    if (crossings < bestCrossings) {
      bestCrossings = crossings;
      best = new Map([...order.entries()].map(([layer, ids]) => [layer, [...ids]]));
    }
  }
  return { layers: orderedLayers, order: best, crossings: bestCrossings };
}

export function computeLayout(graph) {
  const { layers, order } = optimizeOrder(graph.nodes, graph.edges, buildLayers(graph.nodes, graph.edges).assigned);
  const positions = new Map();
  const nodeMap = new Map(graph.nodes.map((node) => [node.id, node]));
  const layerIds = layers.map((layer) => order.get(layer) || []);
  const layerGrids = layerIds.map((ids) => {
    const cols = chooseColumns(ids.length, 1.55);
    return { ids, cols, rows: Math.ceil(ids.length / cols), height: Math.ceil(ids.length / cols) * NODE_H + (Math.ceil(ids.length / cols) - 1) * ROW_GAP };
  });
  const maxWidth = Math.max(0, ...layerGrids.map((grid) => grid.cols * NODE_W + (grid.cols - 1) * COL_GAP));
  let cursorY = PAD;
  layerGrids.forEach((grid, layerIndex) => {
    const gridWidth = grid.cols * NODE_W + (grid.cols - 1) * COL_GAP;
    const offsetX = PAD + (maxWidth - gridWidth) / 2;
    grid.ids.forEach((id, index) => {
      const col = index % grid.cols;
      const row = Math.floor(index / grid.cols);
      positions.set(id, {
        x: offsetX + col * (NODE_W + COL_GAP), y: cursorY + row * (NODE_H + ROW_GAP),
        w: NODE_W, h: NODE_H, layer: layers[layerIndex], index,
        node: nodeMap.get(id),
      });
    });
    cursorY += grid.height + LAYER_GAP;
  });
  const width = maxWidth + PAD * 2;
  const height = Math.max(PAD * 2 + NODE_H, cursorY - LAYER_GAP + PAD);
  return { positions, width, height, layers, crossings: order.crossings, layerGrids };
}

function layoutKey(graph) {
  const nodes = graph.nodes.map((node) => `${node.id}:${node.group || ''}:${node.type || ''}`).sort().join('|');
  const edges = graph.edges.map((edge) => `${edge.from}>${edge.to}:${edge.type}`).sort().join('|');
  return `${graph.view}|${nodes.length}|${edges.length}|${simpleHash(nodes + '#' + edges)}`;
}

function simpleHash(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(36);
}

function anchorPath(from, to) {
  const fc = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
  const tc = { x: to.x + to.w / 2, y: to.y + to.h / 2 };
  const dy = tc.y - fc.y;
  if (Math.abs(dy) > Math.abs(tc.x - fc.x) * 0.35) {
    const down = dy >= 0;
    const start = { x: fc.x, y: down ? from.y + from.h : from.y };
    const end = { x: tc.x, y: down ? to.y - 4 : to.y + to.h + 4 };
    const bend = Math.max(36, Math.min(110, Math.abs(end.y - start.y) * 0.48));
    const c1 = { x: start.x, y: start.y + (down ? bend : -bend) };
    const c2 = { x: end.x, y: end.y + (down ? -bend : bend) };
    return { d: `M ${start.x} ${start.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${end.x} ${end.y}`, label: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 } };
  }
  const right = tc.x >= fc.x;
  const start = { x: right ? from.x + from.w : from.x, y: fc.y };
  const end = { x: right ? to.x - 4 : to.x + to.w + 4, y: tc.y };
  const bend = Math.max(40, Math.min(120, Math.abs(end.x - start.x) * 0.4));
  const c1 = { x: start.x + (right ? bend : -bend), y: start.y };
  const c2 = { x: end.x + (right ? -bend : bend), y: end.y };
  return { d: `M ${start.x} ${start.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${end.x} ${end.y}`, label: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 } };
}

function cleanMeta(meta) {
  const output = {};
  for (const [key, value] of Object.entries(meta || {})) {
    if (value === null || value === undefined || value === '') continue;
    if (['raw', 'packagingReviews', 'candidateDeclarations', 'documented', 'latestObserved', 'reconciled', 'currentTask', 'observations'].includes(key)) continue;
    if (typeof value === 'object') {
      if (Array.isArray(value) && value.every((item) => typeof item !== 'object' || item === null)) {
        if (value.length) output[key] = value.map((item) => textValue(item)).join(', ');
      } else if (!Array.isArray(value)) {
        const scalar = Object.entries(value).filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object').slice(0, 6);
        if (scalar.length) output[key] = scalar.map(([k, v]) => `${k}: ${textValue(v)}`).join(' · ');
      }
    } else output[key] = String(value);
  }
  return output;
}

export function renderGraphTab({ tk, data, ui, findingsOptions = [], callbacks = {} }) {
  const graph = data || { view: ui.view || 'team', nodes: [], edges: [], totals: {}, aggregated: [], layers: [], legend: null };
  ui.collapsed = ui.collapsed instanceof Set ? ui.collapsed : new Set(ui.collapsed || []);
  if (!ui.transform) ui.transform = { zoom: 1, panX: 0, panY: 0, fitted: false };
  if (ui.selectedId && !graph.nodes.some((node) => node.id === ui.selectedId)) ui.selectedId = null;
  const key = layoutKey(graph);
  if (!ui.layout || ui.layoutKey !== key) {
    ui.layout = computeLayout(graph);
    ui.layoutKey = key;
    ui.transform.fitted = false;
  }
  const layout = ui.layout;
  const root = tk.el('section', 'ops-graph-tab');
  const state = {
    query: ui.query || '', selectedId: ui.selectedId || null, hoveredId: null,
    fullscreen: ui.fullscreen === true, labels: ui.labels !== false,
  };

  // Toolbar
  const toolbar = tk.el('div', 'ops-graph-toolbar');
  const viewGroup = tk.el('div', 'ops-graph-views');
  viewGroup.setAttribute('role', 'group'); viewGroup.setAttribute('aria-label', 'Graph view');
  for (const [view, label] of [['team', 'Team'], ['product', 'Product'], ['release', 'Release'], ['investigation', 'Investigation']]) {
    const button = tk.btn(label, () => callbacks.onViewChange?.(view), 'btn-sm', null);
    button.dataset.graphView = view;
    button.setAttribute('aria-pressed', String(graph.view === view));
    button.classList.toggle('btn-primary', graph.view === view);
    viewGroup.append(button);
  }
  toolbar.append(viewGroup);
  if (graph.view === 'investigation') {
    const select = tk.el('select');
    select.setAttribute('aria-label', 'Investigation finding');
    select.dataset.focusKey = 'graph-finding-select';
    if (!findingsOptions.length) {
      const option = tk.el('option', '', 'Current finding'); option.value = ''; select.append(option);
    }
    for (const item of findingsOptions) {
      const option = tk.el('option', '', `${item.category} ${item.severity} · ${truncate(item.title, 72)}`);
      option.value = item.id;
      if (item.id === (graph.selectedFindingId || ui.findingId)) option.selected = true;
      select.append(option);
    }
    select.addEventListener('change', () => callbacks.onFindingChange?.(select.value));
    toolbar.append(tk.el('label', 'ops-graph-field', tk.el('span', '', 'Finding'), select));
  }
  const searchInput = tk.el('input');
  searchInput.type = 'search'; searchInput.placeholder = 'Search nodes…'; searchInput.value = state.query;
  searchInput.setAttribute('aria-label', 'Search graph nodes');
  searchInput.dataset.focusKey = 'graph-search';
  const searchStatus = tk.el('span', 'ops-small ops-muted');
  searchStatus.setAttribute('aria-live', 'polite');
  const focusButton = tk.btn('Focus', () => focusFirstMatch(), 'btn-sm');
  const clearButton = tk.btn('Clear', () => { searchInput.value = ''; state.query = ''; ui.query = ''; applySearch(); }, 'btn-sm btn-quiet');
  toolbar.append(tk.el('label', 'ops-graph-field ops-graph-search', tk.el('span', '', 'Search & focus'), searchInput), focusButton, clearButton, searchStatus);
  const labelsLabel = tk.el('label', 'ops-check');
  const labelsInput = tk.el('input'); labelsInput.type = 'checkbox'; labelsInput.checked = state.labels;
  labelsInput.addEventListener('change', () => { state.labels = labelsInput.checked; ui.labels = state.labels; renderSelectionAndStyles(); });
  labelsLabel.append(labelsInput, ' Edge labels');
  toolbar.append(labelsLabel);
  const controls = tk.el('div', 'ops-graph-controls');
  const zoomLabel = tk.el('span', 'ops-pill mono', '100%');
  const zoomOut = tk.btn('−', () => zoomBy(0.85), 'btn-sm'); zoomOut.setAttribute('aria-label', 'Zoom out');
  const zoomIn = tk.btn('+', () => zoomBy(1.18), 'btn-sm'); zoomIn.setAttribute('aria-label', 'Zoom in');
  const fitBtn = tk.btn('Fit', () => fit(), 'btn-sm');
  const resetBtn = tk.btn('Reset', () => resetView(), 'btn-sm btn-quiet');
  const fullBtn = tk.btn(state.fullscreen ? 'Exit full screen' : 'Full screen', () => toggleFullscreen(), 'btn-sm');
  const expandAll = tk.btn('Expand all', () => { ui.collapsed.clear(); ui.expand = []; callbacks.onReload?.({ expand: [] }); }, 'btn-sm btn-quiet');
  controls.append(zoomOut, zoomLabel, zoomIn, fitBtn, resetBtn, fullBtn, expandAll);
  toolbar.append(controls);
  root.append(toolbar);

  const statusLine = tk.el('div', 'ops-graph-status');
  const countsText = `${graph.nodes.length} node(s) · ${graph.edges.length} edge(s)` +
    (graph.totals ? ` · totals: ${Object.entries(graph.totals).filter(([, v]) => typeof v === 'number').map(([k, v]) => `${k.replace(/([A-Z])/g, ' $1').toLowerCase()}: ${v}`).join(', ')}` : '');
  statusLine.append(tk.el('span', 'ops-pill mono', countsText));
  if (graph.aggregated?.length) statusLine.append(tk.el('span', 'ops-pill', `Explicit aggregation: ${graph.aggregated.map((item) => `${item.total} ${item.groupLabel.toLowerCase()}`).join(', ')}`));
  if (graph.layers?.length) statusLine.append(tk.el('span', 'ops-small ops-muted', `Layers: ${graph.layers.map((layer, index) => `${index + 1}. ${layer}`).join(' → ')}`));
  root.append(statusLine);

  const wrap = tk.el('div', 'ops-graph-wrap');
  const canvasBox = tk.el('div', 'ops-graph-canvas ops-graph-canvas-interactive');
  canvasBox.tabIndex = 0;
  canvasBox.setAttribute('role', 'application');
  canvasBox.setAttribute('aria-label', `${graph.view} relationship graph. Use arrow keys to move between nodes, Enter to inspect, plus and minus to zoom, f to fit, Escape to cancel.`);
  const svg = svgEl('svg', { class: 'ops-graph-svg', width: '100%', height: '100%', preserveAspectRatio: 'xMidYMid meet' });
  const defs = svgEl('defs');
  for (const [provenance, color] of [['observed', '#475467'], ['inferred', '#7c3aed'], ['configured', '#175cd3']]) {
    const marker = svgEl('marker', { id: `ops-arrow-${provenance}`, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' });
    marker.append(svgEl('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: color }));
    defs.append(marker);
  }
  svg.append(defs);
  const viewport = svgEl('g', { class: 'ops-graph-viewport' });
  svg.append(viewport);
  canvasBox.append(svg);
  wrap.append(canvasBox);
  const side = tk.el('aside', 'ops-graph-side');
  const sideHead = tk.el('div', 'ops-section-head', tk.el('h3', '', 'Inspector'));
  const inspectHost = tk.el('div', 'ops-graph-inspector');
  inspectHost.setAttribute('aria-live', 'polite');
  side.append(sideHead, inspectHost);
  // Legend
  const legendDetails = tk.el('details', 'ops-graph-legend ops-disclosure');
  legendDetails.open = true;
  legendDetails.append(tk.el('summary', '', 'Legend · edge types & provenance'));
  const legendList = tk.el('ul', 'ops-legend-list');
  for (const [provenance, label, dash] of [['observed', 'Observed (solid)', ''], ['inferred', 'Inferred (dashed)', '6 4'], ['configured', 'Configured (dotted)', '2 4']]) {
    const li = tk.el('li');
    const swatch = svgEl('svg', { width: '38', height: '12', 'aria-hidden': 'true' });
    swatch.append(svgEl('line', { x1: '2', y1: '6', x2: '36', y2: '6', stroke: provenance === 'observed' ? '#475467' : provenance === 'inferred' ? '#7c3aed' : '#175cd3', 'stroke-width': '2', 'stroke-dasharray': dash || null }));
    li.append(swatch, ` ${label}`);
    legendList.append(li);
  }
  const edgeGroups = new Map();
  for (const edge of graph.edges) {
    const style = edgeStyle(edge.type, edge.provenance);
    const label = `${edge.type.replace(/_/g, ' ')} · ${edge.provenance}`;
    if (!edgeGroups.has(label)) edgeGroups.set(label, style.stroke);
  }
  for (const [label, color] of edgeGroups) {
    const li = tk.el('li');
    const swatch = tk.el('span', 'ops-edge-swatch'); swatch.style.background = color;
    li.append(swatch, ` ${label}`);
    legendList.append(li);
  }
  legendDetails.append(legendList);
  side.append(legendDetails);
  wrap.append(side);
  root.append(wrap);

  // Footer notes + aggregate expansions
  if (graph.notes?.length) root.append(tk.el('p', 'ops-small ops-muted', graph.notes.join(' ')));

  const nodeEls = new Map();
  const edgeEls = new Map();
  const edgeLabelEls = new Map();
  const allNeighbors = new Map(graph.nodes.map((node) => [node.id, new Set()]));
  for (const edge of graph.edges) {
    if (allNeighbors.has(edge.from)) allNeighbors.get(edge.from).add(edge.to);
    if (allNeighbors.has(edge.to)) allNeighbors.get(edge.to).add(edge.from);
  }

  function hiddenNodeIds() {
    const hidden = new Set();
    for (const collapsedId of ui.collapsed) {
      if (!layout.positions.has(collapsedId)) continue;
      for (const neighbor of allNeighbors.get(collapsedId) || []) {
        if (neighbor === state.selectedId) continue;
        hidden.add(neighbor);
      }
    }
    return hidden;
  }

  function draw() {
    viewport.replaceChildren();
    nodeEls.clear(); edgeEls.clear(); edgeLabelEls.clear();
    const hidden = hiddenNodeIds();
    // Layer guides
    layout.layerGrids.forEach((grid, index) => {
      const first = layout.positions.get(grid.ids[0]);
      if (!first) return;
      const guide = svgEl('g', { class: 'ops-graph-layer' });
      guide.append(svgEl('line', { x1: PAD, y1: first.y - 26, x2: layout.width - PAD, y2: first.y - 26, stroke: '#e4e7ec', 'stroke-dasharray': '3 5' }));
      const text = svgEl('text', { x: PAD, y: first.y - 32, class: 'ops-layer-title' });
      text.textContent = `Layer ${index + 1}${graph.layers?.[index] ? ` · ${graph.layers[index]}` : ''}`;
      guide.append(text);
      viewport.append(guide);
    });
    const edgeLayer = svgEl('g', { class: 'ops-graph-edges' });
    for (const edge of graph.edges) {
      if (hidden.has(edge.from) || hidden.has(edge.to)) continue;
      const from = layout.positions.get(edge.from); const to = layout.positions.get(edge.to);
      if (!from || !to) continue;
      const path = anchorPath(from, to);
      const style = edgeStyle(edge.type, edge.provenance);
      const group = svgEl('g', { class: `ops-graph-edge-group prov-${edge.provenance} type-${edge.type}`, 'data-edge-id': edge.id });
      const title = svgEl('title'); title.textContent = `${from.node.label} → ${to.node.label}: ${edge.label || edge.type} (${edge.provenance})`;
      const line = svgEl('path', {
        d: path.d, class: 'ops-graph-edge', fill: 'none', stroke: style.stroke, 'stroke-width': '1.6',
        'stroke-dasharray': style.dash, 'marker-end': `url(#ops-arrow-${edge.provenance})`,
        'data-from': edge.from, 'data-to': edge.to,
      });
      group.append(title, line);
      const label = svgEl('text', { x: path.label.x, y: path.label.y - 3, class: 'ops-edge-label', 'text-anchor': 'middle' });
      label.textContent = truncate(edge.label || edge.type.replace(/_/g, ' '), 28);
      group.append(label);
      edgeLayer.append(group);
      edgeEls.set(edge.id, { group, line, edge });
      edgeLabelEls.set(edge.id, label);
    }
    viewport.append(edgeLayer);

    const nodeLayer = svgEl('g', { class: 'ops-graph-nodes' });
    for (const node of graph.nodes) {
      if (hidden.has(node.id)) continue;
      const pos = layout.positions.get(node.id);
      if (!pos) continue;
      const group = svgEl('g', {
        class: `ops-graph-node type-${node.type || 'node'} prov-${node.provenance || 'observed'}`,
        transform: `translate(${pos.x} ${pos.y})`, 'data-node-id': node.id, 'data-type': node.type || 'node',
        role: 'button', tabindex: '-1', 'aria-label': `${node.label || node.id}. ${node.group || ''}. ${node.sublabel || ''}. ${node.provenance || ''}`,
        'aria-pressed': String(state.selectedId === node.id),
      });
      const title = svgEl('title'); title.textContent = `${node.label || node.id} — ${node.sublabel || node.group || ''}`;
      const rect = svgEl('rect', { width: NODE_W, height: NODE_H, rx: '10', class: 'ops-node-card' });
      const stripe = svgEl('rect', { width: '5', height: NODE_H, rx: '2', class: 'ops-node-stripe' });
      const label = svgEl('text', { x: '16', y: '23', class: 'ops-node-label' }); label.textContent = truncate(node.label || node.id, 28);
      const sub = svgEl('text', { x: '16', y: '41', class: 'ops-node-sub' }); sub.textContent = truncate(node.sublabel || node.group || '', 34);
      const meta = svgEl('text', { x: '16', y: '55', class: 'ops-node-meta' });
      const hiddenCount = [...(allNeighbors.get(node.id) || [])].filter((id) => hidden.has(id)).length;
      const collapsed = ui.collapsed.has(node.id) && hiddenCount > 0;
      meta.textContent = collapsed ? `+${hiddenCount} related hidden · click to expand` : truncate(`${node.group || ''}${node.status ? ` · ${node.status}` : ''}`, 34);
      const provDot = svgEl('circle', { cx: NODE_W - 15, cy: '15', r: '4', class: 'ops-node-prov' });
      group.append(title, rect, stripe, label, sub, meta, provDot);
      if (node.severity && ['critical', 'high'].includes(node.severity)) {
        const dot = svgEl('circle', { cx: NODE_W - 29, cy: '15', r: '4', fill: TONE.danger });
        group.append(dot);
      }
      group.addEventListener('click', (event) => { event.stopPropagation(); if (collapsed) { ui.collapsed.delete(node.id); draw(); renderInspector(); return; } selectNode(node.id); });
      group.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectNode(node.id); }
      });
      nodeLayer.append(group);
      nodeEls.set(node.id, group);
    }
    viewport.append(nodeLayer);
    applyTransform();
    renderInspector();
    renderSelectionAndStyles();
  }

  function visibleNodes() { const hidden = hiddenNodeIds(); return graph.nodes.filter((node) => !hidden.has(node.id)); }
  function matchingIds() {
    if (!state.query.trim()) return new Set(graph.nodes.map((node) => node.id));
    const query = state.query.trim().toLowerCase();
    return new Set(graph.nodes.filter((node) => `${node.label} ${node.sublabel || ''} ${node.group || ''} ${node.type || ''} ${node.summary || ''} ${Object.values(node.meta || {}).flat().join(' ')}`.toLowerCase().includes(query)).map((node) => node.id));
  }
  function applySearch() {
    ui.query = state.query;
    const matches = matchingIds();
    searchStatus.textContent = state.query.trim() ? `${matches.size} match(es)` : '';
    for (const [id, el] of nodeEls) {
      el.classList.toggle('is-search-dim', Boolean(state.query.trim()) && !matches.has(id));
      el.classList.toggle('is-search-match', Boolean(state.query.trim()) && matches.has(id));
    }
  }
  function focusFirstMatch() {
    const matches = [...matchingIds()].filter((id) => layout.positions.has(id));
    if (!matches.length) { searchStatus.textContent = 'No matches'; return; }
    selectNode(matches[0], { focus: true });
  }
  function selectNode(id, { focus = false } = {}) {
    state.selectedId = id; ui.selectedId = id;
    if (focus) {
      const pos = layout.positions.get(id);
      if (pos) centerOn(pos);
    }
    renderSelectionAndStyles();
    renderInspector();
    if (id) {
      const el = nodeEls.get(id);
      el?.setAttribute('aria-pressed', 'true');
    }
  }
  function renderSelectionAndStyles() {
    const selected = state.selectedId;
    const neighbors = selected ? allNeighbors.get(selected) || new Set() : null;
    for (const [id, el] of nodeEls) {
      const connected = !selected || id === selected || neighbors.has(id);
      el.classList.toggle('is-selected', id === selected);
      el.classList.toggle('is-dim', Boolean(selected) && !connected);
      el.classList.toggle('is-neighbor', Boolean(selected) && id !== selected && connected);
      el.setAttribute('aria-pressed', String(id === selected));
    }
    for (const [id, { group, edge }] of edgeEls) {
      const connected = !selected || edge.from === selected || edge.to === selected;
      group.classList.toggle('is-dim', Boolean(selected) && !connected);
      group.classList.toggle('is-highlighted', Boolean(selected) && connected);
      const label = edgeLabelEls.get(id);
      if (label) label.style.opacity = state.labels ? (selected && !connected ? '0.12' : selected ? '1' : '0.72') : '0';
    }
  }
  function selectRelative(dx, dy) {
    const rendered = visibleNodes().filter((node) => layout.positions.has(node.id));
    if (!rendered.length) return;
    const current = state.selectedId ? layout.positions.get(state.selectedId) : null;
    const cx = current ? current.x + current.w / 2 : -Infinity;
    const cy = current ? current.y + current.h / 2 : -Infinity;
    let candidates = rendered.filter((node) => node.id !== state.selectedId).map((node) => {
      const pos = layout.positions.get(node.id);
      return { id: node.id, x: pos.x + pos.w / 2, y: pos.y + pos.h / 2 };
    });
    if (!current) candidates.sort((a, b) => a.y - b.y || a.x - b.x);
    else {
      candidates = candidates.map((item) => {
        const vx = item.x - cx; const vy = item.y - cy;
        const along = vx * dx + vy * dy;
        const perp = Math.abs(vx * dy - vy * dx);
        return { ...item, along, perp };
      }).filter((item) => item.along > 0)
        .sort((a, b) => (a.along + a.perp * 2.2) - (b.along + b.perp * 2.2));
    }
    if (candidates[0]) selectNode(candidates[0].id);
  }
  function renderInspector() {
    inspectHost.replaceChildren();
    const node = graph.nodes.find((item) => item.id === state.selectedId) || null;
    if (!node) {
      inspectHost.append(tk.el('p', 'ops-muted', 'Select a node to inspect its provenance, evidence and relationships.'));
      return;
    }
    const hiddenCount = hiddenNodeIds().size;
    const head = tk.el('div', 'stack-xs');
    head.append(tk.el('div', 'ops-item-meta', tk.badge(node.group || node.type || 'node', 'info'), tk.badge(node.provenance || 'observed', node.provenance === 'observed' ? 'ok' : node.provenance === 'configured' ? 'neutral' : 'warn')));
    head.append(tk.el('h4', 'ops-inspector-title', textValue(node.label)));
    if (node.sublabel) head.append(tk.el('p', 'ops-small ops-muted', textValue(node.sublabel)));
    inspectHost.append(head);
    if (node.summary) inspectHost.append(tk.el('p', 'ops-item-summary', textValue(node.summary)));
    const metaList = tk.el('dl', 'ops-kv ops-kv-compact');
    for (const [key, value] of Object.entries(cleanMeta(node.meta))) {
      metaList.append(tk.el('dt', '', key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())), tk.el('dd', '', value));
    }
    if (metaList.childElementCount) inspectHost.append(metaList);
    const actions = tk.el('div', 'ops-link-row');
    if (node.findingId) {
      actions.append(tk.btn('Open finding details', () => callbacks.onOpenFinding?.(node.findingId), 'btn-sm btn-primary'));
      if (graph.view !== 'investigation') actions.append(tk.btn('Investigate', () => callbacks.onInvestigate?.(node.findingId), 'btn-sm'));
    }
    if (node.meta?.aggregate && node.meta.expandGroup) {
      actions.append(tk.btn(`Expand ${node.meta.hiddenCount} hidden`, () => callbacks.onExpand?.(node.meta.expandGroup), 'btn-sm btn-primary'));
    }
    if (node.type === 'evidence' && node.meta?.sourceType && node.meta?.sourceId) {
      actions.append(tk.btn('Inspect raw record', () => callbacks.onOpenRecord?.(node.meta.sourceType, node.meta.sourceId), 'btn-sm'));
    }
    const collapsed = ui.collapsed.has(node.id);
    const neighbors = [...(allNeighbors.get(node.id) || [])];
    if (neighbors.length) {
      actions.append(tk.btn(collapsed ? `Expand ${neighbors.length} related` : `Collapse ${neighbors.length} related`, () => {
        if (ui.collapsed.has(node.id)) ui.collapsed.delete(node.id); else ui.collapsed.add(node.id);
        draw();
      }, 'btn-sm btn-quiet'));
    }
    if (ui.collapsed.size) actions.append(tk.btn('Expand all', () => { ui.collapsed.clear(); draw(); }, 'btn-sm btn-quiet'));
    inspectHost.append(actions);
    if (hiddenCount) inspectHost.append(tk.el('p', 'ops-small ops-muted', `${hiddenCount} related node(s) hidden by collapse. Counts and edges remain available via Expand all.`));
    const evidence = Array.isArray(node.evidence) ? node.evidence : [];
    if (evidence.length) {
      const list = tk.el('ul', 'ops-evidence-list');
      for (const item of evidence.slice(0, 8)) {
        const li = tk.el('li');
        const href = typeof item.url === 'string' && /^https?:\/\//i.test(item.url) ? item.url : null;
        if (href) { const a = tk.el('a', '', textValue(item.label, 'Evidence source')); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; li.append(a); }
        else li.append(tk.el('span', '', textValue(item.label, 'Evidence')));
        list.append(li);
      }
      inspectHost.append(tk.el('h5', 'label-caps', 'Evidence'), list);
    }
    if (neighbors.length) {
      const related = tk.el('ul', 'ops-related-list');
      for (const id of neighbors.slice(0, 10)) {
        const other = graph.nodes.find((item) => item.id === id);
        if (!other) continue;
        const li = tk.el('li');
        const b = tk.btn(truncate(other.label, 42), () => selectNode(id), 'btn-sm btn-quiet');
        li.append(b);
        related.append(li);
      }
      inspectHost.append(tk.el('h5', 'label-caps', 'Direct relationships'), related);
    }
  }

  function applyTransform() {
    const { zoom, panX, panY, fitted } = ui.transform;
    viewport.setAttribute('transform', `translate(${panX} ${panY}) scale(${zoom})`);
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  }
  function fit(store = true) {
    const rect = canvasBox.getBoundingClientRect();
    const cw = Math.max(320, rect.width || 1000); const ch = Math.max(320, rect.height || 620);
    const zoom = Math.max(0.18, Math.min(1.55, Math.min((cw - 24) / layout.width, (ch - 24) / layout.height)));
    const panX = (cw - layout.width * zoom) / 2;
    const panY = Math.max(8, (ch - layout.height * zoom) / 2);
    ui.transform = { zoom, panX, panY, fitted: true };
    if (store) viewport.setAttribute('transform', `translate(${panX} ${panY}) scale(${zoom})`);
    viewport.setAttribute('transform', `translate(${panX} ${panY}) scale(${zoom})`);
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  }
  function zoomBy(factor, cx = null, cy = null) {
    const rect = canvasBox.getBoundingClientRect();
    const x = cx ?? rect.width / 2; const y = cy ?? rect.height / 2;
    const old = ui.transform.zoom;
    const next = Math.max(0.18, Math.min(3.2, old * factor));
    const scale = next / old;
    ui.transform.panX = x - (x - ui.transform.panX) * scale;
    ui.transform.panY = y - (y - ui.transform.panY) * scale;
    ui.transform.zoom = next;
    ui.transform.fitted = true;
    applyTransform();
  }
  function centerOn(pos) {
    const rect = canvasBox.getBoundingClientRect();
    const zoom = Math.max(ui.transform.zoom, 0.85);
    ui.transform.zoom = zoom;
    ui.transform.panX = rect.width / 2 - (pos.x + pos.w / 2) * zoom;
    ui.transform.panY = rect.height / 2 - (pos.y + pos.h / 2) * zoom;
    ui.transform.fitted = true;
    applyTransform();
  }
  function resetView() {
    ui.transform = null; ui.selectedId = null; ui.query = ''; ui.collapsed.clear(); ui.fullscreen = false; ui.labels = true;
    state.selectedId = null; state.query = ''; state.fullscreen = false; state.labels = true;
    searchInput.value = ''; labelsInput.checked = true; root.classList.remove('ops-graph-fullscreen');
    fullBtn.textContent = 'Full screen';
    fit();
    applySearch();
    draw();
  }
  function toggleFullscreen() {
    state.fullscreen = !state.fullscreen; ui.fullscreen = state.fullscreen;
    root.classList.toggle('ops-graph-fullscreen', state.fullscreen);
    fullBtn.textContent = state.fullscreen ? 'Exit full screen' : 'Full screen';
    requestAnimationFrame(() => fit());
  }

  // Interaction wiring
  let drag = null;
  svg.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    const nodeEl = event.target.closest?.('.ops-graph-node');
    if (nodeEl) return;
    if (!ui.transform || !root.isConnected) return;
    drag = { x: event.clientX, y: event.clientY, panX: ui.transform.panX, panY: ui.transform.panY, moved: false };
    svg.setPointerCapture?.(event.pointerId);
    callbacks.setInteracting?.(true);
    canvasBox.classList.add('is-panning');
  });
  svg.addEventListener('pointermove', (event) => {
    if (!drag || !ui.transform) return;
    const dx = event.clientX - drag.x; const dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    ui.transform.panX = drag.panX + dx; ui.transform.panY = drag.panY + dy; ui.transform.fitted = true;
    applyTransform();
  });
  const endDrag = (event) => {
    if (!drag) return;
    const wasMoved = drag.moved;
    drag = null;
    canvasBox.classList.remove('is-panning');
    try { svg.releasePointerCapture?.(event.pointerId); } catch { /* ignore */ }
    callbacks.setInteracting?.(false);
    if (!wasMoved) { state.selectedId = null; ui.selectedId = null; renderSelectionAndStyles(); renderInspector(); }
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  svg.addEventListener('click', (event) => {
    if (event.target === svg) { state.selectedId = null; ui.selectedId = null; renderSelectionAndStyles(); renderInspector(); }
  });
  canvasBox.addEventListener('wheel', (event) => {
    if (!event.ctrlKey && !event.metaKey && Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    const rect = canvasBox.getBoundingClientRect();
    const factor = Math.exp(-event.deltaY * 0.0014);
    zoomBy(factor, event.clientX - rect.left, event.clientY - rect.top);
  }, { passive: false });
  canvasBox.addEventListener('keydown', (event) => {
    const key = event.key;
    if (key === 'ArrowRight' || key === 'ArrowDown') { event.preventDefault(); selectRelative(1, 0); }
    else if (key === 'ArrowLeft' || key === 'ArrowUp') { event.preventDefault(); selectRelative(-1, 0); }
    else if (key === 'Enter' && state.selectedId) { event.preventDefault(); callbacks.onNodeActivate?.(state.selectedId); }
    else if (key === '+' || key === '=') { event.preventDefault(); zoomBy(1.15); }
    else if (key === '-' || key === '_') { event.preventDefault(); zoomBy(0.87); }
    else if (key === 'f' || key === 'F') { event.preventDefault(); fit(); }
    else if (key === 'Escape') { event.preventDefault(); if (state.fullscreen) toggleFullscreen(); else if (state.query) { searchInput.value = ''; state.query = ''; ui.query = ''; applySearch(); } else { state.selectedId = null; ui.selectedId = null; renderSelectionAndStyles(); renderInspector(); } }
  });
  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    state.query = searchInput.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applySearch, 80);
  });
  searchInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); focusFirstMatch(); } });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.fullscreen && event.target !== canvasBox) toggleFullscreen();
  });
  const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { if (root.isConnected && ui.transform && !ui.transform.fitted) fit(); }) : null;
  resizeObserver?.observe(canvasBox);

  // Initial paint. Fit after layout in next frame so container has real dimensions.
  if (state.fullscreen) root.classList.add('ops-graph-fullscreen');
  draw();
  if (!ui.transform.fitted) {
    fit();
    requestAnimationFrame(() => { if (root.isConnected) fit(); });
  } else {
    applyTransform();
  }
  applySearch();
  return root;
}
