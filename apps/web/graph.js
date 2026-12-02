const $ = id => document.getElementById(id);
const types = new Map([['requirement', 'Requirement'], ['acceptance', 'Acceptance criterion'], ['work_package', 'Work package'], ['note', 'Source note']]);
const pairs = new Map([['verifies', ['acceptance', 'requirement']], ['implements', ['work_package', 'requirement']],
  ['depends_on', ['work_package', 'work_package']], ['derived_from', ['requirement', 'note']], ['decorative', []]]);
const workLists = ['ownedPaths', 'resources', 'capabilities'];
let session, base, view, canEdit = false, busy = false, stale = true;

async function request(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID(), 'X-CSRF-Token': session.csrf},
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const {code} = await response.json().catch(() => ({}));
    throw Object.assign(new Error('Request failed'), {status: response.status, code});
  }
  return response.json();
}

function message(err) {
  if (err.status === 401) return 'Sign in to Studio, then reload this page.';
  if (err.status === 403) return 'Your session is not allowed to perform this action. Reload or sign in again.';
  if (err.status === 404) return 'The project or selected link or artifact is no longer available.';
  return ({
    stale_revision: 'Someone changed this graph. Copy any unsaved text, then reload the latest graph and review before retrying.',
    dependency_cycle: 'This dependency would create a cycle. Choose a different prerequisite.',
    duplicate_edge: 'That link already exists.',
    invalid_edge_endpoints: 'Choose two different artifacts of the types required by the relation.',
    invalid_value: 'Check your values. Lists must contain at most 128 unique entries; paths and resources must not overlap within a package.',
    graph_capacity: 'This project graph has reached its size limit.',
  })[err.code] || (err.status ? `The request failed (HTTP ${err.status}).` : 'The connection failed. Reload to check the current graph before trying again.');
}

function availability() {
  $('refresh').disabled = busy;
  for (const id of ['artifact-fields', 'link-fields']) $(id).disabled = !canEdit || busy;
  for (const button of document.querySelectorAll('form button[type="submit"]')) button.disabled = stale;
}

function options(select, first, nodes, wanted = select.value) {
  select.replaceChildren(new Option(first, ''), ...nodes.map(a => new Option(`${a.title} (${types.get(a.type) ?? a.type} · ${a.id})`, a.id)));
  if (nodes.some(a => a.id === wanted)) select.value = wanted;
}

function packageFields(a) {
  const isWork = $('artifact-type').value === 'work_package';
  $('work-fields').hidden = !isWork;
  $('work-fields').disabled = !isWork;
  const work = a?.content.work;
  $('trace').textContent = work && !a.content.traceFromEdges
    ? 'This existing package keeps its stored requirement and acceptance references.'
    : 'Link the package to requirements with “implements”. Criteria that “verify” those requirements are included automatically.';
  $('priority').value = work?.priority ?? 1;
  for (const key of ['verification', 'handoff', 'effortMinutes', 'gate']) $(key).value = work?.[key] ?? '';
  for (const key of workLists) $(key).value = work?.[key]?.join('\n') ?? '';
}

function loadEditor() {
  const a = view?.artifacts.find(a => a.id === $('artifact-id').value);
  $('artifact-type').disabled = !!a;
  $('artifact-type').value = a?.type ?? 'requirement';
  $('artifact-title').value = a?.title ?? '';
  $('artifact-text').value = a?.content.text ?? '';
  packageFields(a);
}

function linkOptions(reset = false) {
  const [fromType, toType] = pairs.get($('relation').value);
  options($('from'), 'Choose a source', view.artifacts.filter(a => !fromType || a.type === fromType), reset ? '' : undefined);
  options($('to'), 'Choose a target', view.artifacts.filter(a => (!toType || a.type === toType) && a.id !== $('from').value), reset ? '' : undefined);
}

function item(text) {
  const li = document.createElement('li');
  li.textContent = text;
  return li;
}

