const app = document.querySelector('#app');
const status = document.querySelector('#status');
const error = document.querySelector('#error');
const tabs = [
  ['studio', 'Studio', 'canvas'], ['specification', 'Specification', 'file'],
  ['plan', 'Plan & board', 'layers'], ['mission', 'Mission Control', 'radar'],
];
const icons = {
  brand: 'M12 2 21 7v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10 M8 5l9 5v5',
  canvas: 'M4 4h6v6H4z M14 14h6v6h-6z M14 4h6v6h-6z M7 10v7h7 M10 7h4',
  file: 'M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6',
  layers: 'M12 3 3 8l9 5 9-5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  radar: 'M12 3a9 9 0 1 0 9 9 M12 7a5 5 0 1 0 5 5 M12 12l8-8 M19 3l2 2',
  spark: 'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3z',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  refresh: 'M20 11a8 8 0 1 0-2 6 M20 4v7h-7',
  shield: 'M12 3 4 6v6c0 5 4 8 8 9 4-1 8-4 8-9V6z M8 12l3 3 5-6',
  note: 'M4 4h16v12h-5l-4 4H4z M8 8h8 M8 12h5',
  check: 'M4 12l5 5L20 6',
};
const el = (tag, cls, ...children) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children.flat().filter(x => x !== null && x !== undefined && x !== false));
  return node;
};
const svgEl = (tag, attrs) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
};
const icon = name => {
  const svg = svgEl('svg', { viewBox:'0 0 24 24', fill:'none', stroke:'currentColor', 'stroke-width':1.65, 'stroke-linecap':'round', 'stroke-linejoin':'round', 'aria-hidden':'true' });
  svg.append(svgEl('path', { d:icons[name] || icons.file }));
  return svg;
};
const button = (label, action, cls = '', glyph) => {
  const b = el('button', `btn ${cls}`, glyph && icon(glyph), label);
  b.type = 'button';
  b.addEventListener('click', action);
  return b;
};
const pill = (label, tone = '') => el('span', `pill ${tone}`, label);
const hint = text => el('p', 'muted', text);
const mono = text => el('code', '', text);
const pageLink=(text,href)=>{const a=el('a','btn quiet',text);a.href=href;return a;};
const empty = (title, text, glyph = 'canvas') => el('div', 'empty', icon(glyph), el('h3', '', title), hint(text));
const field = (label, control) => el('label', 'field', el('span', '', label), control);
const readable = text => String(text ?? '').replace(/[_-]/g, ' ');
const arr = value => Array.isArray(value) ? value : [];
const json = value => el('pre', 'data', JSON.stringify(value, null, 2));
const sectionHead = (title, subtitle, right) => el('div', 'section-head', el('div', '', el('h2', '', title), subtitle && hint(subtitle)), right);
const pathId = value => encodeURIComponent(String(value));
const local = suffix => `/internal/projects/${pathId(projectId)}/${suffix}`;
const api = suffix => `/api/v1/projects/${pathId(projectId)}/${suffix}`;
let session, projects = [], projectId, model, selectedId, busy = false, needsRefresh = false, graphObserver;

function announce(text = '', problem = '') {
  status.textContent = text;
  error.textContent = problem;
}
async function request(path, body) {
  const headers = { Accept:'application/json' };
  const options = { headers, cache:'no-store', credentials:'same-origin', redirect:'error' };
  if (body !== undefined) {
    options.method = 'POST';
    headers['Content-Type'] = 'application/json';
    headers['Idempotency-Key'] = crypto.randomUUID();
    // Setup is unauthenticated; later writes use the in-memory session token.
    if (session?.csrf) headers['x-csrf-token'] = session.csrf;
    options.body = JSON.stringify(body);
  }
  const res = await fetch(path, options);
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const friendly = { project_not_empty:'The Night garden demo requires an empty project.', no_work_packages:'This specification has no work packages. Try the Night garden demo in an empty project.', approval_required:'Approve the current specification before compiling a plan.', scope_required:'This session does not have permission for that action.' };
    const message = friendly[data?.code] || [data?.title, data?.detail || (data?.code && readable(data.code))].filter(x => typeof x === 'string').join(' — ');
    const failure = new Error(message || `Request failed (${res.status}).`);
    failure.status = res.status;
    throw failure;
  }
  return data;
}
async function loadView() {
  model = await request(local('view'));
  needsRefresh = false;
  if (!arr(model.artifacts).some(a => a.id === selectedId)) selectedId = arr(model.artifacts)[0]?.id;
}
async function act(operation, success, { refresh = true, focus = '#main' } = {}) {
  if (busy) return;
  const target = document.activeElement;
  busy = true;
  app.setAttribute('aria-busy', 'true');
  announce('Working…');
  try {
    await operation();
    if (refresh) {
      try { await loadView(); render(); }
      catch { needsRefresh = true; announce('', `${success} Could not refresh the project. Use Refresh before making another change.`); return; }
    }
    announce(success);
    document.querySelector(focus)?.focus();
  } catch (err) {
    const conflict = err.status === 409 || err.status === 412;
    if (conflict && refresh) needsRefresh = true;
    announce('', conflict ? `${err.message} Refresh before retrying; review the latest revision.` : err.message);
    target?.focus();
  } finally {
    busy = false;
    app.removeAttribute('aria-busy');
  }
}
function mutate(path, body, success) {
  if (needsRefresh) { announce('', 'Refresh and review the latest project state before making another change.'); return; }
  return act(() => request(path, body), success);
}
function main(...children) {
  const node = el('main', '', ...children);
  node.id = 'main'; node.tabIndex = -1;
  return node;
}
function brand() { return el('div', 'brand', el('span', 'brand-mark', icon('brand')), 'rizzforge'); }

