const $ = id => document.getElementById(id);
const types = new Map([['requirement', 'Requirement'], ['acceptance', 'Acceptance criterion'], ['work_package', 'Work package'], ['note', 'Source note']]);
const pairs = new Map([['verifies', ['acceptance', 'requirement']], ['implements', ['work_package', 'requirement']],
  ['depends_on', ['work_package', 'work_package']], ['derived_from', ['requirement', 'note']], ['decorative', []]]);
const workLists = ['ownedPaths', 'resources', 'capabilities'];
const artifactForm = $('artifact-form');
const fieldError = document.createElement('p');
fieldError.id = 'artifact-field-error';
fieldError.className = 'state-banner danger';
fieldError.setAttribute('role', 'alert');
let invalidField;
let session, base, view, canEdit = false, busy = false, stale = true;
let drag, proposal, outcome;
const editable = () => canEdit && !busy && !stale;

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
  $('drag-board').hidden = !canEdit || stale;
  $('submit-link').disabled = !editable() || !proposal || !!outcome || proposal.body.expectedRevision !== view.revision;
  $('discard-link').disabled = busy;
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
  clearArtifactError();
  const a = view?.artifacts.find(a => a.id === $('artifact-id').value);
  $('artifact-type').disabled = !!a;
  $('artifact-type').value = a?.type ?? 'requirement';
  $('artifact-title').value = a?.title ?? '';
  $('artifact-text').value = a?.content.text ?? '';
  packageFields(a);
}

function clearArtifactError() {
  invalidField?.removeAttribute('aria-invalid');
  invalidField?.removeAttribute('aria-describedby');
  invalidField = undefined;
  fieldError.remove();
  fieldError.textContent = '';
}

function validateArtifact(type) {
  clearArtifactError();
  const fields = [['artifact-title', 'Enter a title.'], ['artifact-text', 'Enter a description.']];
  if (type === 'work_package') fields.push(
    ['priority', 'Enter a priority.', 'Enter a whole-number priority from 0 to 9999.'],
    ['effortMinutes', '', 'Enter estimated effort as a positive whole number of minutes.'],
    ['verification', 'Enter verification instructions.'], ['handoff', 'Enter handoff instructions.'],
    ['gate', '', 'Enter a manual gate key using letters, numbers, underscores or hyphens, starting with a letter or number.'],
  );
  for (const [id, missing, invalidValue] of fields) {
    const field = $(id);
    const reason = !field.validity.valid && !field.validity.valueMissing
      ? invalidValue || field.validationMessage
      : field.required && !field.value.trim() ? missing : '';
    if (!reason) continue;
    invalidField = field;
    field.closest('.field').append(fieldError);
    fieldError.textContent = reason;
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', fieldError.id);
    field.focus();
    return false;
  }
  return true;
}

function linkOptions(reset = false) {
  const [sources, targets] = endpoints($('relation').value);
  options($('from'), 'Choose a source', sources, reset ? '' : undefined);
  options($('to'), 'Choose a target', targets.filter(a => a.id !== $('from').value), reset ? '' : undefined);
}

function endpoints(type) {
  const [fromType, toType] = pairs.get(type);
  return [fromType, toType].map(wanted => view.artifacts.filter(a => !wanted || a.type === wanted));
}

const artifactLabel = a => `${a.title} (${a.id})`;