function render(reset = false) {
  $('project').textContent = `${view.project.name} · Graph revision ${view.revision} · Specification ${view.specification.state}${canEdit ? '' : ' · Read only'}`;
  const labels = new Map(view.artifacts.map(a => [a.id, `${a.title} (${a.id})`]));
  $('artifacts').replaceChildren(...view.artifacts.map(a => {
    const li = item(`${types.get(a.type) ?? a.type}: ${labels.get(a.id)} · revision ${a.revision}`);
    const details = document.createElement('p');
    const work = a.content.work;
    const missingTrace = work && (!work.requirements.length || !work.acceptance.length);
    details.textContent = [a.content.text, missingTrace && 'Add requirement and acceptance links before compiling.'].filter(Boolean).join(' — ');
    li.append(details);
    return li;
  }));
  if (!view.artifacts.length) $('artifacts').append(item('No artifacts yet.'));
  $('links').replaceChildren(...view.edges.map(e => item(`${labels.get(e.from) ?? e.from} — ${e.type.replaceAll('_', ' ')} → ${labels.get(e.to) ?? e.to}`)));
  if (!view.edges.length) $('links').append(item('No links yet.'));
  options($('artifact-id'), 'Create a new artifact', view.artifacts.filter(a => types.has(a.type)), reset ? '' : undefined);
  loadEditor();
  linkOptions(reset);
}

async function refresh() {
  busy = true;
  stale = true;
  availability();
  $('status').textContent = 'Loading…';
  $('error').textContent = '';
  try {
    session = await request('/internal/session');
    const {projectId, role, scopes} = session.actor;
    base = `/internal/projects/${encodeURIComponent(projectId)}`;
    view = await request(`${base}/view`);
    canEdit = ['owner', 'director'].includes(role) && scopes.includes('plan:edit') && scopes.includes('workspace:read');
    render(true);
    stale = false;
    $('status').textContent = `Loaded graph revision ${view.revision}.`;
  } catch (err) {
    canEdit = false;
    $('status').textContent = '';
    $('project').textContent = 'Project graph unavailable.';
    $('error').textContent = message(err);
  } finally {
    busy = false;
    availability();
  }
}

async function save(body) {
  if (!canEdit || busy || stale) return;
  busy = true;
  const focus = document.activeElement;
  availability();
  $('status').textContent = 'Saving…';
  $('error').textContent = '';
  let saved;
  try {
    saved = await request(`${base}/graph`, {...body, expectedRevision: view.revision});
    view = await request(`${base}/view`);
    render();
    $('status').textContent = `Saved at graph revision ${saved.revision}.`;
  } catch (err) {
    stale = !!saved || !err.status || err.status >= 500 || [401, 403].includes(err.status) || err.code === 'stale_revision';
    $('status').textContent = saved ? 'Saved, but the latest graph could not be loaded. Reload before editing again.' : '';
    $('error').textContent = message(err);
  } finally {
    busy = false;
    availability();
    if (document.activeElement === document.body) (stale ? $('refresh') : focus)?.focus();
  }
}

$('refresh').addEventListener('click', refresh);
$('artifact-id').addEventListener('change', loadEditor);
$('artifact-type').addEventListener('change', () => packageFields());
$('relation').addEventListener('change', () => linkOptions());
$('from').addEventListener('change', () => linkOptions());
$('artifact-form').addEventListener('submit', e => {
  e.preventDefault();
  const artifactId = $('artifact-id').value, type = $('artifact-type').value;
  const body = artifactId ? {action: 'updateArtifact', artifactId} : {action: 'createArtifact', type};
  body.title = $('artifact-title').value;
  body.text = $('artifact-text').value;
  if (type === 'work_package') {
    body.work = {priority: $('priority').valueAsNumber, verification: $('verification').value, handoff: $('handoff').value,
      effortMinutes: $('effortMinutes').value ? $('effortMinutes').valueAsNumber : null, gate: $('gate').value || null};
    for (const key of workLists) body.work[key] = $(key).value.split('\n').map(s => s.trim()).filter(Boolean);
  }
  void save(body);
});
$('link-form').addEventListener('submit', e => {
  e.preventDefault();
  void save({action: e.submitter?.value ?? 'addEdge', type: $('relation').value, from: $('from').value, to: $('to').value});
});
void refresh();