function setup() {
  const secret = el('input'); secret.name = 'setupSecret'; secret.type = 'password'; secret.required = true; secret.autocomplete = 'off';
  const name = el('input'); name.name = 'displayName'; name.required = true; name.maxLength = 100; name.autocomplete = 'name';
  const project = el('input'); project.name = 'projectName'; project.required = true; project.maxLength = 128; project.autocomplete = 'off';
  const submit = el('button', 'btn primary', 'Create workspace', icon('arrow'));
  const form = el('form', 'form stack', field('One-time setup credential', secret), field('Your display name', name), field('First project name', project), submit);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (busy || !name.value.trim() || !project.value.trim()) return;
    await act(async () => {
      try { await request('/internal/setup', { setupSecret:secret.value, displayName:name.value.trim(), projectName:project.value.trim() }); }
      finally { secret.value = ''; }
      const ready = await initialize();
      if (!ready) throw new Error('Setup returned successfully, but the workspace is not accessible. Reopen this page to check the session.');
    }, 'Workspace created.', { refresh:false });
  });
  app.replaceChildren(main(el('div', 'setup', el('section', 'setup-art', brand(), el('div', 'setup-story', el('span', 'eyebrow', 'SELF-HOSTED WORKSPACE'), el('h2', '', 'From first idea', el('br'), 'to reviewed work.'), hint('A shared studio for product decisions, specifications and execution.')), el('div', 'setup-orbit', icon('brand'))), el('section', 'setup-form', el('span', 'eyebrow', '01 / OWNER SETUP'), el('h1', '', 'Create your workspace'), hint('Use the one-time credential retrieved locally from the server. Do not share or paste it into an agent prompt.'), form))));
  const recovery=document.createElement('details'),grant=el('input');grant.type='password';grant.required=true;grant.autocomplete='off';
  const recoverForm=el('form','form stack',field('Local recovery grant',grant),el('button','btn secondary','Restore owner session'));
  recoverForm.addEventListener('submit',e=>{e.preventDefault();act(async()=>{try{await request('/internal/recover',{recoveryGrant:grant.value});}finally{grant.value='';}await initialize();},'Owner session restored.',{refresh:false});});
  recovery.append(el('summary','','Recover an existing owner session'),hint('Retrieve a short-lived recovery grant in your private Docker terminal.'),recoverForm);form.after(recovery);
}
function unavailable(title, text) {
  app.replaceChildren(main(el('div', 'gate panel', brand(), el('h1', '', title), hint(text), button('Try again', () => initialize(), '', 'refresh'))));
}
async function initialize() {
  try {
    session = await request('/internal/session').catch(err => { if (err.status === 401) return null; throw err; });
    if (!session?.csrf || session.authenticated === false) {
      if (session?.setupRequired === false) unavailable('Session required', 'Open this workspace through an authorized browser session.');
      else if (location.pathname === '/setup' || session?.setupRequired === true) setup();
      else {
        const link = el('a', 'btn primary', 'Open owner setup'); link.href = '/setup';
        app.replaceChildren(main(el('div', 'gate panel', brand(), el('h1', '', 'Session required'), hint('Pair an invited device, or go to setup if you are creating the first owner.'),pageLink('Pair a device','/connect.html'),link)));
      }
      return false;
    }
    projects = arr((await request('/api/v1/projects'))?.items);
    if (!projects.length) { unavailable('No projects available', 'This session has no projects to open.'); return false; }
    projectId = projects.find(p => p.id === projectId)?.id ?? projects[0].id;
    await loadView();
    if (location.pathname === '/setup') history.replaceState(null, '', `/${location.hash || '#studio'}`);
    selectLinkedArtifact();
    render();
    return true;
  } catch (err) { unavailable('Could not open the workspace', err.message); return false; }
}
function currentTab() { return tabs.find(([id]) => `#${id}` === location.hash.split('/')[0])?.[0] || 'studio'; }
function selectLinkedArtifact() {
  const encoded = /^#studio\/([^/]+)$/.exec(location.hash)?.[1];
  if (!encoded) return false;
  let id;
  try { id = decodeURIComponent(encoded); } catch { return false; }
  if (!arr(model.artifacts).some(a => a.id === id)) return false;
  selectedId = id;
  return true;
}
function navItem(id, title, glyph, active) {
  const link = el('a', 'nav-link', icon(glyph), el('span', '', title));
  link.href = `#${id}`;
  if (active) link.setAttribute('aria-current', 'page');
  return link;
}
function top(title, num, subtitle, actions, chips = []) {
  return el('header', 'page-head', el('div', 'eyebrow', el('span', 'index', num), title), el('div', 'hero-row', el('div', '', el('h1', '', title), hint(subtitle)), el('div', 'actions', actions)),
    chips.length ? el('div', 'hero-meta', chips) : null);
}
function render() {
  graphObserver?.disconnect();
  graphObserver = null;
  if (!model) return;
  const view = currentTab();
  const actor = session.actor;
  const display = session.displayName || (typeof actor === 'string' ? actor : actor?.displayName || actor?.name) || 'Workspace member';
  const rail = el('aside', 'rail', brand(), el('div', 'rail-caption', 'WORKSPACE'), el('div', 'project-chip', el('span', 'project-mark', icon('layers')), el('div', '', el('strong', '', model.project.name), el('small', '', 'Project workspace'))), el('div', 'rail-caption', 'WORKBENCH'), el('nav', 'primary-nav', tabs.map(([id, label, glyph]) => navItem(id, label, glyph, id === view))), el('div', 'identity', el('span', 'avatar', display.slice(0, 1).toUpperCase()), el('div', '', el('strong', '', display), el('small', '', 'Signed in'))));
  rail.querySelector('nav').setAttribute('aria-label', 'Workspace views');
  rail.querySelector('nav').append(pageLink('People & devices','/connect.html'));
  if(actor?.scopes?.includes('plan:edit'))rail.querySelector('nav').append(pageLink('Edit graph','/graph.html'));
  if(actor?.scopes?.includes('card:review'))rail.querySelector('nav').append(pageLink('Reviews & windows','/review.html'));
  const switcher = el('select');
  if (projects.length > 1) {
    for (const p of projects) { const option = el('option', '', p.name); option.value = p.id; switcher.append(option); }
    switcher.value = projectId;
    switcher.setAttribute('aria-label', 'Switch project');
    switcher.addEventListener('change', async () => {
      const next = switcher.value;
      await act(async () => {
        const nextModel = await request(`/internal/projects/${pathId(next)}/view`);
        projectId = next; model = nextModel; needsRefresh = false; selectedId = arr(model.artifacts)[0]?.id;
        history.replaceState(null, '', `#${currentTab()}`); render();
      }, 'Project opened.', { refresh:false });
      if (switcher.isConnected) switcher.value = projectId;
    });
  }
  const refresh = button('Refresh', () => act(async () => { await loadView(); render(); }, 'Project refreshed.', { refresh:false }), 'quiet', 'refresh');
  const bar = el('div', 'topbar', el('div', 'crumb', 'Workspace', el('span', '', '/'), projects.length > 1 ? switcher : el('strong', '', model.project.name)), el('div', 'top-actions', model.fixture && pill('Synthetic demo', 'warn'), refresh));
  const body = { studio, specification, plan, mission }[view]();
  app.replaceChildren(el('div', 'shell', rail, el('div', 'workspace', bar, main(...body))));
  document.title = `rizzforge — ${tabs.find(([id]) => id === view)[1]}`;
}
window.addEventListener('hashchange', () => {
  if (location.hash === '#main') return;
  if (model) {
    if (selectLinkedArtifact() && document.querySelector('#inspector')) renderInspector();
    else render();
    document.querySelector(location.hash.startsWith('#studio/') && document.querySelector('#inspector') ? '#inspector h2' : '#main')?.focus();
  }
});

