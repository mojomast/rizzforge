const $ = id => document.getElementById(id);
const node = (tag, ...children) => {
  const el = document.createElement(tag);
  el.append(...children);
  return el;
};
const text = (...children) => node('p', ...children);
const code = value => node('code', value);
const list = (items, fallback) => items.length ? node('ul', ...items.map(item => node('li', ...(Array.isArray(item) ? item : [item])))) : text(fallback);
const link = (label, href) => { const a = node('a', label); a.href = href; return a; };
const button = (label, action, type = 'button') => {
  const el = node('button', label); el.type = type;
  if (action) el.addEventListener('click', action);
  return el;
};
const path = encodeURIComponent;
const stamp = utc => new Date(utc).toLocaleString();
const label = value => value.replaceAll('_', ' ').replaceAll('-', ' ');
function field(label, id, control) {
  const caption = node('label', label);
  caption.htmlFor = control.id = id;
  return text(caption, ' ', control);
}
let session, project, api, busy = false, stale = true;

async function request(url, body) {
  const response = await fetch(url, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID(), 'X-CSRF-Token': session.csrf },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const { code } = await response.json().catch(() => ({}));
    throw Object.assign(new Error('Request failed'), { status: response.status, code });
  }
  return response.json();
}

function explain(err) {
  if (err.status === 401) return 'Sign in to Studio, then reload this page.';
  return ({
    forbidden: 'This action is no longer allowed for your session or assignment.',
    not_found: 'This project, work item, or enrolled reviewer is no longer available.',
    revision_conflict: 'The revision changed. Refresh and inspect the updated evidence or window before trying again.',
    submission_mismatch: 'The submitted head or evidence changed. Refresh and review the current submission, not the old one.',
    evidence_changed: 'A submitted attachment changed. Ask for a fresh submission or request rework.',
    verification_incomplete: 'Acceptance requires all submitted tests to pass.',
    decision_pending: 'Resolve the blocking decision in Studio before accepting.',
    window_already_configured: 'A current window already exists. Wait for it to end before creating another.',
    ineligible_window_agent: 'A selected agent is no longer eligible. Refresh the active device choices.',
    window_transition_denied: 'That window can no longer be paused. Refresh its status.',
    window_policy_not_live: 'The local window policy is not available.',
    invalid_window: 'Check the duration, claim cap, schedule, and number of selected batches and agents.',
  })[err.code] ?? (err.status ? `The request failed (HTTP ${err.status}).` : 'The connection failed. Refresh to check the result before trying again.');
}

function availability() {
  $('reload').disabled = busy;
  for (const el of document.querySelectorAll('main form fieldset, #window-list button')) {
    el.disabled = stale || busy;
  }
}

function clear() {
  for (const id of ['awaiting', 'reviewed', 'window-controls', 'window-list', 'window-report']) $(id).replaceChildren();
  $('windows').hidden = true;
}

async function load() {
  clear();
  session = await request('/internal/session');
  const { projectId, displayName, role } = session.actor;
  project = `/internal/projects/${path(projectId)}`;
  api = `/api/v1/projects/${path(projectId)}`;
  const view = await request(`${project}/mission`);
  $('context').textContent = `${displayName} · ${role} · ${view.fixture ? 'Synthetic project fixture' : 'Project board records (provider state is not checked here)'} · As of ${stamp(view.asOf)}`;
  for (const [id, awaiting] of [['awaiting', true], ['reviewed', false]]) {
    const cards = view.cards.filter(c => c.awaiting === awaiting);
    $(id).replaceChildren(...(cards.length ? cards.map(c => renderCard(c, view.reviewers)) : [text(awaiting ? 'No submissions awaiting your review or assignment.' : 'No reviewed work is visible to your role.') ]));
  }
  if (view.windows) renderWindows(view.windows);
}

async function refresh() {
  if (busy) return;
  busy = stale = true;
  availability();
  $('status').textContent = 'Loading…';
  $('error').textContent = '';
  try {
    await load();
    stale = false;
    $('status').textContent = 'Loaded current project records.';
  } catch (err) {
    clear();
    $('context').textContent = 'Project reviews unavailable.';
    $('status').textContent = '';
    $('error').textContent = explain(err);
  } finally { busy = false; availability(); }
}

