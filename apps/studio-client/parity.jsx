import {geometry, planArrangement} from './map-layout.mjs';
import './parity.css';

const shapes = ['note', 'rectangle', 'ellipse', 'arrow'];
const graphArtifact = node => ['note','requirement','acceptance','work_package'].includes(node.type);
const relationships = new Map([
  ['depends_on', ['work_package', 'work_package']], ['implements', ['work_package', 'requirement']],
  ['verifies', ['acceptance', 'requirement']], ['derived_from', ['requirement', 'note']],
  ['decorative', null],
]);
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const error = text => { throw new Error(text); };
const idOf = actor => actor?.actorId;
const scope = actor => JSON.stringify([idOf(actor), actor?.projectId, actor?.workspaceId, actor?.deviceId, actor?.role]);
const find = (list, id, label) => list.find(item => item.id === id) || error(`Choose a current ${label}.`);
const bounded = (value, label, min, max) => {
  const n = Number(value);
  if (!/^-?\d+$/.test(String(value)) || !Number.isSafeInteger(n) || n < min || n > max)
    error(`${label} must be a whole number from ${min} to ${max}.`);
  return n === 0 ? 0 : n;
};
const xy = (value, label) => bounded(value, label, -100_000, 100_000);
const size = (value, label) => bounded(value, label, 1, 4096);
const plain = value => {
  const text = value ?? '';
  if (typeof text !== 'string' || text.length > 2000 || /[<>\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F\uD800-\uDFFF]/u.test(text) ||
      /\/\/|\b(?:www\.|https?:|ftp:|file:|data:|javascript:|mailto:|tel:|blob:)/i.test(text))
    error('Use plain text, up to 2,000 characters, without markup or URLs.');
  return text;
};
const eligibleUndo = (projection, actor) => projection.history.findLast(h => h.undoable &&
  (h.actorId === idOf(actor) || projection.capabilities.facilitate));
const reviewableUndo = (projection, actor) => {
  const entry = eligibleUndo(projection, actor), inverse = projection.undoPreview;
  return entry && inverse?.historyId === entry.id && /^[0-9a-f]{64}$/.test(inverse.inverseDigest) &&
    Array.isArray(inverse.changes) && inverse.changes.length ? entry : undefined;
};

// An action picker is the complete surface; the text path only recognizes
// these explicit, finite patterns. Neither path consumes conversation output.
export function parseRequest(value) {
  const text = value.trim();
  if (text.length > 1200) error('Shorten the request or use the action picker.');
  const patterns = [
    [/^arrange(?: (?:the )?map)?$/i, 'arrange', []],
    [/^(pin|unpin) (\S+)$/i, m => m[1].toLowerCase(), [null, 'id']],
    [/^move (?:node|map) (\S+) to (-?\d+)\s*[, ]\s*(-?\d+)$/i, 'position', ['id', 'x', 'y']],
    [/^move (?:shape|sketch) (\S+) to (-?\d+)\s*[, ]\s*(-?\d+)$/i, 'update', ['id', 'x', 'y']],
    [/^resize (\S+) to (\d+)\s*[x, ]\s*(\d+)$/i, 'update', ['id', 'width', 'height']],
    [/^add (note|rectangle|ellipse)(?:\s*:\s*(.*))?$/i, 'add', ['type', 'text']],
    [/^(?:link|arrow) (\S+) to (\S+)(?:\s*:\s*(.*))?$/i, 'arrow', ['from', 'to', 'text']],
    [/^label (\S+)\s*:\s*(.*)$/i, 'update', ['id', 'text']],
    [/^group (\S+) as (\S+)$/i, 'update', ['id', 'group']],
    [/^ungroup (\S+)$/i, 'update', ['id']],
    [/^(?:remove|delete) (\S+)$/i, 'remove', ['id']],
    [/^undo(?: (\S+))?$/i, 'undo', ['historyId']],
    [/^promote (\S+)$/i, 'promote', ['id']],
    [/^propose (\S+) (depends_on|implements|verifies|derived_from|decorative) (\S+)$/i, 'proposeEdge', ['from', 'type', 'to']],
    [/^(inspect|focus) (\S+)$/i, m => m[1].toLowerCase(), [null, 'id']],
    [/^export(?: (?:the )?(?:canvas|projection))?$/i, 'export', []],
  ];
  for (const [pattern, toAction, keys] of patterns) {
    const match = pattern.exec(text);
    if (!match) continue;
    const fields = {};
    keys.forEach((key, i) => { if (key && match[i + 1] !== undefined) fields[key] = match[i + 1]; });
    if (fields.type) fields.type = fields.type.toLowerCase();
    if (/^ungroup /i.test(text)) fields.group = null;
    return {action: typeof toAction === 'function' ? toAction(match) : toAction, fields};
  }
  error('That request is not in the command vocabulary. Use the action picker or a request example.');
}