function dialog(title, detail, content) {
  const d = el('dialog', 'panel');
  const heading = el('h2', '', title); heading.id = 'dialog-title';
  d.setAttribute('aria-labelledby', heading.id);
  const cancel = button('Cancel', () => d.close(), 'quiet');
  d.append(heading, hint(detail), content(d, cancel));
  const opener = document.activeElement;
  d.addEventListener('close', () => { d.remove(); if (opener?.isConnected && document.activeElement === document.body) opener.focus(); });
  document.body.append(d); d.showModal();
  return d;
}
function confirmWrite(title, detail, label, run) {
  dialog(title, detail, (d, cancel) => el('div', 'actions dialog-actions', cancel, button(label, () => { d.close(); run(); }, 'primary')));
}
function noteForm() {
  dialog('Add a source note', 'Save a note to the shared semantic canvas at the current project revision.', (d, cancel) => {
    const title = el('input'); title.required = true; title.maxLength = 256;
    const text = el('textarea'); text.required = true; text.maxLength = 12000; text.rows = 6;
    const form = el('form', 'form stack', field('Title', title), field('Note', text), el('div', 'actions dialog-actions', cancel, el('button', 'btn primary', 'Save note')));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (busy || !title.value.trim() || !text.value.trim()) return;
      const payload = { title:title.value.trim(), text:text.value.trim(), expectedRevision:model.revision };
      const path = local('notes');
      d.close();
      await mutate(path, payload, 'Note saved.');
    });
    return form;
  });
}

