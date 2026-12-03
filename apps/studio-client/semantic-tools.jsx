import './semantic-tools.css';

const types = new Map([
  ['note', 'Note'], ['requirement', 'Requirement'], ['acceptance', 'Acceptance criterion'], ['work_package', 'Work package'],
]);
const pairs = new Map([
  ['depends_on', ['work_package', 'work_package']], ['implements', ['work_package', 'requirement']],
  ['verifies', ['acceptance', 'requirement']], ['derived_from', ['requirement', 'note']], ['decorative', []],
]);
const actions = new Map([
  ['createArtifact', 'Create artifact'], ['updateArtifact', 'Update artifact'],
  ['addEdge', 'Add relationship'], ['removeEdge', 'Remove relationship'],
]);
const workLists = {ownedPaths: 'Owned paths', resources: 'Resources', capabilities: 'Capabilities'};
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const fail = message => { throw new Error(message); };
const rev = n => Number.isSafeInteger(n) && n > 0;
const actorScope = a => JSON.stringify([a?.actorId, a?.actorType, a?.role, a?.projectId, a?.workspaceId, a?.deviceId, a?.scopes]);
const facilitator = a => a?.actorType === 'human' && !!a.actorId && !!a.deviceId && ['owner', 'director'].includes(a.role) &&
  ['workspace:read', 'plan:edit', 'proposal:apply'].every(scope => a.scopes?.includes(scope));
const validModel = (m, a) => m?.project?.id === a?.projectId && m?.authority?.actorId === a?.actorId &&
  rev(m?.revision) && Array.isArray(m.artifacts) && Array.isArray(m.edges);
const validCanvas = (c, a) => c?.version === 1 && c.projectId === a.projectId && c.workspaceId === a.workspaceId &&
  rev(c.revision) && rev(c.graphRevision) && Array.isArray(c.history);
const coherent = (m, c, a) => validModel(m, a) && validCanvas(c, a) && m.revision === c.graphRevision;
const allowed = (m, c, a) => coherent(m, c, a) && facilitator(a) && m.authority.canEditGraph === true &&
  m.authority.canApplyProposal === true && c.capabilities?.edit === true && c.capabilities?.facilitate === true;
const ref = ({id, revision, type, title}) => ({id, revision, type, title});
const sameEdge = (a, b) => a.from === b.from && a.to === b.to && a.type === b.type;
const text = (value, max, label) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000\uD800-\uDFFF]/u.test(value))
    fail(`${label} is required and must have at most ${max.toLocaleString('en')} characters.`);
  return value.trim();
};
const integer = (value, min, max, label) => {
  const n = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min || n > max) fail(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
};
function workMetadata(values) {
  const work = {
    priority: integer(values.priority, 0, 9999, 'Priority'),
    verification: text(values.verification, 16000, 'Verification'), handoff: text(values.handoff, 16000, 'Handoff'),
    effortMinutes: values.effortMinutes ? integer(values.effortMinutes, 1, Number.MAX_SAFE_INTEGER, 'Effort') : null,
    gate: values.gate.trim() || null,
  };
  if (work.gate !== null && !idPattern.test(work.gate)) fail('Gate must be a stable ID.');
  for (const [key, label] of Object.entries(workLists)) {
    const items = values[key].split('\n').map(line => line.trim()).filter(Boolean);
    if (items.length > 128 || new Set(items).size !== items.length) fail(`${label} must have at most 128 unique entries.`);
    if (key === 'capabilities') {
      if (!items.every(id => idPattern.test(id))) fail('Capabilities must be stable IDs.');
    } else {
      const paths = items.map(item => (key === 'ownedPaths' ? item.replace(/\/$/, '') : item).toLowerCase());
      if (paths.some((path, i) => items[i].length > 256 || path.split('/').some(
        part => !/^[a-z0-9_.-]+$/.test(part) || part.endsWith('.') || part === '.git') ||
        paths.some((other, j) => j !== i && (path === other || path.startsWith(`${other}/`)))))
        fail(`${label} must be repository-relative paths that do not overlap.`);
    }
    work[key] = items;
  }
  return work;
}

function indexEdges(edges, type) {
  const index = new Map();
  for (const e of edges) if (e.type === type) {
    const [key, value] = type === 'verifies' ? [e.to, e.from] : [e.from, e.to];
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(value);
  }
  return index;
}
const traceIndex = edges => [indexEdges(edges, 'implements'), indexEdges(edges, 'verifies')];
function trace(id, [requirements, checks]) {
  const reqs = (requirements.get(id) ?? []).slice().sort();
  return {requirements: reqs, acceptance: [...new Set(reqs.flatMap(req => checks.get(req) ?? []))].sort()};
}
function createsCycle(edges, from, to) {
  const dependencies = indexEdges(edges, 'depends_on');
  const pending = [to], seen = new Set(pending);
  while (pending.length) {
    const id = pending.pop();
    if (id === from) return true;
    for (const next of dependencies.get(id) ?? []) if (!seen.has(next)) { seen.add(next); pending.push(next); }
  }
  return false;
}