function source(projection, id, kind) {
  const item = kind === 'map' ? find(projection.nodes, id, 'map node') : find(projection.elements, id, 'sketch element');
  return {kind, ...item};
}

export function prepare(action, fields, projection, actor) {
  const sources = [];
  const map = id => { const ref = source(projection, id, 'map'); sources.push(ref); return ref; };
  const sketch = id => { const ref = source(projection, id, 'sketch'); sources.push(ref); return ref; };
  if (!idOf(actor) || (actor.projectId && actor.projectId !== projection.projectId) ||
    (actor.workspaceId && actor.workspaceId !== projection.workspaceId)) error('Your signed-in scope changed. Reopen Studio.');
  if (action === 'inspect' || action === 'focus') {
    if (fields.id === undefined || fields.id === '') error('Choose an item to inspect or focus.');
    const ref = fields.plane === 'map' || (!fields.plane && projection.nodes.some(n => n.id === fields.id)) ? map(fields.id) : sketch(fields.id);
    const item = ref.kind === 'map' ? {...ref, position: geometry(projection).find(p => p.id === ref.id),
      relationships: projection.edges.filter(e => e.from === ref.id || e.to === ref.id)} : ref;
    return {local: action, item};
  }
  if (action === 'export') return {local: action};
  if (!projection.capabilities.edit) error('Your role can inspect the canvas but cannot change it.');
  if ((action === 'promote' || action === 'proposeEdge') && !projection.capabilities.facilitate)
    error('Only a facilitator can stage a semantic proposal.');

  let command, undoChanges;
  const {id} = fields;
  switch (action) {
    case 'add': case 'arrow': {
      const type = action === 'arrow' ? 'arrow' : fields.type;
      if (!shapes.includes(type)) error('Choose a sketch shape.');
      command = {kind: 'add', type, text: plain(fields.text), x: xy(fields.x || '0', 'X'), y: xy(fields.y || '0', 'Y'),
        width: size(fields.width || '160', 'Width'), height: size(fields.height || '96', 'Height')};
      if (type === 'arrow') {
        const from = sketch(fields.from), to = sketch(fields.to);
        if (from.id === to.id) error('Choose two different arrow endpoints.');
        Object.assign(command, {from: from.id, to: to.id});
      }
      break;
    }
    case 'update': {
      sketch(id);
      const patch = {};
      if (fields.text !== undefined) patch.text = plain(fields.text);
      for (const dim of ['x', 'y', 'width', 'height']) {
        if (fields[dim] !== undefined && fields[dim] !== '') patch[dim] = (dim === 'x' || dim === 'y' ? xy : size)(fields[dim], dim);
      }
      if (fields.group !== undefined && fields.group !== '') {
        if (fields.group !== null && (!idPattern.test(fields.group) || ['constructor', 'prototype'].includes(fields.group)))
          error('Group names must be stable IDs (letters, digits, hyphens or underscores).');
        patch.group = fields.group;
      }
      if (!Object.keys(patch).length) error('Choose at least one edit.');
      command = {kind: 'update', id, patch};
      break;
    }
    case 'remove': case 'promote': {
      const item = sketch(id);
      if (action === 'promote' && !item.text.trim()) error('Label the sketch element before promoting it.');
      if (action === 'remove') {
        const removed = new Set([id]);
        for (const key of removed) for (const el of projection.elements) {
          if (!removed.has(el.id) && (el.from === key || el.to === key)) { removed.add(el.id); sketch(el.id); }
        }
      }
      command = {kind: action, id};
      break;
    }
    case 'position': case 'pin': case 'unpin': {
      map(id);
      const p = geometry(projection).find(item => item.id === id);
      command = {kind: 'position', id, x: action === 'position' ? xy(fields.x, 'X') : p.x,
        y: action === 'position' ? xy(fields.y, 'Y') : p.y,
        pinned: action === 'pin' || (action === 'position' && (fields.pin === 'pin' || (fields.pin !== 'unpin' && p.pinned)))};
      break;
    }
    case 'arrange': {
      const positions = planArrangement(projection).map(({id, x, y}) => ({id, x: xy(x, 'Suggested X'), y: xy(y, 'Suggested Y')}));
      if (!positions.length) error('No unpinned nodes need moving.');
      positions.forEach(p => map(p.id));
      command = {kind: 'arrange', positions};
      break;
    }
    case 'undo': {
      const entry = reviewableUndo(projection, actor);
      if (!entry || (fields.historyId && fields.historyId !== entry.id)) error('There is no matching latest undoable change for your role.');
      sources.push({...entry, kind: 'history', operation: entry.kind});
      const {inverseDigest, changes} = projection.undoPreview;
      undoChanges = JSON.stringify(changes, null, 2);
      command = {kind: 'undo', historyId: entry.id, inverseDigest};
      break;
    }
    case 'proposeEdge': {
      const from = map(fields.from), to = map(fields.to), pair = relationships.get(fields.type);
      if (!graphArtifact(from) || !graphArtifact(to) || from.id === to.id || !relationships.has(fields.type) || (pair && (pair[0] !== from.type || pair[1] !== to.type)))
        error('Choose a valid relationship and distinct source and target node types.');
      command = {kind: 'proposeEdge', from: from.id, to: to.id, type: fields.type, graphRevision: projection.graphRevision};
      break;
    }
    default: error('Choose an action.');
  }
  const graphBinding = ['arrange','position','promote','undo'].includes(command.kind) ? {expectedGraphRevision: projection.graphRevision} : {};
  return {json: JSON.stringify({expectedRevision: projection.revision, ...graphBinding, via: 'pi', command}, null, 2), sources,
    ...(undoChanges ? {undoChanges} : {}),
    scope: scope(actor), projectId: projection.projectId, workspaceId: projection.workspaceId, graphRevision: projection.graphRevision};
}