function artifactText(a) {
  const c = a.content || {};
  return [c.text, c.summary, c.statement, c.description, c.scenario, c.objective, c.body].find(v => typeof v === 'string');
}
const glyphFor = a => /acceptance|evidence/.test(a.type) ? 'check' : /requirement/.test(a.type) ? 'file' : 'note';
const toneFor = a => /acceptance|evidence/.test(a.type) ? 'violet' : /requirement/.test(a.type) ? 'green' : 'blue';
const artifactName = id => arr(model.artifacts).find(a => a.id === id)?.title ?? id;
function artifactLink(id) {
  if (!arr(model.artifacts).some(a => a.id === id)) return el('span', 'muted', `${id} (not in current canvas)`);
  const link = el('a', 'inline-link', artifactName(id)); link.href = `#studio/${pathId(id)}`;
  link.addEventListener('click', e => {
    if (location.hash === link.hash) { e.preventDefault(); document.querySelector('#inspector h2')?.focus(); }
  });
  return link;
}
function details(summary, content) { return el('details', 'details', el('summary', '', summary), content); }
function graph(artifacts, edges) {
  const canvas = el('div', 'canvas');
  const backdrop = svgEl('svg', { class:'graph-lines', 'aria-hidden':'true' });
  const map = new Map();
  const grid = el('div', 'graph-grid');
  const columns = [
    ['01', 'Source material', a => !/requirement|acceptance|evidence|work_package/.test(a.type)],
    ['02', 'Requirements', a => /requirement/.test(a.type) && !/acceptance|evidence/.test(a.type)],
    ['03', 'Verification', a => /acceptance|evidence/.test(a.type)],
    ['04', 'Work packages', a => a.type === 'work_package'],
  ];
  for (const [n, label, filter] of columns) {
    const col = el('section', 'graph-column', el('h3', 'column-title', el('span', '', n), label));
    const matches = artifacts.filter(filter);
    if (!matches.length) col.append(el('p', 'empty-node', 'No artifacts yet'));
    for (const a of matches) {
      const b = button('', () => {
        selectedId = a.id;
        history.replaceState(null, '', `#studio/${pathId(a.id)}`);
        renderInspector();
        document.querySelector('#inspector h2')?.focus();
      }, `node ${toneFor(a)}`);
      b.append(el('span', 'node-type', icon(glyphFor(a)), readable(a.type)), el('strong', '', a.title), el('small', '', `rev ${a.revision}`));
      b.setAttribute('aria-pressed', String(a.id === selectedId));
      b.dataset.artifactId = a.id;
      map.set(a.id, b); col.append(b);
    }
    grid.append(col);
  }
  function draw() {
    if (!canvas.isConnected) return;
    const rect = canvas.getBoundingClientRect();
    backdrop.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
    backdrop.replaceChildren();
    const marker = svgEl('marker', { id:'graph-arrow', markerWidth:7, markerHeight:7, refX:5, refY:3, orient:'auto' });
    marker.append(svgEl('path', { d:'M0 0L6 3 0 6z', fill:'currentColor' }));
    const defs = svgEl('defs', {}); defs.append(marker); backdrop.append(defs);
    for (const edge of edges) {
      const start = map.get(edge.from)?.getBoundingClientRect(), end = map.get(edge.to)?.getBoundingClientRect();
      if (!start || !end || edge.from === edge.to) continue;
      const sameColumn = Math.abs(start.left - end.left) < 4;
      const forward = start.left < end.left;
      const x1 = (sameColumn || forward ? start.right : start.left) - rect.left;
      const x2 = (sameColumn || !forward ? end.right + 4 : end.left - 4) - rect.left;
      const y1 = start.top + start.height / 2 - rect.top, y2 = end.top + end.height / 2 - rect.top;
      const bend = sameColumn ? x1 + 22 : (x1 + x2) / 2;
      backdrop.append(svgEl('path', { d:`M${x1} ${y1} C${bend} ${y1} ${bend} ${y2} ${x2} ${y2}`, fill:'none', stroke:'currentColor', 'stroke-width':1.4, 'stroke-dasharray':edge.type === 'presentation' ? '4 5' : 'none', 'marker-end':'url(#graph-arrow)' }));
    }
  }
  canvas.append(backdrop, grid);
  if ('ResizeObserver' in window) {
    graphObserver = new ResizeObserver(draw);
    graphObserver.observe(canvas);
  }
  return canvas;
}
function updatePressed() {
  for (const node of app.querySelectorAll('[data-artifact-id]')) node.setAttribute('aria-pressed', String(node.dataset.artifactId === selectedId));
}
function renderInspector() {
  const holder = document.querySelector('#inspector');
  if (!holder) return;
  holder.replaceChildren(...inspectorContents()); updatePressed();
}
function inspectorContents() {
  const a = arr(model.artifacts).find(i => i.id === selectedId);
  const heading = el('h2', '', 'Inspector'); heading.tabIndex = -1;
  const header = el('div', 'panel-pad inset-head', el('span', 'eyebrow', 'SELECTED ARTIFACT'), heading);
  if (!a) return [header, empty('No artifact selected', 'Select a node to see its details and source links.', 'file')];
  const relations = arr(model.edges).filter(e => e.from === a.id || e.to === a.id);
  const content = el('div', 'panel-pad stack', el('div', 'row-wrap', pill(readable(a.type), toneFor(a)), pill(`Revision ${a.revision}`)), el('h3', 'artifact-title', a.title), artifactText(a) && el('p', 'prose', artifactText(a)),
    el('div', 'meta-block', el('span', 'eyebrow', 'ARTIFACT ID'), mono(a.id)),
    arr(a.provenanceIds).length ? el('div', 'meta-block', el('span', 'eyebrow', 'PROVENANCE'), el('ul', 'plain', a.provenanceIds.map(id => el('li', '', artifactLink(id))))) : null,
    details('Artifact data', json(a.content)),
    pageLink('Open collaborative draft',`/draft?projectId=${pathId(projectId)}&artifactId=${pathId(a.id)}`),
    relations.length ? details(`Related edges (${relations.length})`, edgeList(relations)) : null,
    a.type === 'note' && button('Request Pi fixture', () => mutate(local('propose'), { artifactId:a.id, expectedRevision:model.revision }, 'Fixture proposal added for review.'), 'secondary', 'spark'));
  return [header, content];
}
function edgeList(edges) {
  return el('ul', 'plain edge-list', edges.map(e => el('li', '', artifactLink(e.from), el('span', 'relation', readable(e.type)), artifactLink(e.to))));
}
function studio() {
  const artifacts = arr(model.artifacts), edges = arr(model.edges), proposals = arr(model.proposals);
  const sample = !model.fixture && !artifacts.length && button('Load Night garden demo', () => confirmWrite('Load Night garden demo?', 'Add synthetic garden notes, requirements, work packages, a decision and illustrative review context to this project. No external service is contacted.', 'Load synthetic demo', () => mutate(local('sample'), {}, 'Night garden synthetic demo loaded.')), 'secondary', 'spark');
  const canvas = el('section', 'panel', sectionHead('Semantic canvas', 'Select an artifact to inspect its context and recorded relationships.', pill(`${artifacts.length} artifacts`)),
    artifacts.length ? graph(artifacts, edges) : empty('Start with a source note', 'Capture the problem you want to solve, or load Night garden to explore a connected example.'),
    el('div', 'canvas-foot', el('span', 'legend', el('i', 'dot blue'), 'Source / work package'), el('span', 'legend', el('i', 'dot green'), 'Requirement'), el('span', 'legend', el('i', 'dot violet'), 'Verification'), el('span', 'edge-count', `${edges.length} recorded edges`)),
    edges.length ? el('div', 'panel-pad edge-box', details('Read semantic relationships', edgeList(edges))) : null);
  const inspect = el('section', 'panel inspector', ...inspectorContents()); inspect.id = 'inspector';
  const queue = el('section', 'panel', sectionHead('Proposal queue', 'Review changes before applying them to the project.', pill('Pi fixture', 'warn')),
    proposals.length ? el('div', 'record-grid panel-pad', proposals.map(proposalCard)) : empty('No proposals to review', 'Select a note and request a deterministic Pi fixture. It does not contact a provider.', 'spark'));
  return [top('Studio', '01', 'Shape source material into traceable requirements and acceptance checks.', [sample, button('Add note', noteForm, 'primary', 'plus')], [pill(`Project rev ${model.revision}`), pill(`${proposals.filter(p => p.state === 'open').length} open proposals`)]), el('div', 'studio-grid', canvas, inspect), queue];
}
function proposalCard(p) {
  const sources = arr(p.sourceIds);
  const base = arr(p.baseRevisions);
  const specId = model.specification?.id;
  const known = base.every(ref => ref.id === specId ? model.specification.revision === ref.revision : arr(model.artifacts).some(a => a.id === ref.id && a.revision === ref.revision));
  const change = arr(p.changes)[0];
  return el('article', 'record', el('div', 'row-wrap', pill(p.state, p.state === 'open' ? 'warn' : 'green'), pill(`Revision ${p.revision}`), pill('Deterministic Pi fixture', 'warn')), el('h3', '', change?.title || `Proposal ${p.id}`),
    change?.text && el('p', 'prose', change.text),
    change?.requestedBy && digest('REQUESTED BY', change.requestedBy),
    sources.length ? el('div', 'meta-block', el('span', 'eyebrow', 'SOURCE ARTIFACTS'), el('ul', 'plain', sources.map(id => el('li', '', artifactLink(id))))) : null,
    base.length ? el('div', 'meta-block', el('span', 'eyebrow', 'BASE REVISIONS'), el('ul', 'plain', base.map(ref => el('li', '', ref.id === specId ? navAnchor('#specification', 'Specification') : artifactLink(ref.id), ` · rev ${ref.revision}`)))) : null,
    details('Preview exact operations', json(p.changes)),
    p.state === 'open' && !known ? hint('A base revision has changed or is no longer visible. Request a fresh proposal from the source note.') : null,
    p.state === 'open' && known && button('Apply proposal', () => confirmWrite('Apply this proposal?', 'Applying commits the listed operations against the displayed base revisions. This does not approve the specification.', 'Apply proposal', () => mutate(api(`proposals/${pathId(p.id)}/apply`), { expectedRevision:p.revision, baseRevisions:p.baseRevisions }, 'Proposal applied.')), 'secondary', 'check'));
}