function renderDrag() {
  drag = undefined;
  const type = $('relation').value;
  const [sources, targets] = endpoints(type);
  for (const [list, artifacts, isSource] of [[$('drag-sources'), sources, true], [$('drag-targets'), targets, false]]) {
    list.replaceChildren(...artifacts.map(a => {
      const card = document.createElement('li');
      card.classList.add('node-card');
      if (types.has(a.type)) card.classList.add(`type-${a.type}`);
      const label = document.createElement('span');
      label.className = 'node-type';
      label.textContent = types.get(a.type) ?? a.type;
      const title = document.createElement('strong');
      title.className = 'node-title';
      title.textContent = artifactLabel(a);
      card.append(label, title);
      if (isSource) {
        card.draggable = true;
        card.addEventListener('dragstart', e => {
          if (!editable() || !e.dataTransfer) { e.preventDefault(); return; }
          drag = {type, from: a.id, expectedRevision: view.revision};
          e.dataTransfer.effectAllowed = 'link';
          e.dataTransfer.setData('application/x-rizzforge-link', 'link');
        });
        card.addEventListener('dragend', () => { drag = undefined; });
      } else {
        const canDrop = e => editable() && drag?.from !== a.id && drag?.type === type &&
          drag.expectedRevision === view.revision && e.dataTransfer?.types.includes('application/x-rizzforge-link');
        card.addEventListener('dragover', e => {
          if (!canDrop(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'link';
        });
        card.addEventListener('drop', e => {
          if (!canDrop(e)) return;
          e.preventDefault();
          const {from} = drag;
          drag = undefined;
          preview(type, from, a.id);
        });
      }
      return card;
    }));
    if (!artifacts.length) list.append(item('No artifacts of this type.'));
  }
}

function preview(type, from, to) {
  if (!editable() || from === to) return;
  const [sources, targets] = endpoints(type);
  const source = sources.find(a => a.id === from), target = targets.find(a => a.id === to);
  if (!source || !target) return;
  const relation = $('relation').selectedOptions[0].textContent;
  const body = Object.freeze({action: 'addEdge', type, from, to, expectedRevision: view.revision});
  proposal = Object.freeze({body,
    edge: `${artifactLabel(source)} — ${relation.toLowerCase()} → ${artifactLabel(target)}`});
  outcome = undefined;
  $('status').textContent = '';
  $('error').textContent = '';
  renderReview();
  availability();
  $('link-review-heading').focus();
}

function renderReview() {
  $('link-review').hidden = !proposal;
  if (!proposal) return;
  $('link-review-heading').textContent = outcome?.title ?? 'Link proposal preview';
  $('link-review-edge').textContent = proposal.edge;
  $('link-review-base').textContent = `Based on graph revision ${proposal.body.expectedRevision}`;
  $('link-review-note').textContent = outcome?.note ?? (proposal.body.expectedRevision !== view.revision
    ? 'The graph has changed. Preview the link again at the new revision before submitting.'
    : 'Preview only. Submit to validate and save the link to the draft. This does not approve the graph.');
  $('link-review-error').textContent = outcome?.reason ?? '';
}

function item(text) {
  const li = document.createElement('li');
  li.textContent = text;
  return li;
}

function render(reset = false) {
  $('project').textContent = `${view.project.name} · Graph revision ${view.revision} · Specification ${view.specification.state}${canEdit ? '' : ' · Read only'}`;
  const approved = view.snapshots.find(s => s.isCurrent);
  $('approved-summary').textContent = approved ? `Revision ${approved.revision} · ${approved.digest}` : 'No graph snapshot has been approved yet.';
  const labels = new Map(view.artifacts.map(a => [a.id, artifactLabel(a)]));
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
  $('saved-links-heading').textContent = `Saved graph links · Revision ${view.revision} (${view.specification.state})`;
  $('links').replaceChildren(...view.edges.map(e => item(`${labels.get(e.from) ?? e.from} — ${e.type.replaceAll('_', ' ')} → ${labels.get(e.to) ?? e.to}`)));
  if (!view.edges.length) $('links').append(item('No links yet.'));
  options($('artifact-id'), 'Create a new artifact', view.artifacts.filter(a => types.has(a.type)), reset ? '' : undefined);
  loadEditor();
  linkOptions(reset);
  renderDrag();
  renderReview();
}

async function refresh() {
  busy = true;
  stale = true;
  drag = proposal = outcome = undefined;
  renderReview();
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
    $('approved-summary').textContent = 'Approval history unavailable. Reload to try again.';
    $('error').textContent = message(err);
  } finally {
    busy = false;
    availability();
  }
}

async function save(body, isProposal = false) {
  if (!editable()) return;
  busy = true;
  const focus = document.activeElement;
  availability();
  $('status').textContent = 'Saving…';
  $('error').textContent = '';
  let saved;
  try {
    saved = await request(`${base}/graph`, {expectedRevision: view.revision, ...body});
    view = await request(`${base}/view`);
    if (isProposal) outcome = {title: 'Link saved to draft', note: `Saved at revision ${saved.revision}. Approve a graph separately in Studio.`};
    render();
    $('status').textContent = `Saved at graph revision ${saved.revision}.`;
  } catch (err) {
    stale = !!saved || !err.status || err.status >= 500 || [401, 403].includes(err.status) || err.code === 'stale_revision';
    $('status').textContent = saved ? 'Saved, but the latest graph could not be loaded. Reload before editing again.' : '';
    if (isProposal) {
      outcome = saved ? {title: 'Link saved to draft', note: 'Reload to see the saved draft.', reason: message(err)} :
        !err.status || err.status >= 500
          ? {title: 'Proposal outcome unknown', note: 'Reload and check the graph before retrying.', reason: message(err)}
          : {title: 'Link proposal rejected', note: 'This rejection is shown only here; no link or approval was saved by this proposal.', reason: message(err)};
      renderReview();
    } else $('error').textContent = message(err);
  } finally {
    busy = false;
    availability();
    if (isProposal) $('link-review-heading').focus();
    else if (document.activeElement === document.body) (stale ? $('refresh') : focus)?.focus();
  }
}

$('refresh').addEventListener('click', refresh);
$('artifact-id').addEventListener('change', loadEditor);
$('artifact-type').addEventListener('change', () => { clearArtifactError(); packageFields(); });
$('relation').addEventListener('change', () => { linkOptions(); renderDrag(); });
$('from').addEventListener('change', () => linkOptions());
artifactForm.noValidate = true;
artifactForm.addEventListener('input', event => { if (event.target === invalidField) clearArtifactError(); });
artifactForm.addEventListener('submit', e => {
  e.preventDefault();
  const artifactId = $('artifact-id').value, type = $('artifact-type').value;
  if (!editable() || !validateArtifact(type)) return;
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
  const {value: type} = $('relation'), {value: from} = $('from'), {value: to} = $('to');
  if (e.submitter?.value === 'removeEdge') void save({action: 'removeEdge', type, from, to});
  else preview(type, from, to);
});
$('submit-link').addEventListener('click', () => {
  if (!proposal || outcome || proposal.body.expectedRevision !== view.revision) return;
  void save(proposal.body, true);
});
$('discard-link').addEventListener('click', () => {
  proposal = outcome = undefined;
  renderReview();
  availability();
  (stale ? $('refresh') : $('relation')).focus();
});
void refresh();
