// rizzforge unified workspace application
// Strict CSP safe: zero inline styles, zero innerHTML, zero web storage.

const app = document.querySelector('#app');
const statusEl = document.querySelector('#status');
const errorEl = document.querySelector('#error');
const feedback = statusEl.parentElement;

const PRIMARY_VIEWS = [
  { id: 'mission', label: 'Mission Control', glyph: 'radar' },
  { id: 'operations', label: 'Operations', glyph: 'pulse' },
  { id: 'studio', label: 'Studio', glyph: 'canvas' },
  { id: 'chat', label: 'Chat with Pi', glyph: 'spark' },
  { id: 'map', label: 'Project map', glyph: 'layers' },
  { id: 'sketch', label: 'Sketch', glyph: 'canvas' },
  { id: 'specification', label: 'Specification', glyph: 'file' },
  { id: 'plan', label: 'Plan & board', glyph: 'layers' },
  { id: 'people', label: 'People & devices', glyph: 'users' },
  { id: 'settings', label: 'Workspace settings', glyph: 'shield' },
];

const MISSION_TABS = [
  { id: 'inbox', label: 'Decision inbox' },
  { id: 'reviews', label: 'Reviews' },
  { id: 'windows', label: 'Work windows & handover' },
  { id: 'merges', label: 'Merge & provider status' },
];

const ARTIFACT_TYPES = [
  ['note', 'Source note'],
  ['requirement', 'Requirement'],
  ['acceptance', 'Acceptance criterion'],
  ['work_package', 'Work package'],
];

const RELATION_SPECS = new Map([
  ['derived_from', { label: 'derived from', from: 'requirement', to: 'note', help: 'Requirement derived from a source note' }],
  ['verifies', { label: 'verifies', from: 'acceptance', to: 'requirement', help: 'Acceptance criterion verifies a requirement' }],
  ['implements', { label: 'implements', from: 'work_package', to: 'requirement', help: 'Work package implements a requirement' }],
  ['depends_on', { label: 'depends on', from: 'work_package', to: 'work_package', help: 'Dependent work package waits for prerequisite package' }],
  ['decorative', { label: 'decorative', from: null, to: null, help: 'Visual note only — never creates a planning dependency' }],
]);

const ROLE_DESCRIPTIONS = {
  human_device: {
    director: 'Approve specs, edit graph, release waves, answer decisions, review work, authorize windows',
    contributor: 'Read workspace, edit notes & drafts, comment, request decisions',
    reviewer: 'Read workspace, comment, request decisions, review assigned submissions',
    observer: 'Read-only access to workspace, drafts, plans, and board',
  },
  agent_device: {
    implementer: 'Claim ready cards, checkpoint, submit evidence — cannot approve specs, release waves, or review',
    contributor: 'Claim ready cards, checkpoint, submit evidence, comment, request decisions',
    reviewer: 'Read workspace, comment, review assigned cards (cannot self-review or dispatch merges)',
    planner: 'Read workspace, comment, request decisions — cannot claim cards or release waves',
    observer: 'Read-only API & briefing access',
  },
};

const ICONS = {
  brand: 'M12 2 21 7v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10',
  canvas: 'M4 4h6v6H4z M14 4h6v6h-6z M14 14h6v6h-6z M7 10v7h7 M10 7h4',
  file: 'M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6',
  layers: 'M12 3 3 8l9 5 9-5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  radar: 'M12 3a9 9 0 1 0 9 9 M12 7a5 5 0 1 0 5 5 M12 12l7-7',
  pulse: 'M2 12h4l2-7 4 14 2-7h8',
  users: 'M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1 M9 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M22 19v-1a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75',
  plus: 'M12 5v14M5 12h14',
  refresh: 'M20 11a8 8 0 1 0-2 6 M20 4v7h-7',
  copy: 'M9 9h10v10H9z M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1',
  check: 'M5 12l5 5L19 7',
  warn: 'M12 3 2 20h20z M12 9v5 M12 17h.01',
  shield: 'M12 3 4 6v6c0 5 4 8 8 9 4-1 8-4 8-9V6z M9 12l2 2 4-4',
  pause: 'M8 5h3v14H8z M13 5h3v14h-3z',
  spark: 'M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z',
  arrow: 'M4 12h15m-6-6 6 6-6 6',
  link: 'M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1.5 1.5 M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1.5-1.5',
  edit: 'M12 20h9 M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20 M12 6v6l4 2',
  external: 'M14 3h7v7 M10 14 21 3 M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5',
};

// DOM builders (strictly safe textContent / createElement)
const el = (tag, cls, ...children) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.append(...children.flat(Infinity).filter(x => x !== null && x !== undefined && x !== false));
  return node;
};
const svgEl = (tag, attrs) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
};
const icon = name => {
  const svg = svgEl('svg', { class: 'icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  svg.append(svgEl('path', { d: ICONS[name] || ICONS.file }));
  return svg;
};
const btn = (label, onClick, cls = '', glyph) => {
  const b = el('button', `btn ${cls}`.trim(), glyph && icon(glyph), label);
  b.type = 'button';
  if (onClick) b.addEventListener('click', onClick);
  return b;
};
const badge = (label, tone = '', glyph) => el('span', `badge ${tone ? `badge-${tone}` : ''}`.trim(), glyph && icon(glyph), label);
const muted = text => el('p', 'muted', text);
const mono = text => el('code', 'mono', String(text ?? ''));
const arr = v => (Array.isArray(v) ? v : []);
const readable = s => String(s ?? '').replace(/[_-]/g, ' ');
const pathId = v => encodeURIComponent(String(v));
const stamp = iso => {
  if (!iso) return 'Unknown time';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};
const field = (labelText, control, hintText) => el('label', 'field', el('span', '', labelText), hintText && el('span', 'field-hint', hintText), control);
const navAnchor = (href, label, cls = '') => { const a = el('a', cls, label); a.href = href; return a; };
const disclosure = (summary, ...children) => el('details', 'disclosure', el('summary', '', summary), ...children);
const codeBlock = value => el('pre', 'code-block mono', typeof value === 'string' ? value : JSON.stringify(value, null, 2));

function copyRow(label, value) {
  const copyBtn = btn('Copy', async () => {
    try {
      await navigator.clipboard.writeText(String(value));
      announce(`Copied ${label.toLowerCase()}.`);
    } catch {
      announce('', `Could not copy ${label.toLowerCase()} automatically; select the text to copy.`);
    }
  }, 'btn-sm btn-quiet', 'copy');
  copyBtn.setAttribute('aria-label', `Copy ${label}`);
  return el('div', 'copy-field',
    el('span', 'label-caps', label),
    el('div', 'copy-row', mono(value || 'Not available'), value && copyBtn));
}

function summaryList(rows) {
  const dl = el('dl', 'summary-list');
  for (const [k, v] of rows.filter(Boolean)) {
    dl.append(el('div', 'summary-row', el('dt', '', k), el('dd', '', v)));
  }
  return dl;
}

// Application state
let session = null;
let projects = [];
let projectId = null;
let model = null;
let inbox = null;        // GET /internal/projects/:id/decision-inbox
let missionData = null;  // GET /internal/projects/:id/mission
let peopleData = null;   // Owner: welcome-packet, invitations, attempts, devices
let windowReport = null; // { windowId, kind, data }
let selectedId = null;
let inspectorTab = 'details'; // 'details' | 'history'
let studioSubView = 'canvas'; // 'canvas' | 'relationships'
let invitePurpose = 'human_device';
let oneTimeDelivery = null;   // { note, material, timer }
let busy = false;
let needsRefresh = false;
let remoteUpdateNotice = false;
let offline = typeof navigator !== 'undefined' && navigator.onLine === false;
let graphObserver = null;
let snapshotCache = new Map();
let navEpoch = 0;
let pi = newPiState();

// Resilient authenticated event sync (snapshot + cursor + Rizzforge-Event-History)
const EVENT_BACKOFF_MS = [500, 1000, 2000, 4000, 8000, 10000];
const DECIMAL_SEQ_RE = /^(0|[1-9]\d{0,18})$/;
const HISTORY_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MAX_SEQ_BIGINT = 9223372036854775807n;

const eventSync = {
  status: 'idle',          // 'idle' | 'connecting' | 'live' | 'reconnecting' | 'resyncing' | 'auth_required' | 'unavailable'
  projectId: null,
  cursor: null,            // decimal string watermark ("0", "12", ...)
  history: null,           // Rizzforge-Event-History header bound to cursor
  lastEventType: null,
  lastEventAt: null,
  lastResyncAt: null,
  lastResyncReason: null,  // 'initial' | 'resync_required' | 'history_changed' | 'manual'
  reconnectAttempt: 0,
  nextRetryMs: 0,
  lastErrorCode: null,
  lastRequestId: null,
  lastErrorMessage: null,
  controller: null,
  retryTimer: null,
  refreshTimer: null,
  epoch: 0,
  resyncInFlight: null,
  pendingLiveRender: false,
};

// Authoritative provider merge intents retrieved via GET /api/v1/projects/:id/merge-intents/:intentId
const mergeIntents = new Map();
const pendingIntents = new Map();
let refreshRunning = null;
let pendingEvent = null;
let projectionQueue = Promise.resolve();

// In-memory draft preservation across recoverable errors, disconnects & fresh review checks
const decisionDrafts = new Map();
const reviewDrafts = new Map();

const localPath = suffix => `/internal/projects/${pathId(projectId)}/${suffix}`;
const apiPath = suffix => `/api/v1/projects/${pathId(projectId)}/${suffix}`;

function isValidWatermark(v) {
  return typeof v === 'string' && DECIMAL_SEQ_RE.test(v) && BigInt(v) <= MAX_SEQ_BIGINT;
}

function announce(ok = '', err = '') {
  statusEl.textContent = ok;
  errorEl.textContent = err;
}

function getAuthority() {
  if (model?.authority) return model.authority;
  const actor = session?.actor || {};
  const scopes = arr(actor.scopes);
  const has = s => !scopes.length ? actor.role === 'owner' : scopes.includes(s);
  const human = !actor.actorType || actor.actorType === 'human';
  const lead = human && ['owner', 'director'].includes(actor.role);
  return {
    role: actor.role || 'member',
    actorType: actor.actorType || 'human',
    actorId: actor.actorId || '',
    canEditNotes: human && ['owner', 'director', 'contributor'].includes(actor.role),
    canEditGraph: lead && has('plan:edit'),
    canApplyProposal: has('proposal:apply'),
    canApproveSpec: has('spec:approve'),
    canCompilePlan: has('plan:edit'),
    canReleaseBatch: lead && has('batch:release'),
    canRetireWork: lead && has('batch:release'),
    canReview: human && ['owner', 'director', 'reviewer'].includes(actor.role) && has('card:review'),
    canAuthorizeWindow: lead && has('window:authorize') && has('batch:release'),
    canManagePeople: human && actor.role === 'owner',
  };
}

function getCapabilities() {
  return model?.capabilities || {
    workspace: 'live',
    pi: 'fixture',
    githubMergeBroker: 'disabled',
    tailcat: 'disabled',
  };
}

function friendlyError(status, code, data) {
  const map = {
    project_not_empty: 'The Night garden synthetic demo can only be loaded into an empty project.',
    no_work_packages: 'Add at least one work package in Studio and approve the specification before compiling a plan.',
    approval_required: 'Approve the current specification baseline before compiling a plan.',
    scope_required: 'Your current session does not have permission for this action.',
    forbidden: 'Your session or role is not authorized for this action.',
    stale_revision: 'The project changed since this view loaded. Refresh to review the latest revision before retrying.',
    revision_conflict: 'This record changed on the server. Refresh to review the latest revision; your draft is preserved.',
    submission_mismatch: 'A newer submission or evidence head replaced what you reviewed. Refresh and review the current head before submitting.',
    evidence_changed: 'A submitted evidence attachment changed after submission. Request rework or ask for a fresh submission.',
    verification_incomplete: 'All submitted tests must pass before local acceptance.',
    decision_pending: 'Resolve the blocking decision first before accepting or claiming.',
    wave_blocked: 'Earlier wave cards or gates are not settled yet.',
    prior_work_reserved: 'Retire or settle active/parked reservations from the superseded plan before releasing this plan.',
    dependency_cycle: 'That dependency would create a cycle. Choose a different prerequisite.',
    duplicate_edge: 'That relationship already exists.',
    invalid_edge_endpoints: 'Choose two distinct artifacts whose types match the selected relation.',
    window_already_configured: 'An active or paused authorization window already exists.',
    window_transition_denied: 'This window can no longer change state. Refresh to check its latest status.',
    ineligible_window_agent: 'One of the selected agents is no longer active or eligible.',
    not_found: 'The requested project, artifact, card, or actor is no longer available.',
    invalid_snooze_until: 'Choose a future snooze time.',
    snooze_not_due: 'This decision is not due to reopen yet.',
    plan_not_superseded: 'Only reservations from a superseded plan can be retired.',
    resync_required: 'The event cursor or API history expired. Replacing the stale snapshot and refreshing workspace views.',
    invalid_cursor: 'The event stream cursor was rejected. Replacing the snapshot before resuming.',
    capability_unavailable: 'This capability is disabled in the self-hosted local preview.',
    enrollment_not_approvable: 'This pending enrollment can no longer be approved — after a workspace ownership change, issue a fresh invitation from the current owner.',
    invalid_activation_grant: 'This activation receipt is no longer valid — request a fresh invitation from the current owner.',
  };
  if (status === 401) return 'Your session expired or was revoked. Open pairing or owner recovery to sign in again.';
  if (map[code]) return map[code];
  const joined = [data?.title, data?.detail || (code && readable(code))].filter(x => typeof x === 'string').join(' — ');
  return joined || (status ? `Request failed (HTTP ${status}).` : 'Network connection failed. Check that the local server is running and try again.');
}

function errorTag(code, requestId) {
  const parts = [];
  if (code) parts.push(`code: ${code}`);
  if (requestId) parts.push(`request: ${requestId}`);
  return parts.length ? ` (${parts.join(' · ')})` : '';
}

async function request(path, body, { idempotencyKey, sanitized = false, signal } = {}) {
  const epoch = eventSync.epoch;
  const headers = { Accept: 'application/json' };
  const opts = { headers, cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal };
  if (body !== undefined) {
    opts.method = 'POST';
    headers['Content-Type'] = 'application/json';
    headers['Idempotency-Key'] = idempotencyKey || crypto.randomUUID();
    if (session?.csrf) headers['x-csrf-token'] = session.csrf;
    opts.body = JSON.stringify(body);
    if (sanitized) body = undefined;
  }
  let res;
  try {
    const pending = fetch(path, opts);
    if (sanitized) delete opts.body;
    res = await pending;
  } catch {
    const err = new Error('Network connection failed. Your draft is preserved; retry when online.');
    err.status = 0;
    err.code = 'network_error';
    throw err;
  }
  const data = await res.json().catch(() => null);
  if (epoch !== eventSync.epoch) throw new Error('Workspace changed during the request.');
  if (!res.ok) {
    const code = typeof data?.code === 'string' && (!sanitized || PI_ERROR_MESSAGES.has(data.code)) ? data.code : '';
    const requestId = typeof data?.requestId === 'string' && (!sanitized || /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(data.requestId)) ? data.requestId : null;
    const err = new Error(sanitized ? piHttpError(res.status, code) : friendlyError(res.status, code, data));
    err.status = res.status;
    err.code = code;
    err.requestId = requestId;
    if (res.status === 401 && projectId) forgetWorkspace(err);
    throw err;
  }
  return data;
}

function loadAllData(options = {}) {
  const epoch = eventSync.epoch;
  const next = projectionQueue.then(() => {
    if (epoch !== eventSync.epoch) throw new Error('Workspace changed during refresh.');
    return readProjections(options);
  });
  projectionQueue = next.catch(() => {});
  return next;
}

async function readProjections({ includePeople = false, refreshOpenReport = true } = {}) {
  const nextModel = await request(localPath('view'));
  if (nextModel.project?.id !== projectId || (session?.actor?.actorId && nextModel.authority?.actorId !== session.actor.actorId)) {
    forgetWorkspace({code:'scope_changed'});
    throw new Error('Workspace identity changed. Reopen the workspace.');
  }
  model = nextModel;
  scheduleGoPlan();
  if (!canManagePi()) clearPiSecret();
  needsRefresh = false;
  remoteUpdateNotice = false;
  if (!arr(model.artifacts).some(a => a.id === selectedId)) {
    selectedId = arr(model.artifacts)[0]?.id ?? null;
  }
  const auth = getAuthority();
  const [inboxRes, missionRes] = await Promise.all([
    request(localPath('decision-inbox')).catch(err => (err.status === 404 || err.status === 403 ? null : Promise.reject(err))),
    (auth.canReview || auth.canAuthorizeWindow || auth.role === 'owner' || auth.role === 'director')
      ? request(localPath('mission')).catch(err => (err.status === 404 || err.status === 403 ? null : Promise.reject(err)))
      : Promise.resolve(null),
  ]);
  inbox = inboxRes;
  missionData = missionRes;

  if (refreshOpenReport && windowReport?.windowId) {
    try {
      const data = await request(localPath(`windows/${pathId(windowReport.windowId)}/${windowReport.kind}`));
      windowReport = { ...windowReport, data };
    } catch (err) {
      if (err.status === 404 || err.status === 403) windowReport = null;
    }
  }

  // Reconcile preserved drafts against fresh server revisions, evidence, and authority
  const newlyFlagged = reconcileDrafts();

  if ((includePeople || currentRoute().view === 'people') && auth.canManagePeople) {
    await loadPeopleData();
  }
  return { newlyFlagged };
}

async function loadPeopleData() {
  try {
    const [packet, invitations, attempts, devices] = await Promise.all([
      request('/internal/welcome-packet'),
      request('/internal/invitations'),
      request('/internal/enrollment-attempts'),
      request('/internal/devices'),
    ]);
    peopleData = { packet, invitations: arr(invitations.items), attempts: arr(attempts.items), devices: arr(devices.items), error: null };
  } catch (err) {
    peopleData = { packet: null, invitations: [], attempts: [], devices: [], error: `${err.message}${errorTag(err.code, err.requestId)}` };
  }
}

function decisionAuthoritySig(item, auth) {
  const r = item.decision?.request || {};
  const scopes = responseScopesFor(item);
  return JSON.stringify([auth.role, auth.actorId, canActOnDecision(item, auth, scopes), item.canSnooze !== false,
    Boolean(item.canAnswerArtifact), r.ownerRole, scopes]);
}

function decisionEvidenceSig(item) {
  const ids = arr(item.decision?.request?.evidenceIds);
  return ids.map(eid => {
    const art = arr(model?.artifacts).find(a => a.id === eid);
    return art ? `${eid}@r${art.revision}:${artifactText(art).length}` : `${eid}@missing`;
  }).join(',');
}

function decisionFingerprint(item, auth) {
  const d = item.decision;
  const r = d.request || {};
  const blockers = arr(item.blockingCardIds?.length ? item.blockingCardIds : r.blockingCardIds);
  const evidenceSig = decisionEvidenceSig(item);
  const authoritySig = decisionAuthoritySig(item, auth);
  return {
    revision: d.revision,
    state: d.state,
    evidenceSig,
    authoritySig,
    full: JSON.stringify([d.revision, d.state, blockers, r.title, r.context, r.affected, r.recommendationId,
      arr(r.options).map(o => [o.id, o.label, o.consequence]), evidenceSig, authoritySig]),
  };
}

function reviewFingerprint(card, auth) {
  const latest = card.submissions?.[0];
  const latestHead = card.pending?.headSha ?? latest?.evidence?.headSha ?? '';
  const latestRev = card.pending?.expectedRevision ?? card.revision;
  const latestDigest = card.pending?.evidenceDigest ?? '';
  const testsSig = arr(latest?.evidence?.tests).map(t => `${t.command}:${t.outcome}:${t.artifactId}`).join(',');
  const blockersSig = arr(card.acceptBlockers).join('|');
  const evidenceSig = `${latestDigest}||${testsSig}||${blockersSig}`;
  const authoritySig = `${auth.role}|${auth.actorId}|${auth.canReview}|${Boolean(card.pending)}|${card.reviewReason || ''}`;
  return {
    headSha: latestHead,
    revision: latestRev,
    evidenceDigest: latestDigest,
    evidenceSig,
    authoritySig,
    full: `${latestHead}||${latestRev}||${evidenceSig}||${authoritySig}`,
  };
}

function reconcileDrafts() {
  const auth = getAuthority();
  const decisions = allDecisions();
  const newlyFlagged = [];

  for (const [id, draft] of decisionDrafts.entries()) {
    const item = decisions.find(d => d.decision.id === id);
    if (!item || item.decision.state === 'answered') {
      draft.confirmation?.dialog.close();
      decisionDrafts.delete(id);
      continue;
    }
    const fp = decisionFingerprint(item, auth);
    if (draft.confirmation && draft.confirmation.fingerprint !== fp.full) draft.confirmation.dialog.close();
    if (!draft.dirty) {
      draft.choiceId = item.decision.request?.recommendationId || '';
      draft.seenRevision = fp.revision;
      draft.seenState = fp.state;
      draft.seenEvidenceSig = fp.evidenceSig;
      draft.seenAuthoritySig = fp.authoritySig;
      draft.seenFingerprint = fp.full;
      continue;
    }
    if (fp.full !== (draft.observedFingerprint ?? draft.seenFingerprint)) {
      draft.observedFingerprint = fp.full;
      draft.acknowledgedFingerprint = null;
      const reasons = [];
      if (draft.seenRevision != null && fp.revision !== draft.seenRevision) {
        reasons.push(`Revision changed from rev ${draft.seenRevision} to rev ${fp.revision}`);
      } else if (draft.seenState && fp.state !== draft.seenState) {
        reasons.push(`Decision state changed from ${readable(draft.seenState)} to ${readable(fp.state)}`);
      }
      if (draft.seenEvidenceSig !== undefined && fp.evidenceSig !== draft.seenEvidenceSig) {
        reasons.push('Referenced evidence changed');
      }
      if (draft.seenAuthoritySig !== undefined && fp.authoritySig !== draft.seenAuthoritySig) {
        reasons.push('Your authorization or response scope changed');
      }
      if (!reasons.length) reasons.push('Decision details or options changed');
      const wasRequired = draft.requiresFreshReview;
      draft.requiresFreshReview = true;
      draft.freshConfirmed = false;
      draft.changeSummary = `${reasons.join('; ')}.`;
      if (!wasRequired) newlyFlagged.push(`decision ${id}`);
    }
  }

  const reviewCards = arr(missionData?.cards);
  for (const [cardId, draft] of reviewDrafts.entries()) {
    const card = reviewCards.find(c => c.id === cardId);
    if (!card && draft.dirty) {
      // The authenticated project remains accessible, but a local assignment
      // can disappear. Keep only the user's unsent response, never a usable
      // authorization. A later assignment requires confirmation even at H.
      draft.observedFingerprint = 'not-assigned';
      draft.requiresFreshReview = true;
      draft.freshConfirmed = false;
      draft.acknowledgedFingerprint = null;
      draft.changeSummary = 'Your review assignment changed.';
      continue;
    }
    if (!card || (!card.awaiting && !draft.dirty)) {
      reviewDrafts.delete(cardId);
      continue;
    }
    const fp = reviewFingerprint(card, auth);
    if (!draft.dirty) {
      draft.seenHeadSha = fp.headSha;
      draft.seenRevision = fp.revision;
      draft.seenEvidenceDigest = fp.evidenceDigest;
      draft.seenEvidenceSig = fp.evidenceSig;
      draft.seenAuthoritySig = fp.authoritySig;
      draft.seenFingerprint = fp.full;
      continue;
    }
    if (fp.full !== (draft.observedFingerprint ?? draft.seenFingerprint)) {
      draft.observedFingerprint = fp.full;
      draft.acknowledgedFingerprint = null;
      const reasons = [];
      if (draft.seenHeadSha && fp.headSha && draft.seenHeadSha !== fp.headSha) {
        reasons.push(`Submitted head changed from ${draft.seenHeadSha.slice(0, 10)}… to ${fp.headSha.slice(0, 10)}…`);
      }
      if (draft.seenRevision != null && fp.revision !== draft.seenRevision) {
        reasons.push(`Card revision changed from rev ${draft.seenRevision} to rev ${fp.revision}`);
      }
      if (draft.seenEvidenceSig !== undefined && fp.evidenceSig !== draft.seenEvidenceSig) {
        reasons.push('Submitted evidence digest or check provenance changed');
      }
      if (draft.seenAuthoritySig !== undefined && fp.authoritySig !== draft.seenAuthoritySig) {
        reasons.push('Your review authority or assignment changed');
      }
      if (!reasons.length) reasons.push('Submission state changed');
      const wasRequired = draft.requiresFreshReview;
      draft.requiresFreshReview = true;
      draft.freshConfirmed = false;
      draft.changeSummary = `${reasons.join('; ')}.`;
      if (!wasRequired) newlyFlagged.push(`review ${card.title}`);
    }
  }

  return newlyFlagged;
}

// ---------- RESILIENT EVENT SNAPSHOT, CURSOR & STREAM ENGINE ----------

function stopEventSync({ resetPi = true } = {}) {
  clearTimeout(pi.plan?.timer);
  pi.plan?.controller?.abort();
  if (resetPi) {
    clearPiSecret();
    clearTimeout(pi.timer);
    pi = newPiState();
  }
  eventSync.epoch++;
  eventSync.resyncInFlight = null;
  eventSync.pendingLiveRender = false;
  refreshRunning = null;
  pendingIntents.clear();
  pendingEvent = null;
  if (eventSync.retryTimer) { clearTimeout(eventSync.retryTimer); eventSync.retryTimer = null; }
  if (eventSync.refreshTimer) { clearTimeout(eventSync.refreshTimer); eventSync.refreshTimer = null; }
  if (eventSync.controller) {
    try { eventSync.controller.abort(); } catch { /* ignore */ }
    eventSync.controller = null;
  }
}

function forgetWorkspace(err) {
  leaveIsland(true);
  stopEventSync();
  clearOneTimeDelivery();
  for (const dlg of document.querySelectorAll('dialog')) dlg.remove();
  decisionDrafts.clear(); reviewDrafts.clear(); mergeIntents.clear(); snapshotCache.clear();
  graphObserver?.disconnect(); graphObserver = null;
  session = projectId = model = inbox = missionData = windowReport = peopleData = selectedId = null;
  projects = [];
  Object.assign(eventSync, {status:'auth_required', history:null, cursor:null, projectId:null, pendingLiveRender:false});
  announce('', 'Live updates stopped. Sign in to open the workspace again.' + errorTag(err.code, err.requestId));
  renderGate('Session required', 'Your session expired, was revoked, or changed identity. Private workspace data was cleared.', true);
}

function applyEventSnapshot(snapshot, history, reason) {
  if (!snapshot || snapshot.projectId !== projectId || snapshot.workspaceId !== session?.actor?.workspaceId || !HISTORY_RE.test(history) || !isValidWatermark(snapshot.sequence) ||
      !Array.isArray(snapshot.cards) || !Array.isArray(snapshot.decisions)) {
    throw new Error('Invalid event snapshot received from server.');
  }
  eventSync.projectId = projectId;
  eventSync.history = history;
  eventSync.lastResyncAt = new Date().toISOString();
  eventSync.lastResyncReason = reason;
  if (model) {
    model.cards = snapshot.cards;
    model.decisions = snapshot.decisions;
    model.watermark = snapshot.sequence;
  }
  snapshotCache.clear();
  eventSync.cursor = snapshot.sequence;
}

async function fetchEventSnapshot({ expectedHistory } = {}) {
  const headers = { Accept: 'application/json' };
  if (expectedHistory) headers['Rizzforge-Event-History'] = expectedHistory;
  const res = await fetch(apiPath('event-snapshot'), {
    headers,
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const code = typeof data?.code === 'string' ? data.code : '';
    const requestId = typeof data?.requestId === 'string' ? data.requestId : null;
    const err = new Error(friendlyError(res.status, code, data));
    err.status = res.status;
    err.code = code;
    err.requestId = requestId;
    throw err;
  }
  const history = res.headers.get('Rizzforge-Event-History') || null;
  return { snapshot: data, history };
}

async function fetchAuthoritativeMergeIntent(intentId, eventSequence = null) {
  if (!projectId || !intentId) return null;
  const epoch = eventSync.epoch;
  try {
    const data = await request(apiPath(`merge-intents/${pathId(intentId)}`));
    if (epoch !== eventSync.epoch) return null;
    const record = {
      id: data.id,
      revision: data.revision,
      state: data.state,
      target: data.target,
      fetchedAt: new Date().toISOString(),
      eventSequence,
      status: 200,
      errorCode: null,
      requestId: null,
      errorMessage: null,
    };
    mergeIntents.set(data.id, record);
    return record;
  } catch (err) {
    if (epoch !== eventSync.epoch) return null;
    const record = {
      id: intentId,
      revision: null,
      state: null,
      target: null,
      fetchedAt: new Date().toISOString(),
      eventSequence,
      status: err.status || 0,
      errorCode: err.code || 'lookup_failed',
      requestId: err.requestId || null,
      errorMessage: err.message,
    };
    mergeIntents.set(intentId, record);
    return record;
  }
}

function captureDraftFocus() {
  const active = document.activeElement;
  if (!active || !active.dataset?.draftField) return null;
  const info = { field: active.dataset.draftField };
  if (typeof active.selectionStart === 'number') {
    info.start = active.selectionStart;
    info.end = active.selectionEnd;
  }
  return info;
}

function restoreDraftFocus(saved) {
  if (!saved?.field) return;
  const target = document.querySelector(`[data-draft-field="${CSS.escape(saved.field)}"]`);
  if (!target) return;
  target.focus({ preventScroll: true });
  if (typeof saved.start === 'number' && typeof target.setSelectionRange === 'function') {
    try { target.setSelectionRange(saved.start, saved.end ?? saved.start); } catch { /* ignore */ }
  }
}

function renderPreservingDraftFocus({ forcePiStudio = false } = {}) {
  if (document.querySelector('dialog[open]')) {
    eventSync.pendingLiveRender = true;
    renderTopBanner();
    updateConnectionChip();
    return;
  }
  if (studioIsland && studioIsland.key === islandKey(currentRoute().view)) {
    studioIsland.refresh();renderTopBanner();updateConnectionChip();return;
  }
  // Background projections must not tear down the settings editor or an in-use Pi form.
  if (canManagePi() && ((currentRoute().view === 'settings' && document.querySelector('#pi-settings')) ||
      (!forcePiStudio && (document.activeElement?.closest('#pi-studio') || document.querySelector('#pi-studio form[data-edited]'))))) {
    renderTopBanner();
    updateConnectionChip();
    updatePiStudio();
    return;
  }
  eventSync.pendingLiveRender = false;
  const saved = captureDraftFocus();
  render();
  restoreDraftFocus(saved);
}

async function performFullResync(reason, { errorCode = null, requestId = null, epoch = eventSync.epoch } = {}) {
  if (!projectId || epoch !== eventSync.epoch || eventSync.resyncInFlight) return;
  eventSync.resyncInFlight = epoch;
  if (eventSync.retryTimer) { clearTimeout(eventSync.retryTimer); eventSync.retryTimer = null; }
  if (eventSync.refreshTimer) { clearTimeout(eventSync.refreshTimer); eventSync.refreshTimer = null; }
  if (eventSync.controller) {
    try { eventSync.controller.abort(); } catch { /* ignore */ }
    eventSync.controller = null;
  }

  eventSync.status = 'resyncing';
  eventSync.lastResyncReason = reason;
  eventSync.lastErrorCode = errorCode;
  eventSync.lastRequestId = requestId;
  renderTopBanner();
  updateConnectionChip();
  if (reason === 'resync_required' || reason === 'history_changed') {
    announce(`Event history or cursor expired${errorTag(errorCode, requestId)}. Replacing stale snapshot and refreshing workspace…`);
  }

  try {
    // 1. Re-verify session & authority so role/scope changes or revocation (401) are caught immediately
    const freshSession = await request('/internal/session').catch(err => {
      if (err.status === 401) return { authenticated: false, _err: err };
      throw err;
    });
    if (epoch !== eventSync.epoch) return;
    if (!freshSession?.csrf || freshSession.authenticated === false) {
      forgetWorkspace(freshSession?._err || {code:'authentication_required'});
      return;
    }
    if (['workspaceId','projectId','actorId','deviceId'].some(k => freshSession.actor?.[k] !== session?.actor?.[k])) {
      forgetWorkspace({code:'scope_changed'});
      return;
    }
    session = freshSession;

    // 2. Fetch fresh authoritative event snapshot (no stale Rizzforge-Event-History header)
    const { snapshot, history } = await fetchEventSnapshot();
    if (epoch !== eventSync.epoch) return;
    applyEventSnapshot(snapshot, history, reason);

    // 3. Invalidate cached snapshots & refresh affected views + tracked merge intents
    snapshotCache.clear();
    const { newlyFlagged } = await loadAllData({ refreshOpenReport: true });
    if (epoch !== eventSync.epoch) return;
    if (mergeIntents.size) {
      await Promise.all([...mergeIntents.keys()].map(id => fetchAuthoritativeMergeIntent(id, eventSync.cursor)));
    }
    if (epoch !== eventSync.epoch) return;

    eventSync.reconnectAttempt = 0;
    eventSync.nextRetryMs = 0;
    eventSync.lastErrorCode = null;
    eventSync.lastRequestId = null;
    eventSync.lastErrorMessage = null;
    needsRefresh = false;
    remoteUpdateNotice = false;

    renderPreservingDraftFocus();
    if (newlyFlagged.length) {
      announce('', `Workspace resynchronized, but ${newlyFlagged.join(', ')} changed. Fresh review is required before submitting.`);
    } else {
      announce('Workspace resynchronized from a fresh event snapshot.');
    }
  } catch (err) {
    if (epoch !== eventSync.epoch) return;
    if (err.status === 401) {
      forgetWorkspace(err);
      return;
    }
    if (err.status === 403 || err.status === 404) {
      // Per contract: never switch projects on 404
      eventSync.status = 'unavailable';
      eventSync.lastErrorCode = err.code || (err.status === 404 ? 'not_found' : 'forbidden');
      eventSync.lastRequestId = err.requestId || null;
      eventSync.lastErrorMessage = err.message;
      renderTopBanner();
      updateConnectionChip();
      return;
    }
    scheduleReconnect(epoch, {
      reason: 'resync_failed',
      errorCode: err.code || 'network_error',
      requestId: err.requestId || null,
      message: err.message,
      needsSnapshotResync: true,
    });
    return;
  } finally {
    if (epoch === eventSync.epoch) eventSync.resyncInFlight = null;
  }

  if (epoch === eventSync.epoch && eventSync.status !== 'auth_required' && eventSync.status !== 'unavailable') {
    openEventStream(epoch);
  }
}

function scheduleReconnect(epoch, { reason = 'disconnected', errorCode = null, requestId = null, message = null, needsSnapshotResync = false } = {}) {
  if (epoch !== eventSync.epoch) return;
  const wasLiveOrConnecting = eventSync.status === 'live' || eventSync.status === 'connecting';
  eventSync.status = 'reconnecting';
  eventSync.lastErrorCode = errorCode;
  eventSync.lastRequestId = requestId;
  eventSync.lastErrorMessage = message;
  const delayMs = EVENT_BACKOFF_MS[Math.min(eventSync.reconnectAttempt, EVENT_BACKOFF_MS.length - 1)];
  eventSync.reconnectAttempt++;
  eventSync.nextRetryMs = delayMs;
  renderTopBanner();
  updateConnectionChip();
  if (wasLiveOrConnecting) {
    announce('', `Live updates interrupted${errorTag(errorCode, requestId)}. Reconnecting automatically; unsent drafts are preserved.`);
  }
  if (eventSync.retryTimer) clearTimeout(eventSync.retryTimer);
  eventSync.retryTimer = setTimeout(() => {
    eventSync.retryTimer = null;
    if (epoch !== eventSync.epoch || offline) return;
    if (needsSnapshotResync || !eventSync.cursor) {
      performFullResync(reason === 'resync_failed' ? 'resync_required' : 'reconnect', { epoch });
    } else {
      openEventStream(epoch);
    }
  }, delayMs);
}

async function readSseFrames(body, onFrame, signal) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let frame = { data: [] };
  let line = '';
  let skipLF = false;

  const processLine = current => {
    if (current === '') {
      if (frame.data.length) onFrame(frame);
      frame = { data: [] };
      return;
    }
    if (current.startsWith(':')) return; // heartbeat or comment
    const colon = current.indexOf(':');
    const field = colon === -1 ? current : current.slice(0, colon);
    const value = colon === -1 ? '' : current.slice(colon + 1).replace(/^ /, '');
    if (field === 'data') frame.data.push(value);
    else if (field === 'id') frame.id = value;
    else if (field === 'event') frame.event = value;
  };

  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (let i = 0; i < chunk.length; i++) {
        const ch = chunk[i];
        if (skipLF) {
          skipLF = false;
          if (ch === '\n') continue;
        }
        if (ch !== '\r' && ch !== '\n') {
          line += ch;
          continue;
        }
        skipLF = ch === '\r';
        processLine(line);
        line = '';
      }
    }
  } finally {
    try { await reader.cancel(); } catch { /* ignore */ }
  }
}

function scheduleLiveProjectionRefresh(event, epoch) {
  if (epoch !== eventSync.epoch) return;
  pendingEvent = event;
  if (event.type === 'merge.changed' && event.subjectId) pendingIntents.set(event.subjectId, event.sequence);
  if (eventSync.refreshTimer || refreshRunning) return;
  eventSync.refreshTimer = setTimeout(async () => {
    eventSync.refreshTimer = null;
    if (epoch !== eventSync.epoch) return;
    if (busy || eventSync.resyncInFlight) { scheduleLiveProjectionRefresh(pendingEvent, epoch); return; }
    refreshRunning = epoch;
    const latest = pendingEvent;
    pendingEvent = null;
    try {
      const dirty = [...pendingIntents];
      pendingIntents.clear();
      for (const [id, seq] of dirty) await fetchAuthoritativeMergeIntent(id, seq);
      if (epoch !== eventSync.epoch) return;
      const { newlyFlagged } = await loadAllData({ refreshOpenReport: true });
      if (epoch !== eventSync.epoch) return;
      renderPreservingDraftFocus();
      if (newlyFlagged.length) {
        announce('', `Live update received (${readable(latest.type)}): ${newlyFlagged.join(', ')} changed — fresh review required before submitting.`);
      } else {
        announce(`Live update applied (${readable(latest.type)}).`);
      }
    } catch (err) {
      if (epoch !== eventSync.epoch) return;
      if (err.status === 401) {
        forgetWorkspace(err);
      } else {
        // Keep the bound cursor on a transport drop. The next authenticated
        // stream decides whether this is a restart/retention 410 or a retry.
        remoteUpdateNotice = true;
        eventSync.controller?.abort();
        scheduleReconnect(epoch, {reason:'refresh_failed', errorCode:'refresh_failed'});
      }
    } finally {
      if (epoch === eventSync.epoch) {
        refreshRunning = null;
        if (pendingEvent && projectId) scheduleLiveProjectionRefresh(pendingEvent, epoch);
      }
    }
  }, 120);
}