export function canConfirm(preview, projection, actor) {
  if (!preview?.json || !projection?.capabilities.edit || !idOf(actor) || preview.scope !== scope(actor) ||
    preview.projectId !== projection.projectId || preview.workspaceId !== projection.workspaceId ||
    preview.graphRevision !== projection.graphRevision) return false;
  const {expectedRevision, command} = JSON.parse(preview.json);
  return expectedRevision === projection.revision &&
    (!['promote', 'proposeEdge'].includes(command.kind) || projection.capabilities.facilitate) &&
    (command.kind !== 'undo' || (command.historyId === reviewableUndo(projection, actor)?.id &&
      command.inverseDigest === projection.undoPreview.inverseDigest &&
      preview.undoChanges === JSON.stringify(projection.undoPreview.changes, null, 2)));
}

const actions = [
  ['inspect', 'Inspect item (local)'], ['focus', 'Focus item here (local)'], ['export', 'Export authorized JSON (local)'],
  ['add', 'Add note, rectangle or ellipse'], ['arrow', 'Connect shapes with an arrow'], ['update', 'Edit, move, resize or group a sketch element'],
  ['remove', 'Remove sketch element'], ['position', 'Move map node'], ['pin', 'Pin map node'], ['unpin', 'Unpin map node'],
  ['arrange', 'Arrange unpinned map nodes'], ['undo', 'Undo last eligible canvas change'],
  ['promote', 'Stage sketch as requirement proposal'], ['proposeEdge', 'Stage map relationship proposal'],
];
const locals = new Set(['inspect', 'focus', 'export']);
const facets = new Set(['promote', 'proposeEdge']);
const examples = [
  'arrange map', 'pin NODE', 'unpin NODE', 'move node NODE to 30, 40', 'add note: Discuss onboarding',
  'add rectangle: Checklist', 'add ellipse', 'arrow SHAPE to SHAPE: Before', 'label SHAPE: New label',
  'move sketch SHAPE to 30, 40', 'resize SHAPE to 160x90', 'group SHAPE as kickoff', 'ungroup SHAPE',
  'remove SHAPE', 'undo', 'promote SHAPE', 'propose NODE depends_on NODE', 'inspect ID', 'focus ID', 'export canvas',
];