// Local, deterministic preview. The server independently validates and stages
// the exact graph action. No inferred text or browser-generated IDs go in it.
export function prepare(action, fields, model, canvas, actor, via = 'pi') {
  if (!allowed(model, canvas, actor) || !['pi', 'human'].includes(via)) fail('A current facilitator session is required.');
  const artifacts = new Map(model.artifacts.map(a => [a.id, a]));
  const artifact = id => {
    const a = artifacts.get(id);
    if (!a || !idPattern.test(id) || (a.projectId !== undefined && a.projectId !== actor.projectId) ||
        (a.workspaceId !== undefined && a.workspaceId !== actor.workspaceId)) fail('Choose a current artifact from this workspace.');
    return a;
  };
  const sources = new Map();
  const use = a => { sources.set(a.id, ref(a)); return a; };
  const body = {action, expectedRevision: model.revision};
  let before, after;
  if (action === 'createArtifact' || action === 'updateArtifact') {
    const old = action === 'updateArtifact' ? use(artifact(fields.artifactId)) : null;
    const type = old?.type ?? fields.type;
    if (!types.has(type)) fail('Choose a supported artifact type.');
    if (!old && artifacts.size >= 2000) fail('The graph has reached its artifact limit.');
    Object.assign(body, old ? {artifactId: old.id} : {type});
    body.title = text(fields.title, 256, 'Title');
    body.text = text(fields.text, 12000, 'Text');
    before = old ? {...ref(old), text: old.content?.text, provenanceIds: old.provenanceIds ?? []} : null;
    after = {id: old?.id ?? null, type, revision: (old?.revision ?? 0) + 1, title: body.title, text: body.text,
      provenanceIds: old?.provenanceIds ?? []};
    if (type === 'work_package') {
      body.work = workMetadata(fields);
      if (old?.content?.work) before.work = old.content.work;
      const refs = old ? (old.content?.work ?? trace(old.id, traceIndex(model.edges))) : {requirements: [], acceptance: []};
      after.work = {...body.work, requirements: refs.requirements ?? [], acceptance: refs.acceptance ?? []};
    }
    for (const id of [...after.provenanceIds, ...(after.work?.requirements ?? []), ...(after.work?.acceptance ?? [])]) {
      if (artifacts.has(id)) use(artifacts.get(id));
    }
  } else if (action === 'addEdge' || action === 'removeEdge') {
    const {type} = fields;
    const from = use(artifact(fields.from)), to = use(artifact(fields.to));
    const pair = pairs.get(type);
    if (!pair || (pair.length && (pair[0] !== from.type || pair[1] !== to.type))) fail('Choose matching relationship endpoint types.');
    const edge = {type, from: from.id, to: to.id};
    const exists = model.edges.some(e => sameEdge(e, edge));
    const adding = action === 'addEdge';
    if (adding) {
      if (from.id === to.id) fail('Choose two different endpoints.');
      if (exists) fail('That relationship already exists.');
      if (model.edges.length >= 8000) fail('The graph has reached its relationship limit.');
      if (type === 'depends_on' && createsCycle(model.edges, from.id, to.id)) fail('That relationship would create a dependency cycle.');
    } else if (!exists) fail('Choose a relationship that exists.');
    Object.assign(body, edge);
    before = {edge: adding ? null : edge, artifacts: []};
    after = {edge: adding ? edge : null, artifacts: []};
    if (type === 'derived_from') {
      const provenanceIds = new Set(from.provenanceIds ?? []);
      if (adding) provenanceIds.add(to.id);
      else provenanceIds.delete(to.id);
      before.artifacts.push({id: from.id, revision: from.revision, provenanceIds: from.provenanceIds ?? []});
      after.artifacts.push({id: from.id, revision: from.revision + 1, provenanceIds: [...provenanceIds]});
    }
    if (type === 'implements' || type === 'verifies') {
      const edges = adding ? [...model.edges, edge] : model.edges.filter(e => !sameEdge(e, edge));
      const index = traceIndex(edges);
      for (const a of model.artifacts) {
        if (a.type !== 'work_package' || a.content?.traceFromEdges !== true) continue;
        const {requirements, acceptance} = a.content.work;
        const next = trace(a.id, index);
        if (requirements.join(',') === next.requirements.join(',') && acceptance.join(',') === next.acceptance.join(',')) continue;
        use(a);
        before.artifacts.push({id: a.id, revision: a.revision, requirements, acceptance});
        after.artifacts.push({id: a.id, revision: a.revision + 1, ...next});
      }
    }
  } else fail('Choose a semantic action.');
  return {json: JSON.stringify({expectedRevision: canvas.revision, via, command: {kind: 'proposeGraph', action: body}}, null, 2),
    changes: JSON.stringify({before, after}, null, 2), sources: [...sources.values()], scope: actorScope(actor),
    canvasRevision: canvas.revision, graphRevision: model.revision};
}