async function openEventStream(epoch) {
  if (!projectId || epoch !== eventSync.epoch || offline) return;
  if (eventSync.controller) {
    try { eventSync.controller.abort(); } catch { /* ignore */ }
  }
  const controller = new AbortController();
  eventSync.controller = controller;
  const active = () => !controller.signal.aborted && epoch === eventSync.epoch && eventSync.controller === controller;
  const previousStatus = eventSync.status;
  if (previousStatus === 'idle') {
    eventSync.status = 'connecting';
    updateConnectionChip();
  }

  const headers = {
    Accept: 'text/event-stream',
    'Last-Event-ID': eventSync.cursor ?? '0',
  };
  if (eventSync.history) headers['Rizzforge-Event-History'] = eventSync.history;

  let res;
  try {
    res = await fetch(apiPath('events'), {
      headers,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      signal: controller.signal,
    });
  } catch {
    if (controller.signal.aborted || epoch !== eventSync.epoch) return;
    scheduleReconnect(epoch, { reason: 'network_error', errorCode: 'network_error', message: 'Could not reach the event stream.' });
    return;
  }

  if (controller.signal.aborted || epoch !== eventSync.epoch) return;

  if (res.status === 410) {
    const problem = await res.json().catch(() => null);
    if (!active()) return;
    await performFullResync('resync_required', {
      errorCode: problem?.code || 'resync_required',
      requestId: problem?.requestId || null,
      epoch,
    });
    return;
  }

  if (res.status === 401) {
    const problem = await res.json().catch(() => null);
    if (!controller.signal.aborted && epoch === eventSync.epoch) forgetWorkspace(problem || {code:'authentication_required'});
    return;
  }

  if (res.status === 403 || res.status === 404) {
    const problem = await res.json().catch(() => null);
    if (!active()) return;
    // Per contract: on 404 do not switch to another project.
    eventSync.status = 'unavailable';
    eventSync.lastErrorCode = problem?.code || (res.status === 404 ? 'not_found' : 'forbidden');
    eventSync.lastRequestId = problem?.requestId || null;
    eventSync.lastErrorMessage = friendlyError(res.status, problem?.code, problem);
    renderTopBanner();
    updateConnectionChip();
    if (res.status === 403) {
      announce('', `Live updates unavailable: ${eventSync.lastErrorMessage}${errorTag(eventSync.lastErrorCode, eventSync.lastRequestId)}`);
    }
    return;
  }

  if (!res.ok || !res.body) {
    const problem = await res.json().catch(() => null);
    if (!active()) return;
    scheduleReconnect(epoch, {
      reason: 'http_error',
      errorCode: problem?.code || `http_${res.status}`,
      requestId: problem?.requestId || null,
      message: friendlyError(res.status, problem?.code, problem),
    });
    return;
  }

  const streamHistory = res.headers.get('Rizzforge-Event-History') || null;
  if (!HISTORY_RE.test(streamHistory) || streamHistory !== eventSync.history || !/^text\/event-stream(?:;|$)/i.test(res.headers.get('Content-Type') || '')) {
    try { controller.abort(); } catch { /* ignore */ }
    await performFullResync('history_changed', { errorCode: 'history_changed', epoch });
    return;
  }

  const recovered = previousStatus === 'reconnecting' || previousStatus === 'resyncing';
  eventSync.status = 'live';
  eventSync.reconnectAttempt = 0;
  eventSync.nextRetryMs = 0;
  eventSync.lastErrorCode = null;
  eventSync.lastRequestId = null;
  eventSync.lastErrorMessage = null;
  renderTopBanner();
  updateConnectionChip();
  if (recovered) {
    scheduleGoPlan({ refresh: true });
    if (remoteUpdateNotice) scheduleLiveProjectionRefresh({type:'project.changed'}, epoch);
    statusEl.textContent = 'Live updates restored.';
    if (previousStatus === 'reconnecting' && errorEl.textContent.includes('Live updates interrupted')) {
      errorEl.textContent = '';
    }
  }

  try {
    await readSseFrames(res.body, frame => {
      if (!active()) return;
      let payload;
      try { payload = JSON.parse(frame.data.join('\n')); } catch { return; }
      if (!payload || payload.projectId !== projectId || payload.workspaceId !== session?.actor?.workspaceId ||
          !isValidWatermark(frame.id) || frame.id !== payload.sequence || frame.event !== payload.type) throw new Error('Invalid scoped change notification',{cause:'invalid_frame'});
      const seq = frame.id;
      if (eventSync.cursor && BigInt(seq) <= BigInt(eventSync.cursor)) return;
      if (BigInt(seq) !== BigInt(eventSync.cursor) + 1n) throw new Error('Noncontiguous change notification',{cause:'invalid_frame'});
      eventSync.cursor = seq;
      eventSync.lastEventType = payload.type || frame.event || 'project.changed';
      eventSync.lastEventAt = payload.occurredAt || new Date().toISOString();
      updateConnectionChip();
      if (payload.subjectId === 'conversation') scheduleGoPlan({ refresh: true });

      // Provider events always retrieve authoritative merge status
      if (eventSync.lastEventType === 'merge.changed' && payload.subjectId) {
        scheduleLiveProjectionRefresh(payload, epoch);
        return;
      }
      // Refresh automatically when server sequence moves ahead of loaded model watermark
      const currentWatermark = isValidWatermark(model?.watermark) ? BigInt(model.watermark) : -1n;
      if (BigInt(seq) > currentWatermark) {
        scheduleLiveProjectionRefresh(payload, epoch);
      }
    }, controller.signal);
  } catch (err) {
    if (controller.signal.aborted || epoch !== eventSync.epoch) return;
    scheduleReconnect(epoch, { reason: 'stream_error', errorCode: 'stream_disconnected', message: 'Event stream interrupted.', needsSnapshotResync:err.cause === 'invalid_frame' });
    return;
  }

  // Stream ended unexpectedly (e.g., server restart or proxy drop)
  if (!controller.signal.aborted && epoch === eventSync.epoch) {
    scheduleReconnect(epoch, { reason: 'stream_closed', errorCode: 'stream_closed', message: 'Event stream closed.' });
  }
}

async function startEventSync() {
  stopEventSync({ resetPi: false });
  if (!projectId) return;
  scheduleGoPlan();
  const epoch = eventSync.epoch;
  eventSync.status = 'connecting';
  eventSync.projectId = projectId;
  eventSync.cursor = null;
  eventSync.history = null;
  eventSync.reconnectAttempt = 0;
  eventSync.nextRetryMs = 0;
  eventSync.lastErrorCode = null;
  eventSync.lastRequestId = null;
  eventSync.lastErrorMessage = null;
  updateConnectionChip();

  try {
    const { snapshot, history } = await fetchEventSnapshot();
    if (epoch !== eventSync.epoch) return;
    applyEventSnapshot(snapshot, history, 'initial');
    const loaded = await loadAllData();
    if (epoch !== eventSync.epoch) return;
    if (loaded.newlyFlagged.length || !document.activeElement?.closest('form')) renderPreservingDraftFocus();
  } catch (err) {
    if (epoch !== eventSync.epoch) return;
    if (err.status === 401) {
      forgetWorkspace(err);
      return;
    }
    if (err.status === 403 || err.status === 404) {
      // Minimal fixtures or unauthorized event routes fall back to manual refresh without switching projects.
      eventSync.status = 'unavailable';
      eventSync.lastErrorCode = err.code || (err.status === 404 ? 'not_found' : 'forbidden');
      eventSync.lastRequestId = err.requestId || null;
      eventSync.lastErrorMessage = err.message;
      renderTopBanner();
      updateConnectionChip();
      return;
    }
    scheduleReconnect(epoch, {
      reason: 'initial_snapshot_failed',
      errorCode: err.code || 'network_error',
      requestId: err.requestId || null,
      message: err.message,
      needsSnapshotResync: true,
    });
    return;
  }

  openEventStream(epoch);
}

function reconnectEventSyncNow({ forceResync = false } = {}) {
  if (!projectId) return;
  if (eventSync.retryTimer) { clearTimeout(eventSync.retryTimer); eventSync.retryTimer = null; }
  eventSync.reconnectAttempt = 0;
  const epoch = eventSync.epoch;
  if (forceResync || !eventSync.cursor) {
    performFullResync('manual', { epoch });
  } else {
    openEventStream(epoch);
  }
}

async function act(operation, successMsg, { refresh = true, focus = null, preserveOnError = false } = {}) {
  if (busy) return false;
  const opener = document.activeElement;
  busy = true;
  app.setAttribute('aria-busy', 'true');
  announce('Working…');
  try {
    await operation();
    if (refresh) {
      try {
        await loadAllData();
        render();
      } catch {
        needsRefresh = true;
        render();
        announce('', `${successMsg} Could not refresh automatically — select Refresh before making another change.`);
        return false;
      }
    }
    announce(successMsg);
    if (focus) document.querySelector(focus)?.focus();
    return true;
  } catch (err) {
    const conflict = err.status === 409 || err.status === 412;
    if (conflict && refresh) needsRefresh = true;
    const msg = `${err.message}${errorTag(err.code, err.requestId)}`;
    announce('', msg);
    if (conflict && !preserveOnError) render();
    if (opener?.isConnected) opener.focus();
    return false;
  } finally {
    busy = false;
    app.removeAttribute('aria-busy');
  }
}

function mutate(path, body, successMsg, opts = {}) {
  if (needsRefresh && !opts.allowStale) {
    announce('', 'Refresh and review the latest project revision before making another change.');
    return Promise.resolve(false);
  }
  return act(() => request(path, body, { sanitized: opts.sanitized }), successMsg, opts);
}

// Routing
function currentRoute() {
  const raw = (location.hash || '').replace(/^#/, '');
  const [seg1, seg2] = raw.split('/');
  if (PRIMARY_VIEWS.some(v => v.id === seg1)) {
    let sub = '';
    try { sub = seg2 ? decodeURIComponent(seg2) : ''; } catch { /* invalid deep link */ }
    return { view: seg1, sub };
  }
  // Empty project starts in Studio; active project with decisions/cards/windows defaults to Mission Control
  if(session?.actor?.role==='contributor')return {view:'chat',sub:''};
  const hasOperationalWork = arr(model?.decisions).length > 0 || arr(model?.cards).length > 0 || arr(missionData?.cards).length > 0;
  return { view: hasOperationalWork ? 'mission' : 'studio', sub: '' };
}

function setHash(hash) {
  if (location.hash !== hash) location.hash = hash;
  else render();
}

function allDecisions() {
  if (inbox?.groups) {
    return inbox.groups.flatMap(g => g.items.map(item => ({ ...item, groupId: g.id, groupKind: g.kind })));
  }
  const auth = getAuthority();
  return arr(model?.decisions).map(d => {
    const r = d.request || {};
    const artifactOnly = ['product', 'clarification', 'technical'].includes(r.kind)
      && arr(r.affected).length === 1 && r.affected[0].type === 'artifact' && !arr(r.blockingCardIds).length;
    const canAct = ['open', 'snoozed'].includes(d.state) && (!r.ownerRole || r.ownerRole === auth.role);
    return {
      decision: d,
      persistedState: d.state,
      reopenDue: false,
      createdAt: null,
      sourceActorId: null,
      answer: d.answer ?? null,
      snooze: null,
      canSnooze: canAct,
      canAnswerArtifact: canAct && artifactOnly,
      blockingCardIds: d.state === 'answered' ? [] : arr(r.blockingCardIds),
      otherBlockers: [],
      groupId: d.id,
      groupKind: r.kind,
    };
  });
}

function attentionCounts() {
  const decisions = allDecisions().filter(item => ['open', 'snoozed'].includes(item.decision.state));
  const awaitingReviews = arr(missionData?.cards).filter(c => c.awaiting);
  return {
    openDecisions: decisions.length,
    awaitingReviews: awaitingReviews.length,
    total: decisions.length + awaitingReviews.length,
  };
}

// Modal Dialog (accessible, focus restoration, Escape closes)
function openDialog(title, description, buildBody) {
  const dlg = el('dialog', 'modal-sheet');
  const heading = el('h2', '', title);
  heading.id = `dlg-${crypto.randomUUID().slice(0, 8)}`;
  dlg.setAttribute('aria-labelledby', heading.id);
  const cancelBtn = btn('Cancel', () => dlg.close(), 'btn-quiet');
  dlg.append(el('div', 'stack-sm', heading, description && muted(description)), buildBody(dlg, cancelBtn));
  const opener = document.activeElement;
  const origin = location.hash;
  const scope = islandAuthority();
  dlg.addEventListener('close', () => {
    const attached = dlg.isConnected;
    dlg.remove();
    if (!attached || origin !== location.hash || scope !== islandAuthority() || document.querySelector('dialog[open]')) return;
    if (eventSync.pendingLiveRender) {
      eventSync.pendingLiveRender = false;
      renderPreservingDraftFocus();
    }
    if (!document.activeElement || document.activeElement === document.body) {
      (opener?.isConnected ? opener : document.querySelector('#main'))?.focus({ preventScroll: true });
    }
  });
  document.body.append(dlg);
  dlg.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey) return;
    const controls = [...dlg.querySelectorAll('button, input, textarea, select, a[href], [tabindex]')]
      .filter(node => node.tabIndex >= 0 && !node.matches(':disabled') && node.getClientRects().length);
    const edge = event.shiftKey ? controls[0] : controls.at(-1);
    if (edge && document.activeElement === edge) {
      event.preventDefault();
      (event.shiftKey ? controls.at(-1) : controls[0]).focus();
    }
  });
  dlg.showModal();
  return dlg;
}

function confirmAction({ title, description, summaryRows, confirmLabel, confirmTone = 'btn-primary', run }) {
  openDialog(title, description, (dlg, cancelBtn) => {
    const content = el('div', 'stack');
    if (summaryRows?.length) content.append(el('div', 'check-answers-box', summaryList(summaryRows)));
    const origin = location.hash, scope = islandAuthority();
    let submitting = false;
    const confirmBtn = btn(confirmLabel, async () => {
      if (!dlg.open || !dlg.isConnected || submitting || busy || origin !== location.hash || scope !== islandAuthority()) return;
      submitting = true;
      confirmBtn.disabled = cancelBtn.disabled = true;
      dlg.setAttribute('aria-busy', 'true');
      try { await run(); }
      finally { if (dlg.open) dlg.close(); }
    }, confirmTone);
    dlg.addEventListener('cancel', event => { if (submitting) event.preventDefault(); });
    content.append(el('div', 'modal-actions', cancelBtn, confirmBtn));
    return content;
  });
}

// ---------- SETUP & SIGNED-OUT GATES ----------

function brandNode() {
  return el('div', 'brand', el('span', 'brand-mark', icon('brand')), 'rizzforge');
}

function renderSetup() {
  app.before(feedback);
  document.title = 'rizzforge — Owner setup';
  const secretInput = el('input');
  secretInput.name = 'setupSecret';
  secretInput.type = 'password';
  secretInput.required = true;
  secretInput.autocomplete = 'off';

  const nameInput = el('input');
  nameInput.name = 'displayName';
  nameInput.required = true;
  nameInput.maxLength = 100;
  nameInput.autocomplete = 'name';
  nameInput.placeholder = 'e.g. Project lead';

  const projectInput = el('input');
  projectInput.name = 'projectName';
  projectInput.required = true;
  projectInput.maxLength = 128;
  projectInput.autocomplete = 'off';
  projectInput.placeholder = 'e.g. Night garden';

  const submitBtn = el('button', 'btn btn-primary', 'Create workspace', icon('arrow'));
  submitBtn.type = 'submit';

  const setupForm = el('form', 'form-stack',
    field('One-time setup credential', secretInput, 'Retrieve privately from the running container. Never paste into an agent prompt.'),
    field('Your display name', nameInput, 'Shown on specifications, decisions, and audit history.'),
    field('First project name', projectInput, 'You can author from scratch or load the synthetic Night garden demo next.'),
    el('div', 'row', submitBtn));

  setupForm.addEventListener('submit', async e => {
    e.preventDefault();
    if (busy || !nameInput.value.trim() || !projectInput.value.trim()) return;
    await act(async () => {
      try {
        await request('/internal/setup', {
          setupSecret: secretInput.value,
          displayName: nameInput.value.trim(),
          projectName: projectInput.value.trim(),
        });
      } finally {
        secretInput.value = '';
      }
      const ready = await initialize();
      if (!ready) throw new Error('Setup succeeded, but the workspace session could not be verified. Reload to continue.');
    }, 'Workspace created.', { refresh: false });
  });

  const grantInput = el('input');
  grantInput.name = 'recoveryGrant';
  grantInput.type = 'password';
  grantInput.required = true;
  grantInput.autocomplete = 'off';
  const recoverBtn = el('button', 'btn', 'Restore owner session');
  recoverBtn.type = 'submit';
  const recoverForm = el('form', 'form-stack',
    field('Local recovery grant', grantInput, 'Mint a short-lived recovery grant in your private Docker terminal.'),
    el('div', 'row', recoverBtn));
  recoverForm.addEventListener('submit', async e => {
    e.preventDefault();
    await act(async () => {
      try { await request('/internal/recover', { recoveryGrant: grantInput.value }); }
      finally { grantInput.value = ''; }
      await initialize();
    }, 'Owner session restored.', { refresh: false });
  });

  const guide = el('section', 'sheet',
    el('div', 'sheet-head', el('div', 'stack-xs', el('span', 'label-caps', 'First run guide'), el('h2', '', 'Self-hosted workspace setup'))),
    el('div', 'sheet-body stack',
      el('ol', 'step-list',
        el('li', '', el('strong', '', 'Retrieve the one-time setup token '), 'in your private terminal without sharing it with any agent:'),
        el('li', '', el('strong', '', 'Create your owner session & first project '), 'using the form on this page.'),
        el('li', '', el('strong', '', 'Author or explore: '), 'create artifacts from scratch in Studio or opt into the synthetic Night garden sample, then invite people and coding agents separately.')),
      copyRow('Private terminal command', 'docker exec rizzforge cat /data/setup-token'),
      el('div', 'state-banner neutral',
        el('div', 'stack-xs',
          el('strong', '', 'Local capability boundary'),
          el('span', '', 'Workspace, database, approvals, and board run locally. Pi proposals use a deterministic fixture; GitHub merge dispatch and Tailcat remote ingress are disabled.'))),
      el('p', 'muted', 'Have an invitation instead? ', navAnchor('/connect.html', 'Enroll or pair a browser device'))));

  const formCard = el('section', 'sheet',
    el('div', 'sheet-head', el('div', 'stack-xs', el('span', 'label-caps', 'Step 1 of 2'), el('h1', '', 'Create your workspace'))),
    el('div', 'sheet-body stack',
      setupForm,
      disclosure('Recover an existing owner session', recoverForm)));

  const mainNode = el('main', 'setup-shell', el('header', 'row-between', brandNode(), badge('Self-hosted local preview', 'neutral')), el('div', 'setup-grid', guide, formCard));
  mainNode.id = 'main';
  mainNode.tabIndex = -1;
  app.replaceChildren(mainNode);
}

// Operations is lazy-loaded so Mission Control and the rest of the workspace do
// not depend on the Operations module graph at startup. If loading fails, show
// an explicit error instead of hiding the failure.
function renderOperationsLazy(toolkit) {
  const host = el('div', 'sheet ops-lazy-host', muted('Loading Operations…'));
  host.setAttribute('aria-busy', 'true');
  import('./operations.js').then(({ renderOperationsView }) => {
    if (!host.isConnected) return;
    const [view] = renderOperationsView(toolkit);
    if (host.isConnected) host.replaceWith(view);
  }).catch(error => {
    if (!host.isConnected) return;
    const message = error instanceof Error ? error.message : 'Unknown module load error.';
    host.removeAttribute('aria-busy');
    host.replaceChildren(el('div', 'ops-error', el('strong', '', 'Operations view failed to load'), el('p', '', 'The Operations module could not be loaded. Check static asset routing and retry.'), el('p', 'muted', message)));
    announce('', 'Operations view failed to load.');
  });
  return [host];
}

function renderGate(title, message, showSetup = false) {
  app.before(feedback);
  document.title = `rizzforge — ${title}`;
  const actions = el('div', 'row');
  if (showSetup) {
    actions.append(navAnchor('/connect.html', 'Pair an invited device', 'btn btn-primary'), navAnchor('/setup', 'Owner setup & recovery', 'btn'));
  } else {
    actions.append(btn('Try again', () => initialize(), 'btn-primary', 'refresh'), navAnchor('/connect.html', 'Device pairing', 'btn'));
  }
  const mainNode = el('main', 'gate-shell',
    brandNode(),
    el('section', 'sheet',
      el('div', 'sheet-head', el('h1', '', title)),
      el('div', 'sheet-body stack', el('p', 'secondary', message), actions)));
  mainNode.id = 'main';
  mainNode.tabIndex = -1;
  app.replaceChildren(mainNode);
}

// ---------- UNIFIED SHELL ----------

function connectionBadge() {
  if (offline) return badge('Offline', 'danger', 'warn');
  if (eventSync.status === 'auth_required') return badge('Session expired', 'danger', 'warn');
  if (eventSync.status === 'reconnecting') return badge('Updates interrupted', 'danger', 'warn');
  if (eventSync.status === 'resyncing') return badge('Resyncing…', 'warn', 'refresh');
  if (needsRefresh) return badge('Stale', 'warn', 'warn');
  if (eventSync.status === 'live') {
    const label = eventSync.cursor != null ? `Live · seq ${eventSync.cursor}` : 'Live updates';
    const b = badge(label, 'ok');
    b.title = eventSync.history ? `Event history ${eventSync.history}` : 'Authenticated live event stream connected';
    return b;
  }
  if (eventSync.status === 'connecting') return badge('Connecting…', 'neutral');
  if (eventSync.status === 'unavailable') return badge('Manual refresh', 'neutral');
  return badge('Local live', 'ok');
}

function updateConnectionChip() {
  const host = document.querySelector('#connection-status');
  if (host) host.replaceChildren(connectionBadge());
  const modeStream = document.querySelector('#mission-stream-status');
  if (modeStream) modeStream.replaceChildren(renderStreamMetric());
}

function renderStreamMetric() {
  const label = offline ? 'Browser offline'
    : eventSync.status === 'live' ? `Live stream (seq ${eventSync.cursor ?? '0'})`
    : eventSync.status === 'reconnecting' ? `Interrupted (retry #${eventSync.reconnectAttempt})`
    : eventSync.status === 'resyncing' ? 'Replacing stale snapshot…'
    : eventSync.status === 'auth_required' ? 'Session expired — reauthenticate'
    : eventSync.status === 'unavailable' ? 'Manual refresh only'
    : 'Connecting…';
  return el('span', 'mode-metric', el('span', 'muted', 'Updates:'), el('strong', 'mono', label));
}

function renderTopBanner() {
  const host = document.querySelector('#global-banners');
  if (!host) return;
  host.replaceChildren();
  if (offline) {
    host.append(el('div', 'state-banner danger',
      el('div', 'stack-xs',
        el('strong', '', 'Browser offline — live updates stopped'),
        el('span', '', 'Changes cannot be saved until connection to the local server returns. Unsent drafts remain in memory on this page.')),
      btn('Retry connection', () => { reconnectEventSyncNow({ forceResync: true }); }, 'btn-sm')));
  } else if (eventSync.status === 'auth_required') {
    host.append(el('div', 'state-banner danger',
      el('div', 'stack-xs',
        el('strong', '', 'Live updates stopped — session expired or revoked'),
        el('span', '', `Reauthenticate before submitting changes${errorTag(eventSync.lastErrorCode, eventSync.lastRequestId)}. Unsent drafts remain visible on this page so you can copy them.`)),
      el('div', 'row',
        navAnchor('/connect.html', 'Pair / sign in', 'btn btn-sm btn-primary'),
        navAnchor('/setup', 'Owner recovery', 'btn btn-sm'))));
  } else if (eventSync.status === 'reconnecting') {
    const secs = Math.max(1, Math.round((eventSync.nextRetryMs || 1000) / 1000));
    host.append(el('div', 'state-banner danger',
      el('div', 'stack-xs',
        el('strong', '', 'Live updates interrupted'),
        el('span', '', `Event stream disconnected${errorTag(eventSync.lastErrorCode, eventSync.lastRequestId)}. Reconnecting automatically (attempt ${eventSync.reconnectAttempt}, next retry in ~${secs}s). Unsent drafts are preserved.`)),
      el('div', 'row',
        btn('Reconnect now', () => reconnectEventSyncNow(), 'btn-sm btn-primary', 'refresh'),
        btn('Resync snapshot', () => reconnectEventSyncNow({ forceResync: true }), 'btn-sm'))));
  } else if (eventSync.status === 'resyncing') {
    host.append(el('div', 'state-banner warn',
      el('div', 'stack-xs',
        el('strong', '', 'Replacing stale snapshot'),
        el('span', '', `Event history changed or cursor expired${errorTag(eventSync.lastErrorCode, eventSync.lastRequestId)}. Fetching authoritative snapshot and refreshing affected views while preserving unsent drafts…`)),
      badge('Resyncing', 'warn')));
  } else if (eventSync.status === 'unavailable' && eventSync.lastErrorCode && eventSync.lastErrorCode !== 'not_found') {
    host.append(el('div', 'state-banner warn',
      el('div', 'stack-xs',
        el('strong', '', 'Live event updates unavailable'),
        el('span', '', `${eventSync.lastErrorMessage || 'Could not subscribe to project events.'}${errorTag(eventSync.lastErrorCode, eventSync.lastRequestId)} Use Refresh to check for updates.`)),
      btn('Retry stream', () => startEventSync(), 'btn-sm', 'refresh')));
  }
  if (needsRefresh) {
    host.append(el('div', 'state-banner warn',
      el('div', 'stack-xs',
        el('strong', '', 'Project revision changed — refresh required'),
        el('span', '', 'Inspect the latest server state before submitting another write. Any unsent decision or review drafts stay preserved.')),
      btn('Refresh now', () => refreshWorkspace(), 'btn-sm btn-primary', 'refresh')));
  } else if (remoteUpdateNotice) {
    host.append(el('div', 'state-banner info',
      el('div', 'stack-xs',
        el('strong', '', 'New workspace activity recorded'),
        el('span', '', 'Another participant or agent updated this project. Refresh to load the latest state.')),
      btn('Load updates', () => refreshWorkspace(), 'btn-sm btn-primary', 'refresh')));
  }
}

async function refreshWorkspace() {
  await act(async () => {
    snapshotCache.clear();
    const { newlyFlagged } = await loadAllData({ refreshOpenReport: true });
    if (mergeIntents.size) {
      await Promise.all([...mergeIntents.keys()].map(id => fetchAuthoritativeMergeIntent(id, eventSync.cursor)));
    }
    renderPreservingDraftFocus({ forcePiStudio: true });
    if (currentRoute().view === 'settings' && canManagePi()) await loadPiSettings({ explicit: true });
    if (eventSync.status === 'reconnecting' || eventSync.status === 'unavailable') {
      reconnectEventSyncNow({ forceResync: false });
    }
    if (newlyFlagged.length) {
      announce('', `Project refreshed, but ${newlyFlagged.join(', ')} changed — fresh review required before submitting.`);
    }
  }, 'Project refreshed.', { refresh: false });
}

// Keep a mounted island alive on event invalidations. Scope and navigation
// changes fence even a lazy import or an already-sent POST that resolves late.
let studioIsland=null;
let islandDrafts=new Map();
const islandViews=new Set(['chat','map','sketch']);
const islandAuthority=()=>JSON.stringify([session?.actor?.workspaceId,projectId,session?.actor?.actorId,session?.actor?.deviceId,session?.actor?.role,model?.authority?.role]);
let draftAuthority='';
const islandKey=view=>`${islandAuthority()}:${view}:${['map','sketch'].includes(view)?currentRoute().sub:view==='chat'?`${eventSync.epoch}:${currentRoute().sub==='next'?'':currentRoute().sub}`:''}`;
function leaveIsland(clear=false){
  const prev=studioIsland;studioIsland=null;prev?.destroy();if(clear)islandDrafts=new Map();
}
function islandContent(view){
  const section=el('section','studio-island stack');section.dataset.island=view;
  const nav=el('div','row',navAnchor('#studio','Studio','btn btn-sm'),navAnchor('#map','Project map','btn btn-sm'),navAnchor('#sketch','Sketch','btn btn-sm'));
  const host=el('div','stack',muted('Opening workspace…'));
  section.append(nav,host);
  const key=islandKey(view), listeners=new Set(), components=[], styles=[];
  const authority=islandAuthority();if(draftAuthority!==authority){islandDrafts=new Map();draftAuthority=authority;}
  const state={key,refresh(){for(const fn of listeners)fn();if(!listeners.size)for(const c of components)c.update?.();},destroy(){for(const c of components)c.destroy?.();listeners.clear();for(const link of styles)link.remove();}};
  studioIsland=state;
  const active=()=>studioIsland===state&&key===islandKey(currentRoute().view);
  const selectedRef=/^[A-Za-z0-9_-]{1,96}$/.test(currentRoute().sub)?currentRoute().sub:null;
  const bridge={actor:Object.freeze({...session.actor}),selectedRef,model:()=>active()?{...model,selectedId:selectedRef??selectedId}:null,navigate:hash=>{if(active()&&/^#(?:studio|chat|map|sketch|specification|plan|mission)(?:\/[A-Za-z0-9_-]{1,96})?$/.test(hash))setHash(hash);},
    drafts:islandDrafts,subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);},async request(suffix,body){
      const hydrationSuffix=/^operations\/hydration\/(?:map(?:\?perspective=[a-z_]+)?|sketch|board|proposed-specification|state|freeze|duplicate|reset|preview|conflicts|source-mappings|snapshots)$/.test(String(suffix));
      if(!active()||(!['conversation','conversation/action','canvas','canvas/command'].includes(suffix)&&!hydrationSuffix))throw Error('Workspace changed.');
      if (body && (offline || (suffix === 'canvas/command' && (pendingEvent || refreshRunning !== null || needsRefresh || eventSync.resyncInFlight !== null)))) {
        throw Object.assign(new Error('Refresh and review the latest workspace state.'), {status:409});
      }
      const data=await request(localPath(suffix),body);if(!active())throw Error('Workspace changed.');return data;
    }};
  if(view==='chat'){
    const workspacePending=()=>offline||busy||needsRefresh||pendingEvent||refreshRunning!==null||eventSync.resyncInFlight!==null;
    const scoped=()=>active()&&model?.project?.id===projectId&&getAuthority().actorId===bridge.actor.actorId;
    bridge.planReviewRef=selectedRef==='next'?null:selectedRef;
    bridge.readPlanStudio=async()=>{
      if(!scoped())throw Error('Workspace changed.');
      const data=await request(localPath('view'));
      if(!scoped()||data.project?.id!==projectId||data.authority?.actorId!==bridge.actor.actorId)throw Error('Workspace changed.');
      return data;
    };
    bridge.planRequest=async(kind,body,projection,proposalId)=>{
      const authority=getAuthority();
      if(!scoped()||authority.actorType!=='human'||projection?.authority?.actorId!==authority.actorId||projection?.project?.id!==projectId)
        throw Object.assign(Error('Workspace changed.'),{status:403});
      if(workspacePending()||[eventSync.cursor,model.watermark].some(w=>isValidWatermark(w)&&isValidWatermark(projection.watermark)&&BigInt(w)>BigInt(projection.watermark)))
        throw Object.assign(Error('Workspace review is stale.'),{status:409,code:'stale_revision'});
      const ownerGo=authority.role==='owner'&&projection.authority.role==='owner'&&projection.pi?.mode==='go';
      const mayApply=authority.canApplyProposal&&projection.authority.canApplyProposal;
      let path;
      if(kind==='preview'&&ownerGo)path=localPath('conversation/plan-preview');
      if(kind==='plan'&&ownerGo)path=localPath('conversation/action');
      if(kind==='reject'&&ownerGo&&mayApply)path=localPath('conversation/action');
      if(kind==='apply'&&mayApply&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(proposalId))path=apiPath(`proposals/${pathId(proposalId)}/apply`);
      if(!path)throw Object.assign(Error('Not authorized.'),{status:403});
      const data=await request(path,body);
      if(!scoped())throw Error('Workspace changed.');
      return data;
    };
  }
  async function mount(name,target){
    try{
      const css=document.createElement('link');css.rel='stylesheet';css.href=`/studio-ui/${name}.css`;styles.push(css);document.head.append(css);
      if(name==='sketch')window.EXCALIDRAW_ASSET_PATH='/studio-ui/';
      const mod=await import(`/studio-ui/${name}.js`);if(!active())return;
      target.replaceChildren();const instance=mod.mount(target,bridge,view==='map'?'human':'pi');components.push(instance);return instance;
    }catch{if(active())target.replaceChildren(el('p','state-banner warn','This workspace panel could not open. Refresh the page to try again.'));}
  }
  void mount(view,host);
  if(view==='chat'){
    const detail=el('details','sheet');const body=el('div','sheet-body');detail.append(el('summary','','Canvas commands (no model)'),body);section.append(detail);
    let loaded;const load=()=>loaded??=(async()=>{const tools=await mount('parity',body);if(!tools){loaded=undefined;return null;}return tools;})();
    detail.addEventListener('toggle',()=>{if(detail.open&&active())void load();});
    let canvasReview = Promise.resolve(), reviewId = 0;
    bridge.reviewCanvas=text=>{
      if(!active())return;detail.open=true;const id=++reviewId;
      canvasReview=canvasReview.catch(()=>{}).then(async()=>{
        if(!active()||id!==reviewId)return;
        const tools=await load();
        if(active()&&id===reviewId)await tools?.reviewRequest?.(text);
      });
    };
  }
  if(['map','chat'].includes(view)&&['owner','director'].includes(bridge.actor.role)){
    const details=el('details','sheet');const form=el('div','sheet-body');
    details.append(el('summary','','Single graph edit proposal (no model)'),form);section.append(details);
    let loaded=false;details.addEventListener('toggle',()=>{if(details.open&&!loaded&&active()){loaded=true;void mount('semantic-tools',form);}});
  }
  return [section];
}

function render() {
  clearPiSecret();
  graphObserver?.disconnect();
  graphObserver = null;
  if (!model) return;
  scheduleGoPlan();

  const route = currentRoute();
  if(studioIsland && studioIsland.key===islandKey(route.view)){studioIsland.refresh();renderTopBanner();return;}
  leaveIsland();
  const auth = getAuthority();
  const caps = getCapabilities();
  const counts = attentionCounts();
  const displayName = session?.actor?.displayName || session?.displayName || 'Workspace member';

  // Left navigation rail
  const projectBlock = el('div', 'rail-project', el('span', 'label-caps', 'Project'), el('strong', '', model.project.name));
  if (projects.length > 1) {
    const switcher = el('select');
    switcher.setAttribute('aria-label', 'Switch project');
    for (const p of projects) switcher.append(new Option(p.name, p.id));
    switcher.value = projectId;
    switcher.addEventListener('change', async () => {
      const next = switcher.value;
      await act(async () => {
        stopEventSync();
        leaveIsland(true);
        projectId = next;
        windowReport = null;
        snapshotCache.clear();
        mergeIntents.clear();
        decisionDrafts.clear();
        reviewDrafts.clear();
        await loadAllData();
        render();
        startEventSync();
      }, 'Project opened.', { refresh: false });
    });
    projectBlock.append(switcher);
  }

  const nav = el('nav', 'rail-nav');
  nav.setAttribute('aria-label', 'Workspace');
  for (const item of PRIMARY_VIEWS) {
    if (item.id === 'settings' && !canManagePi()) continue;
    const link = el('a', 'nav-link',
      el('span', 'nav-link-main', icon(item.glyph), item.label),
      item.id === 'mission' && counts.total > 0 && el('span', 'nav-count', String(counts.total)));
    link.href = item.id === 'settings' ? '#settings/pi' : `#${item.id}`;
    if (route.view === item.id) link.setAttribute('aria-current', 'page');
    nav.append(link);
  }

  const piCapability = el('span', `cap-state ${model.pi?.mode === 'go' ? 'live' : 'fixture'}`, model.pi ? piModeLabel() : caps.pi);
  piCapability.id = 'pi-capability';
  const capStrip = el('div', 'capability-strip',
    el('span', 'label-caps', 'Capabilities'),
    el('div', 'cap-row', el('span', '', 'Local board'), el('span', 'cap-state live', caps.workspace)),
    el('div', 'cap-row', el('span', '', 'Pi planner'), piCapability),
    el('div', 'cap-row', el('span', '', 'GitHub merge'), el('span', 'cap-state unavailable', caps.githubMergeBroker)),
    el('div', 'cap-row', el('span', '', 'Tailcat'), el('span', 'cap-state unavailable', caps.tailcat)));

  const identityBox = el('div', 'identity-box',
    el('strong', '', displayName),
    el('span', 'muted', `${readable(auth.role)} · ${auth.actorType}`),
    navAnchor('/connect.html', 'Device pairing & session'));

  const rail = el('aside', 'rail', brandNode(), projectBlock, nav, el('div', 'rail-footer', capStrip, identityBox));

  // Compact top bar with live connection status chip
  const viewMeta = PRIMARY_VIEWS.find(v => v.id === route.view) || PRIMARY_VIEWS[0];
  const connectionHost = el('span', '', connectionBadge());
  connectionHost.id = 'connection-status';
  const topbar = el('header', 'topbar',
    el('div', 'crumb',
      el('strong', '', model.project.name),
      el('span', '', '/'),
      el('span', '', viewMeta.label),
      badge(`rev ${model.revision}`, 'neutral'),
      model.fixture && badge('Synthetic demo', 'warn')),
    el('div', 'row',
      connectionHost,
      btn('Refresh', () => refreshWorkspace(), 'btn-sm', 'refresh')));

  const banners = el('div', 'stack-sm');
  banners.id = 'global-banners';

  const content = {
    mission: () => renderMissionControl(route.sub),
    operations: () => renderOperationsLazy({
      projectId, session, request, localPath, announce,
      el, btn, badge, icon, muted, mono, stamp, readable, navAnchor, codeBlock,
    }),
    studio: () => renderStudio(route.sub),
    specification: () => renderSpecification(),
    plan: () => renderPlanAndBoard(),
    people: () => renderPeopleAndDevices(),
    settings: () => renderPiSettings(),
    chat:()=>islandContent('chat'),map:()=>islandContent('map'),sketch:()=>islandContent('sketch'),
  }[route.view]();

  const mainNode = el('main', 'workspace-main', banners, ...content);
  mainNode.id = 'main';
  mainNode.tabIndex = -1;

  app.replaceChildren(el('div', 'shell', rail, el('div', 'workspace-col', topbar, feedback, mainNode)));
  renderTopBanner();
  schedulePiJobs();
  document.title = `rizzforge — ${viewMeta.label}`;
}

// ============================================================================
// VIEW 1: MISSION CONTROL (Inbox, Reviews, Work Windows & Handover, Merges)
// ============================================================================

function currentWindow() {
  const items = arr(missionData?.windows?.items);
  return items.find(w => w.current) || items[0] || null;
}