async function mutate(url, body, done) {
  if (busy || stale) return;
  busy = true;
  availability();
  $('error').textContent = '';
  $('status').textContent = 'Recording…';
  let saved = false;
  try {
    await request(url, body);
    saved = true;
    await load();
    $('status').textContent = done;
  } catch (err) {
    stale = true;
    if (saved || [401, 403].includes(err.status)) clear();
    $('status').textContent = saved ? 'Recorded, but refresh did not complete.' : 'Refresh before retrying.';
    $('error').textContent = explain(err);
  } finally {
    busy = false;
    availability();
    $('reload').focus();
  }
}

function form(legend, fields, submit) {
  const fieldset = node('fieldset', node('legend', legend), ...fields);
  const el = node('form', fieldset);
  el.addEventListener('submit', event => { event.preventDefault(); if (!busy && !stale) submit(new FormData(el)); });
  return el;
}

function renderSubmission(s, latest) {
  const e = s.evidence;
  const details = node('details', node('summary', `Submission r${s.revision}${latest ? ' · latest' : ''} · ${s.review ? s.review.verdict : 'not reviewed'}`),
    text('Submitted by ', code(s.submittedBy), ` at ${stamp(s.submittedAt)}`),
    text('Exact submitted head: ', code(e.headSha)),
    e.repository ? text('Reported repository ', code(e.repository.id), ` · PR #${e.repository.pullNumber} · base `, code(e.repository.baseRef),
      ' — merge blocked here. This tuple was supplied with the submission; live provider checks, base, and current provider head are not verified here.') :
      text('Local only — no repository tuple; provider merge is unavailable.'),
    text('Requirements: ', e.requirements.map(id => id).join(', ')),
    node('h4', 'Attached evidence references'), list(e.artifactIds.map(code), 'No attachments.'),
    node('h4', 'Submitter-reported tests'), list(e.tests.map(t => [`${label(t.outcome)} · `, code(t.command), ' · attachment ', code(t.artifactId)]), 'No tests.'),
    node('h4', 'Reported risks'), list(e.risks, 'None reported.'));
  if (s.review) details.append(node('h4', 'Recorded human review'),
    text(`${label(s.review.verdict)} by `, code(s.review.reviewerId), ` at ${stamp(s.review.reviewedAt)}`),
    list(s.review.findings, 'No findings recorded.'));
  details.open = latest;
  return details;
}

function renderCard(c, reviewers) {
  const el = node('article', node('h3', c.title), text(`${label(c.state)} · card revision ${c.revision} · package `, code(c.packageId)),
    ...(c.blockerIds.length ? [text('Open decisions: ', ...c.blockerIds.flatMap((id, i) => [i ? ', ' : '', code(id)]), ' · ', link('Open the decision inbox', '/#mission'))] : []),
    ...c.submissions.map((s, i) => renderSubmission(s, i === 0)));
  el.className = 'panel panel-pad stack';
  el.id = c.id;
  if (!c.awaiting) return el;
  if (reviewers) {
    el.append(text(c.assignments.length ? `Assigned: ${c.assignments.map(a => a.name + (a.eligible ? '' : ' (ineligible)')).join(', ')}` : 'No assigned reviewer.'));
    const candidates = reviewers.filter(r => r.id !== c.submissions[0].submittedBy);
    if (candidates.length) {
      const select = node('select', new Option('Choose an active human reviewer', ''), ...candidates.map(r => new Option(`${r.name} · ${r.id}`, r.id)));
      select.required = true; select.name = 'reviewerId';
      el.append(form('Assign a distinct human', [field('Reviewer', `reviewer-${c.id}`, select), button('Assign reviewer', null, 'submit')],
        fields => mutate(`${project}/cards/${path(c.id)}/assign-review`, { reviewerId: fields.get('reviewerId') }, 'Reviewer assigned.')));
    } else el.append(text('No eligible distinct human has an active device. Enroll a reviewer through Studio first.'));
  }
  if (c.acceptBlockers.length) el.append(list(c.acceptBlockers));
  if (c.pending) {
    const { cardId, ...tuple } = c.pending;
    const findings = node('textarea'); findings.name = 'findings'; findings.maxLength = 16000; findings.rows = 3;
    const verdict = node('select'); verdict.name = 'verdict'; verdict.required = true;
    verdict.append(new Option('Choose verdict', ''), new Option('Request rework', 'rework'));
    if (!c.acceptBlockers.length) verdict.append(new Option(c.submissions[0].evidence.repository ? 'Accept board evidence (no merge)' : 'Accept local work', 'accept'));
    el.append(form('Record your review of this exact head', [text('Evidence digest: ', code(tuple.evidenceDigest)),
      field('Verdict', `verdict-${c.id}`, verdict), field('Findings', `findings-${c.id}`, findings), button('Record review', null, 'submit')], fields => {
      const note = fields.get('findings').trim();
      // Submit the tuple the reviewer actually saw, not a newly fetched head.
      return mutate(`${api}/cards/${path(cardId)}/reviews`, { ...tuple, verdict: fields.get('verdict'), findings: note ? [note] : [] }, 'Human review recorded. No merge was authorized.');
    }));
  } else if (!c.stale) el.append(text('Only a distinct, assigned human can record the review.'));
  return el;
}