const el = (tag, text, attrs = {}) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
};
function button(text, run, type = 'button') {
  const node = el('button', text, {type});
  if (run) node.addEventListener('click', run);
  return node;
}
const plus = (label, control) => {
  const wrapping = el('label');
  control.setAttribute('aria-label', label);
  wrapping.append(el('span', label), control);
  return wrapping;
};
const hint = text => el('p', text, {class: 'parity-hint'});
const refName = ref => ref.kind === 'history' ? `${ref.operation} · ${ref.via} · ${ref.actorId}` :
  `${ref.kind === 'map' ? 'Map' : 'Sketch'} · ${ref.type} · ${ref.title || ref.text || '(no label)'}`;

export function mount(host, bridge) {
  let projection, preview, outcome, inspection, action = 'inspect';
  let destroyed = false, refreshing = false, submitting = false, generation = 0, message = '';
  const mountedScope = scope(bridge.actor);
  const alive = () => !destroyed && mountedScope === scope(bridge.actor);
  const root = el('section', undefined, {class: 'parity-panel', 'aria-label': 'Deterministic canvas command assistant'});
  const status = el('p', '', {class: 'parity-status', role: 'status'});
  const textForm = el('form', undefined, {class: 'parity-form'});
  const input = el('input', undefined, {type: 'text', maxlength: '1200', placeholder: 'e.g. arrange map', autocomplete: 'off'});
  const textButton = button('Interpret request', null, 'submit');
  textForm.append(plus('Canvas request (not sent to a model)', input), textButton);
  const reference = el('details');
  const syntax = el('ul', undefined, {class: 'parity-examples'});
  for (const example of examples) { const li = el('li'); li.append(el('code', example)); syntax.append(li); }
  reference.append(el('summary', 'Request examples · replace NODE, SHAPE or ID with a source ID'), syntax);
  const picker = el('form', undefined, {class: 'parity-form'});
  const actionSelect = el('select');
  for (const [value, label] of actions) actionSelect.append(el('option', label, {value}));
  const fields = el('div', undefined, {class: 'parity-fields'});
  const pickButton = button('Run local action', null, 'submit');
  picker.append(plus('Action picker', actionSelect), fields, pickButton);
  const result = el('div');
  const refreshButton = button('Refresh canvas tools', () => void update());
  root.append(el('h3', 'Canvas tools · deterministic command assistant'),
    hint('These commands are separate from live Pi and do not author graph artifacts or relationships. Nothing here is sent to a model. Only you can authorize a shared change; it is recorded as your action.'),
    textForm, reference, picker, refreshButton, status, result);
  host.append(root);

  let readFields = () => ({});
  function renderPicker() {
    fields.replaceChildren();
    const get = {};
    const add = (key, label, controller, read = () => controller.value) => {
      fields.append(plus(label, controller)); get[key] = read; return controller;
    };
    const select = (key, label, options, required = false) => {
      const item = el('select');
      if (required) item.append(el('option', 'Choose…', {value: ''}));
      for (const [value, name] of options) item.append(el('option', name, {value}));
      return add(key, label, item);
    };
    const inputFor = (key, label, attrs) => add(key, label, el('input', undefined, attrs));
    const nodes = (projection?.nodes ?? []).map(n => [n.id, `${n.title} · ${n.type} · ${n.id}`]);
    const sketch = (projection?.elements ?? []).map(e => [e.id, `${e.text || '(no label)'} · ${e.type} · ${e.id}`]);
    const posFields = (optional = false) => {
      inputFor('x', optional ? 'X (optional)' : 'X', {type: 'number', step: '1'});
      inputFor('y', optional ? 'Y (optional)' : 'Y', {type: 'number', step: '1'});
    };
    const sizeFields = () => {
      inputFor('width', 'Width (optional)', {type: 'number', step: '1'});
      inputFor('height', 'Height (optional)', {type: 'number', step: '1'});
    };
    if (action === 'inspect' || action === 'focus') {
      const item = select('target', 'Canvas item', [...nodes.map(([i, n]) => [`map:${i}`, `Map · ${n}`]),
        ...sketch.map(([i, n]) => [`sketch:${i}`, `Sketch · ${n}`])], true);
      get.id = () => item.value.slice(item.value.indexOf(':') + 1);
      get.plane = () => item.value.split(':', 1)[0];
    } else if (action === 'add' || action === 'arrow') {
      if (action === 'add') select('type', 'Shape', shapes.slice(0, 3).map(type => [type, type]));
      else { select('from', 'From element', sketch, true); select('to', 'To element', sketch, true); }
      add('text', 'Label (optional)', el('textarea', undefined, {rows: '2', maxlength: '2000'}));
      posFields(true); sizeFields();
    } else if (action === 'position' || action === 'pin' || action === 'unpin') {
      select('id', 'Map node', nodes, true);
      if (action === 'position') {
        posFields();
        select('pin', 'Pin status', [['keep', 'Keep current status'], ['pin', 'Pin'], ['unpin', 'Unpin']]);
      }
    } else if (action === 'update' || action === 'remove' || action === 'promote') {
      select('id', 'Sketch element', sketch, true);
      if (action === 'update') {
        const label = add('text', 'Label', el('textarea', undefined, {rows: '2', maxlength: '2000'}));
        const relabel = add('relabel', 'Change label (including to empty)', el('input', undefined, {type: 'checkbox'}));
        get.text = () => relabel.checked ? label.value : undefined;
        posFields(true); sizeFields();
        const group = inputFor('group', 'Group ID (optional)', {type: 'text', maxlength: '96'});
        const clear = add('ungroup', 'Remove from group', el('input', undefined, {type: 'checkbox'}));
        get.group = () => clear.checked ? null : group.value;
      }
    } else if (action === 'proposeEdge') {
      const eligible = (projection?.nodes ?? []).filter(graphArtifact).map(n => [n.id, `${n.title} · ${n.type} · ${n.id}`]);
      select('from', 'Source map node (dependent for depends_on)', eligible, true);
      select('type', 'Relationship', [...relationships.keys()].map(k => [k, k]));
      select('to', 'Target map node (prerequisite for depends_on)', eligible, true);
    }
    readFields = () => Object.fromEntries(Object.entries(get).map(([k, read]) => [k, read()]));
    pickButton.textContent = locals.has(action) ? 'Run local action' : 'Preview canvas command';
  }

  function controls() {
    const ready = projection && !refreshing && !submitting && alive();
    textButton.disabled = !ready;
    pickButton.disabled = !ready || (!locals.has(action) && !projection?.capabilities.edit) ||
      (facets.has(action) && !projection?.capabilities.facilitate);
    refreshButton.disabled = refreshing || submitting || !alive();
    const confirm = result.querySelector('[data-parity-confirm]');
    if (confirm) confirm.disabled = !ready || !canConfirm(preview, projection, bridge.actor);
    const undo = result.querySelector('[data-parity-undo]');
    if (undo) undo.disabled = !ready;
    status.textContent = message || (refreshing ? 'Checking canvas revision…' : !projection ? 'Canvas projection unavailable.' :
      `Canvas revision ${projection.revision} · graph revision ${projection.graphRevision}${projection.capabilities.edit ? '' : ' · read only'}`);
  }

  function refsList(refs) {
    const list = el('ul');
    for (const ref of refs) {
      const li = el('li');
      li.append(document.createTextNode(`${refName(ref)} · `), el('code', ref.id));
      if (ref.revision !== undefined) li.append(document.createTextNode(` · revision ${ref.revision}`));
      list.append(li);
    }
    return list;
  }

  function renderResult() {
    result.replaceChildren();
    if (preview) {
      const box = el('section', undefined, {class: 'parity-result', 'aria-label': 'Exact canvas command preview'});
      const command = JSON.parse(preview.json).command;
      box.append(el('h4', 'Exact command preview', {tabindex: '-1'}), hint(`Human author: ${bridge.actor.authorName || bridge.actor.displayName || idOf(bridge.actor)} (${idOf(bridge.actor)})`));
      if (facets.has(command.kind)) box.append(hint('This stages a proposal only. Review and approval remain separate.'));
      if (command.kind === 'remove' && preview.sources.length > 1) box.append(hint('Connected arrows listed below will also be removed.'));
      box.append(el('pre', preview.json, {tabindex: '0', 'aria-label': 'Exact request body'}));
      if (command.kind === 'undo') box.append(el('h5', 'Undo changes · before and after'),
        hint('Includes every affected ID, including dependent arrows. Null means absent; an unsaved map position uses the listed default position.'),
        el('pre', preview.undoChanges, {tabindex: '0', 'aria-label': 'Exact undo changes'}));
      if (command.kind === 'promote') {
        const text = preview.sources[0].text.trim();
        const title = Array.from(text.split(/\r?\n/, 1)[0]).slice(0, 128).join('').trim();
        box.append(el('h5', 'Sourced requirement draft'), el('pre', JSON.stringify({title, text}, null, 2), {tabindex: '0'}));
      }
      if (preview.sources.length) box.append(el('h5', 'Authorized source references'), refsList(preview.sources));
      const row = el('div', undefined, {class: 'parity-row'});
      const confirm = button('Authorize and send via Pi', () => void submit());
      confirm.setAttribute('data-parity-confirm', '');
      row.append(confirm, button('Cancel preview', () => {
        preview = null; message = 'Preview canceled. Nothing was sent.'; renderResult(); pickButton.focus();
      }));
      box.append(row);
      result.append(box);
    } else if (inspection) {
      const {item, local} = inspection;
      const head = el('h4', `${local === 'focus' ? 'Focused here' : 'Inspection'} · ${item.title || item.text || item.id}`, {tabindex: '-1'});
      const box = el('section', undefined, {class: 'parity-result', 'aria-label': 'Local canvas inspection'});
      box.append(head, hint(`Only visible to you · Canvas revision ${projection.revision}`),
        el('pre', JSON.stringify(item, null, 2), {tabindex: '0', 'aria-label': 'Authorized source projection'}),
        el('a', item.kind === 'map' ? 'Open project map' : 'Open sketch', {href: `#${item.kind === 'map' ? 'map' : 'sketch'}/${encodeURIComponent(item.id)}`}));
      result.append(box);
    } else if (outcome) {
      const box = el('section', undefined, {class: 'parity-result', 'aria-label': 'Canvas command receipt'});
      box.append(el('h4', 'Recorded by canvas service'), hint(`Canvas revision ${outcome.revision} · ${outcome.kind}`));
      if (outcome.entries.length) box.append(refsList(outcome.entries));
      if (outcome.sources.length) box.append(el('h5', 'Reviewed sources'), refsList(outcome.sources));
      const undo = projection && reviewableUndo(projection, bridge.actor);
      if (undo && outcome.entries.some(h => h.id === undo.id)) {
        const next = button('Preview undo', () => stage('undo', {historyId: undo.id}));
        next.setAttribute('data-parity-undo', '');
        box.append(next);
      }
      result.append(box);
    }
    controls();
  }

  function stage(kind, values) {
    if (!projection || refreshing || submitting || !alive()) return;
    preview = inspection = outcome = null;
    try {
      const next = prepare(kind, values, projection, bridge.actor);
      if (next.local === 'export') {
        const {undoPreview, ...canvas} = projection;
        const url = URL.createObjectURL(new Blob([`${JSON.stringify(canvas, null, 2)}\n`], {type: 'application/json'}));
        const link = el('a', undefined, {href: url, download: 'rizzforge-canvas.json'});
        root.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        message = 'Authorized canvas JSON exported locally. Nothing was sent.';
      } else if (next.local) {
        inspection = next;
        message = next.local === 'focus' ? 'Item focused in your local inspector. Other views are unchanged.' : 'Authorized canvas item inspected locally.';
      } else {
        preview = next;
        message = 'Review the exact request, then authorize it or cancel.';
      }
    } catch (err) { message = err.message; }
    renderResult();
    if (preview || inspection) result.querySelector('h4')?.focus();
  }

  function accept(next) {
    const a = bridge.actor;
    if (!next || next.version !== 1 || !idOf(a) || (a.projectId && next.projectId !== a.projectId) ||
      (a.workspaceId && next.workspaceId !== a.workspaceId) || (projection &&
      (next.projectId !== projection.projectId || next.workspaceId !== projection.workspaceId ||
        next.revision < projection.revision || next.graphRevision < projection.graphRevision))) return false;
    const old = projection;
    projection = next;
    if (!old || old.revision !== next.revision || old.graphRevision !== next.graphRevision) {
      renderPicker();
      if (inspection) {
        try { inspection = prepare(inspection.local, {id: inspection.item.id, plane: inspection.item.kind}, next, a); }
        catch { inspection = null; }
      }
    }
    if (preview && !canConfirm(preview, projection, a)) {
      preview = null;
      message = 'Canvas or your permissions changed. Preview discarded; preview the action again.';
    }
    return true;
  }

  async function update() {
    if (!alive()) {
      if (!destroyed) { projection = preview = inspection = outcome = null; renderPicker(); message = 'Your signed-in scope changed. Reopen Studio.'; renderResult(); }
      return;
    }
    // A write response has its own coherent projection; refresh after it settles.
    if (submitting) return;
    const token = ++generation;
    refreshing = true; controls();
    const prev = projection;
    const staged = preview;
    const viewed = inspection;
    try {
      const next = await bridge.request('canvas');
      if (token !== generation || !alive()) return;
      if (!accept(next)) {
        projection = preview = inspection = outcome = null; renderPicker();
        message = 'Canvas snapshot was out of date or out of scope. Refresh before using canvas tools.';
      }
    } catch {
      if (token !== generation || !alive()) return;
      projection = preview = inspection = outcome = null; renderPicker();
      message = 'Unable to read the authorized canvas. Refresh before using canvas tools.';
    } finally {
      if (token === generation && alive()) {
        refreshing = false;
        if (!projection || !prev || preview !== staged || inspection !== viewed || projection.revision !== prev.revision ||
            projection.graphRevision !== prev.graphRevision || projection.capabilities.edit !== prev.capabilities.edit ||
            projection.capabilities.facilitate !== prev.capabilities.facilitate ||
            projection.undoPreview?.inverseDigest !== prev.undoPreview?.inverseDigest) renderResult();
        else controls();
      }
    }
  }

  async function submit() {
    if (refreshing || submitting || !alive() || !canConfirm(preview, projection, bridge.actor)) return;
    const reviewed = preview;
    const payload = JSON.parse(reviewed.json);
    const seen = new Set(projection.history.map(h => h.id));
    const seenElements = new Set(projection.elements.map(e => e.id));
    preview = null; submitting = true;
    message = 'Sending the authorized command…'; renderResult();
    try {
      const next = await bridge.request('canvas/command', payload);
      if (!alive()) return;
      if (!accept(next)) {
        message = 'Canvas response could not be verified. Check the canvas before trying another command.';
        return;
      }
      outcome = {revision: next.revision, kind: payload.command.kind, sources: [...reviewed.sources,
        ...(payload.command.kind === 'add' ? next.elements.filter(e => !seenElements.has(e.id)).map(e => ({kind: 'sketch', ...e})) : [])],
        entries: next.history.filter(h => !seen.has(h.id) && h.actorId === idOf(bridge.actor) && h.via === 'pi')
          .map(h => ({...h, kind: 'history', operation: h.kind}))};
      message = facets.has(payload.command.kind) ? 'Proposal staged for separate human review; no approval was applied.' : 'Canvas command accepted.';
    } catch (err) {
      if (!alive()) return;
      if (err.status === 409 || err.status === 412) message = 'Canvas command conflicted with a newer revision or concurrent change. Nothing was retried; preview again.';
      else if (err.status === 401 || err.status === 403 || err.status === 404) message = 'The service denied this action. Nothing was retried.';
      else if (err.status === 422) message = 'The canvas service rejected this command. Nothing was retried.';
      else message = 'The command outcome could not be verified. Nothing was retried; check the refreshed canvas before sending another command.';
    } finally {
      submitting = false;
      if (alive()) { renderResult(); void update(); }
    }
  }

  textForm.addEventListener('submit', ev => {
    ev.preventDefault();
    if (textButton.disabled) return;
    try { const parsed = parseRequest(input.value); stage(parsed.action, parsed.fields); }
    catch (err) { preview = inspection = outcome = null; message = err.message; renderResult(); }
  });
  picker.addEventListener('submit', ev => {
    ev.preventDefault();
    if (!pickButton.disabled) stage(action, readFields());
  });
  actionSelect.addEventListener('change', () => {
    action = actionSelect.value; preview = inspection = outcome = null; message = ''; renderPicker(); renderResult();
  });
  root.addEventListener('input', ev => {
    if (!preview || (!textForm.contains(ev.target) && !picker.contains(ev.target))) return;
    preview = null; message = 'Input changed. Preview again before authorizing.'; renderResult();
  });
  renderPicker();
  const unsubscribe = bridge.subscribe(() => void update());
  void update();
  return {update,async reviewRequest(text){
    if(!alive()||submitting||typeof text!=='string'||text.length>1200)return;
    await update();if(!alive()||refreshing||!projection)return;
    try{const parsed=parseRequest(text);if(['export','inspect','focus'].includes(parsed.action))return;
      input.value=text;stage(parsed.action,parsed.fields);
    }catch{message='This suggestion cannot be previewed. Choose a supported action.';renderResult();}
  },destroy() { destroyed = true; ++generation; unsubscribe(); root.remove(); }};
}