function renderMissionModeBar() {
  const win = currentWindow();
  const counts = attentionCounts();
  const auth = getAuthority();

  let modeLabel = 'Supervised local (no active window)';
  let modeClass = '';
  let stateBadge = badge('Manual / supervised', 'neutral');
  const metrics = [];

  if (win) {
    const modeText = win.mode === 'implementation-only' ? 'Local implementation window' : 'Manual local window';
    modeLabel = modeText;
    if (win.state === 'active') { modeClass = 'active'; stateBadge = badge('Active window', 'ok', 'clock'); }
    else if (win.state === 'paused') { modeClass = 'paused'; stateBadge = badge('Paused — new claims blocked', 'warn', 'pause'); }
    else if (win.state === 'scheduled') { modeClass = 'active'; stateBadge = badge('Scheduled window', 'info', 'clock'); }
    else { modeClass = 'expired'; stateBadge = badge(readable(win.state), 'neutral'); }

    if (typeof win.claimsUsed === 'number' && typeof win.maxClaims === 'number') {
      metrics.push(el('span', 'mode-metric', el('span', 'muted', 'Claims:'), el('strong', 'mono', `${win.claimsUsed} / ${win.maxClaims}`)));
    }
    if (typeof win.maxParallel === 'number') {
      metrics.push(el('span', 'mode-metric', el('span', 'muted', 'Max parallel:'), el('strong', 'mono', String(win.maxParallel))));
    }
    metrics.push(el('span', 'mode-metric', el('span', 'muted', 'Expires:'), el('strong', '', stamp(win.endsAt))));
  } else {
    metrics.push(el('span', 'muted', 'Agents claim cards under live board rules until a bounded window is opened.'));
  }
  const streamHost = el('span', '', renderStreamMetric());
  streamHost.id = 'mission-stream-status';
  metrics.push(streamHost);

  const actions = el('div', 'row');
  if (win && win.current && ['active', 'scheduled'].includes(win.state) && missionData?.windows?.canAuthorize) {
    actions.append(btn('Pause new claims', () => confirmAction({
      title: 'Pause new agent claims?',
      description: 'New claims are blocked immediately. Work already in flight or awaiting reconciliation is preserved and can finish or report in handover.',
      summaryRows: [
        ['Window ID', mono(win.id)],
        ['Revision', mono(`rev ${win.revision}`)],
        ['Current mode', modeLabel],
        ['Effect on in-flight work', 'Preserved — active leases are not canceled and continue to reconcile'],
      ],
      confirmLabel: 'Pause new claims',
      confirmTone: 'btn-warn',
      run: () => mutate(apiPath(`windows/${pathId(win.id)}/pause`), { expectedRevision: win.revision }, 'New claims paused. Work already in flight is preserved.'),
    }), 'btn-warn btn-sm', 'pause'));
  } else if (auth.canAuthorizeWindow) {
    actions.append(navAnchor('#mission/windows', win ? 'Inspect window & handover' : 'Open work window', 'btn btn-sm'));
  }

  return el('section', `mode-bar ${modeClass}`.trim(),
    el('div', 'stack-xs',
      el('div', 'row',
        stateBadge,
        el('strong', '', modeLabel),
        counts.openDecisions > 0 && badge(`${counts.openDecisions} decision${counts.openDecisions === 1 ? '' : 's'} awaiting action`, 'warn'),
        counts.awaitingReviews > 0 && badge(`${counts.awaitingReviews} review${counts.awaitingReviews === 1 ? '' : 's'} awaiting human`, 'info')),
      el('div', 'mode-metrics', ...metrics),
      win?.state === 'paused' && el('p', 'muted', 'New claims are stopped. Existing active attempts and submitted reviews continue normally until settled or expired.')),
    actions);
}

function renderMissionControl(sub) {
  const tab = MISSION_TABS.some(t => t.id === sub) ? sub : 'inbox';
  const counts = attentionCounts();
  const win = currentWindow();
  const mergeEligibleCount = arr(model.cards).filter(c => c.state === 'merge_eligible').length;

  const header = el('div', 'view-header',
    el('div', 'view-header-title',
      el('h1', '', 'Mission Control'),
      el('p', '', 'See what needs your decision or review, what work it blocks, and the exact scope before you act.')),
    el('div', 'row',
      badge('Local board: live', 'ok'),
      badge('GitHub merge: unavailable', 'neutral')));

  const subnav = el('nav', 'subnav');
  subnav.setAttribute('aria-label', 'Mission Control sections');
  for (const t of MISSION_TABS) {
    const countLabel = t.id === 'inbox' && counts.openDecisions ? ` (${counts.openDecisions})`
      : t.id === 'reviews' && counts.awaitingReviews ? ` (${counts.awaitingReviews})`
      : t.id === 'merges' && mergeEligibleCount ? ` (${mergeEligibleCount})` : '';
    const link = el('a', 'subnav-tab', `${t.label}${countLabel}`);
    link.href = `#mission/${t.id}`;
    if (t.id === tab) link.setAttribute('aria-current', 'page');
    subnav.append(link);
  }

  let body;
  if (tab === 'inbox') body = renderMissionInboxView();
  else if (tab === 'reviews') body = renderMissionReviewsView();
  else if (tab === 'windows') body = renderMissionWindowsView();
  else body = renderMissionMergesView();

  return [header, renderMissionModeBar(), subnav, body];
}

// --- Mission Tab 1: Decision Inbox (Strict 5-part order + Draft Preservation) ---

function responseScopesFor(item) {
  const r = item.decision.request || {};
  const affected = arr(r.affected);
  if (item.canAnswerArtifact) {
    return [['artifact', 'This artifact revision (no policy or merge authority)']];
  }
  const scopes = [];
  if (affected.some(a => a.type === 'attempt') || arr(r.blockingCardIds).length === 1) {
    if (affected.some(a => a.type === 'attempt')) scopes.push(['attempt', 'Current parked attempt only']);
  }
  if (affected.some(a => a.type === 'card') || arr(r.blockingCardIds).length > 0) {
    scopes.push(['card', 'Blocked card(s) only']);
  }
  if (affected.some(a => a.type === 'batch')) {
    scopes.push(['batch', 'This released wave batch']);
  }
  return scopes;
}

function canActOnDecision(item, auth, scopes = responseScopesFor(item)) {
  const r = item.decision.request || {};
  return item.canSnooze !== false && scopes.length > 0 && arr(r.options).length > 0 && (!r.ownerRole || r.ownerRole === auth.role);
}

function renderMissionInboxView() {
  const items = allDecisions();
  // Prioritize decisions that actively block cards above non-blocking artifact decisions so leads see urgent blockers first.
  const openItems = items
    .filter(i => ['open', 'snoozed'].includes(i.decision.state))
    .sort((a, b) => Number(arr(b.blockingCardIds).length > 0) - Number(arr(a.blockingCardIds).length > 0));
  const answeredItems = items.filter(i => i.decision.state === 'answered');
  const knowledge = arr(inbox?.knowledge);

  const primaryCol = el('div', 'stack');
  if (openItems.length) {
    for (const item of openItems) primaryCol.append(renderDecisionCard(item));
  } else {
    primaryCol.append(el('div', 'empty-state',
      el('h2', '', 'No decisions waiting on you'),
      muted('When an agent parks a card on a question or a wave gate requires sign-off, it appears here with its affected work, options, evidence, and consequences.')));
  }

  if (answeredItems.length) {
    primaryCol.append(disclosure(`Answered decisions (${answeredItems.length})`,
      el('div', 'stack', answeredItems.map(renderAnsweredDecision))));
  }

  if (knowledge.length) {
    primaryCol.append(renderKnowledgeSection(knowledge));
  }

  // Right companion column: live review summary + illustrative/provider context
  const sideCol = el('aside', 'stack');
  sideCol.setAttribute('aria-label', 'Review and merge summary');
  const awaiting = arr(missionData?.cards).filter(c => c.awaiting);

  const reviewSummary = el('section', 'sheet',
    el('div', 'sheet-head',
      el('div', 'stack-xs', el('h2', '', 'Reviews awaiting human'), muted('Exact-head local board reviews')),
      navAnchor('#mission/reviews', 'Open reviews', 'btn btn-sm')),
    el('div', 'sheet-body stack-sm',
      awaiting.length
        ? awaiting.map(c => el('div', 'package-item',
          el('div', 'row-between', el('strong', '', c.title), badge(c.pending ? 'Actionable' : readable(c.reviewReason || 'assigned check'), c.pending ? 'info' : 'neutral')),
          el('span', 'mono muted', c.submissions?.[0]?.evidence?.headSha ? `Head ${c.submissions[0].evidence.headSha.slice(0, 12)}…` : c.packageId),
          navAnchor('#mission/reviews', 'Inspect submission & verdict')))
        : muted('No live board submissions are awaiting review right now.')));
  sideCol.append(reviewSummary);

  // Surface authoritative merge intent updates retrieved via merge.changed
  if (mergeIntents.size) {
    sideCol.append(el('section', 'sheet',
      el('div', 'sheet-head',
        el('div', 'stack-xs', el('h2', '', 'Authoritative merge status'), muted('Retrieved from GET /merge-intents/{id}')),
        navAnchor('#mission/merges', 'Inspect all', 'btn btn-sm')),
      el('div', 'sheet-body stack-sm', [...mergeIntents.values()].map(renderAuthoritativeMergeIntentCard))));
  }

  // Show illustrative review context clearly labeled when synthetic demo is loaded
  if (arr(model.mergeReviews).length) {
    sideCol.append(renderIllustrativeMergePanel(model.mergeReviews));
  } else {
    sideCol.append(renderProviderBoundaryCard());
  }

  return el('div', 'mission-layout', primaryCol, sideCol);
}

function renderDecisionCard(item) {
  const d = item.decision;
  const r = d.request || {};
  const auth = getAuthority();
  const scopes = responseScopesFor(item);
  const canAct = canActOnDecision(item, auth, scopes);
  const options = arr(r.options);

  const fp = decisionFingerprint(item, auth);
  let draft = decisionDrafts.get(d.id);
  if (!draft) {
    draft = {
      choiceId: r.recommendationId || '',
      scope: scopes[0]?.[0] || '',
      direction: '',
      dirty: false,
      seenRevision: fp.revision,
      seenState: fp.state,
      seenEvidenceSig: fp.evidenceSig,
      seenAuthoritySig: fp.authoritySig,
      seenFingerprint: fp.full,
      acknowledgedFingerprint: null,
      error: null,
      errorCode: null,
      requestId: null,
      requiresFreshReview: false,
      freshConfirmed: false,
      changeSummary: null,
    };
    decisionDrafts.set(d.id, draft);
  }
  if (!scopes.some(([s]) => s === draft.scope)) draft.scope = scopes[0]?.[0] || '';
  if (!options.some(o => o.id === draft.choiceId)) draft.choiceId = '';

  const card = el('article', `decision-card ${d.state === 'snoozed' ? 'snoozed' : ''}`.trim());
  card.dataset.decisionId = d.id;

  // 1. THE DECISION
  const stage1 = el('div', 'decision-stage',
    el('div', 'row-between',
      el('span', 'stage-eyebrow', '1 · Decision'),
      el('div', 'row',
        badge(item.reopenDue ? 'Reopen due' : readable(d.state), d.state === 'open' || item.reopenDue ? 'warn' : 'neutral', 'warn'),
        badge(readable(r.kind || 'decision'), 'neutral'),
        badge(`Rev ${d.revision}`, 'neutral'),
        r.ownerRole && badge(`Owner role: ${r.ownerRole}`, r.ownerRole === auth.role ? 'info' : 'neutral'))),
    el('h2', '', r.title || d.id),
    r.context && el('p', 'prose', r.context),
    r.deadline && el('p', 'muted', `Deadline: ${stamp(r.deadline)}`),
    item.snooze && d.state === 'snoozed' && el('p', 'muted', `Snoozed until ${stamp(item.snooze.until)}`));

  // 2. AFFECTED WORK (what it blocks)
  const blockingIds = arr(item.blockingCardIds?.length ? item.blockingCardIds : r.blockingCardIds);
  const otherBlockersMap = new Map(arr(item.otherBlockers).map(b => [b.cardId, b.count]));
  const affectedList = el('ul', 'plain-list');

  for (const cid of blockingIds) {
    const c = arr(model.cards).find(x => x.id === cid);
    const meta = model.cardMeta?.[cid];
    const extra = otherBlockersMap.get(cid) || 0;
    affectedList.append(el('li', 'package-item',
      el('div', 'row-between',
        el('strong', '', c ? c.title : cid),
        el('div', 'row',
          c && badge(readable(c.state), c.state === 'parked' ? 'warn' : 'neutral'),
          extra > 0 && badge(`+${extra} other blocker${extra === 1 ? '' : 's'}`, 'warn'))),
      el('span', 'muted', c
        ? `Blocks execution of card ${c.id} (rev ${c.revision})${meta?.attemptActorId ? ` · parked by ${meta.attemptActorId}` : ''}.`
        : `Blocks card ${cid}.`),
      navAnchor('#plan', 'View on Plan & board')));
  }
  for (const ref of arr(r.affected)) {
    const isCardAlreadyListed = ref.type === 'card' && blockingIds.includes(ref.id);
    if (isCardAlreadyListed) continue;
    const targetNode = ref.type === 'artifact' ? artifactLink(ref.id) : mono(ref.id);
    affectedList.append(el('li', 'row',
      badge(readable(ref.type), 'neutral'),
      targetNode,
      el('span', 'muted mono', `rev ${ref.revision}`)));
  }

  const stage2 = el('div', 'decision-stage',
    el('span', 'stage-eyebrow', '2 · Affected work'),
    affectedList.children.length
      ? affectedList
      : muted('No cards are currently parked on this decision; answering records direction for the referenced scope.'));

  // 3. OPTIONS
  const optionsList = el('ul', 'option-list');
  const radioName = `choice-${pathId(d.id)}`;
  const optionsHeading = el('span', 'stage-eyebrow', '3 · Options');
  optionsHeading.id = `${radioName}-heading`;
  const optionGroup = el('div', '', optionsList);
  optionGroup.setAttribute('role', 'radiogroup');
  optionGroup.setAttribute('aria-labelledby', optionsHeading.id);
  const livePreview = el('div');
  livePreview.setAttribute('role', 'status');
  livePreview.setAttribute('aria-atomic', 'true');
  const consequencePreview = el('div', 'check-answers-box', el('span', 'label-caps', 'Check what happens if you act'), livePreview);
  const submitBtn = el('button', 'btn btn-primary', 'Record decision');
  submitBtn.type = 'submit';
  const hasFreshReview = () => !draft.requiresFreshReview || (draft.freshConfirmed && draft.acknowledgedFingerprint === fp.full);
  const selectedOption = () => options.find(o => o.id === draft.choiceId);
  const updateSubmit = () => { submitBtn.disabled = !selectedOption() || !hasFreshReview(); };

  const consequenceRows = (chosen, scope) => {
    const scopeLabel = scopes.find(([s]) => s === scope)?.[1] || 'No response scope available';
    const blocksEffect = blockingIds.length
      ? `Clears this blocker on ${blockingIds.length} card${blockingIds.length === 1 ? '' : 's'} so a parked agent can resume with a fresh lease.`
      : 'Records your decision against the listed revision without changing project policy.';
    return [
      ['Selected option', chosen ? chosen.label : el('span', 'muted', 'Choose an option above')],
      ['Consequence', chosen ? chosen.consequence : el('span', 'muted', 'Select an option to preview its consequence')],
      ['Applies to', `${scopeLabel} · decision rev ${d.revision}`],
      ['Operational effect', blocksEffect],
      ['Authority limit', 'Does not authorize a GitHub merge or modify workspace/project policy.'],
    ];
  };
  const updateConsequenceBox = () => livePreview.replaceChildren(summaryList(consequenceRows(selectedOption(), draft.scope)));

  const syncOption = () => {
    if (!canAct) return;
    const choiceId = optionsList.querySelector('input:checked')?.value || '';
    if (draft.choiceId === choiceId) return;
    draft.choiceId = choiceId;
    draft.dirty = true;
    for (const radio of optionsList.querySelectorAll('input')) radio.closest('label').classList.toggle('selected', radio.checked);
    updateConsequenceBox();
    updateSubmit();
  };
  optionsList.addEventListener('input', syncOption);
  optionsList.addEventListener('change', syncOption);
  for (const [index, opt] of options.entries()) {
    const radio = el('input');
    radio.type = 'radio';
    radio.name = radioName;
    radio.value = opt.id;
    radio.checked = draft.choiceId === opt.id;
    radio.disabled = !canAct;
    radio.autocomplete = 'off';
    radio.dataset.draftField = `decision:${d.id}:choice:${opt.id}`;
    const label = el('strong', '', opt.label);
    const consequence = el('span', 'muted', opt.consequence);
    label.id = `${radioName}-label-${index}`;
    consequence.id = `${radioName}-consequence-${index}`;
    radio.setAttribute('aria-labelledby', label.id);
    radio.setAttribute('aria-describedby', consequence.id);
    const row = el('label', `option-choice ${radio.checked ? 'selected' : ''}`.trim(),
      radio,
      el('div', 'stack-xs',
        el('div', 'row', label, opt.id === r.recommendationId && badge('Recommended', 'ok')),
        consequence));
    optionsList.append(el('li', '', row));
  }

  const stage3 = el('div', 'decision-stage', optionsHeading, optionGroup);

  // 4. EVIDENCE
  const evidenceIds = arr(r.evidenceIds);
  const evidenceList = el('ul', 'plain-list');
  for (const eid of evidenceIds) {
    const art = arr(model.artifacts).find(a => a.id === eid);
    evidenceList.append(el('li', 'package-item',
      el('div', 'row-between', art ? artifactLink(art.id) : mono(eid), art && badge(`${readable(art.type)} · rev ${art.revision}`, 'neutral')),
      art && artifactText(art) && el('p', 'muted', artifactText(art))));
  }
  const stage4 = el('div', 'decision-stage',
    el('span', 'stage-eyebrow', '4 · Evidence'),
    evidenceIds.length ? evidenceList : muted('No evidence artifacts attached to this decision request.'));

  // 5. CONSEQUENCES & RESPONSE
  const stage5 = el('div', 'decision-stage consequence-stage', el('span', 'stage-eyebrow', '5 · Consequences & response'));
  updateConsequenceBox();
  updateSubmit();
  stage5.append(consequencePreview);

  if (draft.error) {
    stage5.append(el('div', 'state-banner danger',
      el('div', 'stack-xs',
        el('strong', '', 'Could not record decision — your draft is preserved'),
        el('span', '', `${draft.error}${errorTag(draft.errorCode, draft.requestId)}`)),
      btn('Refresh latest state', () => refreshWorkspace(), 'btn-sm', 'refresh')));
  }

  if (draft.requiresFreshReview) {
    const freshCheck = el('input');
    freshCheck.type = 'checkbox';
    freshCheck.dataset.draftField = `decision:${d.id}:fresh`;
    freshCheck.checked = Boolean(draft.freshConfirmed);
    freshCheck.addEventListener('change', () => {
      draft.freshConfirmed = freshCheck.checked;
      draft.acknowledgedFingerprint = freshCheck.checked ? fp.full : null;
      updateSubmit();
    });
    stage5.append(el('div', 'state-banner warn',
      el('div', 'stack-xs',
        el('strong', '', 'Fresh review required before submitting'),
        el('span', '', `${draft.changeSummary || 'Revision, evidence, or authorization changed since you drafted this response.'} Inspect the current details above before confirming.`),
        el('label', 'check-label', freshCheck, 'I reviewed the updated decision revision, evidence, and authority and still want to record this response.'))));
  }

  const scopeSelect = el('select');
  scopeSelect.dataset.draftField = `decision:${d.id}:scope`;
  for (const [val, lbl] of scopes) scopeSelect.append(new Option(lbl, val));
  scopeSelect.value = draft.scope;
  scopeSelect.addEventListener('change', () => {
    draft.scope = scopeSelect.value;
    draft.dirty = true;
    updateConsequenceBox();
  });

  const dirInput = el('textarea');
  dirInput.rows = 2;
  dirInput.maxLength = 16000;
  dirInput.dataset.draftField = `decision:${d.id}:direction`;
  dirInput.placeholder = 'Optional clarifying direction recorded alongside your choice…';
  dirInput.value = draft.direction;
  dirInput.addEventListener('input', () => {
    draft.direction = dirInput.value;
    draft.dirty = true;
  });

  if (canAct) {
    const form = el('form', 'form-stack');
    if (scopes.length > 1) {
      form.append(field('Response scope', scopeSelect));
    }
    form.append(field('Additional direction (optional)', dirInput));

    const actionRow = el('div', 'row', submitBtn);

    if (inbox && item.canSnooze) {
      if (item.reopenDue) {
        actionRow.append(btn('Reopen now', () => mutate(localPath(`decision-inbox/${pathId(d.id)}/reopen`), { expectedRevision: d.revision }, 'Decision reopened.'), 'btn-sm'));
      } else if (d.state === 'open') {
        actionRow.append(btn('Snooze 1 hour', () => {
          const until = new Date(Date.now() + 3600_000).toISOString();
          mutate(localPath(`decision-inbox/${pathId(d.id)}/snooze`), { expectedRevision: d.revision, until }, 'Decision snoozed for 1 hour.');
        }, 'btn-sm btn-quiet', 'clock'));
      }
    }
    form.append(actionRow);

    form.addEventListener('submit', e => {
      e.preventDefault();
      if (!card.isConnected || busy || draft.confirmation?.dialog.open) return;
      syncOption();
      const chosen = selectedOption();
      if (!chosen || !hasFreshReview() || !scopes.some(([scope]) => scope === draft.scope)) return;
      draft.dirty = true;
      const payload = { expectedRevision: d.revision, choiceId: chosen.id, scope: draft.scope };
      const direction = draft.direction.trim();
      if (direction) payload.direction = direction;
      const origin = location.hash;
      const authority = islandAuthority();
      const dialog = openDialog('Confirm decision answer', 'Review the exact answer below before recording it.', (dlg, cancelBtn) => {
        const confirm = btn('Confirm answer', async () => {
          if (!dlg.open || !dlg.isConnected || busy || location.hash !== origin || authority !== islandAuthority()) return;
          dlg.close();
          const latest = allDecisions().find(row => row.decision.id === d.id);
          const latestAuth = getAuthority();
          if (needsRefresh || !latest || !['open', 'snoozed'].includes(latest.decision.state) ||
              !canActOnDecision(latest, latestAuth) || decisionFingerprint(latest, latestAuth).full !== fp.full ||
              decisionDrafts.get(d.id) !== draft || !hasFreshReview() ||
              draft.choiceId !== payload.choiceId || draft.scope !== payload.scope || draft.direction.trim() !== direction) {
            announce('', 'The decision or draft changed. Review the latest details before confirming again.');
            return;
          }
          await recordDecisionAnswer(d.id, payload, draft);
        }, 'btn-primary');
        return el('div', 'stack', el('div', 'check-answers-box', summaryList([
          ['Decision', r.title || d.id],
          ...consequenceRows(chosen, payload.scope),
          ['Additional direction', direction || 'None'],
        ])), el('div', 'modal-actions', cancelBtn, confirm));
      });
      draft.confirmation = { dialog, fingerprint: fp.full };
      dialog.addEventListener('close', () => {
        if (draft.confirmation?.dialog === dialog) delete draft.confirmation;
      });
    });
    stage5.append(form);
  } else {
    const why = r.ownerRole && r.ownerRole !== auth.role
      ? `Routed to role "${r.ownerRole}". Your current role is "${auth.role}" — you can inspect evidence but cannot submit the answer.`
      : 'No supported response scope is available for this decision in the current state.';
    stage5.append(el('div', 'state-banner neutral', el('span', '', why)));
    if (draft.dirty && draft.direction.trim()) {
      stage5.append(el('div', 'state-banner warn',
        el('div', 'stack-xs',
          el('strong', '', 'Preserved unsent direction draft'),
          el('span', '', 'You no longer have submission authority for this decision, so your text is kept below for copying:'),
          codeBlock(draft.direction))));
    }
  }

  // Audit details (inspectable & copyable full identifiers)
  const auditRows = el('div', 'stack-sm',
    copyRow('Decision ID', d.id),
    copyRow('Decision revision', String(d.revision)),
    item.sourceActorId && copyRow('Requested by actor', item.sourceActorId),
    model.watermark && copyRow('Project event watermark', model.watermark),
    eventSync.history && copyRow('Event history incarnation', eventSync.history));
  stage5.append(disclosure('Inspect audit & revision identifiers', auditRows));

  card.append(stage1, stage2, stage3, stage4, stage5);
  return card;
}

async function recordDecisionAnswer(id, payload, draft) {
  const endpoint = payload.scope === 'artifact'
    ? localPath(`decision-inbox/${pathId(id)}/answer`)
    : apiPath(`decisions/${pathId(id)}/answer`);
  draft.error = null;
  draft.errorCode = null;
  draft.requestId = null;
  const ok = await act(async () => {
    try {
      await request(endpoint, payload);
      decisionDrafts.delete(id);
    } catch (err) {
      draft.error = err.message;
      draft.errorCode = err.code || null;
      draft.requestId = err.requestId || null;
      if (err.status === 409 || err.status === 412 || err.status === 403) {
        draft.requiresFreshReview = true;
        draft.freshConfirmed = false;
        draft.acknowledgedFingerprint = null;
        draft.changeSummary = err.status === 403
          ? 'Your authorization changed; check your session role before retrying.'
          : 'The server revision moved ahead while you were drafting.';
        needsRefresh = true;
      }
      render();
      throw err;
    }
  }, 'Decision recorded.', { refresh: true, preserveOnError: true });
  if (!ok) renderTopBanner();
}

function renderAnsweredDecision(item) {
  const d = item.decision;
  const r = d.request || {};
  const ans = item.answer;
  const recordedOption = arr(r.options).find(o => o.id === ans?.choiceId);
  const auth = getAuthority();
  const canProposeKnowledge = inbox && ['clarification', 'product', 'technical'].includes(r.kind) && (!r.ownerRole || r.ownerRole === auth.role);

  const card = el('article', 'decision-card answered');
  const stage = el('div', 'decision-stage',
    el('div', 'row-between',
      el('div', 'row', badge('Answered', 'ok', 'check'), badge(readable(r.kind), 'neutral'), badge(`Rev ${d.revision}`, 'neutral')),
      (ans?.at || ans?.answeredAt) && el('span', 'muted', stamp(ans.at || ans.answeredAt))),
    el('h3', '', r.title || d.id),
    ans && summaryList([
      ['Recorded choice', recordedOption?.label || ans.choiceId],
      recordedOption && ['Consequence', recordedOption.consequence],
      ans.scope && ['Scope', readable(ans.scope)],
      ans.direction && ['Direction', ans.direction],
      ans.actorId && ['Answered by', mono(ans.actorId)],
    ]),
    canProposeKnowledge && btn('Propose advisory knowledge', () => openKnowledgeModal(d, ans), 'btn-sm', 'plus'),
    disclosure('Audit identifiers', el('div', 'stack-sm', copyRow('Decision ID', d.id), copyRow('Revision', String(d.revision)))));
  card.append(stage);
  return card;
}

function openKnowledgeModal(d, ans) {
  openDialog('Propose advisory knowledge', 'Propose a reusable note from this answered decision. Knowledge stays advisory until separately approved by an owner or director.', (dlg, cancelBtn) => {
    const textInput = el('textarea');
    textInput.required = true;
    textInput.rows = 4;
    textInput.maxLength = 4000;
    textInput.value = `${d.request?.title}: ${d.request?.options?.find(o => o.id === ans?.choiceId)?.label || ans?.choiceId || ''}`;
    const submit = el('button', 'btn btn-primary', 'Submit proposal');
    submit.type = 'submit';
    const form = el('form', 'form-stack',
      field('Advisory note', textInput),
      el('div', 'modal-actions', cancelBtn, submit));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (!textInput.value.trim()) return;
      dlg.close();
      await mutate(localPath(`decision-inbox/${pathId(d.id)}/propose-knowledge`), { expectedRevision: d.revision, text: textInput.value.trim() }, 'Advisory knowledge proposed.');
    });
    return form;
  });
}

function renderKnowledgeSection(knowledge) {
  const auth = getAuthority();
  const canApprove = auth.canApplyProposal && ['owner', 'director'].includes(auth.role);
  return el('section', 'sheet',
    el('div', 'sheet-head', el('div', 'stack-xs', el('h2', '', 'Advisory knowledge'), muted('Separate proposal and approval lifecycle derived from answered decisions.'))),
    el('div', 'sheet-body stack-sm',
      knowledge.map(k => el('div', 'package-item',
        el('div', 'row-between',
          badge(readable(k.state), k.state === 'approved' ? 'ok' : k.state === 'proposed' ? 'warn' : 'neutral'),
          el('span', 'mono muted', `rev ${k.revision} · ${k.id}`)),
        el('p', 'prose', k.text),
        k.state === 'proposed' && canApprove && btn('Approve knowledge', () => mutate(
          localPath(`decision-inbox/knowledge/${pathId(k.id)}/approve`),
          { expectedRevision: k.revision }, 'Advisory knowledge approved.'), 'btn-sm btn-primary', 'check')))));
}

// --- Mission Tab 2: Live Board Reviews (Exact-head + Stale Recovery) ---

function findAuthoritativeIntentForSubmission(submission) {
  const head = submission?.evidence?.headSha;
  if (!head) return null;
  for (const intent of mergeIntents.values()) {
    if (intent.status === 200 && intent.target?.headSha === head) return intent;
  }
  return null;
}

function renderVerificationLadder(card, submission) {
  const hasRepo = Boolean(submission?.evidence?.repository);
  const localDone = ['accepted', 'merge_eligible', 'integrated'].includes(card.state);
  const localLabel = localDone ? 'Accepted locally' : card.awaiting ? 'Awaiting human review' : readable(card.state);
  const intent = findAuthoritativeIntentForSubmission(submission);

  let authCls = 'unavailable';
  let authLabel = hasRepo ? (card.state === 'merge_eligible' ? 'Locally eligible · Broker disabled' : 'Unavailable here') : 'Local-only work';
  let authNote = hasRepo ? 'Merge broker disabled; acceptance does not authorize GitHub merge' : 'No repository tuple attached';
  if (intent) {
    if (['authorized', 'dispatching', 'merged'].includes(intent.state)) {
      authCls = 'live';
      authLabel = `Intent ${readable(intent.state)} (rev ${intent.revision})`;
      authNote = `Authoritative merge intent ${intent.id} for exact head ${intent.target.headSha.slice(0, 10)}…`;
    } else if (intent.state === 'reconciling') {
      authCls = 'current';
      authLabel = `Reconciling (rev ${intent.revision})`;
      authNote = 'PR reservation held; reconciliation is non-terminal and may persist indefinitely';
    } else {
      authCls = 'unavailable';
      authLabel = `Intent ${readable(intent.state)} (rev ${intent.revision})`;
      authNote = `Merge intent ${intent.id} did not authorize a merge`;
    }
  }

  let providerCls = 'unavailable';
  let providerLabel = card.state === 'integrated' ? 'Recorded integrated' : 'Not observed';
  let providerNote = 'Requires live GitHub App & provider reconciliation';
  if (intent?.state === 'merged') {
    providerCls = 'live';
    providerLabel = 'Provider-confirmed merged';
    providerNote = `Confirmed via authoritative merge intent ${intent.id} (PR #${intent.target.pullNumber})`;
  } else if (intent?.state === 'reconciling') {
    providerCls = 'current';
    providerLabel = 'Reconciling — not confirmed';
    providerNote = 'Awaiting definitive provider outcome; do not treat local review as settled';
  }

  return el('ol', 'verification-ladder',
    el('li', `ladder-step ${localDone ? 'live' : 'current'}`,
      el('span', 'label-caps', '1 · Local evidence'),
      el('strong', '', localLabel),
      el('span', 'muted', 'Human review against exact submitted head & frozen attachments')),
    el('li', `ladder-step ${authCls}`,
      el('span', 'label-caps', '2 · GitHub merge auth'),
      el('strong', '', authLabel),
      el('span', 'muted', authNote)),
    el('li', `ladder-step ${providerCls}`,
      el('span', 'label-caps', '3 · Provider merge'),
      el('strong', '', providerLabel),
      el('span', 'muted', providerNote)));
}

function renderMissionReviewsView() {
  const auth = getAuthority();
  if (!missionData) {
    return el('div', 'state-banner neutral',
      el('div', 'stack-xs',
        el('strong', '', 'Review queue unavailable for this session'),
        el('span', '', auth.canReview
          ? 'Could not load the mission review projection from the server. Refresh to try again.'
          : 'Your role does not have review queue access. Owners see the full queue; reviewers see assigned cards.')));
  }

  const awaiting = arr(missionData.cards).filter(c => c.awaiting);
  const reviewed = arr(missionData.cards).filter(c => !c.awaiting);

  const root = el('div', 'stack');
  root.append(el('section', 'stack',
    el('div', 'row-between',
      el('h2', '', `Awaiting review (${awaiting.length})`),
      el('span', 'muted', `Projection as of ${stamp(missionData.asOf)}`)),
    awaiting.length
      ? awaiting.map(c => renderReviewCard(c, missionData.reviewers))
      : el('div', 'empty-state', el('h3', '', 'No submissions awaiting review'), muted('When an agent submits exact-head evidence for a card, it appears here for assignment and distinct human review.'))));

  if (reviewed.length) {
    root.append(el('section', 'stack',
      el('h2', '', `Reviewed history (${reviewed.length})`),
      reviewed.map(c => renderReviewCard(c, missionData.reviewers))));
  }
  return root;
}

function renderReviewCard(c, reviewers) {
  const latest = c.submissions?.[0];
  const auth = getAuthority();
  const card = el('article', 'sheet');
  card.dataset.reviewCardId = c.id;

  const head = el('div', 'sheet-head',
    el('div', 'stack-xs',
      el('div', 'row',
        badge(readable(c.state), c.state === 'accepted' || c.state === 'integrated' ? 'ok' : c.stale ? 'danger' : c.awaiting ? 'info' : 'neutral'),
        badge(`Card rev ${c.revision}`, 'neutral'),
        c.stale && badge('Superseded plan', 'danger', 'warn')),
      el('h3', '', c.title),
      el('span', 'muted mono', `Package ${c.packageId}`)),
    c.blockerIds?.length > 0 && navAnchor('#mission/inbox', `${c.blockerIds.length} open decision blocker${c.blockerIds.length === 1 ? '' : 's'}`, 'btn btn-warn btn-sm'));

  const body = el('div', 'sheet-body stack');
  body.append(renderVerificationLadder(c, latest));

  // Submissions & check provenance
  for (let i = 0; i < arr(c.submissions).length; i++) {
    const s = c.submissions[i];
    const e = s.evidence;
    const isLatest = i === 0;
    const subContent = el('div', 'stack-sm',
      copyRow('Exact submitted head SHA', e.headSha),
      summaryList([
        ['Submitted by', mono(s.submittedBy)],
        ['Submitted at', stamp(s.submittedAt)],
        ['Repository tuple', e.repository
          ? `${e.repository.id} · PR #${e.repository.pullNumber} · base ${e.repository.baseRef} (submitter-reported — NOT verified with GitHub)`
          : 'Local only — no repository tuple; GitHub merge unavailable'],
        ['Requirements covered', arr(e.requirements).join(', ') || 'None'],
        ['Attached evidence IDs', arr(e.artifactIds).length ? arr(e.artifactIds).map(id => mono(id)) : 'None'],
      ]),
      el('div', 'stack-xs',
        el('span', 'label-caps', 'Submitter-reported test provenance'),
        arr(e.tests).length
          ? el('ul', 'plain-list', e.tests.map(t => el('li', 'row',
            badge(readable(t.outcome), t.outcome === 'passed' ? 'ok' : 'danger'),
            mono(t.command),
            el('span', 'muted', 'evidence:'),
            mono(t.artifactId))))
          : muted('No test results attached.')),
      el('div', 'stack-xs',
        el('span', 'label-caps', 'Reported risks'),
        arr(e.risks).length ? el('ul', 'plain-list', e.risks.map(rk => el('li', '', rk))) : muted('None reported.')));

    if (s.review) {
      subContent.append(el('div', 'state-banner ok',
        el('div', 'stack-xs',
          el('strong', '', `Recorded local review: ${readable(s.review.verdict)}`),
          el('span', '', `By ${s.review.reviewerId} at ${stamp(s.review.reviewedAt)}`),
          arr(s.review.findings).length > 0 && el('p', 'prose', s.review.findings.join('\n')))));
    }
    const det = disclosure(`Submission r${s.revision}${isLatest ? ' (latest)' : ''} · ${s.review ? readable(s.review.verdict) : 'not reviewed'}`, subContent);
    if (isLatest) det.open = true;
    body.append(det);
  }

  // Owner assignment form
  if (c.awaiting && reviewers) {
    const assignedText = arr(c.assignments).length
      ? c.assignments.map(a => `${a.name}${a.eligible ? '' : ' (ineligible)'}`).join(', ')
      : 'None assigned yet';
    const candidates = reviewers.filter(r => r.id !== latest?.submittedBy);
    const assignBox = el('div', 'package-item stack-sm',
      el('div', 'row-between', el('strong', '', 'Assigned reviewer'), el('span', 'muted', assignedText)));
    if (candidates.length) {
      const sel = el('select');
      sel.required = true;
      sel.append(new Option('Choose an active distinct human reviewer', ''));
      for (const r of candidates) sel.append(new Option(`${r.name} (${r.id})`, r.id));
      const assignBtn = el('button', 'btn btn-sm', 'Assign reviewer');
      assignBtn.type = 'submit';
      const form = el('form', 'row', field('Assign distinct human reviewer', sel), assignBtn);
      form.addEventListener('submit', e => {
        e.preventDefault();
        if (!sel.value) return;
        mutate(localPath(`cards/${pathId(c.id)}/assign-review`), { reviewerId: sel.value }, 'Reviewer assigned.');
      });
      assignBox.append(form);
    } else {
      assignBox.append(muted('No eligible distinct human has an active device. Enroll a reviewer in People & devices first.'));
    }
    body.append(assignBox);
  }

  // Server-projected accept blockers
  if (c.awaiting && arr(c.acceptBlockers).length) {
    body.append(el('div', 'state-banner warn',
      el('div', 'stack-xs',
        el('strong', '', 'Local acceptance blocked'),
        el('ul', 'plain-list', c.acceptBlockers.map(b => el('li', '', b))))));
  }

  // Distinct assigned reviewer form with draft preservation & fresh-review enforcement
  const rfp = reviewFingerprint(c, auth);
  let existingDraft = reviewDrafts.get(c.id);
  if (c.awaiting && c.pending) {
    const { cardId, ...tuple } = c.pending;
    let draft = existingDraft;
    if (!draft) {
      draft = {
        verdict: '',
        findings: '',
        dirty: false,
        seenHeadSha: rfp.headSha,
        seenRevision: rfp.revision,
        seenEvidenceDigest: rfp.evidenceDigest,
        seenEvidenceSig: rfp.evidenceSig,
        seenAuthoritySig: rfp.authoritySig,
        seenFingerprint: rfp.full,
        acknowledgedFingerprint: null,
        error: null,
        errorCode: null,
        requestId: null,
        requiresFreshReview: false,
        freshConfirmed: false,
        changeSummary: null,
      };
      reviewDrafts.set(c.id, draft);
    }

    const reviewBox = el('div', 'check-answers-box stack-sm');
    reviewBox.append(
      el('h4', '', 'Record local human review for this exact head'),
      copyRow('Evidence digest (exact tuple)', tuple.evidenceDigest));

    if (draft.error) {
      reviewBox.append(el('div', 'state-banner danger',
        el('div', 'stack-xs',
          el('strong', '', 'Review not recorded — your findings draft is preserved'),
          el('span', '', `${draft.error}${errorTag(draft.errorCode, draft.requestId)}`)),
        btn('Refresh latest submission', () => refreshWorkspace(), 'btn-sm', 'refresh')));
    }

    const submitBtn = el('button', 'btn btn-primary', 'Record local review');
    submitBtn.type = 'submit';
    if (draft.requiresFreshReview && !draft.freshConfirmed) submitBtn.disabled = true;

    if (draft.requiresFreshReview) {
      const freshCheck = el('input');
      freshCheck.type = 'checkbox';
      freshCheck.dataset.draftField = `review:${c.id}:fresh`;
      freshCheck.checked = Boolean(draft.freshConfirmed);
      freshCheck.addEventListener('change', () => {
        draft.freshConfirmed = freshCheck.checked;
        draft.acknowledgedFingerprint = freshCheck.checked ? rfp.full : null;
        submitBtn.disabled = !draft.freshConfirmed;
      });
      reviewBox.append(el('div', 'state-banner warn',
        el('div', 'stack-xs',
          el('strong', '', 'Submission, evidence, or authorization changed — fresh review required'),
          el('span', '', `${draft.changeSummary || 'The reviewed head, evidence, or revision changed.'} Verify the new head SHA and test provenance above before submitting.`),
          el('label', 'check-label', freshCheck, 'I reviewed the updated submission head, evidence digest, and authority.'))));
    }

    const verdictSelect = el('select');
    verdictSelect.required = true;
    verdictSelect.dataset.draftField = `review:${c.id}:verdict`;
    verdictSelect.append(new Option('Choose verdict', ''), new Option('Request rework (returns card to ready)', 'rework'));
    if (!arr(c.acceptBlockers).length) {
      verdictSelect.append(new Option(latest?.evidence?.repository
        ? 'Accept local board evidence (marks merge_eligible — does NOT merge on GitHub)'
        : 'Accept local work (completes card locally)', 'accept'));
    }
    verdictSelect.value = draft.verdict;
    verdictSelect.addEventListener('change', () => {
      draft.verdict = verdictSelect.value;
      draft.dirty = true;
    });

    const findingsArea = el('textarea');
    findingsArea.rows = 3;
    findingsArea.maxLength = 16000;
    findingsArea.dataset.draftField = `review:${c.id}:findings`;
    findingsArea.placeholder = 'Record observed verification findings or required rework…';
    findingsArea.value = draft.findings;
    findingsArea.addEventListener('input', () => {
      draft.findings = findingsArea.value;
      draft.dirty = true;
    });

    const form = el('form', 'form-stack',
      field('Verdict', verdictSelect),
      field('Review findings', findingsArea),
      el('p', 'muted', 'Submitting binds your verdict to exact head ' + tuple.headSha.slice(0, 12) + '… and revision ' + tuple.expectedRevision + '. No external merge is dispatched.'),
      el('div', 'row', submitBtn));

    form.addEventListener('submit', async e => {
      e.preventDefault();
      draft.dirty = true;
      if (!verdictSelect.value) return;
      if (draft.requiresFreshReview && !draft.freshConfirmed) return;
      const note = findingsArea.value.trim();
      draft.error = null;
      draft.errorCode = null;
      draft.requestId = null;
      await act(async () => {
        try {
          await request(apiPath(`cards/${pathId(cardId)}/reviews`), {
            ...tuple,
            verdict: verdictSelect.value,
            findings: note ? [note] : [],
          });
          reviewDrafts.delete(c.id);
        } catch (err) {
          draft.error = err.message;
          draft.errorCode = err.code || null;
          draft.requestId = err.requestId || null;
          if ([409, 412, 403].includes(err.status)) {
            draft.requiresFreshReview = true;
            draft.freshConfirmed = false;
            draft.acknowledgedFingerprint = null;
            draft.changeSummary = err.code === 'submission_mismatch'
              ? 'A newer submission replaced the head you were reviewing.'
              : err.status === 403
                ? 'Your review assignment or permission changed.'
                : 'The card revision changed on the server.';
            needsRefresh = true;
          }
          render();
          throw err;
        }
      }, 'Local human review recorded. No GitHub merge was authorized.', { refresh: true, preserveOnError: true });
    });

    reviewBox.append(form);
    body.append(reviewBox);
  } else if (c.awaiting || existingDraft?.dirty) {
    const reasonCopy = !c.awaiting
      ? 'This card is no longer awaiting review on the server.'
      : ({
        stale_plan: 'This submission belongs to a superseded plan and cannot be reviewed against the current baseline.',
        submitter_cannot_self_review: 'Independent review required: the actor who submitted this work cannot review it.',
        not_assigned: 'Assign a distinct active human reviewer above before recording a verdict.',
        missing_scope: 'Your session lacks card:review permission.',
      }[c.reviewReason] || 'Only a distinct, currently assigned human can record a review verdict.');
    body.append(el('div', 'state-banner neutral', el('span', '', reasonCopy)));
    if (existingDraft?.dirty && existingDraft.findings?.trim()) {
      body.append(el('div', 'state-banner warn',
        el('div', 'stack-xs',
          el('strong', '', 'Preserved unsent review findings'),
          el('span', '', 'Your review authority or the card state changed, so your unsent findings are preserved below for copying:'),
          codeBlock(existingDraft.findings))));
    }
  }

  body.append(disclosure('Audit identifiers', el('div', 'stack-sm', copyRow('Card ID', c.id), copyRow('Package ID', c.packageId))));
  card.append(head, body);
  return card;
}