function checkboxes(name, options) {
  return options.map(({ id, title }) => {
    const input = node('input'); input.type = 'checkbox'; input.name = name; input.value = id;
    return text(node('label', input, ` ${title}`));
  });
}

function windowForm(w) {
  const start = node('input'); start.type = 'datetime-local'; start.name = 'start';
  const numeric = (name, value, max) => {
    const input = node('input'); input.type = 'number'; input.name = name; input.required = true;
    input.min = '1'; input.max = String(max); input.value = String(value); return input;
  };
  return form('Create bounded local window', [
    text(node('label', 'Start in your local time (blank means now) ', start)),
    text(node('label', 'Duration in minutes ', numeric('duration', 30, 720))),
    text(node('label', 'Maximum new claims ', numeric('claims', 2, 128))),
    node('h3', 'Released batches'), ...checkboxes('batches', w.batches.map(b => ({ id: b.id, title: `Wave ${b.wave} · ${b.cards.map(c => c.title).join(', ')} (${b.id})` }))),
    node('h3', 'Active agent devices'), text('Select up to 32 agents. No agents selected means a manual window, with no agent claims permitted.'),
    ...(w.agents.length ? checkboxes('agents', w.agents.map(a => ({ id: a.id, title: `${a.name} · ${a.id}` }))) : [text('No eligible active agents.')]),
    button('Create local window', null, 'submit'),
  ], fields => {
    const starts = fields.get('start') ? new Date(fields.get('start')).getTime() : Date.now();
    const agentIds = fields.getAll('agents');
    const batchIds = fields.getAll('batches');
    if (!Number.isFinite(starts) || !batchIds.length || batchIds.length > 64 || agentIds.length > 32) {
      $('error').textContent = 'Choose at least one released batch (up to 64), up to 32 agents, and a valid start time.'; return;
    }
    mutate(`${api}/windows`, { startsAt: new Date(starts).toISOString(),
      endsAt: new Date(starts + Number(fields.get('duration')) * 60_000).toISOString(), agentIds, batchIds,
      repositoryIds: [], mergeMode: 'none', maxClaims: Number(fields.get('claims')), policyVersion: w.policyVersion },
    'Local window created. Open its preview to inspect the current runway.');
  });
}

function renderWindows(w) {
  $('windows').hidden = false;
  const current = w.items.find(i => i.current && !['stopped', 'expired'].includes(i.state));
  $('window-controls').replaceChildren(current ? text('A live or paused window already exists. A new window can be created after it expires.') :
    w.policyVersion === null ? text('Local window creation is unavailable under current authority or policy.') :
      w.batches.length ? windowForm(w) : text('Release a batch from the current approved plan in Studio before creating a window.'));
  $('window-list').replaceChildren(...(w.items.length ? w.items.map(i => {
    const el = node('article', node('h3', `Window · ${label(i.state)}${i.current ? ' · current' : ''}`),
      text(`${stamp(i.startsAt)} to ${stamp(i.endsAt)} · revision ${i.revision} · `, code(i.id)),
      text('Batches: ', i.batchIds.join(', ')), node('div', button('Load runway preview', () => report(i.id, 'preview')),
        ' ', button('Load handover', () => report(i.id, 'handover'))));
    if (w.canAuthorize && i.current && ['scheduled', 'active'].includes(i.state)) el.append(button('Pause new claims', () =>
      mutate(`${api}/windows/${path(i.id)}/pause`, { expectedRevision: i.revision }, 'Paused new claims. Existing work can still reconcile.')));
    return el;
  }) : [text('No local windows recorded.')]));
}