const el = (tag, value, attrs = {}) => {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  for (const [name, v] of Object.entries(attrs)) node.setAttribute(name, v);
  return node;
};
const fmt = a => `${a.title} · ${types.get(a.type) ?? a.type} · ${a.id}`;
function options(control, entries, placeholder) {
  const saved = control.value;
  control.replaceChildren(...(placeholder ? [el('option', placeholder, {value: ''})] : []),
    ...Array.from(entries, ([value, label]) => el('option', label, {value})));
  if (Array.from(control.options).some(o => o.value === saved)) control.value = saved;
  return control;
}
const button = (label, run, type = 'button') => {
  const node = el('button', label, {type});
  if (run) node.addEventListener('click', run);
  return node;
};

export function mount(host, bridge, via = 'pi') {
  if (!['pi', 'human'].includes(via)) fail('Invalid proposal attribution.');
  let canvas, renderedRevision, model, preview, generation = 0, message = '';
  let reading = false, sending = false, destroyed = false, queued = false, maxCanvasRevision = 0, maxGraphRevision = 0;
  const mountedScope = actorScope(bridge.actor);
  const live = () => !destroyed && actorScope(bridge.actor) === mountedScope;
  const currentModel = () => live() ? bridge.model() : null;
  const actor = bridge.actor;
  const ready = () => live() && !reading && !sending && allowed(currentModel(), canvas, actor) &&
    renderedRevision === canvas.graphRevision;
  const confirmable = () => ready() && preview?.scope === mountedScope && preview.canvasRevision === canvas.revision &&
    preview.graphRevision === canvas.graphRevision;
  const root = el('section', undefined, {class: 'semantic-tools', 'aria-label': 'Deterministic single graph edit proposal'});
  const labelVia = via === 'pi' ? 'Pi' : 'human';
  const status = el('p', '', {role: 'status'});
  const form = el('form', undefined, {novalidate: ''});
  const fields = el('fieldset', undefined, {'aria-label': 'Semantic proposal fields'});
  const action = options(el('select'), actions);
  const label = (name, input) => {
    const node = el('label');
    input.setAttribute('aria-label', name);
    node.append(el('span', name), input);
    return node;
  };
  const dynamic = el('div', undefined, {class: 'semantic-fields'});
  const previewButton = button('Preview semantic proposal', null, 'submit');
  const refresh = button('Refresh proposal tools', () => { message = ''; void update(); });
  const result = el('div', undefined, {class: 'semantic-result'});
  fields.append(label('Semantic action', action), dynamic, previewButton);
  form.append(fields);
  root.append(el('h3', 'Propose one graph edit'),
    el('p', 'This form does not call a model. Choose one edit and preview it before confirming.'),
    el('p', 'A facilitator can stage this edit for review. Staging does not edit the working graph; a separate apply in Studio is required.'),
    form, result, refresh, status);
  host.append(root);

  let read = () => ({});
  function drawFields() {
    dynamic.replaceChildren();
    const a = (model?.artifacts ?? []).filter(a => (a.projectId === undefined || a.projectId === actor.projectId) &&
      (a.workspaceId === undefined || a.workspaceId === actor.workspaceId));
    const controls = {};
    const field = (key, name, input, parent = dynamic) => { controls[key] = input; parent.append(label(name, input)); return input; };
    const select = (key, name, items, placeholder) => field(key, name, options(el('select'), items, placeholder));
    const nodeOptions = list => list.map(node => [node.id, fmt(node)]);
    switch (action.value) {
      case 'createArtifact': case 'updateArtifact': {
        const creating = action.value === 'createArtifact';
        const target = creating ? select('type', 'Artifact type', types) :
          select('artifactId', 'Artifact to update', nodeOptions(a.filter(n => types.has(n.type))), 'Choose an artifact');
        if (creating) target.value = 'requirement';
        const title = field('title', 'Title', el('input', undefined, {type: 'text', maxlength: '256'}));
        const text = field('text', 'Text', el('textarea', undefined, {rows: '4', maxlength: '12000'}));
        const work = el('fieldset', undefined, {class: 'semantic-fields'});
        work.append(el('legend', 'Work package metadata'));
        dynamic.append(work);
        const input = (key, name, attrs) => field(key, name, el('input', undefined, attrs), work);
        const area = (key, name, max) => field(key, name, el('textarea', undefined, {rows: '3', ...(max ? {maxlength: max} : {})}), work);
        input('priority', 'Priority (0–9999)', {type: 'number', min: '0', max: '9999', step: '1'});
        area('verification', 'Verification', '16000');
        area('handoff', 'Handoff', '16000');
        for (const [key, name] of Object.entries(workLists)) area(key, `${name} (one per line)`);
        input('effortMinutes', 'Effort in minutes (optional)', {type: 'number', min: '1', step: '1'});
        input('gate', 'Gate ID (optional)', {type: 'text', maxlength: '96'});
        const fill = () => {
          const old = creating ? null : a.find(n => n.id === target.value);
          if (!creating) { title.value = old?.title ?? ''; text.value = old?.content?.text ?? ''; }
          work.hidden = work.disabled = (creating ? target.value : old?.type) !== 'work_package';
          const meta = old?.content?.work;
          controls.priority.value = meta?.priority ?? 1;
          for (const key of ['verification', 'handoff', 'effortMinutes', 'gate']) controls[key].value = meta?.[key] ?? '';
          for (const key of Object.keys(workLists)) controls[key].value = meta?.[key]?.join('\n') ?? '';
        };
        fill(); target.addEventListener('change', fill);
        break;
      }
      case 'addEdge': {
        const relation = select('type', 'Relationship type', [...pairs.keys()].map(type => [type, type]));
        const from = select('from', 'Source artifact (dependent for depends_on)', []);
        const to = select('to', 'Target artifact (prerequisite for depends_on)', []);
        const fill = () => {
          const [f, t] = pairs.get(relation.value);
          options(from, nodeOptions(a.filter(n => !f || n.type === f)), 'Choose a source');
          options(to, nodeOptions(a.filter(n => n.id !== from.value && (!t || n.type === t))), 'Choose a target');
        };
        fill(); relation.addEventListener('change', fill); from.addEventListener('change', fill);
        break;
      }
      case 'removeEdge': {
        const byId = new Map(a.map(n => [n.id, n]));
        const edges = (model?.edges ?? []).filter(e => pairs.has(e.type) && byId.has(e.from) && byId.has(e.to));
        const selected = select('edge', 'Relationship to remove', edges.map((e, i) => [String(i),
          `${fmt(byId.get(e.from))} — ${e.type} → ${fmt(byId.get(e.to))}`]), 'Choose an existing relationship');
        read = () => edges[selected.value] ?? {};
        return;
      }
    }
    read = () => Object.fromEntries(Object.entries(controls).map(([k, control]) => [k, control.value]));
  }

  function sync() {
    fields.disabled = !ready();
    refresh.disabled = !live() || sending || reading;
    const confirm = result.querySelector('[data-semantic-confirm]');
    if (confirm) confirm.disabled = !confirmable();
    status.textContent = message || (reading ? 'Checking canvas and graph revisions…' : !coherent(currentModel(), canvas, actor) ?
      'Waiting for matching graph and canvas revisions. Refresh Studio if this persists.' : !ready() ?
      'Only a facilitator can stage graph proposals.' : `Graph revision ${canvas.graphRevision} · canvas revision ${canvas.revision}`);
  }

  function clear() { preview = null; result.replaceChildren(); }
  function invalidate(text) {
    if (!preview) return;
    const restoreFocus = result.contains(document.activeElement);
    clear(); message = text; sync();
    if (restoreFocus) (previewButton.matches(':disabled') ? refresh : previewButton).focus();
  }

  async function update() {
    if (!live()) {
      if (!destroyed) { clear(); model = canvas = null; drawFields(); message = 'Your signed-in scope changed. Reopen Studio.'; sync(); }
      return;
    }
    if (sending) { queued = true; return; }
    const token = ++generation;
    reading = true;
    sync();
    try {
      const next = await bridge.request('canvas');
      if (token !== generation || !live()) return;
      const latest = currentModel();
      if (!validCanvas(next, actor) || next.revision < maxCanvasRevision || next.graphRevision < maxGraphRevision) {
        canvas = null;
        invalidate('Canvas changed or is out of scope. Preview discarded.');
      } else {
        canvas = next;
        maxCanvasRevision = next.revision;
        maxGraphRevision = next.graphRevision;
        if (validModel(latest, actor) && latest.revision === next.graphRevision) {
          model = latest;
          if (renderedRevision !== latest.revision) { renderedRevision = latest.revision; drawFields(); }
        }
        if (preview && (!allowed(latest, next, actor) || preview.canvasRevision !== next.revision || preview.graphRevision !== next.graphRevision))
          invalidate('Graph, canvas, or permissions changed. Preview discarded; review a fresh proposal.');
      }
    } catch {
      if (token !== generation || !live()) return;
      canvas = null;
      invalidate('Unable to verify the current canvas. Preview discarded.');
    } finally {
      if (token === generation && live()) { reading = false; sync(); }
    }
  }

  async function send() {
    if (!confirmable()) { invalidate('Graph, canvas, or permissions changed. Preview discarded; review a fresh proposal.'); return; }
    const reviewed = preview;
    const priorIds = new Set(canvas.history.map(h => h.id));
    clear(); sending = true; message = 'Staging the reviewed proposal…'; sync();
    try {
      const next = await bridge.request('canvas/command', JSON.parse(reviewed.json));
      if (!live()) return;
      const recorded = validCanvas(next, actor) && next.revision === reviewed.canvasRevision + 1 &&
        next.graphRevision === reviewed.graphRevision && next.history.find(h => !priorIds.has(h.id) &&
          h.kind === 'proposeGraph' && h.actorId === actor.actorId && h.via === via);
      if (!recorded) {
        canvas = null;
        message = 'Could not verify the staging receipt. Check Studio proposals before trying again. Nothing was retried.';
      } else {
        canvas = next;
        maxCanvasRevision = next.revision;
        maxGraphRevision = next.graphRevision;
        result.append(el('p', `Canvas receipt ${recorded.id} · ${actor.actorId} via ${labelVia}`),
          el('a', 'Open Studio to review proposals', {href: '#studio'}));
        message = 'Proposal staged. No graph changes were applied; review separately in Studio.';
      }
    } catch (err) {
      if (!live()) return;
      canvas = null;
      message = [409, 412].includes(err?.status)
        ? 'Proposal conflicted with a newer revision. Nothing was retried. Refresh and preview again.'
        : [401, 403].includes(err?.status) ? 'The service did not authorize this proposal. Nothing was retried.'
        : [404, 422].includes(err?.status) ? 'The service rejected this proposal. Nothing was retried. Refresh and review the fields.'
        : 'Could not verify staging. Check Studio proposals before trying again. Nothing was retried.';
    } finally {
      sending = false;
      if (live()) { sync(); if (queued) { queued = false; void update(); } }
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!ready()) return;
    clear();
    try {
      preview = prepare(action.value, read(), currentModel(), canvas, actor, via);
      const head = el('h4', 'Review exact graph changes', {tabindex: '-1'});
      result.append(head, el('p', `Human author: ${actor.displayName || actor.actorId} (${actor.actorId}) · via ${labelVia}`),
        el('p', 'Staging does not apply the change. Review and apply separately in Studio; specification approval remains separate.'),
        el('pre', preview.changes, {tabindex: '0', 'aria-label': 'Before and after graph changes'}));
      if (preview.sources.length) {
        const sources = el('ul');
        for (const source of preview.sources) sources.append(el('li', `${fmt(source)} · revision ${source.revision}`));
        result.append(el('h5', 'Source references'), sources);
      }
      const details = el('details');
      details.append(el('summary', 'Exact request body'), el('pre', preview.json, {tabindex: '0', 'aria-label': 'Exact semantic request body'}));
      const confirm = button('Confirm and stage proposal', () => void send());
      confirm.setAttribute('data-semantic-confirm', '');
      const row = el('div', undefined, {class: 'semantic-buttons'});
      row.append(confirm, button('Cancel preview', () => { clear(); message = 'Preview canceled. Nothing was sent.'; sync(); previewButton.focus(); }));
      result.append(details, row);
      message = 'Review the exact change before staging.';
      sync(); head.focus();
    } catch (err) { clear(); message = err.message; sync(); }
  });
  action.addEventListener('change', drawFields);
  for (const event of ['change', 'input']) form.addEventListener(event, () => invalidate('Fields changed. Preview again before staging.'));
  drawFields();
  const unsubscribe = bridge.subscribe(() => void update());
  void update();
  return {update, destroy() { destroyed = true; generation++; unsubscribe(); root.remove(); }};
}