// --- Mission Tab 3: Work Windows & Handover ---

function renderMissionWindowsView() {
  const w = missionData?.windows;
  if (!w) {
    return el('div', 'state-banner neutral',
      el('div', 'stack-xs',
        el('strong', '', 'Work windows require owner or director authority'),
        el('span', '', 'Only project owners and directors can open, pause, or inspect bounded local authorization windows.')));
  }

  const root = el('div', 'stack');
  const current = w.items.find(i => i.current && !['stopped', 'expired'].includes(i.state));

  // Create window section
  const controlsSheet = el('section', 'sheet',
    el('div', 'sheet-head',
      el('div', 'stack-xs',
        el('h2', '', 'Local authorization window'),
        muted('Bounds which enrolled agents can claim which released batches, with hard claim and time limits. Review stays human; GitHub merge remains disabled.'))));
  const controlsBody = el('div', 'sheet-body stack');

  if (current) {
    controlsBody.append(el('div', 'state-banner info',
      el('span', '', `A current window (${current.id}, ${readable(current.state)}) is active or paused. A new window can be created after it expires at ${stamp(current.endsAt)}.`)));
  } else if (w.policyVersion === null) {
    controlsBody.append(el('div', 'state-banner neutral',
      el('span', '', 'Built-in local window creation is unavailable under the current operator policy or session authority.')));
  } else if (!w.batches.length) {
    controlsBody.append(el('div', 'empty-state',
      el('h3', '', 'Release a wave first'),
      muted('A local authorization window binds to already released batches from the current approved plan.'),
      el('div', 'row', navAnchor('#plan', 'Go to Plan & board', 'btn btn-sm'))));
  } else {
    controlsBody.append(buildWindowCreateForm(w));
  }
  controlsSheet.append(controlsBody);
  root.append(controlsSheet);

  // Recorded windows list
  const listSheet = el('section', 'sheet',
    el('div', 'sheet-head', el('h2', '', `Recorded windows (${w.items.length})`)),
    el('div', 'sheet-body stack',
      w.items.length ? w.items.map(item => renderWindowItem(item, w.canAuthorize))
        : el('div', 'empty-state', el('h3', '', 'No windows recorded'), muted('Open a bounded local window above to control unattended claims and inspect runway/handover reports.'))));
  root.append(listSheet);

  if (windowReport) {
    root.append(renderWindowReportCard(windowReport));
  }
  return root;
}

function buildWindowCreateForm(w) {
  const startInput = el('input');
  startInput.type = 'datetime-local';
  const durationInput = el('input');
  durationInput.type = 'number'; durationInput.required = true; durationInput.min = '1'; durationInput.max = '720'; durationInput.value = '60';
  const claimsInput = el('input');
  claimsInput.type = 'number'; claimsInput.required = true; claimsInput.min = '1'; claimsInput.max = '128'; claimsInput.value = '2';

  const batchChecks = w.batches.map(b => {
    const cb = el('input'); cb.type = 'checkbox'; cb.name = 'batches'; cb.value = b.id; cb.checked = w.batches.length === 1;
    return el('label', 'check-label', cb, `Wave ${b.wave} — ${b.cards.map(c => c.title).join(', ')} (${b.id})`);
  });
  const agentChecks = w.agents.map(a => {
    const cb = el('input'); cb.type = 'checkbox'; cb.name = 'agents'; cb.value = a.id;
    return el('label', 'check-label', cb, `${a.name} (${a.id})`);
  });

  const submitBtn = el('button', 'btn btn-primary', 'Open local window');
  submitBtn.type = 'submit';
  const form = el('form', 'form-stack',
    el('div', 'form-grid-2',
      field('Start time (local; blank means now)', startInput),
      field('Duration (minutes)', durationInput),
      field('Maximum new claims', claimsInput)),
    el('fieldset', 'stack-sm', el('legend', '', 'Released batches in scope'), ...batchChecks),
    el('fieldset', 'stack-sm', el('legend', '', 'Eligible active agents (leave empty for manual-only mode)'),
      ...(agentChecks.length ? agentChecks : [muted('No active agent devices enrolled yet. Leave unchecked to open a manual window, or enroll an agent in People & devices.')])),
    el('div', 'row', submitBtn));

  form.addEventListener('submit', e => {
    e.preventDefault();
    const fd = new FormData(form);
    const batchIds = fd.getAll('batches');
    const agentIds = fd.getAll('agents');
    const starts = startInput.value ? new Date(startInput.value).getTime() : Date.now();
    if (!Number.isFinite(starts) || !batchIds.length) {
      announce('', 'Choose at least one released batch and a valid start time.');
      return;
    }
    const endsAt = new Date(starts + Number(durationInput.value) * 60_000).toISOString();
    mutate(apiPath('windows'), {
      startsAt: new Date(starts).toISOString(),
      endsAt,
      agentIds,
      batchIds,
      repositoryIds: [],
      mergeMode: 'none',
      maxClaims: Number(claimsInput.value),
      policyVersion: w.policyVersion,
    }, 'Local authorization window opened.');
  });
  return form;
}

function renderWindowItem(item, canAuthorize) {
  const tone = item.state === 'active' ? 'ok' : item.state === 'paused' ? 'warn' : item.state === 'scheduled' ? 'info' : 'neutral';
  const actions = el('div', 'row',
    btn('Runway preview', () => loadWindowReport(item.id, 'preview'), 'btn-sm'),
    btn('Handover report', () => loadWindowReport(item.id, 'handover'), 'btn-sm'));
  if (canAuthorize && item.current && ['scheduled', 'active'].includes(item.state)) {
    actions.append(btn('Pause new claims', () => mutate(
      apiPath(`windows/${pathId(item.id)}/pause`),
      { expectedRevision: item.revision },
      'Paused new claims. Work already in flight is preserved.'), 'btn-warn btn-sm', 'pause'));
  }

  return el('article', 'package-item stack-sm',
    el('div', 'row-between',
      el('div', 'row',
        badge(readable(item.state), tone),
        item.current && badge('Current', 'info'),
        item.mode && badge(readable(item.mode), 'neutral'),
        badge(`Rev ${item.revision}`, 'neutral')),
      actions),
    summaryList([
      ['Schedule', `${stamp(item.startsAt)} → ${stamp(item.endsAt)}`],
      ['Claim budget', typeof item.claimsUsed === 'number' ? `${item.claimsUsed} used / ${item.maxClaims} max (${item.maxParallel} max parallel)` : 'Inspect preview or handover for claim accounting'],
      ['Batches', arr(item.batchIds).join(', ')],
      ['Window ID', mono(item.id)],
    ]));
}

async function loadWindowReport(windowId, kind) {
  await act(async () => {
    const data = await request(localPath(`windows/${pathId(windowId)}/${kind}`));
    windowReport = { windowId, kind, data };
    render();
  }, `Loaded window ${kind}.`, { refresh: false, focus: '#window-report-heading' });
}

function renderWindowReportCard({ kind, data }) {
  const w = data.window;
  const heading = el('h2', '', kind === 'preview' ? 'Estimated runway preview' : 'Window handover report');
  heading.id = 'window-report-heading';
  heading.tabIndex = -1;

  const body = el('div', 'sheet-body stack');
  body.append(summaryList([
    ['Window ID', mono(w.id)],
    ['State & mode', `${readable(w.status)} · ${readable(w.mode)}`],
    ['Claim accounting', `${w.claims.used} used · ${w.claims.remaining} remaining · max ${w.maxParallel} parallel`],
    ['Active window', `${stamp(w.startsAt)} → ${stamp(w.expiresAt)} (as of ${stamp(w.asOf)})`],
    w.watermark && ['Event watermark', mono(w.watermark)],
  ]));

  const renderRunwayList = rows => arr(rows).length
    ? el('ul', 'plain-list', rows.map(row => el('li', 'package-item',
      el('div', 'row-between',
        el('strong', 'mono', row.packageId),
        badge(readable(row.availability), row.availability === 'ready' ? 'ok' : row.availability === 'active' ? 'info' : 'warn')),
      el('span', 'muted', `${row.effortMinutes == null ? 'Unknown effort' : `${row.effortMinutes} min estimate`}${row.blockedByPackages?.length ? ` · Needs: ${row.blockedByPackages.join(', ')}` : ''}${row.reasons?.length ? ` · ${row.reasons.map(readable).join('; ')}` : ''}`))))
    : muted('None recorded.');

  if (kind === 'preview') {
    const f = data.forecast;
    if (data.policyIssue) body.append(el('div', 'state-banner warn', el('span', '', `Policy issue: ${readable(data.policyIssue)}`)));
    body.append(
      el('div', 'state-banner neutral',
        el('div', 'stack-xs',
          el('strong', '', `Estimate: ${f.estimatedCardCount.min}–${f.estimatedCardCount.max} cards (${f.confidence} confidence — not a guarantee)`),
          el('span', '', f.unknownEffortPackageIds.length ? `Unknown effort: ${f.unknownEffortPackageIds.join(', ')}` : 'All packages in scope have effort estimates.'),
          el('ul', 'plain-list', arr(f.assumptions).map(a => el('li', 'muted', `• ${a}`))))),
      el('h3', '', 'Selected work runway'),
      renderRunwayList(data.packages));
  } else {
    body.append(
      w.status === 'paused' && el('div', 'state-banner warn',
        el('span', '', 'New claims are paused. Active claims listed below were already in flight and continue to reconcile until settled or expired.')),
      el('h3', '', `Recorded claims (${arr(data.claims).length})`),
      arr(data.claims).length
        ? el('ul', 'plain-list', data.claims.map(cl => el('li', 'package-item stack-xs',
          el('div', 'row-between', mono(cl.cardId), badge(readable(cl.status), cl.status === 'active' ? 'info' : ['parked', 'expired', 'superseded'].includes(cl.status) ? 'warn' : 'ok')),
          el('span', 'muted', `Agent ${cl.actorId} · claimed ${stamp(cl.at)}`),
          cl.evidence && el('span', 'mono muted', `Submitted head ${cl.evidence.headSha} · checks: ${cl.evidence.checks.map(ch => `${ch.outcome} (${ch.artifactId})`).join(', ')}`))))
        : muted('No agent claims recorded in this window.'),
      summaryList([
        ['Locally accepted', arr(data.accepted).join(', ') || 'None'],
        ['Failed checks', arr(data.failedChecks).join(', ') || 'None'],
        ['Parked, expired, or superseded', arr(data.stoppedOrParked).join(', ') || 'None'],
        ['External / reconciling actions', arr(data.inFlight).length ? `${data.inFlight.length} in flight or reconciling` : 'None (GitHub merge broker disabled)'],
      ]),
      el('h3', '', 'Needs human action'),
      renderRunwayList(data.humanNeeds),
      el('h3', '', 'Upcoming work'),
      renderRunwayList(data.upcoming),
      muted('This local handover reports local board records only and does not claim a verified GitHub merge.'));
  }

  return el('section', 'sheet',
    el('div', 'sheet-head', heading, btn('Close report', () => { windowReport = null; render(); }, 'btn-sm btn-quiet')),
    body);
}

// --- Mission Tab 4: Merge & Provider Status ---

function renderIllustrativeMergePanel(reviews) {
  return el('section', 'sheet',
    el('div', 'sheet-head',
      el('div', 'stack-xs',
        el('div', 'row', el('h2', '', 'Review context'), badge('Illustrative fixture', 'warn')),
        muted('Synthetic demo example only. No live GitHub repository is connected and no merge can be dispatched.'))),
    el('div', 'sheet-body stack',
      reviews.map(rv => el('article', 'stack-sm',
        el('h3', '', rv.title),
        el('p', 'muted', `${rv.repository}${rv.pullNumber != null ? ` · PR #${rv.pullNumber}` : ''}`),
        copyRow('Exact head SHA (fixture)', rv.headSha),
        copyRow('Base at verification (fixture)', rv.verifiedBaseSha),
        summaryList([
          ['Reviewer', rv.reviewer],
          ['Check provenance', el('ul', 'plain-list', arr(rv.checks).map(ch => el('li', '', badge(ch, 'ok'))))],
          ['Merge authority', 'Unavailable — GitHub merge broker is disabled in this local preview.'],
        ]),
        el('p', 'muted', 'Illustrative only. This is not a live GitHub review, provider check, or merge authorization.')))));
}

function renderProviderBoundaryCard() {
  return el('section', 'sheet',
    el('div', 'sheet-head', el('div', 'stack-xs', el('h2', '', 'Provider merge boundary'), badge('GitHub merge broker: disabled', 'neutral'))),
    el('div', 'sheet-body stack-sm',
      el('ol', 'verification-ladder',
        el('li', 'ladder-step live',
          el('span', 'label-caps', '1 · Local evidence'),
          el('strong', '', 'Human board review'),
          el('span', 'muted', 'Accepting repo-reported evidence marks merge_eligible locally only')),
        el('li', 'ladder-step unavailable',
          el('span', 'label-caps', '2 · GitHub merge auth'),
          el('strong', '', 'Broker disabled (501)'),
          el('span', 'muted', 'POST /merge-intents returns 501 capability_unavailable in preview')),
        el('li', 'ladder-step unavailable',
          el('span', 'label-caps', '3 · Provider merge'),
          el('strong', '', 'Authoritative GET only'),
          el('span', 'muted', 'Only GET /merge-intents/{id} returning merged proves provider settlement'))),
      el('p', 'muted', 'A sample PR, successful local tests, or a manual board answer never establish a provider merge.')));
}

function renderAuthoritativeMergeIntentCard(rec) {
  if (rec.status !== 200 || !rec.target) {
    return el('article', 'package-item stack-sm',
      el('div', 'row-between',
        el('strong', 'mono', rec.id),
        badge(rec.status === 404 ? 'Not found (404)' : readable(rec.errorCode || 'Lookup error'), 'danger')),
      el('p', 'muted', `${rec.errorMessage || 'Could not retrieve merge intent.'}${errorTag(rec.errorCode, rec.requestId)}`),
      el('span', 'muted', `Checked ${stamp(rec.fetchedAt)}${rec.eventSequence ? ` · triggered by seq ${rec.eventSequence}` : ''}`));
  }
  const t = rec.target;
  const stateTone = rec.state === 'merged' ? 'ok'
    : ['reconciling', 'dispatching', 'authorized'].includes(rec.state) ? 'warn'
    : 'danger';
  const card = el('article', 'package-item stack-sm');
  card.dataset.mergeIntentId = rec.id;
  card.append(
    el('div', 'row-between',
      el('div', 'row',
        el('strong', 'mono', rec.id),
        badge(readable(rec.state), stateTone),
        badge(`Rev ${rec.revision}`, 'neutral')),
      btn('Re-check authoritative status', () => act(async () => {
        await fetchAuthoritativeMergeIntent(rec.id, eventSync.cursor);
        renderPreservingDraftFocus();
      }, `Refreshed merge intent ${rec.id}.`, { refresh: false }), 'btn-sm', 'refresh')),
    rec.state === 'reconciling' && el('div', 'state-banner warn',
      el('div', 'stack-xs',
        el('strong', '', 'Reconciling — PR reservation held (non-terminal)'),
        el('span', '', 'This intent holds the repository/PR reservation and may persist indefinitely. Do not interpret local board acceptance or branch state as a confirmed merge.'))),
    rec.state === 'merged' && el('div', 'state-banner ok',
      el('span', '', 'Provider-confirmed merged via authoritative merge intent status.')),
    summaryList([
      ['Repository & PR', `repo ${t.repositoryId} · PR #${t.pullNumber} → ${t.targetRef}`],
      ['Method & policy', `${readable(t.method)} · policy v${t.policyVersion}`],
      ['Expires', stamp(t.expiresAt)],
      ['Retrieved', `${stamp(rec.fetchedAt)}${rec.eventSequence ? ` (after merge.changed seq ${rec.eventSequence})` : ''}`],
    ]),
    copyRow('Exact head SHA', t.headSha),
    copyRow('Verified base SHA', t.verifiedBaseSha),
    copyRow('Evidence digest', t.evidenceDigest));
  return card;
}

function renderMissionMergesView() {
  const mergeEligible = arr(model.cards).filter(c => c.state === 'merge_eligible');
  const root = el('div', 'stack');
  root.append(renderProviderBoundaryCard());

  // Authoritative merge status lookup & live merge.changed records
  const intentInput = el('input');
  intentInput.required = true;
  intentInput.maxLength = 96;
  intentInput.pattern = '[A-Za-z0-9][A-Za-z0-9_-]{0,95}';
  intentInput.placeholder = 'e.g. intent_01';
  const lookupBtn = el('button', 'btn btn-sm btn-primary', 'Check authoritative status');
  lookupBtn.type = 'submit';
  const lookupForm = el('form', 'row', field('Merge intent ID', intentInput), lookupBtn);
  lookupForm.addEventListener('submit', async e => {
    e.preventDefault();
    const id = intentInput.value.trim();
    if (!id) return;
    await act(async () => {
      const rec = await fetchAuthoritativeMergeIntent(id, eventSync.cursor);
      render();
      if (rec?.status !== 200) {
        announce('', `Merge intent ${id}: ${rec.errorMessage}${errorTag(rec.errorCode, rec.requestId)}`);
      }
    }, `Retrieved authoritative status for merge intent ${id}.`, { refresh: false });
  });

  const intentsList = [...mergeIntents.values()];
  root.append(el('section', 'sheet',
    el('div', 'sheet-head',
      el('div', 'stack-xs',
        el('h2', '', `Authoritative merge intents (${intentsList.length})`),
        muted('Retrieved from GET /api/v1/projects/{projectId}/merge-intents/{intentId}. Incoming merge.changed events automatically refresh the matching intent.'))),
    el('div', 'sheet-body stack',
      lookupForm,
      intentsList.length
        ? intentsList.map(renderAuthoritativeMergeIntentCard)
        : muted('No merge intents observed yet in this session. When a merge.changed event arrives or you look up an intent ID above, its authoritative state appears here.'))));

  if (mergeEligible.length) {
    root.append(el('section', 'sheet',
      el('div', 'sheet-head', el('h2', '', `Locally merge-eligible cards (${mergeEligible.length})`), muted('Passed local human review only — merge_eligible is NOT integrated.')),
      el('div', 'sheet-body stack-sm',
        mergeEligible.map(c => el('div', 'package-item',
          el('div', 'row-between', el('strong', '', c.title), badge('Merge eligible (local only)', 'info')),
          el('span', 'mono muted', `${c.id} · rev ${c.revision}`))))));
  }

  if (arr(model.mergeReviews).length) {
    root.append(renderIllustrativeMergePanel(model.mergeReviews));
  }
  return root;
}

// ============================================================================
// WORKSPACE SETTINGS: PI PLANNER
// ============================================================================

const PI_ERROR_MESSAGES = new Map([
  ['stale_revision', 'The revision changed. Reload and review the latest state.'],
  ['stale_graph_revision', 'The working graph changed after review. Reload the proposal queue and review the relationship changes before applying.'],
  ['pi_config_changed', 'The planner configuration changed. Reload and review the latest state.'],
  ['pi_live_not_approved', 'The planner is disabled or its active profile is not usable. Review Pi settings.'],
  ['pi_model_unavailable', 'That provider and model are not supported. Choose an exact model from the Pi settings catalog.'],
  ['pi_go_broker_credential', 'OpenCode Go credentials are managed by the server operator. Do not enter a key here.'],
  ['pi_profile_mode_mismatch', 'OpenCode Go and test profiles are separate. Save a new profile for the other mode.'],
  ['pi_go_required', 'Planning requires an active OpenCode Go profile. Reload Studio and check the active model.'],
  ['pi_go_grant_unavailable', 'No OpenCode Go authorization is available. Ask your server operator to provision access.'],
  ['pi_go_not_enabled', 'OpenCode Go is not enabled on this installation. The local planner works without it.'],
  ['owner_required', 'Only a workspace owner can request live planning.'],
  ['turn_active', 'A Pi turn is already in progress. Review its status before sending another request.'],
  ['pi_go_legacy_job', 'Legacy planning jobs are not available in OpenCode Go mode. Use Ask Pi in Studio Chat or select a test profile.'],
  ['invalid_selection', 'Select one requirement, 1–8 acceptance criteria, and at most 16 total sources at their current revisions.'],
  ['pi_budget_exceeded', 'The test planner budget is exhausted. No real spend occurred.'],
  ['rate_limited', 'Too many requests. Review current state before trying again.'],
  ['pi_credential_unavailable', 'The test credential is unavailable. Review Pi settings.'],
  ['pi_worker_unavailable', 'The isolated test worker is unavailable.'],
]);

function piHttpError(status, code) {
  if (status === 401) return 'Your session expired. Pair again to open the workspace.';
  if (status === 403) return 'This action requires the current human workspace owner.';
  if (status === 404) return 'The requested Pi record or project is unavailable.';
  return PI_ERROR_MESSAGES.get(code) || `The Pi request failed (HTTP ${status}).`;
}

function piMessage(err) {
  return err.status ? `${piHttpError(err.status, err.code)}${errorTag(err.code, err.requestId)}`
    : 'No confirmed response from the Pi service.';
}

function newPiState() {
  return { settings: null, profileId: '', settingsRead: false, settingsWrite: false, settingsBlocked: false,
    settingsMessage: '', jobs: null, jobsRead: false, jobsWrite: false, jobsBlocked: false,
    plan: null, planWriting: false,
    proposalRead: false, proposalMessage: '',
    uncertainQueue: null, uncertainCancels: new Set(), jobsGeneration: 0, jobsMessage: '', timer: null };
}

function canManagePi() {
  const auth = getAuthority();
  return auth.role === 'owner' && auth.actorType === 'human';
}

function clearPiSecret() {
  const secret = document.querySelector('#pi-replacement');
  if (secret) secret.value = '';
}

function piModeLabel(mode = model?.pi?.mode) {
  return { demo: 'Deterministic demo', test: 'Configured test', go: 'OpenCode Go · live', disabled: 'Disabled' }[mode] || 'Unavailable';
}

const piGoProvider = 'opencode-go';
const piGoLocalCheck = 'Local check passed: rizzforge supports this model. No provider request was made and authorization was not verified.';
const piPath = suffix => localPath(`pi/${suffix}`);
const piOptions = { sanitized: true };
const piRevision = n => Number.isSafeInteger(n) && n > 0;
const ambiguousPiWrite = err => !err.status || (err.status >= 500 &&
  !['pi_worker_unavailable', 'pi_credential_unavailable'].includes(err.code));

function acceptPiSettings(data) {
  if (!piRevision(data?.revision) || !['demo', 'test', 'go', 'disabled'].includes(data.mode) ||
      !Array.isArray(data.catalog) || !Array.isArray(data.profiles)) throw new Error('No settings received');
  // Retain only the documented safe Settings projection, never request material.
  pi.settings = {
    revision: data.revision, mode: data.mode, activeProfileId: data.activeProfileId,
    goEnabled: data.goEnabled === true,
    catalog: data.catalog.map(({ providerId, label, modelIds, endpoint, checkSupported }) =>
      ({ providerId, label, modelIds, endpoint, checkSupported })),
    profiles: data.profiles.map(({ id, revision, providerId, modelId, credentialState, credentialVersion, checkState, entitlementState }) =>
      ({ id, revision, providerId, modelId, credentialState, credentialVersion, checkState,
        ...(entitlementState === 'not_verified' && { entitlementState }) })),
  };
  const active = pi.settings.profiles.find(p => p.id === pi.settings.activeProfileId);
  model.pi = { mode: data.mode, revision: data.revision,
    providerId: active?.providerId ?? null, modelId: active?.modelId ?? null };
  scheduleGoPlan();
  const railStatus = document.querySelector('#pi-capability');
  if (railStatus) railStatus.textContent = piModeLabel();
}

async function loadPiSettings({ explicit = false } = {}) {
  if (!canManagePi() || pi.settingsRead || pi.settingsWrite || offline) return;
  const scope = pi;
  scope.settingsRead = true;
  clearPiSecret();
  updatePiSettingsControls();
  try {
    const data = await request(piPath('settings'), undefined, piOptions);
    if (scope !== pi || !canManagePi()) return;
    acceptPiSettings(data);
    if (explicit || !scope.settingsBlocked) scope.settingsMessage = 'Pi settings reloaded.';
    if (explicit) scope.settingsBlocked = false;
    if (!scope.settings.profiles.some(p => p.id === scope.profileId)) scope.profileId = '';
  } catch (err) {
    if (scope !== pi) return;
    if (err.status === 403 || err.status === 404) { scope.settings = null; clearPiSecret(); }
    scope.settingsMessage = piMessage(err);
    scope.settingsBlocked = true;
  } finally {
    scope.settingsRead = false;
    if (scope === pi) paintPiSettings({ focus: explicit ? '#pi-reload-settings' : null });
  }
}

async function writePiSettings(suffix, body, message, completed) {
  if (!canManagePi() || pi.settingsRead || pi.settingsWrite || pi.settingsBlocked || offline) return;
  const scope = pi;
  const previousIds = new Set(arr(scope.settings?.profiles).map(p => p.id));
  const savingProfileId = body.profileId;
  scope.settingsWrite = true;
  try {
    const pending = request(piPath(suffix), body, piOptions);
    if (body.credential?.action === 'replace') body.credential.value = '';
    body = null;
    clearPiSecret();
    updatePiSettingsControls();
    const data = await pending;
    if (scope !== pi || !canManagePi()) return;
    acceptPiSettings(data);
    if (suffix === 'profiles') {
      scope.profileId = savingProfileId ?? scope.settings.profiles.find(p => !previousIds.has(p.id))?.id ?? '';
    }
    const checked = suffix.endsWith('/check') && scope.settings.profiles.find(p => p.id === scope.profileId)?.checkState;
    if (checked === 'local_only') message = piGoLocalCheck;
    if (checked === 'missing') {
      message = 'Credential missing. Restore the installation key or replace the credential for this profile.';
      completed = '#pi-credential-action';
    }
    scope.settingsMessage = message;
    announce(message);
  } catch (err) {
    if (scope !== pi) return;
    const uncertain = ambiguousPiWrite(err);
    scope.settingsBlocked = uncertain || [403, 404, 409, 412].includes(err.status);
    if (err.status === 403 || err.status === 404) scope.settings = null;
    scope.settingsMessage = `${piMessage(err)}${uncertain ? ' Outcome unknown. Reload Pi settings and review the saved records before making another change.' : ''}`;
    announce('', scope.settingsMessage);
  } finally {
    scope.settingsWrite = false;
    if (scope === pi) paintPiSettings({ focus: scope.settingsBlocked ? '#pi-reload-settings' : completed });
  }
}

function updatePiSettingsControls() {
  const root = document.querySelector('#pi-settings');
  if (!root) return;
  const locked = pi.settingsRead || pi.settingsWrite || offline;
  const reload = root.querySelector('#pi-reload-settings');
  if (reload) reload.disabled = locked;
  for (const group of root.querySelectorAll('fieldset')) group.disabled = locked || pi.settingsBlocked;
}

function renderPiSettings() {
  const header = el('div', 'view-header', el('div', 'view-header-title',
    el('h1', '', 'Workspace settings'), el('p', '', 'Manage the workspace planner.')));
  const root = el('section', 'sheet');
  root.id = 'pi-settings';
  drawPiSettings(root);
  if (canManagePi()) queueMicrotask(() => { if (root.isConnected) loadPiSettings(); });
  const transport=el('section','sheet',el('div','sheet-head',el('h2','','Private contributor access')),el('div','sheet-body stack',
    muted(getCapabilities().tailcat==='disabled'?'Local workspace. An operator can enable the private Tailcat profile for remote contributors.':'Private Tailcat profile is enabled. Use separate invites for each person and agent.'),
    navAnchor('#people','Manage invitations and devices','btn btn-sm')));
  return canManagePi()?[header,root,transport]:[header,root];
}

function paintPiSettings({ focus } = {}) {
  if (currentRoute().view !== 'settings') return;
  const root = document.querySelector('#pi-settings');
  if (!root) return;
  clearPiSecret();
  drawPiSettings(root);
  if (focus) root.querySelector(focus)?.focus({ preventScroll: true });
}

function drawPiSettings(root) {
  const reload = btn('Reload Pi settings', () => loadPiSettings({ explicit: true }), 'btn-sm', 'refresh');
  reload.id = 'pi-reload-settings';
  reload.disabled = offline || pi.settingsRead || pi.settingsWrite;
  root.replaceChildren(el('div', 'sheet-head', el('h2', '', 'Pi planner'), canManagePi() && reload));
  if (!canManagePi()) { root.append(el('div', 'sheet-body', muted('Only the current human workspace owner can manage Pi settings.'))); return; }
  const settings = pi.settings;
  const body = el('div', 'sheet-body stack', pi.settingsMessage && muted(pi.settingsMessage));
  root.append(body);
  if (!settings) { if (!pi.settingsMessage) body.append(muted('Loading Pi settings…')); return; }

  body.prepend(
    el('div', 'state-banner info', el('div', 'stack-xs',
      el('strong', '', 'Settings run locally'),
      el('span', '', 'Saving or checking does not activate a profile. Demo and test modes run locally.'),
      settings.goEnabled && el('span', '', 'You can prepare an OpenCode Go profile here. The catalog lists models supported by rizzforge, not models authorized by a grant. Saving, checking, and activating never contact the provider or verify access.'))));

  const active = settings.profiles.find(p => p.id === settings.activeProfileId);
  const goUnavailable = settings.mode === 'go' && !settings.goEnabled;
  const modeLabel = settings.mode === 'go' ? (goUnavailable ? 'OpenCode Go · unavailable' : 'OpenCode Go · selected') : piModeLabel(settings.mode);
  const locked = pi.settingsRead || pi.settingsWrite || pi.settingsBlocked || offline;
  const mode = el('fieldset', 'stack-sm', el('legend', '', 'Planner mode'),
    summaryList([['Current mode', modeLabel], ['Configuration revision', String(settings.revision)],
      active && ['Active profile', mono(`${active.providerId} / ${active.modelId} · ${active.id}`)]]),
    goUnavailable && muted('The saved OpenCode Go selection cannot run on this installation. Select demo or activate a local test profile to resume planning.'),
    el('div', 'row', ...[['demo', 'Use demo planner'], ['disabled', 'Disable planner']].map(([value, label]) => {
      const control = btn(label, () => writePiSettings('selection', { expectedRevision: settings.revision, mode: value },
        `${piModeLabel(value)} selected.`, '#pi-profile'), 'btn-sm');
      control.disabled = settings.mode === value;
      return control;
    })));
  mode.disabled = locked;
  body.append(mode);

  const picker = el('select');
  picker.id = 'pi-profile';
  picker.append(new Option('New profile', ''), ...settings.profiles.map(p =>
    new Option(`${p.providerId} / ${p.modelId} · ${p.id}`, p.id)));
  picker.value = pi.profileId;
  picker.addEventListener('change', () => {
    pi.profileId = picker.value;
    pi.settingsMessage = '';
    paintPiSettings({ focus: '#pi-profile' });
  });
  const profile = settings.profiles.find(p => p.id === pi.profileId);
  const provider = el('select');
  provider.required = true;
  const savedGo = profile?.providerId === piGoProvider;
  const unavailableProfile = savedGo && !settings.goEnabled;
  provider.disabled = unavailableProfile;
  provider.append(new Option('Select a provider', ''), ...settings.catalog
    .filter(c => !profile || (c.providerId === piGoProvider) === savedGo)
    .map(c => new Option(c.label, c.providerId)));
  provider.value = profile?.providerId ?? '';
  const modelPicker = el('select');
  modelPicker.required = true;
  const endpoint = el('p', 'muted');
  function refreshModels(value) {
    const catalogProvider = settings.catalog.find(c => c.providerId === provider.value);
    modelPicker.replaceChildren(new Option('Select an exact model', ''), ...arr(catalogProvider?.modelIds).map(id => new Option(id, id)));
    modelPicker.value = arr(catalogProvider?.modelIds).includes(value) ? value : '';
    modelPicker.disabled = !catalogProvider;
    endpoint.textContent = catalogProvider ? (provider.value === piGoProvider
      ? 'OpenCode Go requests are routed through the server broker.' : `Endpoint: ${catalogProvider.endpoint}`) : '';
  }
  refreshModels(profile?.modelId);

  const action = el('select');
  action.id = 'pi-credential-action';
  action.setAttribute('aria-label', 'Credential action');
  action.append(new Option('Leave unchanged', 'unchanged'), new Option('Replace credential', 'replace'));
  if (profile) action.append(new Option('Unlink credential', 'unlink'));
  const secret = el('input');
  secret.id = 'pi-replacement';
  secret.type = 'password';
  secret.autocomplete = 'new-password';
  secret.spellcheck = false;
  const secretSlot = el('div');
  const credentialFields = el('div', 'stack-sm', field('Credential action', action, 'Optional, for local testing only. Use a synthetic value.'), secretSlot);
  const brokerHelp = muted('No key can be entered here. A server operator must separately attach the broker and authorize usage.');
  const authFields = el('div');
  function reflectCredential() {
    secret.value = '';
    secretSlot.replaceChildren();
    if (unavailableProfile) return;
    const go = provider.value === piGoProvider;
    if (go) action.value = 'unchanged';
    authFields.replaceChildren(go ? brokerHelp : credentialFields);
    if (!go && action.value === 'replace') {
      secret.required = true;
      secretSlot.append(field('Replacement credential', secret));
    }
  }
  reflectCredential();
  provider.addEventListener('change', () => {
    refreshModels();
    reflectCredential();
  });
  action.addEventListener('change', reflectCredential);

  const save = el('button', 'btn btn-primary btn-sm', 'Save profile');
  save.type = 'submit';
  save.disabled = unavailableProfile;
  const savedCatalogProvider = settings.catalog.find(c => c.providerId === profile?.providerId && arr(c.modelIds).includes(profile.modelId));
  const usable = profile && profile.credentialState !== 'missing';
  const check = btn(savedGo ? 'Check model locally' : 'Check profile', () => writePiSettings(`profiles/${pathId(profile.id)}/check`,
    { expectedRevision: settings.revision, profileRevision: profile.revision }, 'Profile check completed locally.', '#pi-activate'), 'btn-sm');
  check.id = 'pi-check';
  check.disabled = !savedCatalogProvider?.checkSupported;
  const profileMode = savedGo ? 'go' : 'test';
  const activate = btn('Activate profile', () => writePiSettings('selection', { expectedRevision: settings.revision,
    mode: profileMode, profileId: profile.id, profileRevision: profile.revision }, savedGo
    ? 'OpenCode Go selected for Studio Chat. No provider request was made and entitlement was not verified.' : 'Test profile activated.', '#pi-profile'), 'btn-sm');
  activate.id = 'pi-activate';
  const alreadyActive = settings.mode === profileMode && settings.activeProfileId === profile?.id;
  activate.disabled = !savedCatalogProvider || !usable || alreadyActive;
  function reflectEdits() {
    const dirty = provider.value !== profile?.providerId || modelPicker.value !== profile?.modelId || action.value !== 'unchanged';
    check.disabled = dirty || !savedCatalogProvider?.checkSupported;
    activate.disabled = dirty || !savedCatalogProvider || !usable || alreadyActive;
  }
  for (const control of [provider, modelPicker, action]) control.addEventListener('change', reflectEdits);

  const fields = el('fieldset', 'stack-sm', el('legend', '', 'Profiles'), field('Saved profile', picker),
    profile && summaryList([['Profile revision', String(profile.revision)],
      ['Credential', savedGo ? 'Server-managed (not checked)' : `${{ stored: 'Stored', missing: 'Missing', none: 'None (keyless test)' }[profile.credentialState]} · version ${profile.credentialVersion}`],
      ['Local check', { unchecked: 'Not checked', test_ok: 'Test check passed', missing: 'Credential missing', local_only: 'Supported model (local check only)' }[profile.checkState]],
      savedGo && ['Subscription entitlement', 'Not verified by settings']]),
    unavailableProfile ? muted('This saved OpenCode Go profile is unavailable here. You can choose or create a local profile instead.') :
      profile && !savedCatalogProvider && muted('The saved identity is not in the current catalog. Choose an exact catalog model and save before checking.'),
    el('div', 'form-grid-2', field('Provider', provider), field('Model', modelPicker)), endpoint,
    authFields,
    el('div', 'row', save, profile && check, profile && activate),
    profile && muted('Check and activate apply only to the saved identity. Save any edits first.'));
  fields.disabled = locked;
  const form = el('form', '', fields);
  form.autocomplete = 'off';
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (fields.disabled || !form.reportValidity() || !settings.catalog.some(c => c.providerId === provider.value && arr(c.modelIds).includes(modelPicker.value))) {
      clearPiSecret();
      return;
    }
    const go = provider.value === piGoProvider;
    const credential = action.value === 'replace' ? { action: 'replace', value: secret.value } : { action: action.value };
    clearPiSecret();
    writePiSettings('profiles', { expectedRevision: settings.revision, ...(profile && { profileId: profile.id }),
      providerId: provider.value, modelId: modelPicker.value, ...(!go && { credential }) }, go
      ? 'OpenCode Go profile saved. Activate it to select this model for Studio Chat.' : 'Profile saved. Activate it to use this model in Studio.', '#pi-check');
  });
  body.append(form);
}