function runwayRows(rows) {
  return list(rows.map(row => [row.cardId && document.getElementById(row.cardId) ? link(row.packageId, `#${path(row.cardId)}`) : code(row.packageId),
    ` · ${label(row.availability)} · ${row.effortMinutes ?? 'unknown'}${row.effortMinutes === null ? ' effort' : ' min estimate'}`,
    ...(row.blockedByPackages.length ? [` · Needs: ${row.blockedByPackages.join(', ')}`] : []),
    ...((row.decisionIds.length || row.priorGateDecisionIds.length) ? [` · Decisions: ${[...new Set([...row.decisionIds, ...row.priorGateDecisionIds])].join(', ')}`, ' · ', link('Decision inbox', '/#mission')] : []),
    ...(row.reasons.length ? [` · ${row.reasons.map(label).join('; ')}`] : [])]), 'None recorded.');
}

async function report(id, kind) {
  if (busy || stale) return;
  busy = true; availability();
  const target = $('window-report');
  target.replaceChildren();
  $('status').textContent = 'Loading window report…';
  $('error').textContent = '';
  try {
    const r = await request(`${project}/windows/${path(id)}/${kind}`);
    const w = r.window;
    target.replaceChildren(node('h3', kind === 'preview' ? 'Estimated runway' : 'Handover'),
      text('Window ', code(w.id), ` · ${label(w.status)} · ${w.claims.used} claims used, ${w.claims.remaining} remaining · ${w.maxParallel} max parallel`),
      text(`As of ${stamp(w.asOf)} · revision ${w.revision}${w.watermark ? ` · event position ${w.watermark}` : ''}`));
    if (kind === 'preview') {
      const f = r.forecast;
      if (r.policyIssue) target.append(text(`Policy constraint: ${label(r.policyIssue)}`));
      target.append(text(`${f.estimatedCardCount.min}–${f.estimatedCardCount.max} cards estimated · ${f.confidence} confidence. This is not a guarantee.`),
        text(f.unknownEffortPackageIds.length ? `Unknown durations: ${f.unknownEffortPackageIds.join(', ')}` : 'No unknown durations in this runway.'),
        list(f.assumptions), node('h4', 'Selected work'), runwayRows(r.packages));
    } else {
      target.append(node('h4', 'Recorded claims'), list(r.claims.map(claim => [code(claim.cardId), ` · ${label(claim.status)} · ${stamp(claim.at)} · `, code(claim.actorId),
        ...(claim.evidence ? [' · submitted head ', code(claim.evidence.headSha), ` · ${claim.evidence.checks.map(c => `${label(c.outcome)} (${c.artifactId})`).join(', ')}${claim.evidence.checksTruncated ? ' (partial list)' : ''}`] : [])]), 'No claims recorded.'),
        text(`Local acceptance: ${r.accepted.join(', ') || 'none'} · Failed checks: ${r.failedChecks.join(', ') || 'none'} · Parked, expired or superseded: ${r.stoppedOrParked.join(', ') || 'none'}`),
        node('h4', 'Needs a human'), runwayRows(r.humanNeeds), node('h4', 'Upcoming work'), runwayRows(r.upcoming),
        text('This local handover does not report a verified external merge or reconcile a provider action.'));
    }
    $('status').textContent = 'Loaded window report.';
    target.focus();
  } catch (err) {
    if ([401, 403].includes(err.status)) { stale = true; clear(); }
    $('error').textContent = explain(err);
    $('status').textContent = '';
  } finally { busy = false; availability(); }
}

$('reload').addEventListener('click', refresh);
refresh();