function navAnchor(href, label) { const link = el('a', 'inline-link', label); link.href = href; return link; }

function digest(label, value) {
  return el('div', 'meta-block digest', el('span', 'eyebrow', label), value ? mono(value) : hint('Not available'));
}
function openSnapshot(snapshotDigest) {
  return act(async () => {
    const snapshot = await request(local(`snapshots/${pathId(snapshotDigest)}`));
    dialog('Approved snapshot', `Frozen specification revision ${snapshot.revision}.`, (d, close) => {
      close.textContent = 'Close'; close.id = 'close-snapshot';
      return el('div', 'stack', digest('SNAPSHOT DIGEST', snapshotDigest), digest('APPROVED BY', snapshot.approver), digest('APPROVED AT', snapshot.approvedAt),
        el('ul', 'plain', arr(snapshot.artifacts).map(a => el('li', '', el('strong', '', a.title), ` · ${readable(a.type)} · rev ${a.revision}`))),
        details('Snapshot JSON', json(snapshot)), close);
    });
  }, 'Approved snapshot opened.', { refresh:false, focus:'#close-snapshot' });
}
function specification() {
  const spec = model.specification;
  if (!spec) return [top('Specification', '02', 'Review the project’s current specification baseline.', []), el('section', 'panel', empty('No specification', 'Start in Studio with a source note and an applied proposal.', 'file'))];
  const draftDigest = spec.digest ?? model.specificationDraftDigest;
  const approvable = spec.state === 'draft' && /^[a-f0-9]{64}$/.test(draftDigest || '') && arr(spec.artifactIds).length > 0;
  const approve = approvable && button('Approve specification', () => confirmWrite('Approve this specification?', `Freeze the displayed specification at revision ${spec.revision} for planning. Snapshot digest: ${draftDigest}.`, 'Approve revision', () => mutate(api(`specifications/${pathId(spec.id)}/approve`), { expectedRevision:spec.revision, snapshotDigest:draftDigest }, 'Specification approved.')), 'primary', 'shield');
  const entries = arr(spec.artifactIds).map(id => [id, arr(model.artifacts).find(a => a.id === id)]);
  return [top('Specification', '02', 'Review requirements, their sources and the baseline that plans are built from.', [approve, spec.state === 'approved' && button('Open approved snapshot', () => openSnapshot(spec.digest), 'secondary', 'file')], [pill(readable(spec.state), spec.state === 'approved' ? 'green' : 'warn'), pill(`Revision ${spec.revision}`), pill(`${entries.length} linked artifacts`)]),
    el('section', 'panel', sectionHead('Baseline', 'A plan must refer to an approved specification digest.'), el('div', 'panel-pad baseline', digest('SPECIFICATION ID', spec.id), digest(spec.state === 'draft' ? 'DRAFT SNAPSHOT DIGEST' : 'APPROVED SNAPSHOT DIGEST', draftDigest)),
      spec.state === 'draft' && !approvable ? el('div', 'panel-pad callout', entries.length ? 'Approval is unavailable until the server provides a draft snapshot digest.' : 'Apply a proposal in Studio to add specification artifacts.') : null),
    el('section', 'panel', sectionHead('Linked artifacts', 'Open an artifact in Studio to inspect its provenance and recorded edges.'),
      entries.length ? el('div', 'record-grid panel-pad', entries.map(([id, a]) => el('article', 'record', el('div', 'row-wrap', a && pill(readable(a.type), toneFor(a)), a && pill(`Canvas rev ${a.revision}`)), el('h3', '', a ? artifactLink(id) : id), a ? hint(artifactText(a)) : hint('Artifact not present in the current canvas.'), a && arr(a.provenanceIds).length ? el('div', 'meta-block', el('span', 'eyebrow', 'SOURCES'), el('ul', 'plain', a.provenanceIds.map(source => el('li', '', artifactLink(source))))) : null))) : empty('No linked artifacts', 'The canvas remains separate from a specification baseline.', 'file'))];
}
function plan() {
  const plans = arr(model.plans), cards = arr(model.cards);
  const approved = model.specification?.state === 'approved';
  return [top('Plan & board', '03', 'Inspect deterministic waves and the cards visible to this session.', [approved && button('Preview plan', () => mutate(local('plan'), {}, 'Plan preview compiled.'), 'primary', 'layers')], [pill(`${plans.length} plans`), pill(`${cards.length} visible cards`)]),
    el('section', 'panel', sectionHead('Wave preview', 'A preview creates no cards. Review its gates before releasing a wave.'),
      plans.length ? el('div', 'panel-pad stack', [...plans].reverse().map(p => planRecord(p, cards))) : empty('No compiled plan', approved ? 'Preview a plan from the approved specification to inspect the wave order.' : 'Approve a specification baseline to compile the first plan.', 'layers')),
    el('section', 'panel', sectionHead('Execution board', 'Only cards returned by the server appear here. A release does not bypass prerequisites or gates.'), cards.length ? board(cards) : empty('No visible cards', 'Release a wave to materialize cards. Some states may not appear in this view.', 'layers'))];
}
function planRecord(p, cards) {
  const manifest = p.manifest;
  const matching = model.specification?.state === 'approved' && p.specificationDigest === model.specification.digest;
  return el('article', 'plan-record stack', el('div', 'record-head', el('div', '', el('span', 'eyebrow', `PLAN · REV ${p.revision}`), el('h3', '', p.id)), pill(matching ? 'Current baseline' : 'Different baseline', matching ? 'green' : 'warn')),
    el('div', 'baseline', digest('PLAN DIGEST', manifest?.planDigest), digest('SPECIFICATION DIGEST', p.specificationDigest)),
    el('div', 'actions', button('Open plan baseline', () => openSnapshot(p.specificationDigest), 'quiet', 'file')),
    el('div', 'wave-grid', arr(manifest?.waves).map(w => {
      const released = arr(w.packages).length > 0 && w.packages.every(pkg => cards.some(c => c.planDigest === manifest.planDigest && c.packageId === pkg));
      const batchId = `wave_${w.index}_${manifest.planDigest}`;
      return el('article', 'wave record', el('div', 'record-head', el('span', 'wave-number', String(w.index).padStart(2, '0')), pill(released ? 'Cards visible' : 'No visible cards', released ? 'green' : '')),
        el('h4', '', `Wave ${w.index}`), w.index > 1 && hint('Earlier wave work and gates must pass before release.'), el('ul', 'plain packages', arr(w.packages).map(pkg => {
          const prerequisites = matching ? arr(model.edges).filter(e => e.from === pkg && e.type === 'depends_on') : [];
          return el('li', '', artifactLink(pkg), prerequisites.length ? el('div', 'meta-block', el('span', 'muted', 'Depends on:'), el('ul', 'plain', prerequisites.map(e => el('li', '', artifactLink(e.to))))) : null);
        })),
        arr(w.gates).length ? el('div', 'meta-block', el('span', 'eyebrow', 'GATES'), el('ul', 'plain', w.gates.map(g => el('li', '', mono(g))))) : hint('No gates listed'),
        !released && matching && button(`Release wave ${w.index}`, () => confirmWrite(`Release wave ${w.index}?`, `Create cards for ${w.packages.join(', ')} under plan ${p.id} revision ${p.revision}. The server still enforces prerequisites and gates.`, 'Release wave', () => mutate(api(`plans/${pathId(p.id)}/batches/${pathId(batchId)}/release`), { expectedRevision:p.revision, planDigest:manifest.planDigest, wave:w.index }, `Wave ${w.index} released.`)), 'secondary', 'arrow'));
    })), details('Compiler manifest', json(manifest)));
}
const lanes = [
  ['Waiting', ['draft', 'waiting']], ['Ready', ['ready']], ['In progress', ['active', 'parked']],
  ['Review', ['review', 'merge_eligible']], ['Closed', ['integrated', 'accepted', 'canceled']],
];
function board(cards) {
  return el('div', 'panel-pad board', lanes.map(([title, states]) => {
    const items = cards.filter(c => states.includes(c.state));
    return el('section', 'lane', el('h3', '', title, pill(String(items.length))), items.length ? items.map(c => el('article', 'record card', pill(readable(c.state), c.state === 'ready' ? 'green' : c.state === 'parked' ? 'warn' : ''), el('h4', '', c.title), mono(c.packageId), details('Card details', el('div', 'stack', digest('CARD ID', c.id), digest('REVISION', String(c.revision)), digest('PLAN DIGEST', c.planDigest), digest('ACTIVE ATTEMPT', c.activeAttemptId))))) : hint('No cards'));
  }));
}
function mission() {
  const decisions = arr(model.decisions), reviews = arr(model.mergeReviews), cards = arr(model.cards);
  const openCount = decisions.filter(d => ['open', 'snoozed'].includes(d.state)).length;
  const waitingCount = cards.filter(c => ['waiting', 'parked'].includes(c.state)).length;
  return [top('Mission Control', '04', 'Review decisions that block work and inspect the exact revisions under review.', [], [pill(`${openCount} unresolved`, openCount ? 'warn' : ''), pill(`${waitingCount} visible waiting or parked cards`)]),
    el('div', 'mission-grid',
      el('section', 'panel', sectionHead('Decision inbox', 'See the affected scope and choose a recorded option.', pill(`${decisions.length} requests`)), decisions.length ? el('div', 'panel-pad stack', [...decisions].sort((a, b) => Number(b.state === 'open') - Number(a.state === 'open')).map(decisionCard)) : empty('Inbox clear', 'Decision requests appear here when execution needs human input.', 'radar')),
      el('section', 'panel', sectionHead('Merge center', 'Read-only review context. No merge can be dispatched from this view.', icon('shield')), reviews.length ? el('div', 'panel-pad stack', reviews.map(mergeReview)) : empty('No review context', 'Repository review and exact-head evidence are not available here yet.', 'shield')))];
}
function decisionCard(d) {
  const r = d.request || {};
  const scopes = responseScopes(r);
  const actionable = ['open', 'snoozed'].includes(d.state);
  return el('article', 'record stack', el('div', 'row-wrap', pill(readable(d.state), d.state === 'open' ? 'warn' : ''), pill(readable(r.kind)), pill(`Rev ${d.revision}`)), el('h3', '', r.title ?? d.id), el('p', 'prose', r.context),
    el('div', 'row-wrap', pill(`${arr(r.blockingCardIds).length} blocking cards`), r.ownerRole && pill(`Owner role: ${r.ownerRole}`)),
    r.deadline && el('p', 'muted', `Deadline: ${r.deadline}`),
    arr(r.blockingCardIds).length ? details('Blocking cards', el('ul', 'plain', r.blockingCardIds.map(id => el('li', '', arr(model.cards).find(c => c.id === id)?.title ?? id, ' · ', mono(id))))) : null,
    arr(r.affected).length ? details('Affected revisions', el('ul', 'plain', r.affected.map(ref => el('li', '', `${readable(ref.type)} · `, artifactLink(ref.id), ` · rev ${ref.revision}`)))) : null,
    arr(r.evidenceIds).length ? details('Evidence', el('ul', 'plain', r.evidenceIds.map(id => el('li', '', artifactLink(id))))) : null,
    el('ul', 'plain decision-options', arr(r.options).map(o => el('li', '', el('div', 'row-wrap', el('strong', '', o.label), o.id === r.recommendationId && pill('Recommended', 'green')), hint(o.consequence)))),
    actionable && !scopes.length && hint('This decision is informational here: no attempt, card, or batch response scope is available.'),
    actionable && scopes.length > 0 && arr(r.options).length > 0 && button('Review response', () => answerForm(d, scopes), 'secondary', 'arrow'));
}
function responseScopes(r) {
  const affected = arr(r.affected);
  if(['product','clarification','technical'].includes(r.kind)&&affected.length===1&&affected[0].type==='artifact'&&!arr(r.blockingCardIds).length)return [['artifact','This artifact revision']];
  return [['attempt', 'Attempt'], ['card', 'Card'], ['batch', 'Batch']].filter(([type]) =>
    affected.some(a => a.type === type) || (type === 'card' && arr(r.blockingCardIds).length));
}
function selectField(placeholder, options) {
  const select = el('select'); select.required = true;
  const first = el('option', '', placeholder); first.value = ''; select.append(first);
  for (const [id, label] of options) { const o = el('option', '', label); o.value = id; select.append(o); }
  return select;
}
function answerForm(d, scopes) {
  const r = d.request;
  dialog('Record a decision', `Answer “${r.title}” at revision ${d.revision}. This does not independently authorize an external action.`, (modal, cancel) => {
    const choice = selectField('Choose a recorded option', r.options.map(o => [o.id, o.label]));
    const scope = selectField('Choose the scope', scopes);
    const dir = el('textarea'); dir.rows = 3; dir.maxLength = 16000;
    const form = el('form', 'form stack', field('Option', choice), field('Scope', scope), field('Additional direction (optional)', dir), hint('Project and workspace policy changes are not available here.'), el('div', 'actions dialog-actions', cancel, el('button', 'btn primary', 'Record answer')));
    form.addEventListener('submit', e => {
      e.preventDefault();
      const body = { expectedRevision:d.revision, choiceId:choice.value, scope:scope.value };
      if (dir.value.trim()) body.direction = dir.value.trim();
      modal.close();
      const endpoint=scope.value==='artifact'?local(`decision-inbox/${pathId(d.id)}/answer`):api(`decisions/${pathId(d.id)}/answer`);
      mutate(endpoint, body, 'Decision recorded.');
    });
    return form;
  });
}
function mergeReview(review) {
  const fixture = review.mode === 'fixture' || model.fixture;
  return el('article', 'record stack merge-record', el('div', 'row-wrap', pill(fixture ? 'Synthetic review context' : 'Read-only context', 'warn')), el('h3', '', review.title),
    el('p', 'muted', review.repository, review.pullNumber != null ? ` · PR #${review.pullNumber}` : ''),
    digest('EXACT HEAD', review.headSha), digest('BASE AT VERIFICATION', review.verifiedBaseSha), digest('REVIEWER', review.reviewer),
    el('div', 'meta-block', el('span', 'eyebrow', 'CHECKS'), arr(review.checks).length ? el('ul', 'plain check-list', review.checks.map(c => el('li', '', c))) : hint('No check evidence listed')),
    fixture ? hint('Illustrative only. This is not a GitHub review or provider evidence.') : hint('Displayed context does not authorize a merge.'));
}

initialize();