// ============================================================================
// VIEW 2: STUDIO (Create from scratch + Sample + Canvas + Relationships + Pi)
// ============================================================================

function artifactText(a) {
  const c = a?.content || {};
  return [c.text, c.summary, c.statement, c.description, c.scenario, c.objective, c.body].find(v => typeof v === 'string') || '';
}

function artifactLink(id) {
  const found = arr(model.artifacts).find(a => a.id === id);
  if (!found) return el('span', 'muted mono', `${id} (not in current canvas)`);
  const a = el('a', '', found.title);
  a.href = `#studio/${pathId(id)}`;
  a.addEventListener('click', e => {
    if (location.hash === a.hash) { e.preventDefault(); document.querySelector('#inspector-heading')?.focus(); }
  });
  return a;
}

function schedulePiJobs(delay = pi.jobs === null ? 0 : 2500) {
  clearTimeout(pi.timer);
  if (!model?.pi || !canManagePi() || currentRoute().view !== 'studio' || offline || document.hidden) return;
  pi.timer = setTimeout(async () => {
    const scope = pi;
    await loadPiJobs();
    if (scope === pi) schedulePiJobs(2500);
  }, delay);
}

async function loadPiJobs({ explicit = false } = {}) {
  if (!model?.pi || !canManagePi() || pi.jobsWrite || offline) return;
  if (pi.jobsRead) {
    if (explicit) pi.jobsExplicitRead = true;
    return;
  }
  const scope = pi;
  const generation = scope.jobsGeneration;
  scope.jobsRead = true;
  updatePiStudio();
  try {
    const data = await request(piPath('invocations'), undefined, piOptions);
    if (scope !== pi || generation !== scope.jobsGeneration || !canManagePi()) return;
    if (!Array.isArray(data?.items)) throw new Error('No invocation list received');
    scope.jobs = data.items;
    explicit ||= scope.jobsExplicitRead;
    if (explicit) scope.jobsBlocked = false;
    const uncertain = scope.uncertainQueue;
    if (uncertain && scope.jobs.some(job => !uncertain.prior.has(job.id) && job.configRevision === uncertain.configRevision &&
        piSelectionKey(job.selected) === uncertain.sources)) {
      scope.uncertainQueue = null;
      scope.jobsMessage = 'A matching invocation was found. Review its status before submitting another.';
    } else if (explicit && !uncertain) {
      scope.jobsMessage = 'Job status reloaded.';
    } else if (scope.jobsMessage.startsWith('Could not read')) {
      scope.jobsMessage = '';
    }

    if (scope.jobs.some(job => job.proposalId && !arr(model.proposals).some(proposal => proposal.id === job.proposalId))) {
      await reloadProposalQueue();
    }
  } catch (err) {
    if (scope !== pi || generation !== scope.jobsGeneration) return;
    if ([403, 404].includes(err.status)) { scope.jobs = null; scope.jobsBlocked = true; }
    if (!scope.uncertainQueue && (explicit || !scope.jobsBlocked || !scope.jobsMessage)) scope.jobsMessage = `Could not read current job status. ${piMessage(err)}`;
  } finally {
    scope.jobsExplicitRead = false;
    scope.jobsRead = false;
    if (scope === pi) updatePiStudio();
  }
}

const piSelectionKey = refs => JSON.stringify(arr(refs).map(ref => [ref.id, ref.revision]).sort(([a], [b]) => a.localeCompare(b)));
const piPendingJob = job => ['queued', 'running'].includes(job.state);

async function writePiJob(body, job = null) {
  if (!canManagePi() || pi.jobsWrite || pi.jobsBlocked || offline || (job && pi.uncertainCancels.has(job.id)) ||
      (!job && (model?.pi?.mode !== 'test' || !pi.jobs || pi.uncertainQueue || needsRefresh))) return false;
  const scope = pi;
  const prior = new Set(arr(scope.jobs).map(item => item.id));
  const configRevision = body.expectedRevision;
  const sources = job ? null : piSelectionKey(body.selected);
  scope.jobsGeneration++;
  scope.jobsWrite = true;
  scope.jobsMessage = job ? 'Canceling invocation…' : 'Queueing invocation…';
  updatePiStudio();
  try {
    const pending = request(piPath(job ? `invocations/${pathId(job.id)}/cancel` : 'invocations'), body, piOptions);
    body = null;
    const result = await pending;
    if (scope !== pi || !canManagePi()) return false;
    if (typeof result?.id !== 'string' || !piRevision(result.revision) || (job && job.id !== result.id)) throw new Error('No invocation receipt');
    if (!scope.jobs?.some(item => item.id === result.id && item.revision > result.revision)) {
      scope.jobs = scope.jobs?.some(item => item.id === result.id)
        ? scope.jobs.map(item => item.id === result.id ? result : item)
        : [result, ...arr(scope.jobs)].slice(0, 20);
    }
    scope.jobsMessage = job ? 'Cancellation recorded. Review the resulting status.' : 'Invocation queued for the test worker.';
    announce(scope.jobsMessage);
    return true;
  } catch (err) {
    if (scope !== pi) return false;
    const uncertain = ambiguousPiWrite(err);
    if (uncertain && !job) scope.uncertainQueue = { prior, configRevision, sources };
    if (uncertain && job) scope.uncertainCancels.add(job.id);
    scope.jobsBlocked = uncertain || [403, 404, 409, 412].includes(err.status);
    if (err.status === 409 || err.status === 412) {
      needsRefresh = true;
      renderTopBanner();
    }
    scope.jobsMessage = `${piMessage(err)}${uncertain ? (job ? ' Cancellation outcome unknown. Reload job status before making another change.' :
      ' Queue outcome unknown. Reload job status to look for the invocation. Queueing stays locked here until a matching record appears; do not submit the same request again.') : ''}`;
    announce('', scope.jobsMessage);
    return false;
  } finally {
    scope.jobsWrite = false;
    if (scope === pi) { updatePiStudio(); schedulePiJobs(); }
  }
}

async function reloadProposalQueue({ explicit = false } = {}) {
  if (offline || pi.proposalRead || busy || !projectId) return;
  const scope = pi;
  scope.proposalRead = true;
  scope.proposalMessage = 'Loading proposals…';
  updateProposalQueue();
  try {
    await loadAllData();
    if (scope !== pi) return;
    scope.proposalMessage = explicit ? 'Proposal queue reloaded.' : '';
    updatePiStudio();
    return true;
  } catch {
    if (scope === pi) scope.proposalMessage = 'Could not reload proposals. Review the last loaded queue and try reloading again.';
  } finally {
    scope.proposalRead = false;
    if (scope === pi) updateProposalQueue();
  }
}

function goPlanScope() {
  const auth = getAuthority();
  const key = projectId && model?.project?.id === projectId && model.pi?.mode === 'go' && canManagePi()
    ? JSON.stringify([eventSync.epoch, session?.actor?.workspaceId, projectId, auth.actorId, session?.actor?.deviceId, piFormKey(model.pi)])
    : null;
  if (pi.plan?.key !== key) {
    clearTimeout(pi.plan?.timer);
    pi.plan?.controller?.abort();
    pi.plan = key ? { key, turn: null, known: false, dirty: true, reading: false, blocked: false, message: '', timer: null } : null;
  }
  return pi.plan;
}

const goProposalMissing = plan => plan.turn?.kind === 'plan' && plan.turn.proposalId &&
  !arr(model?.proposals).some(p => p.id === plan.turn.proposalId);

// Live status has its own single-flight GET loop. A slow or unavailable legacy
// invocation list must not hold up the first read or a queued turn's follow-up.
function scheduleGoPlan({ refresh = false, retry = false } = {}) {
  const plan = goPlanScope();
  if (!plan) return;
  if (currentRoute().view !== 'studio' || offline || document.hidden) {
    clearTimeout(plan.timer);
    plan.timer = null;
    plan.dirty = true;
    return;
  }
  if (refresh && !plan.dirty) {
    plan.dirty = true;
    clearTimeout(plan.timer);
    plan.timer = null;
    updatePiStudio();
  }
  if (!plan.dirty && plan.known && !piPendingJob(plan.turn ?? {}) && !goProposalMissing(plan)) {
    clearTimeout(plan.timer);
    plan.timer = null;
    return;
  }
  if (plan.timer !== null || plan.reading || pi.planWriting) return;
  plan.timer = setTimeout(() => {
    plan.timer = null;
    if (plan === goPlanScope()) void loadGoPlan();
  }, !retry && (plan.dirty || !plan.known) ? 0 : 2500);
}

async function loadGoPlan({ explicit = false } = {}) {
  const plan = goPlanScope();
  if (!plan || plan.reading || pi.planWriting || offline || document.hidden || currentRoute().view !== 'studio' ||
      document.querySelector('#pi-studio')?.dataset.projectId !== projectId) return;
  clearTimeout(plan.timer);
  plan.timer = null;
  plan.reading = true;
  plan.dirty = false;
  const controller = new AbortController();
  plan.controller = controller;
  updatePiStudio();
  let failed = false;
  try {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    const conversation = await request(localPath('conversation'), undefined, { ...piOptions, signal });
    if (plan !== goPlanScope()) return;
    if (!conversation || !Object.hasOwn(conversation, 'turn')) throw new Error('No conversation status');
    plan.turn = conversation.turn;
    plan.known = true;
    if (!plan.blocked) plan.message = '';
    if (explicit) {
      const reloaded = await reloadProposalQueue();
      if (plan !== goPlanScope()) return;
      if (!reloaded) throw new Error('Studio could not be refreshed');
      plan.blocked = false;
      plan.message = 'Live planning status reloaded. No request was sent.';
    } else if (goProposalMissing(plan) && currentRoute().view === 'studio' && !document.hidden) {
      // Obtaining the proposal is independent of the conversation receipt.
      void reloadProposalQueue();
    }
  } catch {
    if (plan === goPlanScope()) {
      failed = true;
      plan.known = false;
      if (!plan.blocked || explicit) plan.message = 'Could not read live planning status. Reload status before sending another request.';
    }
  } finally {
    plan.controller = null;
    plan.reading = false;
    if (plan === goPlanScope()) {
      updatePiStudio();
      scheduleGoPlan({ retry: failed });
    }
  }
}

async function sendGoPlan(body) {
  const plan = goPlanScope();
  if (!plan || offline || busy || needsRefresh || !plan.known || plan.dirty || plan.reading || pi.planWriting || plan.blocked ||
      piPendingJob(plan.turn ?? {}) || currentRoute().view !== 'studio' || body.expectedConfigRevision !== model.pi.revision) return false;
  const scope = pi;
  scope.planWriting = true;
  plan.message = 'Submitting live planning request…';
  updatePiStudio();
  try {
    const result = await request(localPath('conversation/action'), body, piOptions);
    if (plan !== goPlanScope()) return false;
    if (result?.turn?.kind !== 'plan' || !result.turn.id) throw new Error('No planning receipt');
    plan.turn = result.turn;
    plan.message = 'Live planning request queued. No specification changes were made.';
    return true;
  } catch (err) {
    if (plan !== goPlanScope()) return false;
    plan.blocked = true;
    const uncertain = !err.status || (err.status >= 500 && !PI_ERROR_MESSAGES.has(err.code));
    plan.message = `${uncertain ? 'Planning request outcome could not be confirmed.' : err.code === 'stale_revision'
      ? 'A selected revision changed.' : piMessage(err)} Reload status and review Studio before sending again. Nothing was retried.`;
    return false;
  } finally {
    scope.planWriting = false;
    if (scope === pi) { updatePiStudio(); scheduleGoPlan(); }
  }
}

const piFormKey = summary => JSON.stringify([summary.mode, summary.revision, summary.providerId, summary.modelId]);
const piArtifactKey = (artifacts, mode) => piSelectionKey(artifacts.filter(a => ['requirement','acceptance'].includes(a.type) || (mode === 'test' && a.type === 'note')));

function renderPiStudio(artifacts) {
  const root = el('section', 'sheet');
  root.id = 'pi-studio';
  root.dataset.projectId = projectId;
  const body = el('div', 'sheet-body stack');
  root.append(el('div', 'sheet-head', el('div', 'stack-xs', el('h2', '', 'Pi invocation status'),
    muted('Plan against selected revisions; inspect the proposal before applying it to the working draft.'))), body);
  if (['test','go'].includes(model.pi.mode)) {
    const summary = model.pi;
    body.append(muted(`Active ${summary.mode === 'go' ? 'live' : 'test'} model: ${summary.providerId ?? 'unavailable'} / ${summary.modelId ?? 'unavailable'} · configuration rev ${summary.revision}.`));
    if (summary.providerId && summary.modelId) body.append(renderPiInvocationForm(artifacts, summary));
    else body.append(muted('No usable model is shown. Review the active profile in Workspace settings.'));
  } else if (model.pi.mode === 'disabled') {
    body.append(muted('New Pi requests are disabled. Existing jobs remain available for review.'));
  } else {
    body.append(muted('Use Request Pi fixture on a source note for the deterministic demo.'));
  }
  if (model.pi.mode === 'go') {
    const reloadPlan = btn('Reload planning status', () => loadGoPlan({ explicit: true }), 'btn-sm', 'refresh');
    reloadPlan.id = 'pi-reload-plan';
    const planStatus = el('p', 'muted'); planStatus.id = 'pi-planning-status'; planStatus.setAttribute('role', 'status');
    body.append(planStatus, el('div', 'row', reloadPlan, navAnchor('#chat', 'Open Studio Chat')));
  }
  const reload = btn('Reload job status', () => loadPiJobs({ explicit: true }), 'btn-sm', 'refresh');
  reload.id = 'pi-reload-jobs';
  const message = el('p', 'muted');
  message.id = 'pi-jobs-message';
  const list = el('div', 'stack-sm');
  list.id = 'pi-job-list';
  body.append(el('div', 'row', reload, navAnchor('#settings/pi', 'Pi planner settings')), message, list);
  queueMicrotask(() => { if (root.isConnected) updatePiStudio(); });
  return root;
}

function renderPiInvocationForm(artifacts, summary) {
  const live = summary.mode === 'go';
  const requirements = artifacts.filter(a => a.type === 'requirement');
  const acceptance = artifacts.filter(a => a.type === 'acceptance');
  if (!requirements.length || !acceptance.length) return muted('Create at least one requirement and one acceptance criterion before planning.');

  const requirement = el('select');
  requirement.required = true;
  requirement.append(new Option('Choose a requirement', ''), ...requirements.map(a => new Option(`${a.title} · rev ${a.revision}`, a.id)));
  const sources = [];
  function group(name, choices) {
    const box = el('fieldset', 'stack-xs', el('legend', '', name));
    for (const a of choices) {
      const input = el('input');
      input.type = 'checkbox';
      sources.push({ artifact: a, input });
      box.append(el('label', 'check-label', input, el('span', '', a.title, el('span', 'muted', ` · rev ${a.revision}`))));
    }
    if (!choices.length) box.append(muted('No source notes in this draft.'));
    return box;
  }
  const prompt = el('textarea');
  prompt.setAttribute('aria-label', 'Planner prompt');
  prompt.required = true;
  prompt.maxLength = 2048;
  prompt.rows = 3;
  const submit = el('button', 'btn btn-primary', live ? 'Send to OpenCode Go' : 'Queue invocation');
  submit.id = 'pi-queue-invocation';
  submit.type = 'submit';
  const inputMessage = el('p', 'muted');
  inputMessage.setAttribute('role', 'status');
  const title = live ? 'Plan with OpenCode Go (live)' : 'Queue Pi invocation';
  const form = el('form', 'stack-sm', el('h3', '', title),
    live && muted('The browser sends only selected IDs and revisions to rizzforge. The server sends a fixed planning instruction and short excerpts of the selected titles and text to OpenCode Go. Chat history and unselected artifacts are not sent. Select only material you are allowed to share externally.'),
    field('Requirement', requirement), el('div', 'form-grid-2', group('Acceptance criteria', acceptance),
      !live && group('Source notes (optional)', artifacts.filter(a => a.type === 'note'))),
    live ? muted('Stage only. 1. Review the statement and source revisions in the proposal queue. 2. Apply explicitly to update the working draft. 3. Approve the specification separately.')
      : field('Planner prompt', prompt, 'Up to 2,048 UTF-8 bytes. Include only instructions for the selected artifacts.'),
    el('div', 'row', submit), inputMessage);
  form.setAttribute('aria-label', title);
  const key = piFormKey(summary), artifactsKey = piArtifactKey(artifacts, summary.mode);
  form.id = 'pi-plan-form';
  form.dataset.planKey = key;
  form.dataset.artifactsKey = artifactsKey;
  const stale = btn('Reload planning form', async () => {
    try {
      await loadAllData();
      if (!form.isConnected || !canManagePi()) return;
      const draft = prompt.value;
      renderPreservingDraftFocus({ forcePiStudio: true });
      const latestPrompt = document.querySelector('#pi-plan-form textarea');
      if (latestPrompt && draft) {
        latestPrompt.value = draft;
        latestPrompt.closest('form').dataset.edited = '';
      }
      document.querySelector('#pi-plan-form select')?.focus();
    } catch { inputMessage.textContent = 'Could not reload Studio. Your inputs have not been sent.'; }
  }, 'btn-sm');
  stale.hidden = true;
  stale.dataset.piFormReload = '';
  form.append(stale);
  const markEdited = () => { form.dataset.edited = ''; };
  if (live) {
    const details = el('pre', 'mono');
    details.hidden = true;
    let version = 0;
    const clear = () => { version++; details.textContent = ''; details.hidden = true; };
    form.addEventListener('change', clear);
    const inspect = btn('Preview provider input locally', async () => {
      clear(); const seq = version;
      const primary = requirements.find(a => a.id === requirement.value);
      const ref = ({id,revision}) => ({id,revision});
      const selected = sources.filter(s => s.input.checked).map(s => ref(s.artifact));
      if (!primary || !selected.length) { inputMessage.textContent = 'Choose a requirement and its acceptance criteria first.'; return; }
      try {
        const result = await request(localPath('conversation/plan-preview'), {requirement:ref(primary), acceptance:selected}, piOptions);
        if (version !== seq || !form.isConnected) return;
        details.textContent = `${result.providerId} / ${result.modelId} · configuration ${result.configRevision}\nPrompt SHA-256: ${result.promptSha256}\n\n${result.text}`;
        details.hidden = false;
      } catch { if (seq === version && form.isConnected) inputMessage.textContent = 'Could not preview the current selection. Reload planning status.'; }
    }, 'btn-sm');
    form.append(inspect, details);
  }
  form.addEventListener('input', markEdited);
  form.addEventListener('change', markEdited);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!form.isConnected || submit.getAttribute('aria-disabled') === 'true') return;
    const primary = requirements.find(a => a.id === requirement.value);
    const picked = sources.filter(source => source.input.checked).map(source => source.artifact);
    const checks = picked.filter(a => a.type === 'acceptance').length;
    if (!primary || checks < 1 || checks > 8 || picked.length > 15) {
      inputMessage.textContent = 'Choose one requirement, 1–8 acceptance criteria, and at most 16 total sources.';
      return;
    }
    if (!live && (!prompt.value.trim() || new TextEncoder().encode(prompt.value).length > 2048)) {
      inputMessage.textContent = 'Enter a nonblank planner prompt of at most 2,048 UTF-8 bytes.';
      prompt.focus();
      return;
    }
    if (!form.isConnected || key !== piFormKey(model.pi ?? {}) || artifactsKey !== piArtifactKey(arr(model.artifacts), model.pi?.mode)) {
      updatePiStudio();
      return;
    }
    inputMessage.textContent = '';
    const ref = ({ id, revision }) => ({ id, revision });
    const sent = live ? await sendGoPlan({ kind: 'plan', expectedConfigRevision:summary.revision, requirement: ref(primary), acceptance: picked.map(ref) })
      : await writePiJob({ expectedRevision: summary.revision, selected: [primary, ...picked].map(ref), prompt: prompt.value });
    if (sent) {
      form.reset();
      delete form.dataset.edited;
    }
  });
  return form;
}

function updatePiStudio() {
  if (currentRoute().view !== 'studio' || !canManagePi()) return;
  const root = document.querySelector('#pi-studio');
  if (!root) return;
  const list = root.querySelector('#pi-job-list');
  const message = root.querySelector('#pi-jobs-message');
  const text = pi.jobsMessage || (!pi.jobs ? 'Loading job status…' : (!pi.jobs.length ? 'No configured invocations yet.' : ''));
  if (message.textContent !== text) message.textContent = text;
  const reload = root.querySelector('#pi-reload-jobs');
  reload.setAttribute('aria-disabled', String(pi.jobsWrite || offline));
  const queue = root.querySelector('#pi-queue-invocation');
  const form = root.querySelector('#pi-plan-form');
  const staleForm = form && (form.dataset.planKey !== piFormKey(model.pi ?? {}) || form.dataset.artifactsKey !== piArtifactKey(arr(model.artifacts), model.pi?.mode));
  if (staleForm) {
    form.querySelector('[role=status]').textContent = 'The configuration or available sources changed. Reload planning form and review the current selections before sending.';
    form.querySelector('[data-pi-form-reload]').hidden = false;
  }
  const live = model.pi?.mode === 'go';
  const plan = goPlanScope();
  if (queue) queue.setAttribute('aria-disabled', String(Boolean(staleForm || offline || needsRefresh || (live
    ? !plan?.known || plan.dirty || plan.reading || pi.planWriting || plan.blocked || piPendingJob(plan.turn ?? {})
    : !pi.jobs || pi.jobsWrite || pi.jobsBlocked || pi.uncertainQueue))));
  const planStatus = root.querySelector('#pi-planning-status');
  if (planStatus) {
    const turn = plan?.turn;
    const paused = document.hidden;
    const state = !plan?.known ? (paused || plan?.message ? '' : 'Checking live planning status…')
      : turn?.kind === 'plan' ? `Live planning: ${readable(turn.state)}${turn.reason ? ` · ${readable(turn.reason)}` : ''}.`
      : piPendingJob(turn ?? {}) ? 'Another Pi turn is in progress.' : 'No live planning request in progress.';
    const text = [paused && 'Live planning status polling is paused. It resumes when this tab is visible.',
      plan?.message, state, turn?.proposalId && !goProposalMissing(plan) ? 'A staged proposal is available for review below.' : ''].filter(Boolean).join(' ');
    if (planStatus.textContent !== text) planStatus.textContent = text;
    root.querySelector('#pi-reload-plan').disabled = !plan || plan.reading || pi.planWriting || offline;
  }
  const previous = new Map([...list.children].map(node => [node.dataset.piJobId, node]));
  for (const [index, job] of arr(pi.jobs).entries()) {
    let row = previous.get(job.id);
    if (!row) {
      row = el('article', 'package-item stack-xs');
      row.dataset.piJobId = job.id;
      const heading = el('h3', '', `Invocation ${job.id}`);
      const status = el('p');
      status.setAttribute('role', 'status');
      row.append(heading, status, el('div', 'pi-job-information'), el('div', 'row pi-job-actions'));
      list.insertBefore(row, list.children[index] ?? null);
    }
    previous.delete(job.id);
    const status = row.querySelector('[role=status]');
    const statusText = `${readable(job.state)} · ${readable(job.accounting)} · rev ${job.revision}`;
    if (status.textContent !== statusText) status.textContent = statusText;
    const information = row.querySelector('.pi-job-information');
    if (information.dataset.revision !== String(job.revision)) {
      information.dataset.revision = job.revision;
      information.replaceChildren(summaryList([
        ['Exact test model', mono(`${job.providerId} / ${job.modelId}`)],
        ['Reserved configuration', `rev ${job.configRevision} · profile ${job.profileId} @ rev ${job.profileRevision} · credential version ${job.credentialVersion}`],
        ['Selected source revisions', arr(job.selected).map(ref => `${ref.id} @ rev ${ref.revision}`).join(' · ')],
        job.reason && ['Reason', readable(job.reason)],
        job.proposalId && ['Proposal ID', mono(job.proposalId)],
      ]));
    }
    const actions = row.querySelector('.pi-job-actions');
    let cancel = actions.querySelector('button');
    if (piPendingJob(job) && !cancel) {
      cancel = btn('Cancel invocation', () => {
        const current = pi.jobs?.find(item => item.id === job.id);
        if (!current || !piPendingJob(current)) return;
        writePiJob({ expectedRevision: current.revision }, current);
      }, 'btn-sm');
      actions.append(cancel);
    }
    if (cancel) {
      cancel.setAttribute('aria-disabled', String(!piPendingJob(job) || pi.jobsWrite || pi.jobsBlocked || pi.uncertainCancels.has(job.id) || offline));
      cancel.title = pi.uncertainCancels.has(job.id) ? 'Cancellation outcome unknown; this request will not be retried here.' : '';
      if (!piPendingJob(job)) {
        if (document.activeElement === cancel) cancel.onblur = () => cancel.remove();
        else cancel.remove();
      }
    }
  }
  for (const node of previous.values()) {
    if (node.contains(document.activeElement)) node.onfocusout = () => { if (!pi.jobs?.some(job => job.id === node.dataset.piJobId)) node.remove(); };
    else node.remove();
  }
  updateProposalQueue();
}

function renderPiProposalQueue() {
  const host = el('div', 'sheet-body stack');
  host.id = 'pi-proposals';
  drawPiProposals(host);
  const reload = btn('Reload proposal queue', () => reloadProposalQueue({ explicit: true }), 'btn-sm', 'refresh');
  reload.id = 'pi-proposal-reload';
  const status = el('p', 'muted', pi.proposalMessage);
  status.id = 'pi-proposal-status'; status.setAttribute('role', 'status');
  reload.setAttribute('aria-disabled', String(pi.proposalRead || offline));
  host.addEventListener('focusout', () => queueMicrotask(() => { if (!host.contains(document.activeElement)) drawPiProposals(host); }));
  return el('section', 'sheet', el('div', 'sheet-head', el('div', 'stack-xs',
    el('div', 'row', el('h2', '', 'Pi proposal queue'), badge(model.pi ? piModeLabel() : 'Pi · Deterministic local fixture', 'warn', 'spark')),
    muted('Inspect cited sources, base revisions, and exact proposed operations before applying. Applying updates the working draft; it does not approve the specification.'))), el('div', 'sheet-body row', reload, status), host);
}

function updateProposalQueue() {
  const host = document.querySelector('#pi-proposals');
  if (!host) return;
  const status = document.querySelector('#pi-proposal-status');
  if (status.textContent !== pi.proposalMessage) status.textContent = pi.proposalMessage;
  document.querySelector('#pi-proposal-reload').setAttribute('aria-disabled', String(pi.proposalRead || offline));
  if (!host.contains(document.activeElement)) drawPiProposals(host);
}

function drawPiProposals(host) {
  const proposals = arr(model?.proposals);
  const signature = JSON.stringify([model?.revision, model?.pi, getAuthority().canApplyProposal, proposals.map(({ id, revision, state }) => [id, revision, state])]);
  if (host.dataset.signature === signature) return;
  host.dataset.signature = signature;
  host.replaceChildren(...(proposals.length ? proposals.map(renderProposalCard) : [el('div', 'empty-state',
    el('h3', '', 'No proposals in queue'), muted(model?.pi?.mode === 'test'
      ? 'A completed configured invocation appears here for human review.'
      : model?.pi?.mode === 'go' ? 'A completed live planning request appears here for human review. Ordinary Ask Pi messages do not stage proposals.'
      : model?.pi?.mode === 'disabled' ? 'New planner requests are disabled.'
        : 'Select any source note in Studio and choose Request Pi fixture to generate a deterministic local requirement proposal.'))]));
}

function renderStudio(sub) {
  if (sub && arr(model.artifacts).some(a => a.id === sub)) selectedId = sub;
  const artifacts = arr(model.artifacts);
  const edges = arr(model.edges);
  const auth = getAuthority();

  const headerActions = el('div', 'row',navAnchor('#chat','Chat with Pi','btn btn-primary'),navAnchor('#chat/next','Answer the next question','btn'));
  if (auth.canEditGraph) {
    headerActions.append(
      btn('New artifact', () => openArtifactModal(null), 'btn-primary', 'plus'),
      btn('Add relationship', () => openEdgeModal(), '', 'link'),
      navAnchor('/graph.html', 'Edit graph', 'btn'));
  } else if (auth.canEditNotes) {
    headerActions.append(btn('Add note', () => openNoteModal(), 'btn-primary', 'plus'));
  }
  if (!model.fixture && !artifacts.length && auth.role === 'owner') {
    headerActions.append(btn('Load Night garden demo', () => confirmLoadSample(), '', 'spark'));
  }

  const header = el('div', 'view-header',
    el('div', 'view-header-title',
      el('h1', '', 'Studio'),
      el('p', '', 'Author notes, requirements, acceptance checks, and work packages; inspect typed relationships and review Pi proposals before applying.')),
    headerActions);

  // Empty project: equally strong "Start from scratch" vs "Explore synthetic sample"
  if (!artifacts.length) {
    const emptyGuide = el('div', 'start-paths',
      el('section', 'start-card',
        badge('Build your own project', 'ok'),
        el('h2', '', 'Start from scratch'),
        el('p', 'muted', 'Create your first source note, requirement, acceptance criterion, or work package directly in Studio. Typed edges automatically trace requirements to work packages.'),
        el('ol', 'step-list',
          el('li', '', 'Create a Requirement and an Acceptance criterion, then link them with ', mono('verifies'), '.'),
          el('li', '', 'Create a Work package and link it to the requirement with ', mono('implements'), '.'),
          el('li', '', 'Approve the baseline in Specification, then compile and release waves in Plan & board.')),
        el('div', 'row',
          auth.canEditGraph ? btn('Create first artifact', () => openArtifactModal(null, 'requirement'), 'btn-primary', 'plus')
            : auth.canEditNotes ? btn('Add first note', () => openNoteModal(), 'btn-primary', 'plus')
            : muted('Read-only session: ask an owner or editor to author artifacts.'))),
      el('section', 'start-card',
        badge('Synthetic fixture · Offline', 'warn'),
        el('h2', '', 'Load Night garden demo'),
        el('p', 'muted', 'Populate this empty project with synthetic notes, requirements, work packages, typed edges, a sample decision, and illustrative review context. No external service is contacted.'),
        el('div', 'row',
          auth.role === 'owner'
            ? btn('Load Night garden demo', () => confirmLoadSample(), '', 'spark')
            : muted('Only the workspace owner can load the synthetic demo.'))));
    return [header, emptyGuide, model.pi && canManagePi() && renderPiStudio(artifacts), renderPiProposalQueue()].filter(Boolean);
  }

  // Canvas & Keyboard-operable Relationships switchable + accessible
  const canvasSubnav = el('div', 'row',
    btn('Semantic canvas', () => { studioSubView = 'canvas'; render(); }, `btn-sm ${studioSubView === 'canvas' ? 'btn-primary' : ''}`),
    btn(`Relationships (${edges.length})`, () => { studioSubView = 'relationships'; render(); }, `btn-sm ${studioSubView === 'relationships' ? 'btn-primary' : ''}`));

  const canvasSheet = el('section', 'sheet',
    el('div', 'sheet-head',
      el('div', 'stack-xs',
        el('h2', '', studioSubView === 'canvas' ? 'Semantic canvas' : 'Recorded relationships'),
        muted(studioSubView === 'canvas'
          ? (auth.canEditGraph ? 'Drag one work package onto its prerequisite to propose a dependency, or use Add relationship. Review the endpoints before submitting.' : 'Select an artifact to inspect its context and snapshot history.')
          : 'Keyboard-operable semantic edge list. Decorative links never create planning prerequisites.')),
      canvasSubnav));

  if (studioSubView === 'canvas') {
    canvasSheet.append(buildCanvasGraph(artifacts, edges));
    // Also include compact keyboard-operable relationship table directly underneath for immediate discoverability
    canvasSheet.append(el('div', 'sheet-body stack-sm',
      el('div', 'row-between',
        el('h3', '', `Recorded relationships (${edges.length})`),
        auth.canEditGraph && btn('Add relationship', () => openEdgeModal(), 'btn-sm', 'link')),
      buildRelationshipTable(edges, auth.canEditGraph)));
  } else {
    canvasSheet.append(el('div', 'sheet-body stack-sm',
      auth.canEditGraph && el('div', 'row', btn('Add relationship', () => openEdgeModal(), 'btn-sm btn-primary', 'link')),
      buildRelationshipTable(edges, auth.canEditGraph)));
  }

  const inspectorSheet = el('section', 'sheet inspector-pane', ...buildInspector());
  inspectorSheet.id = 'inspector';

  return [header, el('div', 'studio-layout', canvasSheet, inspectorSheet),
    model.pi && canManagePi() && renderPiStudio(artifacts), renderPiProposalQueue()].filter(Boolean);
}

function confirmLoadSample() {
  confirmAction({
    title: 'Load Night garden synthetic demo?',
    description: 'Populates this empty project with local synthetic notes, requirements, work packages, a decision, and an illustrative review context. No external service is contacted.',
    summaryRows: [
      ['Mode', 'Synthetic fixture (clearly badged across workspace)'],
      ['External network calls', 'None'],
    ],
    confirmLabel: 'Load synthetic demo',
    run: () => mutate(localPath('sample'), {}, 'Night garden synthetic demo loaded.'),
  });
}

function buildCanvasGraph(artifacts, edges) {
  const revision = model.revision;
  let draggedPackage = null;
  const wrap = el('div', 'canvas-wrap');
  const svg = svgEl('svg', { class: 'graph-lines', 'aria-hidden': 'true' });
  const grid = el('div', 'graph-grid');
  const nodeMap = new Map();

  const columns = [
    ['01', 'Source notes', a => !/requirement|acceptance|evidence|work_package/.test(a.type)],
    ['02', 'Requirements', a => a.type === 'requirement'],
    ['03', 'Verification', a => /acceptance|evidence/.test(a.type)],
    ['04', 'Work packages', a => a.type === 'work_package'],
  ];

  const colMap = new Map();
  let colIdx = 0;
  for (const [num, title, pred] of columns) {
    const col = el('section', 'graph-column', el('h3', 'column-title', el('span', '', num), title));
    const matches = artifacts.filter(pred);
    if (!matches.length) {
      col.append(el('p', 'empty-column', 'No artifacts yet'));
    }
    for (const a of matches) {
      const b = el('button', `node-card type-${a.type}`);
      b.type = 'button';
      b.dataset.artifactId = a.id;
      if (getAuthority().canEditGraph && a.type === 'work_package') {
        b.draggable = true;
        b.addEventListener('dragstart', e => {
          draggedPackage = a.id;
          e.dataTransfer.effectAllowed = 'link';
          e.dataTransfer.setData('text/plain', a.id);
        });
        b.addEventListener('dragend', () => { draggedPackage = null; });
        b.addEventListener('dragover', e => {
          if (draggedPackage && draggedPackage !== a.id) { e.preventDefault(); e.dataTransfer.dropEffect = 'link'; }
        });
        b.addEventListener('drop', e => {
          if (!draggedPackage || draggedPackage === a.id) return;
          e.preventDefault();
          openEdgeModal({ from: draggedPackage, to: a.id, revision });
          draggedPackage = null;
        });
      }
      b.setAttribute('aria-pressed', String(a.id === selectedId));
      b.append(
        el('span', 'node-type', readable(a.type)),
        el('strong', '', a.title),
        el('small', '', `rev ${a.revision}`));
      b.addEventListener('click', () => {
        selectedId = a.id;
        history.replaceState(null, '', `#studio/${pathId(a.id)}`);
        refreshInspector();
        document.querySelector('#inspector-heading')?.focus();
      });
      nodeMap.set(a.id, b);
      colMap.set(a.id, colIdx);
      col.append(b);
    }
    grid.append(col);
    colIdx++;
  }

  function drawEdges() {
    if (!wrap.isConnected) return;
    const rect = wrap.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
    svg.replaceChildren();
    const defs = svgEl('defs', {});
    const marker = svgEl('marker', { id: 'rf-arrow', markerWidth: 7, markerHeight: 7, refX: 5, refY: 3, orient: 'auto' });
    marker.append(svgEl('path', { d: 'M0 0L6 3 0 6z', fill: 'currentColor' }));
    defs.append(marker);
    svg.append(defs);

    let gutterLane = 0;
    for (const edge of edges) {
      const s = nodeMap.get(edge.from)?.getBoundingClientRect();
      const t = nodeMap.get(edge.to)?.getBoundingClientRect();
      if (!s || !t || edge.from === edge.to) continue;
      const sc = colMap.get(edge.from) ?? 0;
      const tc = colMap.get(edge.to) ?? 0;
      const sameCol = sc === tc;
      const skipsCol = Math.abs(sc - tc) > 1;
      if (skipsCol) {
        // Use individual orthogonal <line> segments in gaps & bottom gutter so no SVG bounding box overlaps intermediate nodes.
        const forward = sc < tc;
        const x1 = (forward ? s.right : s.left) - rect.left;
        const y1 = s.top + s.height / 2 - rect.top;
        const x2 = (forward ? t.left - 4 : t.right + 4) - rect.left;
        const y2 = t.top + t.height / 2 - rect.top;
        const laneOffset = (gutterLane++ % 3) * 6;
        const gapOut = x1 + (forward ? 8 + laneOffset : -(8 + laneOffset));
        const gapIn = x2 + (forward ? -(8 + laneOffset) : 8 + laneOffset);
        const laneY = rect.height - 10 - laneOffset;
        const pts = [[x1, y1], [gapOut, y1], [gapOut, laneY], [gapIn, laneY], [gapIn, y2], [x2, y2]];
        for (let i = 0; i < pts.length - 1; i++) {
          const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
          const attrs = { x1: ax, y1: ay, x2: bx, y2: by, stroke: 'currentColor', 'stroke-width': 1.5 };
          if (edge.type === 'decorative') attrs['stroke-dasharray'] = '4 4';
          if (i === pts.length - 2) attrs['marker-end'] = 'url(#rf-arrow)';
          svg.append(svgEl('line', attrs));
        }
        continue;
      }
      const forward = s.left < t.left;
      const x1 = (sameCol || forward ? s.right : s.left) - rect.left;
      const x2 = (sameCol || !forward ? t.right + 4 : t.left - 4) - rect.left;
      const y1 = s.top + s.height / 2 - rect.top;
      const y2 = t.top + t.height / 2 - rect.top;
      const cx = sameCol ? x1 + 18 : (x1 + x2) / 2;
      svg.append(svgEl('path', {
        d: `M${x1} ${y1} C${cx} ${y1} ${cx} ${y2} ${x2} ${y2}`,
        fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5,
        'stroke-linejoin': 'round',
        'stroke-dasharray': edge.type === 'decorative' ? '4 4' : 'none',
        'marker-end': 'url(#rf-arrow)',
      }));
    }
  }

  wrap.append(svg, grid);
  if ('ResizeObserver' in window) {
    graphObserver = new ResizeObserver(drawEdges);
    graphObserver.observe(wrap);
  }
  return wrap;
}

function buildRelationshipTable(edges, canEditGraph) {
  if (!edges.length) return muted('No relationships recorded yet.');
  const tbody = el('tbody');
  for (const e of edges) {
    const tr = el('tr', '',
      el('td', '', artifactLink(e.from)),
      el('td', '', badge(readable(e.type), e.type === 'decorative' ? 'neutral' : 'info')),
      el('td', '', artifactLink(e.to)));
    if (canEditGraph) {
      const remBtn = btn('Remove', () => confirmAction({
        title: 'Remove relationship?',
        description: 'Removes this typed edge from the working project graph.',
        summaryRows: [['Edge', `${e.from} — ${readable(e.type)} → ${e.to}`], ['Project revision', `rev ${model.revision}`]],
        confirmLabel: 'Remove relationship',
        confirmTone: 'btn-danger',
        run: () => mutate(localPath('graph'), { action: 'removeEdge', expectedRevision: model.revision, type: e.type, from: e.from, to: e.to }, 'Relationship removed.'),
      }), 'btn-sm btn-quiet');
      tr.append(el('td', '', remBtn));
    }
    tbody.append(tr);
  }
  const headers = ['Source', 'Relation', 'Target', ...(canEditGraph ? ['Action'] : [])];
  return el('div', 'table-scroll',
    el('table', 'data-table',
      el('thead', '', el('tr', '', headers.map(h => el('th', '', h)))),
      tbody));
}

function refreshInspector() {
  const holder = document.querySelector('#inspector');
  if (!holder) return;
  holder.replaceChildren(...buildInspector());
  for (const n of app.querySelectorAll('[data-artifact-id]')) {
    n.setAttribute('aria-pressed', String(n.dataset.artifactId === selectedId));
  }
}

function buildInspector() {
  const a = arr(model.artifacts).find(x => x.id === selectedId);
  const auth = getAuthority();
  const heading = el('h2', '', a ? a.title : 'Inspector');
  heading.id = 'inspector-heading';
  heading.tabIndex = -1;

  const head = el('div', 'sheet-head',
    el('div', 'stack-xs',
      el('span', 'label-caps', a ? `${readable(a.type)} · rev ${a.revision}` : 'Inspector'),
      heading),
    a && el('div', 'row',
      btn('Details', () => { inspectorTab = 'details'; refreshInspector(); }, `btn-sm ${inspectorTab === 'details' ? 'btn-primary' : 'btn-quiet'}`),
      btn('History', () => { inspectorTab = 'history'; refreshInspector(); }, `btn-sm ${inspectorTab === 'history' ? 'btn-primary' : 'btn-quiet'}`)));

  if (!a) {
    return [head, el('div', 'sheet-body', muted('Select an artifact from the canvas or relationship list to inspect it.'))];
  }

  if (inspectorTab === 'history') {
    return [head, el('div', 'sheet-body stack', buildArtifactHistory(a))];
  }

  const relations = arr(model.edges).filter(e => e.from === a.id || e.to === a.id);
  const work = a.content?.work;
  const missingTrace = work && (!arr(work.requirements).length || !arr(work.acceptance).length);

  const actionRow = el('div', 'row');
  if (auth.canEditGraph) {
    actionRow.append(btn('Edit artifact', () => openArtifactModal(a), 'btn-sm', 'edit'));
  }
  actionRow.append(navAnchor(`/draft?projectId=${pathId(projectId)}&artifactId=${pathId(a.id)}`, 'Collaborative draft', 'btn btn-sm'));
  if (a.type === 'note' && auth.canEditNotes && (!model.pi || model.pi.mode === 'demo')) {
    actionRow.append(btn('Request Pi fixture', () => mutate(localPath('propose'), { artifactId: a.id, expectedRevision: model.revision }, 'Pi fixture proposal added to queue.'), 'btn-sm btn-primary', 'spark'));
  }

  const body = el('div', 'sheet-body stack',
    artifactText(a) && el('p', 'prose', artifactText(a)),
    actionRow,
    missingTrace && el('div', 'state-banner warn',
      el('span', '', 'Add "implements" (to a requirement) and "verifies" (acceptance → requirement) links before compiling a plan.')),
    copyRow('Artifact ID', a.id),
    arr(a.provenanceIds).length > 0 && el('div', 'stack-xs',
      el('span', 'label-caps', 'Provenance sources'),
      el('ul', 'plain-list', a.provenanceIds.map(id => el('li', '', artifactLink(id))))),
    work && summaryList([
      ['Priority', String(work.priority)],
      ['Owned paths', arr(work.ownedPaths).join(', ') || 'None'],
      ['Resources', arr(work.resources).join(', ') || 'None'],
      ['Capabilities', arr(work.capabilities).join(', ') || 'None'],
      ['Effort estimate', work.effortMinutes == null ? 'Unknown' : `${work.effortMinutes} min`],
      ['Manual gate', work.gate || 'None'],
      ['Verification', work.verification],
      ['Handoff', work.handoff],
    ]),
    relations.length > 0 && el('div', 'stack-xs',
      el('span', 'label-caps', `Connected relationships (${relations.length})`),
      el('ul', 'plain-list', relations.map(e => el('li', 'row', artifactLink(e.from), badge(readable(e.type), 'neutral'), artifactLink(e.to))))),
    disclosure('Raw artifact JSON', codeBlock(a.content)));

  return [head, body];
}

function buildArtifactHistory(a) {
  const snapshots = arr(model.snapshots);
  const box = el('div', 'stack-sm',
    el('div', 'package-item',
      el('div', 'row-between', el('strong', '', 'Working draft'), badge(`rev ${a.revision}`, 'info')),
      el('span', 'muted', `Project graph revision ${model.revision} · Specification is ${model.specification?.state || 'draft'}`)));

  if (!snapshots.length) {
    box.append(muted('No approved specification snapshots recorded yet. Approve the specification to freeze the first baseline revision.'));
    return box;
  }

  for (const snap of snapshots) {
    const cached = snapshotCache.get(snap.digest);
    const snapArt = cached?.artifacts?.find(x => x.id === a.id);
    const statusText = !cached
      ? 'Inspect snapshot to compare this artifact revision.'
      : !snapArt
        ? 'Not present in this approved snapshot.'
        : snapArt.revision === a.revision && artifactText(snapArt) === artifactText(a)
          ? `Matches approved snapshot (artifact rev ${snapArt.revision}).`
          : `Changed since approved snapshot (snapshot had rev ${snapArt.revision}, working draft is rev ${a.revision}).`;

    box.append(el('div', 'package-item stack-xs',
      el('div', 'row-between',
        el('strong', '', `Approved rev ${snap.revision}`),
        badge(snap.isCurrent ? 'Current baseline' : 'Historical', snap.isCurrent ? 'ok' : 'neutral')),
      el('span', 'muted', `${stamp(snap.approvedAt)} · by ${snap.approver}`),
      el('span', 'muted', statusText),
      el('div', 'row',
        btn(cached ? 'Open full snapshot' : 'Compare against snapshot', async () => {
          if (!cached) {
            await loadSnapshotIntoCache(snap.digest);
            refreshInspector();
          } else {
            openSnapshotDialog(snap.digest);
          }
        }, 'btn-sm'))));
  }
  return box;
}

const proposalBaseMatches = p => arr(p.baseRevisions).every(ref => ref.id === (model.specification?.id || 'brief')
  ? model.specification?.revision === ref.revision
  : arr(model.artifacts).some(a => a.id === ref.id && a.revision === ref.revision));
const proposalConfigMatches = provenance => model.pi?.mode === (provenance.mode ?? 'test') && model.pi.revision === provenance.configRevision &&
  model.pi.providerId === provenance.providerId && model.pi.modelId === provenance.modelId;
function applyReviewedProposal(p, expectedGraphRevision) {
  if (pendingEvent || eventSync.resyncInFlight !== null || (isValidWatermark(model?.watermark) && isValidWatermark(eventSync.cursor) && BigInt(model.watermark) < BigInt(eventSync.cursor))) {
    announce('', 'A workspace update is pending. Reload the proposal queue and review the latest state before applying.');
    return false;
  }
  const current = arr(model?.proposals).find(candidate => candidate.id === p.id);
  const change = arr(p.changes)[0];
  if (!getAuthority().canApplyProposal || current?.state !== 'open' || current.revision !== p.revision || !proposalBaseMatches(p) ||
      (change?.type === 'set_requirement' && !proposalConfigMatches(change.provenance ?? {}))) {
    announce('', 'This proposal, its sources, or your authorization changed after review. Reload the proposal queue before applying.');
    return false;
  }
  if (expectedGraphRevision !== undefined && expectedGraphRevision !== model.revision) {
    announce('', PI_ERROR_MESSAGES.get('stale_graph_revision'));
    return false;
  }
  return mutate(apiPath(`proposals/${pathId(p.id)}/apply`), { expectedRevision: p.revision, baseRevisions: p.baseRevisions,
    ...(expectedGraphRevision !== undefined && { expectedGraphRevision }) },
    'Proposal applied to Studio draft.', { preserveOnError: true, sanitized: true });
}

function renderProposalCard(p) {
  if(p.kind==='observed_adoption'){
    const auth=getAuthority(), baseMatches=proposalBaseMatches(p);
    const changes=arr(p.changes), sourceId=p.provenance?.sourceRevision?String(p.provenance.sourceRevision).slice(0,12):'—';
    const card=el('article','package-item stack-sm observed-adoption-proposal',
      el('div','row wrap',badge(readable(p.state),p.state==='open'?'warn':'ok'),badge('Observed adoption proposal','info'),badge(`source rev ${sourceId}`,'neutral')),
      el('h3','','Adopt selected observed evidence into managed draft artifacts'),
      muted(`${changes.length} proposed draft artifact(s) · base graph revision ${arr(p.baseRevisions)[0]?.revision ?? '—'} · observed projection ${String(p.provenance?.projectionDigest||'').slice(0,12)}`),
      el('ul','plain-list',changes.map(c=>el('li','',`create ${readable(c.artifactType)} · ${c.title}${c.edited?' · edited text':''}`))),
      muted('Observed/proposed data is not approved by applying. This creates managed draft artifacts with observed lineage; approve the specification separately.'));
    card.dataset.piProposalId=p.id;
    if(p.state==='open'&&!baseMatches)card.append(muted('A base revision or source changed. Reload the proposal queue and review the current draft.'));
    if(p.state==='open'&&baseMatches&&auth.canApplyProposal)card.append(btn('Apply observed adoption proposal',()=>confirmAction({title:'Apply observed adoption proposal?',description:'Create managed draft artifacts from the reviewed observed/proposed items. This does not approve the specification.',summaryRows:[['Proposal ID',mono(p.id)],['Artifacts to create',String(changes.length)],['Observed source rev',sourceId]],confirmLabel:'Apply proposal',run:()=>applyReviewedProposal(p)}),'btn-primary btn-sm'));
    return card;
  }
  if(p.kind==='graph_plan'){
    const card=el('article','package-item stack-sm',
      el('div','row',badge(readable(p.state),p.state==='open'?'warn':'ok'),badge(`Proposal rev ${p.revision}`,'neutral')),
      el('h3','','Pi graph plan'),el('p','prose',p.summary),
      muted(`${p.operations?.length ?? 0} operations · base graph revision ${p.baseRevision}`),
      navAnchor(`#chat/${pathId(p.id)}`,'Review graph plan in Chat','btn btn-sm'));
    card.dataset.piProposalId=p.id;
    return card;
  }
  const auth = getAuthority();
  const sources = arr(p.sourceIds);
  const base = arr(p.baseRevisions);
  const specId = model.specification?.id || 'brief';
  const baseMatches = proposalBaseMatches(p);
  const change = arr(p.changes)[0] || {};
  if (change.type === 'set_requirement') return renderConfiguredProposal(p, change, baseMatches);
  if (['add_requirement','propose_edge','graph_operation'].includes(change.type)){
    const edge=change.type==='propose_edge';
    const semantic=change.type==='graph_operation';
    const text=semantic?`${change.action.action}: ${change.action.title||change.action.type||change.action.artifactId}`:edge?`${change.from} → ${readable(change.relation)} → ${change.to}`:change.text;
    const card=el('article','package-item stack-sm',el('div','row',badge(readable(p.state),'neutral'),badge(semantic?'Proposed graph edit':edge?'Proposed relationship':change.sourceKind==='interview'?'Interview recap':'From Sketch','neutral')),
      el('h3','',semantic?'Review graph operation':edge?'Review relationship':change.title),el('p','prose',text),
      el('p','muted',`Sources: ${sources.join(', ')}`),disclosure('Exact proposed change',codeBlock(change)));
    card.dataset.piProposalId=p.id;
    if(p.state==='open'&&!baseMatches)card.append(muted('A base revision changed. Reload the proposal queue and review the current draft.'));
    if(p.state==='open'&&baseMatches&&auth.canApplyProposal)card.append(btn('Apply proposal',()=>confirmAction({title:'Apply this proposal?',description:'Apply to the working specification. Approval remains a separate action.',summaryRows:[['Proposed change',text]],confirmLabel:'Apply proposal',run:()=>applyReviewedProposal(p)}),'btn-primary btn-sm'));
    return card;
  }
  const sourceArt = arr(model.artifacts).find(a => a.id === (change.sourceId || sources[0]));

  const card = el('article', 'package-item stack-sm',
    el('div', 'row-between',
      el('div', 'row',
        badge(readable(p.state), p.state === 'open' ? 'warn' : 'ok'),
        badge(`Proposal rev ${p.revision}`, 'neutral'),
        badge('Deterministic Pi fixture', 'warn', 'spark')),
      !baseMatches && p.state === 'open' && badge('Stale base revision', 'danger', 'warn')),
    el('h3', '', change.title || `Proposal ${p.id}`),
    el('div', 'form-grid-2',
      el('div', 'sheet',
        el('div', 'sheet-body stack-xs',
          el('span', 'label-caps', 'Cited source'),
          sourceArt ? artifactLink(sourceArt.id) : mono(sources.join(', ') || 'None'),
          sourceArt && el('p', 'muted', artifactText(sourceArt)))),
      el('div', 'sheet',
        el('div', 'sheet-body stack-xs',
          el('span', 'label-caps', 'Proposed requirement (plain text)'),
          el('strong', '', change.title || 'Derived requirement'),
          change.text && el('p', 'prose', change.text)))),
    summaryList([
      ['Base revisions checked', base.map(ref => `${ref.id === specId ? 'Specification' : ref.id} @ rev ${ref.revision}`).join(' · ') || 'None'],
      change.requestedBy && ['Requested by', mono(change.requestedBy)],
      ['Effect if applied', 'Creates a new requirement artifact with a derived_from edge. Does not approve the specification.'],
    ]),
    disclosure('Exact proposal operations JSON', codeBlock(p.changes)));
  card.dataset.piProposalId = p.id;

  if (p.state === 'open') {
    if (!baseMatches) {
      card.append(el('div', 'state-banner danger',
        el('span', '', 'A base revision changed since this proposal was generated. Request a fresh proposal from the source note.')));
    } else if (!auth.canApplyProposal) {
      card.append(muted('Applying proposals requires proposal:apply authority (owner or director).'));
    } else {
      card.append(el('div', 'row', btn('Apply proposal', () => confirmAction({
        title: 'Apply this Pi proposal?',
        description: 'Commits the proposed requirement to the working draft against the checked base revisions. Specification approval remains a separate step.',
        summaryRows: [
          ['Proposal ID', mono(p.id)],
          ['New requirement', change.title || p.id],
          ['Source', sources.join(', ')],
        ],
        confirmLabel: 'Apply proposal',
        run: () => applyReviewedProposal(p),
      }), 'btn-primary btn-sm', 'check')));
    }
  }
  return card;
}

function renderConfiguredProposal(p, change, baseMatches) {
  const provenance = change.provenance || {};
  const base = arr(p.baseRevisions);
  const sourceIds = arr(p.sourceIds);
  const target = arr(model.artifacts).find(a => a.id === change.id);
  const baseTarget = base.find(ref => ref.id === change.id);
  const exactTarget = target?.revision === baseTarget?.revision ? target : null;
  const live = provenance.mode === 'go';
  const configMatches = proposalConfigMatches(provenance);
  const retained = [...new Set(arr(model.edges).filter(e => e.type === 'verifies' && e.to === change.id).map(e => e.from))];
  const requested = arr(change.value?.acceptanceIds);
  const retainedIds = new Set(retained);
  const added = [...new Set(requested.filter(id => !retainedIds.has(id)))];
  const graphRevision = model.revision;
  const acceptanceNames = new Map(arr(model.artifacts).filter(a => a.type === 'acceptance').map(a => [a.id, a.title]));
  const summarize = ids => ids.map(id => acceptanceNames.has(id) ? `${acceptanceNames.get(id)} (${id})` : id).join(', ') || 'None';
  const relationshipRows = [
    ['Retained verifies links', summarize(retained)],
    ['New verifies links', summarize(added)],
    ['Resulting verifies links', summarize([...retained, ...added])],
    ['Removed verifies links', 'None'],
  ];
  const reviewRelationships = live && p.state === 'open';
  const card = el('article', 'package-item stack-sm',
    el('div', 'row', badge(readable(p.state), p.state === 'open' ? 'warn' : 'ok'), badge(`Proposal rev ${p.revision}`, 'neutral'),
      badge(live ? 'OpenCode Go · live' : 'Configured Pi test', 'info', 'spark')),
    el('h3', '', `Update requirement: ${target?.title ?? change.id}`),
    el('div', 'form-grid-2',
      el('div', 'sheet', el('div', 'sheet-body stack-xs', el('h4', '', 'Reviewed base requirement'),
        exactTarget ? el('p', 'prose', artifactText(exactTarget)) : muted('The cited requirement revision is not the current draft.'),
        muted(`Current verifies links: ${summarize(retained)}`))),
      el('div', 'sheet', el('div', 'sheet-body stack-xs', el('h4', '', 'Proposed requirement'),
        el('p', 'prose', change.value?.statement), el('span', 'label-caps', live ? 'Acceptance criteria selected in this proposal' : 'Proposed acceptance criteria'),
        el('ul', 'plain-list', requested.map(id => el('li', '', artifactLink(id), ' ', mono(id))))))),
    reviewRelationships && el('div', 'stack-xs', el('h4', '', `Relationship effect at working revision ${graphRevision}`), summaryList(relationshipRows)),
    el('div', 'stack-xs', el('h4', '', 'Selected sources and revisions'),
      el('ul', 'plain-list stack-xs', base.map(ref => {
        const { id } = ref;
        const artifact = arr(model.artifacts).find(a => a.id === id);
        const matches = artifact && artifact.revision === ref.revision;
        return el('li', 'package-item stack-xs', el('div', 'row', artifactLink(id), mono(`${id} @ rev ${ref.revision}`),
          sourceIds.includes(id) && badge('Cited source', 'neutral')),
          matches ? muted(artifactText(artifact)) : muted('The selected revision is no longer in the current canvas.'));
      }))),
    summaryList([
      [live ? 'Planning turn' : 'Invocation', mono(live ? provenance.turnId : provenance.invocationId)],
      [live ? 'Exact live model' : 'Exact test model', mono(`${provenance.providerId} / ${provenance.modelId}`)],
      ['Configuration', `rev ${provenance.configRevision} · profile ${provenance.profileId} @ rev ${provenance.profileRevision}${live ? '' : ` · credential version ${provenance.credentialVersion}`}`],
      ['Base revisions checked', base.map(ref => `${ref.id} @ rev ${ref.revision}`).join(' · ')],
      ['Effect if applied', 'Updates the existing requirement in the working draft. Does not approve the specification.'],
    ]),
    disclosure('Exact proposal operations JSON', codeBlock(p.changes)));
  card.dataset.piProposalId = p.id;
  if (p.state === 'open') {
    if (!baseMatches || !configMatches) {
      card.append(el('div', 'state-banner danger', !baseMatches
        ? 'A selected source or base revision changed. Queue a fresh invocation against the current draft.'
        : 'The planner configuration changed. Queue a fresh invocation against an active checked profile.'));
    } else if (!getAuthority().canApplyProposal) {
      card.append(muted('Applying proposals requires proposal:apply authority.'));
    } else if (live && (!Number.isSafeInteger(graphRevision) || graphRevision < 1)) {
      card.append(muted('The working graph revision is unavailable. Reload the proposal queue before applying.'));
    } else {
      card.append(el('div', 'row', btn('Apply proposal', () => confirmAction({
        title: 'Apply this Pi proposal?',
        description: live
          ? 'Updates the existing requirement only if the working graph, planner configuration, and selected revisions still match. Approval remains a separate human action.'
          : 'Updates the existing requirement only if the job, configuration, and selected revisions still match. Approval remains a separate human action.',
        summaryRows: [
          ['Proposal ID', mono(p.id)], ['Requirement', target?.title ?? change.id], ['Statement', change.value?.statement],
          ...(live ? [['Working revision', String(graphRevision)], ...relationshipRows] : [['Acceptance criteria', requested.join(', ')]]),
          ['Selected sources', sourceIds.join(', ')],
        ],
        confirmLabel: 'Apply proposal',
        run: () => applyReviewedProposal(p, live ? graphRevision : undefined),
      }), 'btn-primary btn-sm', 'check')));
    }
  }
  return card;
}

// Inline Artifact & Edge Authoring Modals (replaces leaving Studio for /graph.html)
function openNoteModal() {
  openDialog('Add source note', 'Save a note to the working draft at the current project revision.', (dlg, cancelBtn) => {
    const title = el('input'); title.required = true; title.maxLength = 256;
    const text = el('textarea'); text.required = true; text.maxLength = 12000; text.rows = 5;
    const submit = el('button', 'btn btn-primary', 'Save note'); submit.type = 'submit';
    const form = el('form', 'form-stack',
      field('Title', title),
      field('Note text', text),
      el('div', 'modal-actions', cancelBtn, submit));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (!title.value.trim() || !text.value.trim()) return;
      dlg.close();
      await mutate(localPath('notes'), { title: title.value.trim(), text: text.value.trim(), expectedRevision: model.revision }, 'Note saved.');
    });
    return form;
  });
}

// Show validation in the sheet, rather than relying on a native bubble that can
// be obscured by the scrollable modal. Only the first invalid field gets focus.
function graphDialogValidation(form, fields) {
  form.noValidate = true;
  const error = el('p', 'state-banner danger');
  error.id = `graph-field-error-${crypto.randomUUID().slice(0, 8)}`;
  error.setAttribute('role', 'alert');
  let invalid;
  const clear = () => {
    invalid?.removeAttribute('aria-invalid');
    invalid?.removeAttribute('aria-describedby');
    invalid = null;
    error.remove();
    error.textContent = '';
  };
  form.addEventListener('input', event => { if (event.target === invalid) clear(); });
  form.addEventListener('change', clear);
  return () => {
    clear();
    for (const [control, missing, invalidValue] of fields) {
      if (control.matches(':disabled')) continue;
      const reason = !control.validity.valid && !control.validity.valueMissing
        ? invalidValue || control.validationMessage
        : control.required && !control.value.trim() ? missing : '';
      if (!reason) continue;
      invalid = control;
      control.closest('label').after(error);
      error.textContent = reason;
      control.setAttribute('aria-invalid', 'true');
      control.setAttribute('aria-describedby', error.id);
      control.focus();
      return false;
    }
    return true;
  };
}

function graphDialogWriter(dlg, cancelBtn, submit, error) {
  const origin = location.hash, scope = islandAuthority();
  let submitting = false;
  dlg.addEventListener('cancel', event => { if (submitting) event.preventDefault(); });
  return async (payload, successMsg) => {
    if (!dlg.open || !dlg.isConnected || submitting || origin !== location.hash || scope !== islandAuthority()) return;
    if (!getAuthority().canEditGraph || offline || needsRefresh || busy) {
      error.textContent = 'Editing is unavailable right now. Cancel and refresh the working graph before trying again.';
      return;
    }
    error.textContent = '';
    submitting = true;
    submit.disabled = cancelBtn.disabled = true;
    dlg.setAttribute('aria-busy', 'true');
    const form = submit.form;
    const inputs = Array.from(form.elements).filter(control => control.matches('input, select, textarea') && !control.disabled);
    for (const control of inputs) control.disabled = true;
    let acknowledged = false;
    try {
      await act(async () => {
        await request(localPath('graph'), payload);
        acknowledged = true;
      }, successMsg, { preserveOnError: true });
      if (!dlg.open) return;
      if (acknowledged) dlg.close();
      else error.textContent = errorEl.textContent || 'The graph was not saved. Refresh to verify the working graph before retrying.';
    } finally {
      submitting = false;
      for (const control of inputs) control.disabled = false;
      submit.disabled = cancelBtn.disabled = false;
      dlg.removeAttribute('aria-busy');
      if (dlg.open) { error.focus(); }
    }
  };
}

function openArtifactModal(existing, defaultType = 'requirement') {
  const creating = !existing;
  const expectedRevision = model.revision;
  openDialog(creating ? 'Create artifact' : `Edit ${existing.title}`,
    `Saves directly to the project graph at revision ${expectedRevision}.`, (dlg, cancelBtn) => {
      const typeSelect = el('select');
      typeSelect.name = 'type';
      for (const [val, lbl] of ARTIFACT_TYPES) typeSelect.append(new Option(lbl, val));
      typeSelect.value = existing?.type || defaultType;
      typeSelect.disabled = !creating;

      const title = el('input'); title.name = 'title'; title.required = true; title.maxLength = 256; title.value = existing?.title || '';
      const text = el('textarea'); text.name = 'text'; text.required = true; text.maxLength = 12000; text.rows = 4; text.value = artifactText(existing);

      const work = existing?.content?.work;
      const priority = el('input'); priority.name = 'priority'; priority.type = 'number'; priority.min = '0'; priority.max = '9999'; priority.value = String(work?.priority ?? 1);
      const verification = el('textarea'); verification.name = 'verification'; verification.rows = 2; verification.maxLength = 16000; verification.value = work?.verification || '';
      const handoff = el('textarea'); handoff.name = 'handoff'; handoff.rows = 2; handoff.maxLength = 16000; handoff.value = work?.handoff || '';
      const ownedPaths = el('textarea'); ownedPaths.rows = 2; ownedPaths.value = arr(work?.ownedPaths).join('\n');
      const resources = el('textarea'); resources.rows = 2; resources.value = arr(work?.resources).join('\n');
      const capabilities = el('textarea'); capabilities.rows = 2; capabilities.value = arr(work?.capabilities).join('\n') || (creating ? 'implement' : '');
      const effort = el('input'); effort.type = 'number'; effort.min = '1'; effort.max = String(Number.MAX_SAFE_INTEGER); effort.value = work?.effortMinutes ?? '';
      const gate = el('input'); gate.maxLength = 96; gate.pattern = '[A-Za-z0-9][A-Za-z0-9_\\-]{0,95}'; gate.value = work?.gate ?? '';

      const workFieldset = el('fieldset', 'form-stack',
        el('legend', '', 'Work package metadata'),
        el('div', 'form-grid-2',
          field('Priority (lower runs first)', priority),
          field('Estimated effort (minutes, optional)', effort)),
        field('Verification instructions', verification),
        field('Handoff instructions', handoff),
        field('Owned paths (one per line, disjoint across parallel packages)', ownedPaths),
        el('div', 'form-grid-2',
          field('Exclusive resources (one per line)', resources),
          field('Capabilities (one per line)', capabilities)),
        field('Manual gate key (optional)', gate));

      const syncWorkVisibility = () => {
        const isWork = typeSelect.value === 'work_package';
        workFieldset.hidden = !isWork;
        workFieldset.disabled = !isWork;
        priority.required = verification.required = handoff.required = isWork;
      };
      typeSelect.addEventListener('change', syncWorkVisibility);
      syncWorkVisibility();

      const submit = el('button', 'btn btn-primary', creating ? 'Create artifact' : 'Save changes');
      submit.type = 'submit';
      const error = el('p', 'state-banner danger'); error.setAttribute('role', 'alert'); error.tabIndex = -1;
      const form = el('form', 'form-stack',
        field('Artifact type', typeSelect),
        field('Title', title),
        field('Description', text),
        workFieldset,
        error,
        el('div', 'modal-actions', cancelBtn, submit));
      const validate = graphDialogValidation(form, [
        [title, 'Enter a title.'], [text, 'Enter a description.'],
        [priority, 'Enter a priority.', 'Enter a whole-number priority from 0 to 9999.'],
        [effort, '', 'Enter estimated effort as a positive whole number of minutes.'],
        [verification, 'Enter verification instructions.'], [handoff, 'Enter handoff instructions.'],
        [gate, '', 'Enter a manual gate key using letters, numbers, underscores or hyphens, starting with a letter or number.'],
      ]);
      const save = graphDialogWriter(dlg, cancelBtn, submit, error);

      form.addEventListener('submit', e => {
        e.preventDefault();
        if (submit.disabled || !validate()) return;
        const type = typeSelect.value;
        const payload = creating
          ? { action: 'createArtifact', type, expectedRevision, title: title.value.trim(), text: text.value.trim() }
          : { action: 'updateArtifact', artifactId: existing.id, expectedRevision, title: title.value.trim(), text: text.value.trim() };
        if (type === 'work_package') {
          const splitLines = s => s.split('\n').map(x => x.trim()).filter(Boolean);
          payload.work = {
            priority: Number(priority.value),
            verification: verification.value.trim(),
            handoff: handoff.value.trim(),
            ownedPaths: splitLines(ownedPaths.value),
            resources: splitLines(resources.value),
            capabilities: splitLines(capabilities.value),
            effortMinutes: effort.value ? Number(effort.value) : null,
            gate: gate.value.trim() || null,
          };
        }
        void save(payload, creating ? 'Artifact created.' : 'Artifact updated.');
      });
      return form;
    });
}

function openEdgeModal(proposal) {
  const expectedRevision = proposal?.revision ?? model.revision;
  openDialog(proposal ? 'Review proposed dependency' : 'Add typed relationship', `Review this relationship against working revision ${expectedRevision}. Submitting changes only the working graph.`, (dlg, cancelBtn) => {
    const relSelect = el('select');
    for (const [key, spec] of RELATION_SPECS) relSelect.append(new Option(`${spec.label} — ${spec.help}`, key));
    const fromSelect = el('select'); fromSelect.required = true;
    const toSelect = el('select'); toSelect.required = true;

    const refreshEndpoints = () => {
      const spec = RELATION_SPECS.get(relSelect.value);
      const fromCandidates = arr(model.artifacts).filter(a => !spec.from || a.type === spec.from);
      fromSelect.replaceChildren(new Option('Choose source artifact', ''), ...fromCandidates.map(a => new Option(`${a.title} (${readable(a.type)})`, a.id)));
      const toCandidates = arr(model.artifacts).filter(a => (!spec.to || a.type === spec.to) && a.id !== fromSelect.value);
      toSelect.replaceChildren(new Option('Choose target artifact', ''), ...toCandidates.map(a => new Option(`${a.title} (${readable(a.type)})`, a.id)));
    };
    relSelect.addEventListener('change', refreshEndpoints);
    fromSelect.addEventListener('change', () => {
      const spec = RELATION_SPECS.get(relSelect.value);
      const prev = toSelect.value;
      const toCandidates = arr(model.artifacts).filter(a => (!spec.to || a.type === spec.to) && a.id !== fromSelect.value);
      toSelect.replaceChildren(new Option('Choose target artifact', ''), ...toCandidates.map(a => new Option(`${a.title} (${readable(a.type)})`, a.id)));
      if (toCandidates.some(a => a.id === prev)) toSelect.value = prev;
    });
    refreshEndpoints();
    if (proposal) {
      relSelect.value = 'depends_on';
      refreshEndpoints();
      fromSelect.value = proposal.from;
      fromSelect.dispatchEvent(new Event('change'));
      toSelect.value = proposal.to;
    }

    const submit = el('button', 'btn btn-primary', 'Add relationship'); submit.type = 'submit';
    const error = el('p', 'state-banner danger'); error.setAttribute('role', 'alert'); error.tabIndex = -1;
    const form = el('form', 'form-stack',
      field('Relation type', relSelect),
      field('Source artifact', fromSelect),
      field('Target artifact', toSelect),
      error,
      el('div', 'modal-actions', cancelBtn, submit));
    const validate = graphDialogValidation(form, [[fromSelect, 'Choose a source artifact.'], [toSelect, 'Choose a target artifact.']]);
    const save = graphDialogWriter(dlg, cancelBtn, submit, error);
    form.addEventListener('submit', e => {
      e.preventDefault();
      if (submit.disabled || !validate()) return;
      void save({ action: 'addEdge', expectedRevision, type: relSelect.value, from: fromSelect.value, to: toSelect.value }, 'Relationship added.');
    });
    return form;
  });
}

// ============================================================================
// VIEW 3: SPECIFICATION (Unambiguous Approved Version + Snapshot History)
// ============================================================================

async function loadSnapshotIntoCache(digest) {
  if (!snapshotCache.has(digest)) {
    const snap = await request(localPath(`snapshots/${pathId(digest)}`));
    snapshotCache.set(digest, snap);
  }
  return snapshotCache.get(digest);
}

function downloadSnapshot(digest) {
  return act(async () => {
    const snapshot = await loadSnapshotIntoCache(digest);
    const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2) + '\n'], { type: 'application/json' }));
    const link = navAnchor(url, 'Download snapshot JSON');
    link.download = `rizzforge-snapshot-${digest}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'Approved snapshot JSON downloaded.', { refresh: false });
}

function openSnapshotDialog(snapshotDigest) {
  return act(async () => {
    const snap = await loadSnapshotIntoCache(snapshotDigest);
    openDialog(`Approved snapshot · rev ${snap.revision}`, 'Immutable frozen specification baseline referenced by compiled plans.', (dlg, closeBtn) => {
      closeBtn.textContent = 'Close';
      closeBtn.id = 'close-snapshot';
      return el('div', 'stack',
        copyRow('Snapshot digest', snapshotDigest),
        summaryList([
          ['Revision', `rev ${snap.revision}`],
          ['Approved by', mono(snap.approver)],
          ['Approved at', stamp(snap.approvedAt)],
          ['Frozen artifacts', `${arr(snap.artifacts).length} artifacts · ${arr(snap.edges).length} edges`],
        ]),
        el('ul', 'plain-list', arr(snap.artifacts).map(a => el('li', 'package-item',
          el('div', 'row-between', el('strong', '', a.title), badge(`${readable(a.type)} · rev ${a.revision}`, 'neutral')),
          artifactText(a) && el('span', 'muted', artifactText(a))))),
        disclosure('Snapshot JSON', codeBlock(snap)),
        el('div', 'modal-actions', closeBtn));
    });
  }, 'Approved snapshot opened.', { refresh: false, focus: '#close-snapshot' });
}

// ---------- Proposed specification from observed evidence (draft only) ----------
const observedSpecView = {
  projectId: null, data: null, error: '', loading: false, selected: new Set(), edits: {}, preview: null, staged: null,
  notice: '', filter: '', category: 'all', editingId: '', busy: false, modelRevision: null, lastSaved: null,
};
const observedSpecCategoryLabels = {
  purpose: 'Purpose', product: 'Products', component: 'Components', milestone: 'Milestones',
  'release-requirement': 'Release requirements', 'drift-finding': 'Drift findings',
  acceptance: 'Acceptance criteria (documented)', 'verification-obligation': 'Verification obligations',
  verification: 'Verification', decision: 'Recorded decisions', 'outstanding-work': 'Outstanding work',
};
function saveObservedSpecUi(host) {
  const state = {selected: [...observedSpecView.selected].slice(0, 200), filter: observedSpecView.filter, category: observedSpecView.category};
  const key = JSON.stringify(state);
  if (key === observedSpecView.lastSaved) return;
  observedSpecView.lastSaved = key;
  void request(localPath('operations/hydration/state'), {surface: 'specification', state}).catch(() => {});
}
function observedSpecEvidence(evs) {
  const row = el('div', 'row wrap');
  for (const ev of arr(evs).slice(0, 4)) {
    const url = safeObservedLink(ev.url);
    if (url) { const a = el('a', '', ev.label || 'Source'); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; row.append(a); }
    else if (ev.label || ev.path || ev.sourceId) row.append(el('span', 'muted', ev.label || ev.path || ev.sourceId));
  }
  return row;
}
function observedSpecList(title, items, renderItem, {open = false} = {}) {
  const details = el('details', 'observed-spec-section'); if (open) details.setAttribute('open', '');
  details.append(el('summary', '', `${title} (${arr(items).length})`));
  if (!items?.length) details.append(muted('None observed.'));
  else details.append(el('ul', 'plain-list', items.map(renderItem)));
  return details;
}
function paintObservedSpec(host) {
  if (!host || !host.isConnected) return;
  const view = observedSpecView;
  if (view.loading && !view.data) { host.replaceChildren(el('section', 'sheet', el('div', 'sheet-body', muted('Loading proposed specification from observed evidence…')))); return; }
  if (view.error && !view.data) { host.replaceChildren(el('section', 'sheet', el('div', 'sheet-body', el('div', 'state-banner danger', el('span', '', view.error))))); return; }
  const data = view.data;
  if (!data) return;
  const spec = data.proposedSpecification;
  const auth = getAuthority();
  const canAdopt = auth.role === 'owner' || auth.role === 'director';
  const adoptedApplied = new Map(arr(data.adoptions).filter(a => a.status === 'applied').map(a => [a.sourceItemId, a]));
  const appliedItemIds = new Set(adoptedApplied.keys());
  const scrollY = window.scrollY;
  const sheet = el('section', 'sheet observed-spec-sheet');
  sheet.dataset.observedSpec = 'true';
  sheet.append(el('div', 'sheet-head',
    el('div', 'stack-xs',
      el('div', 'row wrap', el('h2', '', 'Proposed specification from observed evidence'), badge('PROPOSED DRAFT · NOT APPROVED', 'warn'), badge('Observed → Proposed → Managed', 'info')),
      muted('Generated deterministically from the reconciled Operations snapshot. Review, edit, select and explicitly adopt items into the existing Studio proposal workflow. Nothing here is owner-approved, executable or a managed requirement until separately adopted and approved.')),
    el('div', 'row wrap',
      badge(`source rev ${shortRevision(data.sourceRevision)}`, 'neutral'),
      badge(`digest ${String(data.projectionDigest || '').slice(0, 12)}`, 'neutral'))));
  const body = el('div', 'sheet-body stack');
  sheet.append(body);
  if (view.notice) body.append(el('div', 'state-banner neutral', el('span', '', view.notice)));
  const recon = data.reconciliation;
  if (recon) {
    const conflictCount = recon.summary?.conflicts || 0;
    const reconBox = el('div', `state-banner ${conflictCount ? 'warn' : 'neutral'}`,
      el('div', 'stack-xs',
        el('strong', '', `Reconciliation with managed state: ${conflictCount} conflict(s) · ${recon.summary?.blocking || 0} blocking · ${recon.observed?.adoptedApplied || 0} applied adoption(s) · ${recon.observed?.unadopted || 0} unadopted observed proposal item(s)`),
        el('span', '', 'Managed state and observed evidence are both preserved. Divergences are surfaced here instead of being silently overwritten.'),
        recon.managed?.approvedDigest ? el('span', 'muted', `Managed specification: approved baseline exists · ${recon.managed.artifacts} managed artifacts · ${recon.managed.workPackages} work packages`) : el('span', 'muted', `Managed specification: ${recon.managed?.specificationState || 'draft'} · ${recon.managed?.artifacts || 0} managed artifacts`)));
    if (conflictCount) reconBox.append(el('ul', 'plain-list', arr(recon.conflicts).slice(0, 12).map(c => el('li', '', `${c.severity || 'info'} · ${String(c.kind || '').replaceAll('_', ' ')} — ${c.title}${c.artifact_id || c.artifactId ? ` (${c.artifact_id || c.artifactId})` : ''}`))));
    body.append(reconBox);
  }
  const counts = spec.counts || {};
  body.append(el('div', 'observed-spec-counts', [
    ['Proposed items', counts.items || arr(spec.items).length], ['Requirements', counts.requirements || 0],
    ['Acceptance criteria (documented)', counts.acceptance || 0], ['Verification obligations', counts.verificationObligations || arr(spec.verificationObligations).length],
    ['Source-linked items', counts.sourceLinkedItems || 0], ['Work packages (unfinished)', counts.workPackages || 0],
    ['Reported complete (not verified here)', arr(spec.completedWork).length], ['Open questions', arr(spec.openQuestions).length],
  ].map(([label, value]) => el('div', 'observed-spec-stat', el('strong', '', String(value)), el('span', '', label)))));

  const overview = el('div', 'observed-spec-overview');
  overview.append(
    el('div', 'stack-xs observed-spec-purpose', el('h3', '', 'Purpose'), el('p', '', spec.purpose?.text || spec.title || '')),);
  overview.append(observedSpecList('Products', spec.products, p => el('li', '', `${p.name} · ${p.kind}${p.independent ? ' · independent product' : ''} — ${p.summary || 'Observed product.'}`), {open: true}));
  overview.append(observedSpecList('Components', spec.components, c => el('li', '', `${c.name} · ${c.kind} · ${c.evidenceType || 'configured'} · confidence ${c.confidence || '—'}`)));
  overview.append(observedSpecList('Milestones', spec.milestones, m => el('li', '', `${m.title} — ${m.counts?.accepted || 0}/${m.counts?.total || 0} accepted · ${m.counts?.active || 0} active · ${m.counts?.blocked || 0} blocked`)));
  overview.append(observedSpecList('Known requirements (observed)', spec.knownRequirements, r => el('li', '', `${r.title} · ${r.category} · ${String(r.status || '').replaceAll('_', ' ')} · ${r.confidence || ''}`)));
  overview.append(observedSpecList('Acceptance criteria (documented)', spec.acceptanceCriteria, r => el('li', '', `${r.title} · ${String(r.status || '').replaceAll('_', ' ')}`)));
  overview.append(observedSpecList('Verification obligations (observed requests/claims; not documented acceptance criteria)', spec.verificationObligations, r => el('li', '', `${r.title} · ${String(r.status || '').replaceAll('_', ' ')}${r.isClaim ? ' · observed claim, not confirmation' : ''}`)));
  overview.append(observedSpecList('Release requirements', [...(spec.releaseRequirements?.blockers || []).map(b => ({title: `Blocker: ${b.title} · ${b.status}`})), ...(spec.releaseRequirements?.gates || []).map(g => ({title: `Gate: ${g.detail}`}))], r => el('li', '', r.title)));
  overview.append(observedSpecList('Open questions', spec.openQuestions, q => el('li', '', `${q.title}${q.blocking ? ` · blocking ${q.blocking}` : ''}${q.kind ? ` · ${q.kind}` : ''}`)));
  overview.append(observedSpecList('Recorded decisions', spec.recordedDecisions, d => el('li', '', `${d.title} · ${d.status || 'recorded'}${d.decidedAt ? ` · ${stamp(d.decidedAt)}` : ''}`)));
  overview.append(observedSpecList('Completed work (reported accepted; independent verification/integration not implied)', spec.completedWork, w => el('li', '', `${w.cardId ? `${w.cardId} · ` : ''}${w.title} · reported status: accepted; ${String(w.completionLevel || 'reported_complete_unverified_scope').replaceAll('_', ' ')} · verification ${String(w.verificationStatus || '').replaceAll('_', ' ')}`)));
  overview.append(observedSpecList('Outstanding work (observed)', spec.outstandingWork, w => el('li', '', `${w.key || w.id} · ${w.title} · ${String(w.column || '').replaceAll('_', ' ')} · ${w.productKey || ''}${w.milestoneKey ? ` · ${w.milestoneKey}` : ''}`)));
  overview.append(observedSpecList('Dependencies (observed work)', spec.dependencies, d => el('li', '', `${d.from} depends on ${d.to} · ${d.confidence || ''}`)));
  body.append(overview);

  // Selective adoption workspace
  const workspace = el('section', 'observed-spec-adoption stack'); workspace.setAttribute('aria-label', 'Selective observed adoption');
  workspace.append(el('h3', '', 'Review, edit and selectively adopt observed artifacts'));
  workspace.append(muted('Observed and proposed data remain separate. Selecting items builds a proposed adoption preview; staging creates an ordinary reviewable Studio proposal; applying it is a separate explicit owner action that creates managed draft artifacts. The specification remains unapproved until you approve it separately.'));
  const items = arr(spec.items);
  const categories = [...new Set(items.map(i => i.category))].sort();
  const filterRow = el('div', 'row wrap observed-spec-filters');
  const searchInput = el('input'); searchInput.type = 'search'; searchInput.placeholder = 'Filter proposed items…'; searchInput.value = view.filter;
  searchInput.setAttribute('aria-label', 'Filter proposed specification items');
  const searchLabel = el('label', '', 'Search'); searchLabel.append(searchInput); filterRow.append(searchLabel);
  const catLabel = el('label', '', 'Category'); const catSelect = el('select');
  catSelect.append(el('option', '', 'All categories')); catSelect.firstChild.value = 'all';
  for (const c of categories) { const o = el('option', '', observedSpecCategoryLabels[c] || c); o.value = c; catSelect.append(o); }
  catSelect.value = view.category; catLabel.append(catSelect); filterRow.append(catLabel);
  const filteredItems = items.filter(i => (view.category === 'all' || i.category === view.category) && (!view.filter.trim() || `${i.title} ${i.text} ${i.kind} ${i.category}`.toLowerCase().includes(view.filter.trim().toLowerCase())));
  const selectable = filteredItems.filter(i => !appliedItemIds.has(i.id));
  const addBtn = (label, handler, cls = 'btn-sm') => { const b = btn(label, handler, cls); return b; };
  filterRow.append(
    addBtn(`Select all filtered (${selectable.length})`, () => { for (const i of selectable) observedSpecView.selected.add(i.id); saveObservedSpecUi(host); paintObservedSpec(host); }),
    addBtn('Clear selection', () => { observedSpecView.selected.clear(); observedSpecView.preview = null; observedSpecView.staged = null; saveObservedSpecUi(host); paintObservedSpec(host); }, 'btn-sm btn-quiet'),
    el('span', 'muted', `${observedSpecView.selected.size} selected · ${appliedItemIds.size} already adopted`));
  searchInput.addEventListener('input', () => { observedSpecView.filter = searchInput.value; paintObservedSpec(host); });
  catSelect.addEventListener('change', () => { observedSpecView.category = catSelect.value; saveObservedSpecUi(host); paintObservedSpec(host); });
  workspace.append(filterRow);

  const itemList = el('div', 'observed-spec-items');
  for (const item of filteredItems.slice(0, 200)) {
    const applied = adoptedApplied.get(item.id);
    const row = el('article', `observed-spec-item${observedSpecView.selected.has(item.id) ? ' is-selected' : ''}${item.id === view.editingId ? ' is-editing' : ''}`);
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = observedSpecView.selected.has(item.id); cb.disabled = Boolean(applied);
    cb.setAttribute('aria-label', `Select ${item.title}`);
    cb.addEventListener('change', () => { if (cb.checked) observedSpecView.selected.add(item.id); else observedSpecView.selected.delete(item.id); observedSpecView.staged = null; observedSpecView.preview = null; saveObservedSpecUi(host); paintObservedSpec(host); });
    const head = el('label', 'observed-spec-item-head'); head.append(cb);
    const titleBlock = el('span', 'stack-xs');
    titleBlock.append(el('strong', '', item.title), el('span', 'muted', `${String(item.kind).replaceAll('_', ' ')} · ${observedSpecCategoryLabels[item.category] || item.category} · confidence ${String(item.confidence || '').replaceAll('_', ' ')} · observed ${String(item.observedStatus || '').replaceAll('_', ' ')} · evidence support: ${String(item.evidenceSupport || 'unknown').replaceAll('_', ' ')}`));
    head.append(titleBlock);
    row.append(head);
    if (applied) row.append(el('span', 'badge', `Already adopted · ${applied.managedArtifactId || ''}`));
    if (observedSpecView.edits[item.id] !== undefined) row.append(el('span', 'badge', 'Edited for adoption'));
    if (item.id === view.editingId) {
      const ta = el('textarea'); ta.rows = 5; ta.maxLength = 12000; ta.value = observedSpecView.edits[item.id] ?? item.text;
      ta.setAttribute('aria-label', `Edit proposed text for ${item.title}`);
      const form = el('form', 'stack-xs');
      form.append(ta, el('div', 'row wrap',
        addBtn('Save edit', event => { event.preventDefault(); observedSpecView.edits[item.id] = ta.value; observedSpecView.preview = null; observedSpecView.staged = null; observedSpecView.editingId = ''; paintObservedSpec(host); }),
        addBtn('Reset edit', event => { event.preventDefault(); delete observedSpecView.edits[item.id]; observedSpecView.editingId = ''; observedSpecView.preview = null; paintObservedSpec(host); }, 'btn-sm btn-quiet'),
        addBtn('Cancel', event => { event.preventDefault(); observedSpecView.editingId = ''; paintObservedSpec(host); }, 'btn-sm btn-quiet')));
      // button default type submit; set explicit
      form.querySelectorAll('button')[0].type = 'submit';
      row.append(form);
    } else {
      row.append(el('p', 'observed-spec-item-text', (observedSpecView.edits[item.id] ?? item.text).slice(0, 500) + ((observedSpecView.edits[item.id] ?? item.text).length > 500 ? '…' : '')));
      const actions = el('div', 'row wrap');
      actions.append(addBtn('Edit proposed text', () => { observedSpecView.editingId = item.id; paintObservedSpec(host); }, 'btn-sm btn-quiet'));
      if (observedSpecView.edits[item.id] !== undefined) actions.append(el('span', 'muted', 'Edited draft text will be adopted with lineage to the observed item.'));
      row.append(actions);
    }
    if (item.evidenceRefs?.length) row.append(observedSpecEvidence(item.evidenceRefs));
    itemList.append(row);
  }
  if (filteredItems.length > 200) itemList.append(muted(`Showing first 200 of ${filteredItems.length} filtered items; narrow the filter to review more.`));
  if (!filteredItems.length) itemList.append(muted('No proposed items match the current filters.'));
  workspace.append(itemList);

  if (!canAdopt) workspace.append(el('div', 'state-banner neutral', el('span', '', 'Observed items are visible to workspace readers. Previewing and staging adoption proposals requires an owner or director session.')));
  else {
    const controls = el('div', 'row wrap observed-spec-adopt-controls');
    const selectedIds = [...observedSpecView.selected].filter(id => !appliedItemIds.has(id));
    controls.append(addBtn('Preview adoption', async () => {
      if (!selectedIds.length || view.busy) return;
      observedSpecView.busy = true; observedSpecView.notice = 'Building adoption preview…'; paintObservedSpec(host);
      try { observedSpecView.preview = await request(localPath('operations/hydration/adopt/preview'), {itemIds: selectedIds, edits: observedSpecView.edits}); observedSpecView.staged = null; observedSpecView.notice = ''; }
      catch (err) { observedSpecView.notice = err?.message || 'Could not preview adoption.'; }
      finally { observedSpecView.busy = false; paintObservedSpec(host); }
    }, 'btn-primary btn-sm'));
    if (selectedIds.length) controls.append(el('span', 'muted', `${selectedIds.length} selected for preview`));
    workspace.append(controls);
    if (view.preview) {
      const preview = view.preview;
      const box = el('div', 'observed-spec-preview stack');
      box.append(el('div', 'row wrap', el('strong', '', 'Adoption preview'), badge(`${preview.counts?.createArtifacts || 0} artifact(s) to create`, 'info'), badge(`${preview.counts?.blocks || 0} blocking conflict(s)`, preview.counts?.blocks ? 'warn' : 'ok'), badge('not yet applied', 'neutral')));
      box.append(el('p', 'muted', preview.policy || 'Preview only. No observed item is added to managed state until staged and applied.'));
      if (preview.changes?.length) box.append(el('ul', 'plain-list', preview.changes.map(c => el('li', '', `create ${c.type} ${c.artifactId} · ${c.title}${c.edited ? ' · edited text' : ' · observed text'} · source ${String(c.source?.sourceRevision || '').slice(0, 12)}`))));
      if (preview.conflicts?.length) box.append(el('div', 'state-banner warn', el('div', 'stack-xs', el('strong', '', 'Conflicts / warnings'), el('ul', 'plain-list', preview.conflicts.map(c => el('li', '', `${c.blocking ? 'Blocking' : 'Warning'} · ${c.code} — ${c.title || c.detail || ''}`))))));
      if (preview.changes?.length && !preview.conflicts?.some(c => c.blocking)) {
        box.append(addBtn('Stage adoption proposal', async () => {
          if (view.busy) return;
          observedSpecView.busy = true; observedSpecView.notice = 'Staging adoption proposal…'; paintObservedSpec(host);
          try {
            const result = await request(localPath('operations/hydration/adopt'), {itemIds: [...observedSpecView.selected], edits: observedSpecView.edits, previewDigest: preview.previewDigest});
            observedSpecView.staged = result; observedSpecView.notice = result.explanation || 'Adoption proposal staged.'
          } catch (err) { observedSpecView.notice = err?.message || 'Could not stage adoption proposal.'; }
          finally { observedSpecView.busy = false; paintObservedSpec(host); }
        }, 'btn-primary btn-sm'));
      }
      workspace.append(box);
    }
    if (view.staged?.proposal) {
      const proposal = view.staged.proposal;
      const box = el('div', 'observed-spec-staged stack');
      box.append(el('div', 'row wrap', el('strong', '', `Staged observed-adoption proposal ${proposal.id}`), badge(`state: ${proposal.state}`, proposal.state === 'open' ? 'warn' : 'ok'), badge(`rev ${proposal.revision}`, 'neutral')));
      box.append(el('p', 'muted', view.staged.explanation || 'Staging does not modify managed artifacts. Apply the proposal explicitly through the existing proposal workflow.'));
      box.append(el('p', 'muted', `${arr(proposal.changes).length} proposed draft artifact(s) · base graph revision ${arr(proposal.baseRevisions)[0]?.revision ?? '—'} · source rev ${shortRevision(proposal.provenance?.sourceRevision)}`));
      if (proposal.state === 'open') box.append(addBtn('Apply staged proposal to Studio draft', async () => {
        if (view.busy) return;
        observedSpecView.busy = true; observedSpecView.notice = 'Applying staged proposal to managed Studio draft…'; paintObservedSpec(host);
        const ok = await mutate(apiPath(`proposals/${pathId(proposal.id)}/apply`), {expectedRevision: proposal.revision, baseRevisions: proposal.baseRevisions}, 'Observed adoption proposal applied to Studio draft.');
        observedSpecView.busy = false;
        if (ok) { observedSpecView.staged = null; observedSpecView.preview = null; observedSpecView.selected.clear(); observedSpecView.modelRevision = null; observedSpecView.notice = 'Draft artifacts created in managed Studio. The specification remains unapproved until you approve it separately.'; scheduleObservedSpec(host, {force: true}); }
        else { observedSpecView.notice = 'The proposal was not applied; review the current state and try again.'; paintObservedSpec(host); }
      }, 'btn-primary btn-sm'));
      else box.append(el('p', 'muted', 'This proposal has already been applied. Manage adopted draft artifacts in Studio and approve the specification separately when ready.'));
      workspace.append(box);
    }
  }
  body.append(workspace);
  host.replaceChildren(sheet);
  requestAnimationFrame(() => window.scrollTo(0, scrollY));
}
async function scheduleObservedSpec(host, {force = false} = {}) {
  if (!host) return;
  const view = observedSpecView;
  if (view.projectId !== projectId) Object.assign(view, {projectId, data: null, error: '', loading: false, selected: new Set(), edits: {}, preview: null, staged: null, notice: '', filter: '', category: 'all', editingId: '', busy: false, modelRevision: null, lastSaved: null});
  if (!force && view.data && view.modelRevision === model.revision) { paintObservedSpec(host); return; }
  if (view.loading && !force) { paintObservedSpec(host); return; }
  view.loading = true; view.error = ''; paintObservedSpec(host);
  try {
    const data = await request(localPath('operations/hydration/proposed-specification'));
    const saved = data.observedState || {};
    view.data = data;
    view.modelRevision = model.revision;
    view.selected = new Set(arr(saved.selected).filter(id => (data.proposedSpecification?.items || []).some(i => i.id === id) && !arr(data.adoptions).some(a => a.sourceItemId === id && a.status === 'applied')));
    view.filter = typeof saved.filter === 'string' ? saved.filter : '';
    view.category = typeof saved.category === 'string' ? saved.category : 'all';
    view.lastSaved = JSON.stringify({selected: [...view.selected].slice(0, 200), filter: view.filter, category: view.category});
    if (!force) { view.preview = null; view.staged = null; }
    view.error = '';
  } catch (err) { view.error = err?.message || 'Could not load proposed specification from observed evidence.'; }
  finally { view.loading = false; if (host.isConnected) paintObservedSpec(host); }
}

function renderSpecification() {
  const spec = model.specification;
  const auth = getAuthority();
  const snapshots = arr(model.snapshots);
  const currentApproved = snapshots.find(s => s.isCurrent) || null;
  const draftDigest = spec?.digest ?? model.specificationDraftDigest;
  const isApproved = spec?.state === 'approved';
  const canApprove = Boolean(auth.canApproveSpec && spec && !isApproved && /^[a-f0-9]{64}$/.test(draftDigest || '') && arr(spec.artifactIds).length > 0);

  const actions = el('div', 'row');
  if (canApprove) {
    actions.append(btn('Approve specification', () => confirmAction({
      title: 'Approve this specification baseline?',
      description: 'Freezes an immutable snapshot at the current revision so deterministic plans can be compiled from it.',
      summaryRows: [
        ['Specification ID', mono(spec.id)],
        ['Revision to freeze', `rev ${spec.revision}`],
        ['Linked artifacts', `${arr(spec.artifactIds).length} artifacts`],
        ['Snapshot digest', mono(draftDigest)],
      ],
      confirmLabel: 'Approve revision',
      run: () => mutate(apiPath(`specifications/${pathId(spec.id)}/approve`), { expectedRevision: spec.revision, snapshotDigest: draftDigest }, 'Specification approved.'),
    }), 'btn-primary', 'shield'));
  }
  if (isApproved) {
    actions.append(btn('Open approved snapshot', () => openSnapshotDialog(spec.digest), '', 'file'));
  }

  const header = el('div', 'view-header',
    el('div', 'view-header-title',
      el('h1', '', 'Specification'),
      el('p', '', 'Review the working draft against frozen approved snapshots. Only an approved snapshot can compile a plan.')),
    actions);

  if (!spec) {
    return [header, el('div', 'empty-state', el('h2', '', 'No specification yet'), muted('Create artifacts in Studio to begin a specification draft.'))];
  }

  const statusBanner = isApproved
    ? el('div', 'state-banner ok',
      el('div', 'stack-xs',
        el('strong', '', `Approved baseline · Revision ${spec.revision}`),
        el('span', '', 'The working draft matches the current approved snapshot. You can compile a plan in Plan & board.')),
      navAnchor('#plan', 'Go to Plan & board', 'btn btn-sm'))
    : el('div', 'state-banner warn',
      el('div', 'stack-xs',
        el('strong', '', `Working draft · Revision ${spec.revision} (not yet approved)`),
        el('span', '', currentApproved
          ? `Working draft differs from the last approved baseline (rev ${currentApproved.revision}). Plans stay bound to rev ${currentApproved.revision} until you approve rev ${spec.revision}.`
          : 'No approved snapshot exists yet. Approve this revision when requirements, acceptance criteria, and work packages are ready.')));

  const baselineSheet = el('section', 'sheet',
    el('div', 'sheet-head', el('h2', '', 'Current baseline identifiers'), badge(isApproved ? 'Approved' : 'Unapproved draft', isApproved ? 'ok' : 'warn')),
    el('div', 'sheet-body stack',
      copyRow(isApproved ? 'Approved snapshot digest' : 'Working draft digest', draftDigest),
      summaryList([
        ['Specification ID', mono(spec.id)],
        ['Working revision', `rev ${spec.revision}`],
        ['Linked artifacts', `${arr(spec.artifactIds).length} artifacts`],
        ['Approval authority', auth.canApproveSpec ? 'Granted for your role' : 'Requires owner or director with spec:approve'],
      ])));

  const entries = arr(spec.artifactIds).map(id => [id, arr(model.artifacts).find(a => a.id === id)]);
  const artifactsSheet = el('section', 'sheet',
    el('div', 'sheet-head', el('h2', '', `Included artifacts (${entries.length})`)),
    el('div', 'sheet-body',
      entries.length
        ? el('div', 'table-scroll',
          el('table', 'data-table',
            el('thead', '', el('tr', '', ['Artifact', 'Type', 'Rev', 'Sources', 'Summary'].map(h => el('th', '', h)))),
            el('tbody', '', entries.map(([id, a]) => el('tr', '',
              el('td', '', a ? artifactLink(id) : mono(id)),
              el('td', '', a ? badge(readable(a.type), 'neutral') : '—'),
              el('td', 'mono', a ? `r${a.revision}` : '—'),
              el('td', '', a && arr(a.provenanceIds).length ? el('div', 'row', a.provenanceIds.map(artifactLink)) : el('span', 'muted', '—')),
              el('td', 'muted', a ? artifactText(a) : 'Missing from canvas'))))))
        : muted('No artifacts included in the specification yet.')));

  // Discoverable snapshot history (server-projected snapshots + plan baseline fallback)
  const historyList = snapshots.length ? snapshots : (isApproved ? [{ digest: spec.digest, revision: spec.revision, isCurrent: true }] : []);
  const historySheet = el('section', 'sheet',
    el('div', 'sheet-head', el('h2', '', `Approved snapshot history (${historyList.length})`), muted('Frozen immutable baselines.')),
    el('div', 'sheet-body stack-sm',
      historyList.length
        ? historyList.map(s => {
          const row = el('div', 'package-item stack-xs', el('div', 'row-between',
            el('div', 'row', el('strong', '', `Revision ${s.revision}`), badge(s.isCurrent ? 'Current approved' : 'Historical', s.isCurrent ? 'ok' : 'neutral')),
            el('div', 'row', btn('Inspect snapshot', () => openSnapshotDialog(s.digest), 'btn-sm', 'file'),
              btn('Download snapshot JSON', () => downloadSnapshot(s.digest), 'btn-sm'))),
          s.approvedAt && el('span', 'muted', `Approved ${stamp(s.approvedAt)} by ${s.approver}${s.artifactCount != null ? ` · ${s.artifactCount} artifacts` : ''}`),
          copyRow('Snapshot digest', s.digest));
          row.dataset.snapshotDigest = s.digest;
          return row;
        })
        : muted('No snapshots approved yet.')));

  if (model?.hydration?.configured === true) {
    const observedHost = el('div', 'stack'); observedHost.id = 'observed-spec-host';
    void scheduleObservedSpec(observedHost);
    return [header, statusBanner, baselineSheet, artifactsSheet, historySheet, observedHost];
  }
  return [header, statusBanner, baselineSheet, artifactsSheet, historySheet];
}

// ============================================================================
// VIEW 4: PLAN & BOARD (Wave Eligibility, Parallelism, Distinct States, Retire)
// ============================================================================

function computeFallbackWaveEligibility(p, wave, cards) {
  const manifest = p.manifest || {};
  const matching = model.specification?.state === 'approved' && p.specificationDigest === model.specification.digest;
  const released = arr(wave.packages).length > 0 && wave.packages.every(pkg => cards.some(c => c.planDigest === manifest.planDigest && c.packageId === pkg));
  const auth = getAuthority();
  const reasons = [], unblockedBy = [];
  if (!released) {
    if (!auth.canReleaseBatch) { reasons.push('missing_authority'); unblockedBy.push('Owner or director with batch:release authority'); }
    if (!matching) { reasons.push('not_current_baseline'); unblockedBy.push('Approve matching specification baseline'); }
    if (wave.index > 1) {
      const prevWave = arr(manifest.waves).find(w => w.index === wave.index - 1);
      const prevCards = arr(prevWave?.packages).map(pkg => cards.find(c => c.planDigest === manifest.planDigest && c.packageId === pkg));
      const allPrevDone = prevCards.length > 0 && prevCards.every(c => c && ['accepted', 'integrated'].includes(c.state));
      if (!allPrevDone) {
        reasons.push('previous_wave_unsettled');
        unblockedBy.push(`Release, complete, and accept Wave ${wave.index - 1} cards first`);
      }
    }
  }
  return { released, batchId: released ? `wave_${wave.index}_${manifest.planDigest}` : null, canRelease: !released && reasons.length === 0, reasons, unsettledPrerequisites: [], pendingGateIds: [], unblockedBy };
}

// ---------- Observed work board (read-only hydration layer) ----------
const observedBoardView = {projectId: null, mode: null, data: null, error: '', loading: false, filters: null, limits: {}, hiddenOpen: {deferred: false, superseded: false, ambiguous: false}, notice: ''};
const observedBoardDefaults = () => ({q: '', agent: 'all', milestone: 'all', product: 'all', priority: 'all', verification: 'all', releaseCandidate: 'all'});
const safeObservedLink = value => typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null;
function shortRevision(value) { const text = String(value || ''); return text ? (text.length > 16 ? `${text.slice(0, 12)}…` : text) : 'not observed'; }
function observedCardNode(c, data) {
  const product = arr(data.filters?.products).find(p => p.key === c.productKey);
  const milestone = arr(data.filters?.milestones).find(m => m.key === c.milestoneKey);
  const badges = el('div', 'row wrap');
  badges.append(badge(String(c.column || c.status || 'observed').replaceAll('_', ' '), c.column === 'blocked' ? 'warn' : ['completed', 'integrated'].includes(c.column) ? 'ok' : 'info'));
  if (c.hidden) badges.append(badge(`Hidden: ${c.hidden}`, 'warn'));
  if (c.entityState?.completion?.reported && c.entityState?.completion?.independentlyVerified !== true) badges.append(badge('Reported complete — independent verification/integration not established', 'neutral'));
  if (c.entityState?.reconciledState === 'Ready for integration') badges.append(badge('Exact-scope verification passed', 'ok'));
  if (c.productKey) badges.append(badge(product?.label || c.productKey, 'neutral'));
  if (c.milestoneKey) badges.append(badge(milestone?.label || c.milestoneKey, 'neutral'));
  if (c.priority) badges.append(badge(`Priority: ${c.priority}`, 'neutral'));
  if (c.confidence) badges.append(badge(`confidence: ${String(c.confidence).replaceAll('_', ' ')}`, 'neutral'));
  const card = el('article', `work-card observed-work-card observed-state-${String(c.column || 'observed').replaceAll('_', '-')}`);
  card.dataset.workId = c.id;
  card.append(el('div', 'row-between', badges, el('span', 'mono muted', c.cardId || c.key || '')));
  card.append(el('h4', '', c.title || c.id));
  if (c.description) card.append(el('p', 'muted observed-card-description', c.description));
  const facts = el('dl', 'observed-card-facts');
  const row = (label, value) => { if (value !== null && value !== undefined && value !== '') facts.append(el('dt', '', label), el('dd', '', value)); };
  row('Product', product?.label || c.productKey || null);
  row('Milestone', milestone?.label || c.milestoneKey || null);
  row('Responsible role', c.responsibleRoleName || c.responsibleRoleKey || null);
  row('Branch', c.branch || null);
  row('Revision', c.revision ? shortRevision(c.revision) : null);
  row('Last activity', c.lastMeaningfulActivity ? stamp(c.lastMeaningfulActivity) : null);
  row('Documented state', c.entityState?.documentedState || c.rawState || c.status || null);
  row('Latest observed state', c.entityState?.latestObservedState || c.rawState || c.status || null);
  row('Reconciled state', c.entityState?.reconciledState || c.column || null);
  if (c.verificationApplicableToCurrentCandidate === false) row('Verification applicability', 'historical/not established for active candidate');
  if (facts.childNodes.length) card.append(facts);
  if (c.dependencies?.length) {
    const deps = el('div', 'row wrap observed-card-row');
    deps.append(el('span', 'muted', 'Dependencies:'));
    for (const dep of c.dependencies.slice(0, 8)) deps.append(el('span', 'badge', `${dep.ref} · ${dep.resolved ? dep.state : 'not observed'}`));
    if (c.dependencies.length > 8) deps.append(el('span', 'muted', `+${c.dependencies.length - 8} more`));
    card.append(deps);
  }
  const verification = c.verificationOutcome ? `${String(c.verificationOutcome.result || '').replaceAll('_', ' ')} · ${c.verificationOutcome.applicability || 'observed'}` : String(c.verificationStatus || 'not_observed').replaceAll('_', ' ');
  const vrow = el('div', 'row wrap observed-card-row');
  vrow.append(el('span', 'muted', 'Verification:'), badge(verification, c.verificationStatus === 'passed' ? 'ok' : c.verificationStatus === 'failed' ? 'warn' : 'neutral'));
  if (c.verificationRequest) vrow.append(el('span', 'muted', c.verificationRequest.title));
  card.append(vrow);
  if (c.blockingReason) card.append(el('div', 'state-banner warn observed-blocking', el('span', '', `Attention: ${c.blockingReason}`)));
  if (c.relatedFindings?.length) {
    const finds = el('div', 'row wrap observed-card-row');
    finds.append(el('span', 'muted', 'Related findings:'));
    for (const f of c.relatedFindings.slice(0, 4)) finds.append(navAnchor('#operations/drift', `${f.severity || f.category || 'finding'}: ${f.title}`, 'btn btn-sm btn-quiet'));
    card.append(finds);
  }
  if (c.sourceEvidence?.length) {
    const sources = el('div', 'row wrap observed-card-row');
    sources.append(el('span', 'muted', 'Source evidence:'));
    for (const ev of c.sourceEvidence.slice(0, 5)) {
      const href = safeObservedLink(ev.url);
      if (href) { const a = el('a', '', ev.label || ev.sourceId || 'Observed source'); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; sources.append(a); }
      else sources.append(el('span', 'muted', ev.label || ev.path || ev.sourceId || 'Observed source'));
    }
    card.append(sources);
  }
  card.append(el('p', 'muted observed-card-foot', `Observed read-only evidence · ID ${c.id} · ${c.executable === false ? 'not executable' : 'observed'}`));
  return card;
}
function observedBoardFiltered(data, filters) {
  const q = String(filters.q || '').trim().toLowerCase();
  return arr(data.cards).filter(c => {
    if (q && !`${c.title} ${c.description || ''} ${c.cardId || ''} ${c.key || ''} ${c.responsibleRoleKey || ''}`.toLowerCase().includes(q)) return false;
    if (filters.agent !== 'all' && c.responsibleRoleKey !== filters.agent) return false;
    if (filters.milestone !== 'all' && c.milestoneKey !== filters.milestone) return false;
    if (filters.product !== 'all' && c.productKey !== filters.product) return false;
    if (filters.priority !== 'all' && String(c.priority) !== String(filters.priority)) return false;
    if (filters.verification !== 'all' && c.verificationStatus !== filters.verification) return false;
    if (filters.releaseCandidate !== 'all') {
      const candidate = arr(data.filters?.releaseCandidates).find(x => String(x.key) === String(filters.releaseCandidate));
      const key = candidate?.key || '';
      const matches = c.revision && String(c.revision).startsWith(String(key).slice(0, 8)) || (c.verificationOutcome && String(c.verificationOutcome.id || '').includes(key.slice(0, 8)));
      if (!matches) return false;
    }
    return true;
  });
}
function paintObservedBoard(host) {
  const data = observedBoardView.data;
  if (!host || !host.isConnected) return;
  if (observedBoardView.loading && !data) { host.replaceChildren(el('div', 'empty-state', muted('Loading observed work projection…'))); return; }
  if (observedBoardView.error && !data) { host.replaceChildren(el('div', 'state-banner danger', el('span', '', observedBoardView.error))); return; }
  if (!data) return;
  const filters = observedBoardView.filters || observedBoardDefaults();
  const filtered = observedBoardFiltered(data, filters);
  const visibleIds = new Set(filtered.map(c => c.id));
  const wrap = el('div', 'stack observed-board');
  const banner = el('div', 'state-banner neutral observed-board-banner',
    el('div', 'stack-xs',
      el('strong', '', `Observed Work · read-only shadow projection (${data.totals?.all ?? data.cards?.length ?? 0} observed work packages)`),
      el('span', '', 'Derived from reconciled Operations evidence. Observed cards are not executable assignments, reservations, leases, approvals or released waves. Managed execution board state is untouched.'),
      el('span', 'muted', `Source rev ${shortRevision(data.sourceRevision)} · projection digest ${String(data.projectionDigest || '').slice(0, 12)} · generated ${data.generatedAt ? stamp(data.generatedAt) : '—'} · ${data.totals?.all ?? data.cards?.length ?? 0} observed work packages separated from managed cards${data.autoRefreshed ? ' · refreshed automatically' : ''}`)));
  const actions = el('div', 'row wrap');
  actions.append(btn('Refresh observed projection', async () => {
    observedBoardView.notice = 'Refreshing observed projection…'; paintObservedBoard(host);
    try { await request(localPath('operations/hydration/refresh'), {}); const next = await request(localPath('operations/hydration/board')); observedBoardView.data = next; observedBoardView.error = ''; observedBoardView.notice = 'Observed projection refreshed from current Operations evidence.'; }
    catch (err) { observedBoardView.error = err?.message || 'Could not refresh observed projection.'; }
    paintObservedBoard(host);
  }, 'btn-sm', 'refresh'));
  banner.append(actions);
  wrap.append(banner);
  if (observedBoardView.notice) wrap.append(el('p', 'muted', observedBoardView.notice));
  if (observedBoardView.error) wrap.append(el('div', 'state-banner warn', el('span', '', observedBoardView.error)));
  if (data.policy) wrap.append(el('p', 'muted observed-board-policy', data.policy));

  const filterRow = el('div', 'observed-board-filters');
  const qInput = el('input'); qInput.type = 'search'; qInput.placeholder = 'Search observed work…'; qInput.value = filters.q; qInput.setAttribute('aria-label', 'Search observed work');
  const select = (labelText, key, options) => { const label = el('label', '', labelText); const sel = el('select'); for (const opt of options) { const o = el('option', '', opt.label); o.value = String(opt.key); sel.append(o); } sel.value = String(filters[key] ?? 'all'); sel.addEventListener('change', () => { filters[key] = sel.value; saveObservedBoardFilters(); paintObservedBoard(host); }); label.append(sel); return label; };
  const searchLabel = el('label', '', 'Search'); searchLabel.append(qInput); filterRow.append(searchLabel);
  filterRow.append(
    select('Agent', 'agent', [{key:'all', label:'All agents'}, ...arr(data.filters?.agents).map(a => ({key:a.key, label:a.label}))]),
    select('Milestone', 'milestone', [{key:'all', label:'All milestones'}, ...arr(data.filters?.milestones).map(m => ({key:m.key, label:m.label}))]),
    select('Product', 'product', [{key:'all', label:'All products'}, ...arr(data.filters?.products).map(p => ({key:p.key, label:p.label}))]),
    select('Priority', 'priority', [{key:'all', label:'All priorities'}, ...arr(data.filters?.priorities).map(p => ({key:p, label:p}))]),
    select('Verification', 'verification', [{key:'all', label:'All verification states'}, ...arr(data.filters?.verificationStates).map(v => ({key:v, label:String(v).replaceAll('_', ' ')}))]),
    select('Release candidate', 'releaseCandidate', [{key:'all', label:'All release candidates'}, ...arr(data.filters?.releaseCandidates).map(r => ({key:r.key, label:r.label}))]));
  qInput.addEventListener('input', () => { filters.q = qInput.value; saveObservedBoardFilters(); paintObservedBoard(host); });
  const hiddenRow = el('div', 'row wrap observed-hidden-toggles');
  hiddenRow.append(el('span', 'muted', 'Separate visibility:'));
  for (const key of ['deferred', 'superseded', 'ambiguous']) {
    const label = el('label', '', key[0].toUpperCase() + key.slice(1));
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = observedBoardView.hiddenOpen[key];
    cb.addEventListener('change', () => { observedBoardView.hiddenOpen[key] = cb.checked; paintObservedBoard(host); });
    label.append(cb); hiddenRow.append(label);
  }
  const showHiddenCount = (data.hidden?.deferred?.length || 0) + (data.hidden?.superseded?.length || 0) + (data.hidden?.ambiguous?.length || 0);
  hiddenRow.append(el('span', 'muted', `${showHiddenCount} deferred / superseded / ambiguous work item(s) kept out of active lanes`));
  const resetBtn = btn('Reset filters', () => { observedBoardView.filters = observedBoardDefaults(); observedBoardView.limits = {}; saveObservedBoardFilters(); paintObservedBoard(host); }, 'btn-sm btn-quiet');
  hiddenRow.append(resetBtn);
  filterRow.append(el('div', 'observed-filter-row', hiddenRow));
  wrap.append(filterRow);

  const filteredCount = filtered.filter(c => !c.hidden).length;
  const totalObserved = (data.cards || []).length;
  const unfinishedObserved = (data.cards || []).filter(c => !c.hidden && c.entityState?.unfinished).length;
  const reportedComplete = (data.cards || []).filter(c => !c.hidden && c.column === 'completed').length;
  wrap.append(el('p', 'muted', `Showing ${filteredCount} of ${(data.cards || []).filter(c => !c.hidden).length} current-lane observed work packages (${unfinishedObserved} unfinished, ${reportedComplete} reported accepted/completed; ${totalObserved} total records; not all are in progress); ${selectedFilterSummary(filters)}.`));
  const grid = el('div', 'board-grid observed-board-grid');
  for (const column of arr(data.columns)) {
    const items = filtered.filter(c => !c.hidden && c.column === column.key);
    const lane = el('section', 'board-lane observed-lane');
    lane.dataset.column = column.key;
    lane.append(el('div', 'board-lane-head', el('h3', '', column.title), badge(String(items.length), 'neutral')));
    const limit = observedBoardView.limits[column.key] || 20;
    const shown = items.slice(0, limit);
    if (!items.length) lane.append(muted('No observed work packages'));
    for (const card of shown) lane.append(observedCardNode(card, data));
    if (items.length > shown.length) lane.append(btn(`Show ${items.length - shown.length} more observed cards`, () => { observedBoardView.limits[column.key] = limit + 20; paintObservedBoard(host); }, 'btn-sm'));
    grid.append(lane);
  }
  wrap.append(grid);
  for (const key of ['deferred', 'superseded', 'ambiguous']) {
    if (!observedBoardView.hiddenOpen[key]) continue;
    const list = filtered.filter(c => c.hidden === key);
    const section = el('section', 'sheet observed-hidden-section');
    section.append(el('div', 'sheet-head', el('h2', '', `${key[0].toUpperCase() + key.slice(1)} observed work (${list.length})`), muted(key === 'ambiguous' ? 'Insufficient or unrecognized metadata; kept out of active lanes.' : key === 'superseded' ? 'Historical superseded work; retained for lineage but not current activity.' : 'Explicitly deferred work; not current active work.')));
    section.append(el('div', 'sheet-body', list.length ? el('div', 'observed-hidden-grid', list.slice(0, 100).map(c => observedCardNode(c, data))) : muted('No observed items in this category for the current filters.')));
    wrap.append(section);
  }
  if (data.counts) {
    wrap.append(el('p', 'muted observed-counts-foot', `Observed scope: ${data.counts.products} products · ${data.counts.components} components · ${data.counts.milestones} milestones · ${data.counts.workPackages} work packages · ${data.counts.activeAssignments} active assignments · ${data.counts.verificationRecords} verification records · ${data.counts.releaseBlockers} release blockers · ${data.counts.decisions} decisions`));
  }
  host.replaceChildren(wrap);
}
function selectedFilterSummary(filters) {
  const parts = [];
  for (const [k, v] of Object.entries(filters || {})) if (k !== 'q' && v && v !== 'all') parts.push(`${k}: ${v}`);
  if (filters?.q) parts.push(`search: “${filters.q}”`);
  return parts.length ? parts.join(' · ') : 'no filters';
}
let observedFilterSaveTimer = null;
function saveObservedBoardFilters() {
  if (observedFilterSaveTimer) clearTimeout(observedFilterSaveTimer);
  observedFilterSaveTimer = setTimeout(() => {
    const state = {filters: observedBoardView.filters, hiddenOpen: observedBoardView.hiddenOpen};
    void request(localPath('operations/hydration/state'), {surface: 'board', state}).catch(() => {});
  }, 350);
}
function scheduleObservedBoard(host, {force = false} = {}) {
  if (!host) return;
  if (!force && observedBoardView.data) { paintObservedBoard(host); return; }
  if (observedBoardView.loading) { paintObservedBoard(host); return; }
  observedBoardView.loading = true; observedBoardView.error = ''; paintObservedBoard(host);
  void (async () => {
    try {
      const data = await request(localPath('operations/hydration/board'));
      observedBoardView.data = data;
      observedBoardView.filters = {...observedBoardDefaults(), ...(data.observedState?.filters || {})};
      observedBoardView.hiddenOpen = {deferred: false, superseded: false, ambiguous: false, ...(data.observedState?.hiddenOpen || {})};
      observedBoardView.error = '';
    } catch (err) { observedBoardView.error = err?.message || 'Could not load observed work projection.'; }
    finally {
      observedBoardView.loading = false;
      if (host.isConnected) paintObservedBoard(host);
    }
  })();
}

function renderPlanAndBoard() {
  const hydrationConfigured = model?.hydration?.configured === true;
  if (observedBoardView.projectId !== projectId) {
    observedBoardView.projectId = projectId; observedBoardView.data = null; observedBoardView.mode = hydrationConfigured ? 'observed' : 'managed';
    observedBoardView.filters = null; observedBoardView.error = ''; observedBoardView.notice = ''; observedBoardView.hiddenOpen = {deferred: false, superseded: false, ambiguous: false};
  }
  if (hydrationConfigured && observedBoardView.data && observedBoardView.data.projectionDigest !== model?.hydration?.digest && model?.hydration?.digest && !observedBoardView.loading) observedBoardView.data = null;
  const observedMode = hydrationConfigured && (observedBoardView.mode || 'observed') === 'observed';
  if (hydrationConfigured) {
    const tabs = el('div', 'row wrap observed-mode-tabs');
    tabs.setAttribute('role', 'group'); tabs.setAttribute('aria-label', 'Board mode');
    tabs.append(btn('Observed work', () => { observedBoardView.mode = 'observed'; render(); }, `btn-sm${observedMode ? ' btn-primary' : ''}`));
    tabs.append(btn('Managed execution board', () => { observedBoardView.mode = 'managed'; render(); }, `btn-sm${!observedMode ? ' btn-primary' : ''}`));
    tabs.append(el('span', 'muted', 'Observed work is automatically maintained read-only evidence. Managed execution board is the existing RizzForge authority workflow.'));
    if (observedMode) {
      const header = el('div', 'view-header',
        el('div', 'view-header-title',
          el('h1', '', 'Plan & board'),
          el('p', '', 'Observed work packages projected from reconciled Operations evidence, separate from the managed execution board.')));
      const host = el('div', 'stack'); host.id = 'observed-work-host';
      scheduleObservedBoard(host);
      return [header, tabs, host];
    }
    const managed = renderManagedPlanAndBoard();
    managed.splice(1, 0, tabs);
    return managed;
  }
  return renderManagedPlanAndBoard();
}

function renderManagedPlanAndBoard() {
  const plans = arr(model.plans);
  const cards = arr(model.cards);
  const auth = getAuthority();
  const specApproved = model.specification?.state === 'approved';
  const hasPackages = arr(model.artifacts).some(a => a.type === 'work_package');

  const actions = el('div', 'row');
  if (auth.canCompilePlan && specApproved && hasPackages) {
    actions.append(btn('Preview plan', () => mutate(localPath('plan'), {}, 'Deterministic plan compiled.'), 'btn-primary', 'layers'));
  }

  const header = el('div', 'view-header',
    el('div', 'view-header-title',
      el('h1', '', 'Plan & board'),
      el('p', '', 'Inspect which work packages can run in parallel, why later waves wait, and the distinct live state of every card.')),
    actions);

  const blocks = [header];

  if (!specApproved) {
    blocks.push(el('div', 'state-banner warn',
      el('span', '', 'Approve the current specification before compiling a new plan. Existing released cards remain visible below.'),
      navAnchor('#specification', 'Open Specification', 'btn btn-sm')));
  } else if (!hasPackages) {
    blocks.push(el('div', 'state-banner neutral',
      el('span', '', 'Add at least one work package in Studio and approve the specification to compile a plan.'),
      navAnchor('#studio', 'Open Studio', 'btn btn-sm')));
  }

  // Compiled Plans & Wave Release Eligibility
  const planSheet = el('section', 'sheet',
    el('div', 'sheet-head',
      el('div', 'stack-xs',
        el('h2', '', 'Compiled plans & waves'),
        muted('Wave release eligibility is projected by the server from settled prerequisites, wave gates, and prior plan reservations.'))),
    el('div', 'sheet-body stack',
      plans.length
        ? [...plans].reverse().map(p => renderPlanCard(p, cards))
        : el('div', 'empty-state',
          el('h3', '', 'No compiled plan yet'),
          muted(specApproved && hasPackages ? 'Select Preview plan to compile deterministic waves from the approved specification.' : 'Approve a specification with work packages first.'))));
  blocks.push(planSheet);

  // Execution Board with visually distinct states
  const boardSheet = el('section', 'sheet',
    el('div', 'sheet-head',
      el('div', 'stack-xs',
        el('h2', '', `Execution board (${cards.length} card${cards.length === 1 ? '' : 's'})`),
        muted('Parked, expired, superseded, and completed work are separated so blockers and retirement needs stay unmistakable.'))),
    el('div', 'sheet-body', cards.length ? renderBoardLanes(cards) : el('div', 'empty-state', el('h3', '', 'No materialized cards'), muted('Release an eligible wave above to create cards on the board.'))));
  blocks.push(boardSheet);

  return blocks;
}

function renderPlanCard(p, cards) {
  const manifest = p.manifest || {};
  const elig = model.planEligibility?.[manifest.planDigest];
  const isCurrent = elig ? elig.isCurrentBaseline : (model.specification?.state === 'approved' && p.specificationDigest === model.specification.digest);
  const maxPar = elig?.maxParallel ?? 2;

  const box = el('article', 'stack',
    el('div', 'row-between',
      el('div', 'row',
        el('h3', '', `Plan rev ${p.revision}`),
        badge(isCurrent ? 'Current baseline' : 'Superseded baseline', isCurrent ? 'ok' : 'neutral', isCurrent ? 'check' : null),
        badge(`Max parallel: ${maxPar}`, 'info')),
      btn('Inspect specification baseline', () => openSnapshotDialog(p.specificationDigest), 'btn-sm', 'file')),
    elig?.hasPriorReservedWork && el('div', 'state-banner danger',
      el('div', 'stack-xs',
        el('strong', '', 'Superseded work still holds an open reservation'),
        el('span', '', `Retire or settle prior plan card(s) (${elig.priorReservedCardIds.join(', ')}) on the board below before releasing waves from this plan.`))),
    el('div', 'form-grid-2',
      copyRow('Plan digest', manifest.planDigest),
      copyRow('Specification digest', p.specificationDigest)));

  const waveTrack = el('div', 'wave-track');
  for (const w of arr(manifest.waves)) {
    const waveElig = elig?.waves?.[w.index] || computeFallbackWaveEligibility(p, w, cards);
    const waveClass = waveElig.released ? 'released' : waveElig.canRelease ? 'eligible' : 'blocked';
    const pkgCount = arr(w.packages).length;

    const waveCard = el('article', `wave-card ${waveClass}`);
    waveCard.dataset.waveIndex = String(w.index);

    waveCard.append(
      el('div', 'row-between',
        el('h4', '', `Wave ${w.index}`),
        badge(waveElig.released ? 'Released' : waveElig.canRelease ? 'Eligible to release' : 'Blocked',
          waveElig.released ? 'ok' : waveElig.canRelease ? 'info' : 'warn')),
      el('p', 'muted', pkgCount > 1
        ? `${pkgCount} packages can run in parallel (up to ${Math.min(pkgCount, maxPar)} concurrent slots; disjoint owned paths).`
        : '1 package in this wave.'));

    // Package list with prerequisites
    const pkgList = el('ul', 'plain-list');
    for (const pkgId of arr(w.packages)) {
      const deps = isCurrent ? arr(model.edges).filter(e => e.from === pkgId && e.type === 'depends_on') : [];
      const card = cards.find(c => c.planDigest === manifest.planDigest && c.packageId === pkgId);
      pkgList.append(el('li', 'package-item',
        el('div', 'row-between', artifactLink(pkgId), card && badge(readable(card.state), toneForCardState(card.state))),
        deps.length > 0 && el('div', 'row', el('span', 'muted', 'Depends on:'), ...deps.map(e => artifactLink(e.to)))));
    }
    waveCard.append(pkgList);

    if (arr(w.gates).length) {
      waveCard.append(el('div', 'row', el('span', 'label-caps', 'Gates:'), ...w.gates.map(g => badge(g, 'warn'))));
    }

    // Why blocked & who/what can unblock
    if (!waveElig.released && !waveElig.canRelease) {
      waveCard.append(el('div', 'state-banner warn',
        el('div', 'stack-xs',
          el('strong', '', 'Why this wave cannot release yet'),
          el('ul', 'plain-list', (waveElig.unblockedBy?.length ? waveElig.unblockedBy : ['Earlier wave work or gates must settle first.']).map(u => el('li', '', `• ${u}`))))));
    }

    if (!waveElig.released && waveElig.canRelease) {
      const batchId = `wave_${w.index}_${manifest.planDigest}`;
      waveCard.append(btn(`Release wave ${w.index}`, () => confirmAction({
        title: `Release Wave ${w.index}?`,
        description: 'Materializes ready work cards on the board under this exact approved plan digest.',
        summaryRows: [
          ['Wave', `Wave ${w.index} (${w.packages.join(', ')})`],
          ['Plan ID & rev', `${p.id} (rev ${p.revision})`],
          ['Plan digest', mono(manifest.planDigest)],
          ['Batch ID', mono(batchId)],
        ],
        confirmLabel: 'Release wave',
        run: () => mutate(apiPath(`plans/${pathId(p.id)}/batches/${pathId(batchId)}/release`), {
          expectedRevision: p.revision,
          planDigest: manifest.planDigest,
          wave: w.index,
        }, `Wave ${w.index} released.`),
      }), 'btn-primary btn-sm', 'arrow'));
    }

    waveTrack.append(waveCard);
  }
  box.append(waveTrack, disclosure('Compiler manifest JSON', codeBlock(manifest)));
  return box;
}

function toneForCardState(state) {
  if (state === 'ready' || state === 'accepted' || state === 'integrated') return 'ok';
  if (state === 'active' || state === 'review' || state === 'merge_eligible') return 'info';
  if (state === 'parked') return 'warn';
  if (state === 'expired') return 'danger';
  return 'neutral';
}

function classifyCard(card) {
  const meta = model.cardMeta?.[card.id] || {};
  const isSuperseded = Boolean(meta.superseded);
  const isExpired = meta.attemptState === 'expired';
  if (isSuperseded || card.state === 'canceled') return { lane: 'superseded', visualState: card.state === 'canceled' ? 'canceled' : 'superseded', meta };
  if (card.state === 'parked') return { lane: 'parked', visualState: 'parked', meta };
  if (isExpired) return { lane: 'active', visualState: 'expired', meta };
  if (card.state === 'active') return { lane: 'active', visualState: 'active', meta };
  if (card.state === 'review' || card.state === 'merge_eligible') return { lane: 'review', visualState: card.state, meta };
  if (card.state === 'accepted' || card.state === 'integrated') return { lane: 'completed', visualState: card.state, meta };
  return { lane: 'ready', visualState: card.state, meta };
}

function renderBoardLanes(cards) {
  const lanes = [
    { id: 'ready', title: 'Ready & waiting' },
    { id: 'active', title: 'Active & expired' },
    { id: 'parked', title: 'Parked (needs human)' },
    { id: 'review', title: 'Review & merge-eligible' },
    { id: 'completed', title: 'Completed' },
    { id: 'superseded', title: 'Superseded & canceled' },
  ];
  const classified = cards.map(c => ({ card: c, ...classifyCard(c) }));

  return el('div', 'board-grid', lanes.map(lane => {
    const items = classified.filter(x => x.lane === lane.id);
    return el('section', 'board-lane',
      el('div', 'board-lane-head', el('h3', '', lane.title), badge(String(items.length), 'neutral')),
      items.length ? items.map(renderWorkCard) : muted('No cards'));
  }));
}

function renderWorkCard({ card: c, visualState, meta }) {
  const badges = el('div', 'row');
  if (meta.superseded) badges.append(badge('Superseded plan', 'neutral', 'warn'));
  if (visualState === 'expired') badges.append(badge('Lease expired — reclaimable', 'danger', 'clock'));
  else if (c.state === 'parked') badges.append(badge('Parked — waiting on human', 'warn', 'warn'));
  else if (c.state === 'merge_eligible') badges.append(badge('Merge eligible (local only)', 'info'));
  else if (c.state === 'accepted') badges.append(badge('Accepted (local)', 'ok', 'check'));
  else if (c.state === 'integrated') badges.append(badge('Integrated (confirmed)', 'ok', 'check'));
  else if (c.state === 'canceled') badges.append(badge('Retired / canceled', 'neutral'));
  else badges.append(badge(readable(c.state), toneForCardState(c.state)));

  const node = el('article', `work-card state-${visualState}`,
    badges,
    el('h4', '', c.title),
    el('span', 'mono muted', `${c.packageId} · rev ${c.revision}`));

  if (meta.attemptActorId && ['active', 'parked'].includes(c.state)) {
    node.append(el('span', 'muted', `Holder: ${meta.attemptActorId}${meta.attemptExpiresAt && c.state === 'active' ? ` · lease until ${stamp(meta.attemptExpiresAt)}` : ''}`));
  }

  if (arr(meta.blockingDecisionIds).length) {
    node.append(navAnchor('#mission/inbox', `Unblock in Decision inbox (${meta.blockingDecisionIds.length})`, 'btn btn-warn btn-sm'));
  } else if (c.state === 'review') {
    node.append(navAnchor('#mission/reviews', 'Open in Reviews', 'btn btn-sm'));
  }

  // Server-projected retirement of superseded reservations
  if (meta.canRetire) {
    node.append(btn('Retire superseded reservation', () => openRetireModal(c), 'btn-danger btn-sm'));
  } else if (meta.superseded && meta.retireBlockReason === 'authority_required') {
    node.append(muted('Requires owner or director authority to retire this superseded reservation.'));
  }

  if (meta.retired) {
    node.append(el('span', 'muted', `Retired by ${meta.retired.actorId}: ${meta.retired.reason}`));
  }

  node.append(disclosure('Card identifiers', el('div', 'stack-sm',
    copyRow('Card ID', c.id),
    copyRow('Plan digest', c.planDigest))));
  return node;
}

function openRetireModal(card) {
  openDialog('Retire superseded reservation',
    'Cancels this open reservation from a superseded plan so waves from the new approved plan can release. Checkpoint history is preserved.', (dlg, cancelBtn) => {
      const reasonInput = el('textarea');
      reasonInput.required = true;
      reasonInput.rows = 3;
      reasonInput.maxLength = 2000;
      reasonInput.placeholder = 'Explain why this superseded reservation is being retired…';
      const submit = el('button', 'btn btn-danger', 'Retire reservation');
      submit.type = 'submit';
      const form = el('form', 'form-stack',
        summaryList([['Card', `${card.title} (${card.id})`], ['Revision', `rev ${card.revision}`], ['State', readable(card.state)]]),
        field('Audit reason (required)', reasonInput),
        el('div', 'modal-actions', cancelBtn, submit));
      form.addEventListener('submit', async e => {
        e.preventDefault();
        if (!reasonInput.value.trim()) return;
        dlg.close();
        await mutate(localPath(`cards/${pathId(card.id)}/retire`), { expectedRevision: card.revision, reason: reasonInput.value.trim() }, 'Superseded reservation retired.');
      });
      return form;
    });
}

// ============================================================================
// VIEW 5: PEOPLE & DEVICES (Separate Human vs Agent Enrollment, Scope, Expiry, Revocation)
// ============================================================================

function clearOneTimeDelivery() {
  if (oneTimeDelivery?.timer) clearTimeout(oneTimeDelivery.timer);
  oneTimeDelivery = null;
}

function renderPeopleAndDevices() {
  const auth = getAuthority();
  const header = el('div', 'view-header',
    el('div', 'view-header-title',
      el('h1', '', 'People & devices'),
      el('p', '', 'Manage separate human browser and coding-agent enrollments, verify device fingerprints out of band, and revoke access without exposing credentials.')),
    el('div', 'row',
      navAnchor('/connect.html', 'Open standalone pairing page', 'btn btn-sm'),
      auth.canManagePeople && btn('Refresh lists', () => act(async () => { await loadPeopleData(); render(); }, 'People and device lists refreshed.', { refresh: false }), 'btn-sm', 'refresh')));

  if (!auth.canManagePeople) {
    return [header, el('section', 'sheet',
      el('div', 'sheet-head', el('h2', '', 'Your device & session')),
      el('div', 'sheet-body stack',
        el('div', 'state-banner neutral', el('span', '', 'Invitation creation, fingerprint approval, and device revocation require the workspace owner role.')),
        summaryList([
          ['Signed-in actor', session?.actor?.displayName || 'Workspace member'],
          ['Role & type', `${readable(auth.role)} · ${auth.actorType}`],
          ['Connection mode', 'Local development loopback · Tailcat disabled'],
        ]),
        el('div', 'row', navAnchor('/connect.html', 'Manage saved browser key / pair again', 'btn btn-primary'))))];
  }

  if (!peopleData) {
    loadPeopleData().then(() => { if (currentRoute().view === 'people') render(); });
    return [header, el('div', 'empty-state', el('p', 'muted', 'Loading invitations, enrollment attempts, and devices…'))];
  }

  if (peopleData.error) {
    return [header, el('div', 'state-banner danger', el('span', '', peopleData.error))];
  }

  const blocks = [header];

  // One-time material delivery drawer (ephemeral, never shown in lists)
  if (oneTimeDelivery) {
    const valArea = el('textarea');
    valArea.readOnly = true;
    valArea.rows = 3;
    valArea.value = oneTimeDelivery.material;
    blocks.push(el('section', 'delivery-drawer',
      el('div', 'row-between',
        el('strong', '', 'One-time credential material — deliver privately once'),
        btn('Clear now', () => { clearOneTimeDelivery(); render(); }, 'btn-sm btn-danger')),
      el('p', 'muted', oneTimeDelivery.note),
      field('One-time material (clears automatically after 2 minutes or on navigation)', valArea),
      el('div', 'row',
        btn('Copy material', async () => {
          try { await navigator.clipboard.writeText(oneTimeDelivery.material); announce('One-time material copied.'); }
          catch { announce('', 'Select the box to copy manually.'); }
        }, 'btn-sm', 'copy'))));
  }

  // Welcome packet (non-secret)
  const packet = peopleData.packet;
  if (packet) {
    blocks.push(el('section', 'sheet',
      el('div', 'sheet-head',
        el('div', 'stack-xs',
          el('div', 'row', el('h2', '', 'Non-secret welcome packet'), badge('Safe to share', 'ok')),
          muted('Contains no invitation proof or credentials. Verify the instance fingerprint out of band.'))),
      el('div', 'sheet-body stack',
        copyRow('Instance fingerprint (SHA-256)', packet.instanceFingerprint),
        summaryList([
          ['Workspace', packet.workspaceDisplayName],
          ['Connection mode', `${packet.connectionMode} · Tailcat ${packet.tailcat}`],
        ]),
        disclosure('Full welcome packet JSON', codeBlock(packet)))));
  }

  // Separate Human vs Agent Invitation Creation
  blocks.push(renderInvitationCreator());

  // Pending enrollment attempts (compact when none pending so invitations & devices sit higher above the fold)
  const pendingAttempts = peopleData.attempts;
  if (pendingAttempts.length) {
    blocks.push(el('section', 'sheet',
      el('div', 'sheet-head',
        el('div', 'stack-xs',
          el('h2', '', `Pending enrollment approvals (${pendingAttempts.length})`),
          muted('Always type or paste the full 64-character device fingerprint received through your independent channel.'))),
      el('div', 'sheet-body stack-sm', pendingAttempts.map(renderAttemptRow))));
  }

  // Enrolled devices table (show active human + agent devices prominently right below invitation creator)
  blocks.push(el('section', 'sheet',
    el('div', 'sheet-head', el('h2', '', `Enrolled devices (${peopleData.devices.length})`), muted('Revoking a device invalidates its credentials immediately.')),
    el('div', 'sheet-body',
      peopleData.devices.length
        ? el('div', 'table-scroll',
          el('table', 'data-table',
            el('thead', '', el('tr', '', ['Actor', 'Type', 'Role', 'Device fingerprint', 'State', 'Action'].map(h => el('th', '', h)))),
            el('tbody', '', peopleData.devices.map(renderDeviceRow))))
        : muted('No devices enrolled.'))));

  // Invitations table (scope, expiry, revocation — zero credentials!)
  blocks.push(el('section', 'sheet',
    el('div', 'sheet-head', el('h2', '', `Invitations (${peopleData.invitations.length})`), muted('One-time redemption proofs are never stored or redisplayed here.')),
    el('div', 'sheet-body',
      peopleData.invitations.length
        ? el('div', 'table-scroll',
          el('table', 'data-table',
            el('thead', '', el('tr', '', ['Participant', 'Type', 'Role & scope', 'State', 'Expires', 'Action'].map(h => el('th', '', h)))),
            el('tbody', '', peopleData.invitations.map(renderInvitationRow))))
        : muted('No invitations created yet.'))));

  return blocks;
}

function renderInvitationCreator() {
  const isHuman = invitePurpose === 'human_device';
  const roles = Object.entries(ROLE_DESCRIPTIONS[invitePurpose]);

  const nameInput = el('input');
  nameInput.required = true;
  nameInput.maxLength = 256;
  nameInput.placeholder = isHuman ? 'e.g. Maya Chen' : 'e.g. Build implementer agent';

  const roleSelect = el('select');
  for (const [r] of roles) roleSelect.append(new Option(readable(r), r));
  roleSelect.value = isHuman ? 'reviewer' : 'implementer';

  const scopeNote = el('p', 'muted', ROLE_DESCRIPTIONS[invitePurpose][roleSelect.value]);
  roleSelect.addEventListener('change', () => { scopeNote.textContent = ROLE_DESCRIPTIONS[invitePurpose][roleSelect.value] || ''; });

  const hoursInput = el('input');
  hoursInput.type = 'number'; hoursInput.min = '1'; hoursInput.max = '23'; hoursInput.value = '1'; hoursInput.required = true;

  const submitBtn = el('button', 'btn btn-primary', isHuman ? 'Create browser invitation' : 'Create agent invitation');
  submitBtn.type = 'submit';

  const form = el('form', 'form-stack',
    field(isHuman ? 'Person display name' : 'Agent display name', nameInput),
    el('div', 'form-grid-2',
      field('Role', roleSelect),
      field('Invitation lifetime (1–23 hours)', hoursInput)),
    el('div', 'state-banner neutral', el('div', 'stack-xs', el('strong', '', 'Granted scope'), scopeNote)),
    el('div', 'row', submitBtn));

  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!nameInput.value.trim()) return;
    const expiresAt = new Date(Date.now() + Number(hoursInput.value) * 3600_000).toISOString();
    await act(async () => {
      clearOneTimeDelivery();
      const res = await request('/api/v1/invitations', {
        displayName: nameInput.value.trim(),
        purpose: invitePurpose,
        role: roleSelect.value,
        expiresAt,
      });
      const ttl = Math.max(0, Math.min(120_000, Date.parse(res.invitation.expiresAt) - Date.now()));
      oneTimeDelivery = {
        note: `Send this ${isHuman ? 'browser' : 'agent'} invitation ID and proof separately from the welcome packet. Expires ${stamp(res.invitation.expiresAt)}.`,
        material: `Invitation ID: ${res.invitation.id}\nInvitation proof: ${res.redeemMaterial}`,
        timer: setTimeout(() => { clearOneTimeDelivery(); if (currentRoute().view === 'people') render(); }, ttl),
      };
      await loadPeopleData();
      render();
    }, 'Invitation created. Deliver one-time material through a private channel.', { refresh: false });
  });

  const instructions = isHuman
    ? el('ol', 'step-list',
      el('li', '', 'Share the non-secret welcome packet and verify the instance fingerprint out of band.'),
      el('li', '', 'Send the one-time Invitation ID and proof separately to the person.'),
      el('li', '', 'They open ', mono('/connect.html'), ' in their own browser profile, start enrollment, and send back their 64-char device fingerprint.'),
      el('li', '', 'Approve the matching fingerprint below and deliver the one-use authorization receipt separately.'))
    : el('ol', 'step-list',
      el('li', '', 'Write the invitation JSON to a mode-0600 file in a private directory (never paste into an agent prompt).'),
      el('li', '', 'Run ', mono('node packages/enroll/agent.mjs start "$ORIGIN" "$FP" invite.json pending.json'), '.'),
      el('li', '', 'Approve the printed device fingerprint below and deliver the one-use receipt file separately.'),
      el('li', '', 'Run ', mono('node packages/enroll/agent.mjs confirm pending.json receipt token'), ' and test with ', mono('rizzforge.mjs whoami'), '.'));

  return el('section', 'sheet',
    el('div', 'sheet-head',
      el('div', 'stack-xs',
        el('h2', '', 'Create a separate invitation'),
        muted('Use one distinct invitation per human browser or coding agent so every action is individually attributable and revocable.')),
      el('div', 'row',
        btn('Invite person (Browser)', () => { invitePurpose = 'human_device'; render(); }, `btn-sm ${isHuman ? 'btn-primary' : ''}`),
        btn('Invite agent (CLI)', () => { invitePurpose = 'agent_device'; render(); }, `btn-sm ${!isHuman ? 'btn-primary' : ''}`))),
    el('div', 'sheet-body enrollment-grid',
      form,
      el('div', 'package-item stack-sm',
        el('strong', '', isHuman ? 'Human browser enrollment steps' : 'Agent CLI enrollment steps'),
        instructions)));
}

function renderAttemptRow(a) {
  const row = el('div', 'package-item stack-sm',
    el('div', 'row-between',
      el('div', 'row',
        el('strong', '', a.displayName),
        badge(a.purpose === 'agent_device' ? 'Agent' : 'Human browser', a.purpose === 'agent_device' ? 'info' : 'neutral'),
        badge(readable(a.role), 'neutral'),
        a.approved && badge('Approved', 'ok')),
      el('span', 'muted', `Expires ${stamp(a.expiresAt)}`)),
    el('span', 'mono muted', `Invite ${a.inviteId} · Listed fingerprint ${a.deviceFingerprint}`));

  if (!a.approved) {
    const fpInput = el('input');
    fpInput.required = true;
    fpInput.maxLength = 64;
    fpInput.spellcheck = false;
    fpInput.placeholder = 'Paste 64-hex fingerprint received out of band';
    const approveBtn = el('button', 'btn btn-primary btn-sm', 'Approve fingerprint');
    approveBtn.type = 'submit';
    const form = el('form', 'row', field('Independently verified fingerprint', fpInput), approveBtn);
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const val = fpInput.value.trim();
      fpInput.value = '';
      if (val !== a.deviceFingerprint || !/^[a-f0-9]{64}$/.test(val)) {
        announce('', 'Fingerprint mismatch. Do not approve this enrollment attempt.');
        return;
      }
      await act(async () => {
        clearOneTimeDelivery();
        const receipt = await request(`/internal/enrollment-attempts/${pathId(a.attemptId)}/approve`, { deviceFingerprint: val });
        const ttl = Math.max(0, Math.min(120_000, Date.parse(receipt.expiresAt) - Date.now()));
        oneTimeDelivery = {
          note: `Send this one-use authorization receipt to ${a.displayName} before ${stamp(receipt.expiresAt)}. It cannot be retrieved again.`,
          material: receipt.authorizationReceipt,
          timer: setTimeout(() => { clearOneTimeDelivery(); if (currentRoute().view === 'people') render(); }, ttl),
        };
        await loadPeopleData();
        render();
      }, 'Enrollment approved. Deliver the one-use authorization receipt separately.', { refresh: false });
    });
    row.append(form);
  }
  return row;
}

function renderInvitationRow(i) {
  const scopeText = ROLE_DESCRIPTIONS[i.purpose]?.[i.role] || readable(i.role);
  const stateTone = i.state === 'pending' ? 'warn' : i.state === 'consumed' ? 'ok' : 'danger';
  const revokeAction = i.state === 'pending'
    ? btn('Revoke', () => confirmAction({
      title: `Revoke invitation for ${i.displayName}?`,
      description: 'Prevents this invitation from being redeemed.',
      summaryRows: [['Invitation ID', mono(i.id)], ['Type', i.purpose === 'agent_device' ? 'Agent' : 'Human browser'], ['Role', readable(i.role)]],
      confirmLabel: 'Revoke invitation',
      confirmTone: 'btn-danger',
      run: () => act(async () => {
        await request(`/internal/invitations/${pathId(i.id)}/revoke`, {});
        await loadPeopleData();
        render();
      }, 'Invitation revoked.', { refresh: false }),
    }), 'btn-danger btn-sm')
    : el('span', 'muted', '—');

  return el('tr', '',
    el('td', '', el('strong', '', i.displayName), el('div', 'mono muted', i.id)),
    el('td', '', badge(i.purpose === 'agent_device' ? 'Agent' : 'Human', i.purpose === 'agent_device' ? 'info' : 'neutral')),
    el('td', '', el('strong', '', readable(i.role)), el('div', 'muted', scopeText)),
    el('td', '', badge(readable(i.state), stateTone)),
    el('td', 'muted', stamp(i.expiresAt)),
    el('td', '', revokeAction));
}

function renderDeviceRow(d) {
  const isSelf = d.actorId === session?.actor?.actorId;
  const stateTone = d.state === 'active' ? 'ok' : d.state === 'revoked' ? 'danger' : 'warn';
  const revokeAction = d.state !== 'revoked' && !isSelf
    ? btn('Revoke', () => confirmAction({
      title: `Revoke device for ${d.displayName}?`,
      description: 'Immediately invalidates active sessions and tokens for this device.',
      summaryRows: [['Actor', `${d.displayName} (${readable(d.role)})`], ['Device ID', mono(d.deviceId)]],
      confirmLabel: 'Revoke device',
      confirmTone: 'btn-danger',
      run: () => act(async () => {
        await request(`/internal/devices/${pathId(d.deviceId)}/revoke`, {});
        await loadPeopleData();
        render();
      }, 'Device revoked.', { refresh: false }),
    }), 'btn-danger btn-sm')
    : el('span', 'muted', isSelf ? 'Current owner' : '—');

  return el('tr', '',
    el('td', '', el('strong', '', d.displayName), el('div', 'mono muted', d.deviceId)),
    el('td', '', badge(d.actorType === 'agent' ? 'Agent' : 'Human', d.actorType === 'agent' ? 'info' : 'neutral')),
    el('td', '', readable(d.role)),
    el('td', 'mono muted', d.deviceFingerprint || 'Setup device'),
    el('td', '', badge(readable(d.state), stateTone)),
    el('td', '', revokeAction));
}

// ============================================================================
// BOOTSTRAP & LIFECYCLE
// ============================================================================

async function initialize() {
  try {
    session = await request('/internal/session').catch(err => (err.status === 401 ? null : Promise.reject(err)));
    if (!session?.csrf || session.authenticated === false) {
      if (session?.setupRequired === false) {
        renderGate('Session required', 'Open this workspace through an authorized browser session or pair an invited device.', true);
      } else if (location.pathname === '/setup' || session?.setupRequired === true) {
        renderSetup();
      } else {
        renderGate('Session required', 'Pair an invited browser device, or open owner setup if initializing this workspace for the first time.', true);
      }
      return false;
    }

    projects = arr((await request('/api/v1/projects'))?.items);
    if (!projects.length) {
      renderGate('No projects available', 'This authenticated session has no projects assigned.');
      return false;
    }
    projectId = projects.find(p => p.id === projectId)?.id ?? projects[0].id;
    await loadAllData();
    if (location.pathname === '/setup') {
      history.replaceState(null, '', `/${location.hash || '#studio'}`);
    }
    render();
    startEventSync();
    return true;
  } catch (err) {
    renderGate('Could not open the workspace', err.message || 'Check that the rizzforge server is reachable.');
    return false;
  }
}

window.addEventListener('hashchange', () => {
  clearPiSecret();
  if (location.hash === '#main') return;
  clearOneTimeDelivery();
  for (const dlg of document.querySelectorAll('dialog[open]')) dlg.close();
  if (!model) return;
  const epoch = ++navEpoch;
  const route = currentRoute();
  if (route.view === 'studio' && route.sub && document.querySelector('#inspector')) {
    if (arr(model.artifacts).some(a => a.id === route.sub)) {
      selectedId = route.sub;
      refreshInspector();
      document.querySelector('#inspector-heading')?.focus();
      return;
    }
  }
  render();
  document.querySelector('#main')?.focus();
  if (!busy && !needsRefresh && !['people', 'settings'].includes(route.view)) {
    loadAllData().then(() => {
      if (!busy && epoch === navEpoch && !document.activeElement?.closest('form')) renderPreservingDraftFocus();
    }).catch(() => {});
  }
});

window.addEventListener('online', () => {
  offline = false;
  scheduleGoPlan({ refresh: true });
  updatePiSettingsControls();
  updatePiStudio();
  schedulePiJobs(0);
  renderTopBanner();
  updateConnectionChip();
  announce('Connection restored. Reconnecting live updates…', '');
  if (projectId && eventSync.status !== 'auth_required' && eventSync.status !== 'unavailable') {
    reconnectEventSyncNow();
  }
});
window.addEventListener('offline', () => {
  offline = true;
  scheduleGoPlan();
  clearPiSecret();
  updatePiSettingsControls();
  updatePiStudio();
  schedulePiJobs();
  if (eventSync.controller) {
    try { eventSync.controller.abort(); } catch { /* ignore */ }
    eventSync.controller = null;
  }
  if (eventSync.retryTimer) { clearTimeout(eventSync.retryTimer); eventSync.retryTimer = null; }
  renderTopBanner();
  updateConnectionChip();
  announce('', 'Browser is offline. Live updates stopped; unsent drafts stay in memory on this page.');
});
window.addEventListener('blur', clearPiSecret);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearPiSecret();
  scheduleGoPlan({ refresh: true });
  updatePiStudio();
  schedulePiJobs(0);
});
window.addEventListener('pagehide', () => { clearOneTimeDelivery(); stopEventSync(); });
window.addEventListener('pageshow', event => { if (event.persisted) initialize(); });

initialize();
