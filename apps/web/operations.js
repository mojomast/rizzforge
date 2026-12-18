// Operations dashboard module for rizzforge.
// Lazy, revision-aware, interaction-preserving owner dashboard over read-only
// observed operations data. No GitHub writes, dispatch or merge authority.

import { renderGraphTab } from './operations-graph.js';
import {
  renderOverviewTab, renderAgentsTab, renderTimelineTab, renderVerificationTab,
  renderDriftTab, renderReleasesTab, renderDecisionsTab, renderHydrationTab, renderIntelligenceTab,
} from './operations-views.js';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'hydration', label: 'Hydration' },
  { id: 'intelligence', label: 'Intelligence' },
  { id: 'agents', label: 'Agents' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'verification', label: 'Verification' },
  { id: 'drift', label: 'Drift' },
  { id: 'releases', label: 'Releases' },
  { id: 'graph', label: 'Graph' },
  { id: 'decisions', label: 'Decisions' },
];
const TAB_IDS = new Set(TABS.map((tab) => tab.id));
const POLL_INTERVAL_MS = 15000;

function freshState() {
  return {
    projectId: null, tk: null, view: null, shell: null, tab: 'overview', revision: null,
    snapshot: null, snapshotEtag: null, overview: null, overviewRevision: null, overviewEtag: null, overviewHash: null, overviewMeta: null,
    caches: new Map(), loading: new Map(), errors: new Map(), actionBusy: false, refreshing: false,
    expanded: new Set(), selected: { findingId: null }, tabScroll: new Map(),
    findingsUi: { state: 'unresolved', category: 'all', severity: 'all', product: 'all', q: '', incident: null, loadedRevision: null, data: null, loadingMore: false },
    timelineUi: { kind: 'all', role: 'all', q: '', loadedRevision: null, data: null, loadingMore: false },
    graphUi: {
      view: 'team', findingId: '', focus: '', expand: [], query: '', selectedId: '', selectedFindingId: null,
      collapsed: new Set(), transform: null, layout: null, layoutKey: null, labels: true, fullscreen: false,
    },
    graphFindings: [], graphFindingsTotal: 0, graphFindingsLoaded: false, activeGraphData: null,
    verificationUi: {}, releaseProduct: null,
    hydrationUi: {preview: null, conflicts: null, mappings: null, error: null, notice: '', loading: false, mappingsQuery: ''},
    intelligenceUi: {completeness: null, freshness: null, coordinate: null, investigation: null, explanation: null, error: null, notice: '', loading: false},
    activeHash: null, activeMeta: null, modalOpen: false, interacting: false, pendingRefresh: null,
    timer: null, pollTimer: null, visibilityHandler: null, markedRevision: null, seq: 0, overviewSeq: 0, graphSeq: 0,
    navigationStart: null, modalEl: null, modalOnClose: null, syncRequested: false,
    flushTimer: null, pollPromise: null, overviewPromise: null, mountCount: 0,
    metrics: {
      mountedAt: 0, initial: null, navigations: [], requests: [], renders: [], poll: { count: 0, notModified: 0, changed: 0, refreshRequests: 0, last: null },
      errors: 0, manuals: 0, expandedCount: 0,
    },
  };
}

let state = freshState();
let actions = null;
let graphCallbacks = null;

const sanitizeDisplay = (text) => String(text).replace(/=\s*(?:null|undefined)\b/g, '= not set');
const txt = (value, fallback = '—') => {
  if (value === null || value === undefined || value === '') return fallback;
  if (Array.isArray(value)) return value.length ? value.map((item) => txt(item, '')).filter(Boolean).join(', ') : fallback;
  if (typeof value === 'object') return fallback;
  return sanitizeDisplay(value);
};
const short = (value, max = 12) => {
  const text = txt(value, '');
  return text ? `${text.slice(0, max)}${text.length > max ? '…' : ''}` : '—';
};
const round = (value) => Math.round(value * 100) / 100;
const basePath = () => state.tk.localPath('operations');
const nowMs = () => performance.now();

function hashText(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(36);
}

function syncGlobalMetrics() {
  if (!state.metrics) return;
  let domNodes = 0;
  let heapUsedBytes = null;
  let heapTotalBytes = null;
  try { domNodes = document.getElementsByTagName('*').length; } catch { /* ignore */ }
  try { if (performance.memory) { heapUsedBytes = performance.memory.usedJSHeapSize; heapTotalBytes = performance.memory.totalJSHeapSize; } } catch { /* ignore */ }
  state.metrics.domNodes = domNodes;
  state.metrics.heapUsedBytes = heapUsedBytes;
  state.metrics.heapTotalBytes = heapTotalBytes;
  window.__opsMetrics = {
    ...state.metrics,
    domNodes, heapUsedBytes, heapTotalBytes,
    activeTab: state.tab, revision: state.revision,
    caches: state.caches.size,
  };
}

function metricsSnapshot() {
  syncGlobalMetrics();
  const m = state.metrics;
  return {
    initial: m.initial, navigations: m.navigations.slice(-10), renders: m.renders.slice(-8),
    polls: { ...m.poll }, requests: { count: m.requests.length, totalBytes: m.requests.reduce((sum, item) => sum + (item.bytes || 0), 0), last: m.requests.slice(-4) },
    domNodes: m.domNodes, heapUsedBytes: m.heapUsedBytes, activeTab: state.tab, revision: state.revision, caches: state.caches.size,
  };
}

async function opsFetch(path, { ifNoneMatch = null } = {}) {
  const started = nowMs();
  const headers = { Accept: 'application/json' };
  if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;
  let res;
  try {
    res = await fetch(path, { method: 'GET', headers, credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
  } catch {
    state.metrics.errors += 1;
    const error = new Error('Network connection failed while loading Operations data.');
    error.code = 'network_error'; throw error;
  }
  const headerMs = nowMs() - started;
  const etag = res.headers.get('etag');
  const revision = res.headers.get('x-snapshot-revision');
  const cache = res.headers.get('x-rizzforge-cache');
  const serverTiming = res.headers.get('server-timing');
  const baseMeta = {
    path, status: res.status, fetchMs: round(headerMs), etag, revision, cache, serverTiming,
    bytes: Number(res.headers.get('x-payload-bytes') || res.headers.get('content-length') || 0),
  };
  if (res.status === 304) {
    const entry = { ...baseMeta, notModified: true, parseMs: 0, totalMs: round(nowMs() - started), at: new Date().toISOString() };
    state.metrics.requests.push(entry); if (state.metrics.requests.length > 80) state.metrics.requests.shift();
    syncGlobalMetrics();
    return { notModified: true, ...entry };
  }
  const text = await res.text();
  let data = null;
  let parseMs = 0;
  if (text) {
    const parseStart = nowMs();
    try { data = JSON.parse(text); } catch { throw new Error('Operations response was not valid JSON.'); }
    parseMs = nowMs() - parseStart;
  }
  const rawBytes = Number(res.headers.get('x-payload-bytes')) || new TextEncoder().encode(text).length;
  const entry = {
    ...baseMeta, parseMs: round(parseMs), readMs: round(nowMs() - started - headerMs - parseMs), totalMs: round(nowMs() - started),
    bytes: rawBytes, rawHash: hashText(text), at: new Date().toISOString(),
  };
  state.metrics.requests.push(entry); if (state.metrics.requests.length > 80) state.metrics.requests.shift();
  syncGlobalMetrics();
  if (!res.ok) {
    state.metrics.errors += 1;
    const error = new Error(typeof data?.title === 'string' ? data.title : typeof data?.code === 'string' ? data.code : `Request failed (${res.status}).`);
    error.status = res.status; error.code = data?.code || 'request_failed';
    if (res.status === 401 && state.tk?.announce) state.tk.announce('', 'Your session expired. Sign in again to view Operations.');
    throw error;
  }
  return { ok: true, data, ...entry };
}

// ---------- cache (per revision, LRU) ----------
function paramsKeyFor(tab) {
  if (tab === 'graph') {
    const ui = state.graphUi;
    const expand = [...(ui.expand || [])].sort().join(',');
    const investigation = ui.view === 'investigation' ? (ui.findingId || '') : '';
    return `view=${ui.view}&findingId=${investigation}&expand=${expand}`;
  }
  return '';
}
function cacheKey(tab, params = '') { return `${tab}|${state.revision || 'none'}|${params}`; }
function cacheGet(tab, params = '') {
  const key = cacheKey(tab, params);
  const entry = state.caches.get(key);
  if (!entry) return null;
  state.caches.delete(key); state.caches.set(key, entry);
  return entry;
}
function cacheSet(tab, params, data, meta) {
  const key = cacheKey(tab, params);
  state.caches.delete(key);
  state.caches.set(key, {
    data, revision: state.revision, hash: meta?.rawHash || null, bytes: meta?.bytes || null,
    fetchMs: meta?.fetchMs || null, parseMs: meta?.parseMs || null, totalMs: meta?.totalMs || null,
    cachedAt: Date.now(),
  });
  while (state.caches.size > 28) {
    const oldest = state.caches.keys().next().value;
    state.caches.delete(oldest);
  }
}
function pruneCaches(revision) {
  for (const key of [...state.caches.keys()]) {
    const parts = key.split('|');
    if (parts[1] && parts[1] !== revision) state.caches.delete(key);
  }
}

// ---------- DOM helpers, focus/scroll/expanded preservation ----------
function captureFocus() {
  const active = document.activeElement;
  if (!active) return null;
  const key = active.dataset?.focusKey || active.getAttribute?.('data-focus-key');
  if (!key) return null;
  const info = { key, tag: active.tagName };
  if (typeof active.selectionStart === 'number') { info.selectionStart = active.selectionStart; info.selectionEnd = active.selectionEnd; }
  return info;
}
function restoreFocus(info) {
  if (!info) return;
  const node = state.shell?.view?.querySelector(`[data-focus-key="${info.key}"]`);
  if (!node) return;
  try {
    node.focus({ preventScroll: true });
    if (typeof info.selectionStart === 'number' && typeof node.setSelectionRange === 'function') {
      node.setSelectionRange(info.selectionStart, info.selectionEnd ?? info.selectionStart);
    }
  } catch { /* ignore */ }
}
function restoreScroll(scrollTop) {
  if (typeof scrollTop !== 'number') return;
  try { window.scrollTo({ top: scrollTop, left: window.scrollX, behavior: 'instant' }); } catch { window.scrollTo(0, scrollTop); }
}
function isTypingTarget() {
  const active = document.activeElement;
  if (!active) return false;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName)) return true;
  return active.isContentEditable === true;
}
function scheduleFlush() {
  if (state.flushTimer) clearTimeout(state.flushTimer);
  state.flushTimer = setTimeout(() => {
    if (!state.shell?.view?.isConnected) return;
    if (!state.pendingRefresh) return;
    if (state.modalOpen || state.interacting || state.actionBusy || isTypingTarget()) { scheduleFlush(); return; }
    const task = state.pendingRefresh;
    state.pendingRefresh = null;
    updateHeader();
    Promise.resolve(task()).catch(() => {});
  }, 280);
}

// ---------- shell / header / banner / tabs ----------
function setText(node, value) {
  const next = String(value ?? '');
  if (node && node.textContent !== next) node.textContent = next;
}

function buildShell(tk, view) {
  const header = tk.el('header', 'ops-header');
  const titleBox = tk.el('div', 'stack-xs');
  const title = tk.el('h1', '', tk.icon('pulse'), 'Operations');
  const subtitle = tk.el('p', 'ops-subtitle', `${tk.readable?.(tk.session?.actor?.role || 'owner') || 'Owner'} view — read-only shadow observation. Synchronizes observed repository evidence, separates documented / latest-observed / reconciled state, and never mutates observed repositories.`);
  titleBox.append(title, subtitle);
  const meta = tk.el('div', 'ops-header-meta');
  const freshHost = tk.el('span', '');
  const syncPill = tk.el('span', 'ops-pill', 'No successful sync yet');
  const revPill = tk.el('span', 'ops-pill mono', 'rev —');
  const pendingPill = tk.el('button', 'ops-pill ops-pending-pill', 'Updates available');
  pendingPill.type = 'button'; pendingPill.hidden = true;
  pendingPill.addEventListener('click', () => { if (state.pendingRefresh && !state.modalOpen && !state.interacting) { const task = state.pendingRefresh; state.pendingRefresh = null; updateHeader(); Promise.resolve(task()).catch(() => {}); } });
  const refreshBtn = tk.btn('Refresh', () => void manualRefresh(), 'btn-sm', 'refresh');
  const syncBtn = tk.btn('Request sync', () => void requestSync(), 'btn-sm btn-quiet');
  meta.append(freshHost, syncPill, revPill, pendingPill, refreshBtn, syncBtn);
  header.append(titleBox, meta);

  const bannerHost = tk.el('div', 'ops-banner-host');
  const tabsHost = tk.el('nav', 'ops-tabs');
  tabsHost.setAttribute('aria-label', 'Operations views');
  const tabButtons = new Map();
  const tabCounts = new Map();
  for (const tab of TABS) {
    const button = tk.el('button', 'ops-tab');
    button.type = 'button'; button.dataset.tab = tab.id; button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(tab.id === state.tab));
    button.append(tk.el('span', '', tab.label));
    const count = tk.el('span', 'ops-tab-count calm'); count.hidden = true;
    button.append(count);
    button.addEventListener('click', () => { if (state.tab !== tab.id) navigate(tab.id); });
    tabsHost.append(button);
    tabButtons.set(tab.id, button); tabCounts.set(tab.id, count);
  }
  const contentHost = tk.el('div', 'ops-content');
  contentHost.dataset.tab = '';
  contentHost.addEventListener('toggle', (event) => {
    const details = event.target;
    if (!(details instanceof HTMLElement) || !details.dataset?.expandKey) return;
    if (details.open) state.expanded.add(details.dataset.expandKey); else state.expanded.delete(details.dataset.expandKey);
    state.metrics.expandedCount = state.expanded.size;
  }, true);
  const footer = tk.el('footer', 'ops-footer');
  footer.append(tk.el('span', 'ops-small ops-muted', 'Read-only observation · strict GET-only GitHub client · PostgreSQL RLS shadow store · no automated GitHub writes, merges, leases or dispatch.'));
  view.append(header, bannerHost, tabsHost, contentHost, footer);
  state.shell = {
    view, header, titleBox, subtitle, freshHost, syncPill, revPill, pendingPill, refreshBtn, syncBtn,
    bannerHost, tabsHost, tabButtons, tabCounts, contentHost, footer,
  };
  state.metrics.domNodes = null;
  view.addEventListener('pointerup', scheduleFlush);
  view.addEventListener('focusout', () => setTimeout(scheduleFlush, 120));
  updateTabsActive();
}

function appendSafe(node, ...children) { node.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false)); return node; }

function kv(tk, rows) {
  const dl = tk.el('dl', 'ops-kv');
  for (const [key, value, raw = false] of rows) {
    if (value === null || value === undefined || value === '') continue;
    const text = Array.isArray(value) ? value.map((item) => (item && typeof item === 'object' ? JSON.stringify(item) : String(item))).join(', ') : String(value);
    dl.append(tk.el('dt', '', key), tk.el('dd', '', raw ? value : text));
  }
  return dl;
}

function setBtnLabel(button, label) {
  if (!button) return;
  button.textContent = label;
}

function updateHeader() {
  const shell = state.shell;
  if (!shell) return;
  const snap = state.snapshot;
  const trust = snap?.trust || state.overview?.trust || null;
  const freshKey = trust ? `${trust.visibilityHealthy}|${trust.status}|${(trust.problems || []).map((item) => `${item.name}:${item.problem}`).join(',')}` : 'none';
  if (shell.freshHost.dataset.sig !== freshKey) {
    shell.freshHost.dataset.sig = freshKey;
    shell.freshHost.replaceChildren();
    if (trust) shell.freshHost.append(state.tk.badge(trust.visibilityHealthy ? 'Evidence fresh' : 'Evidence incomplete', trust.visibilityHealthy ? 'ok' : 'danger'));
  }
  const lastSync = snap?.lastSuccessfulSyncAt || state.overview?.trust?.lastSuccessfulSyncAt || null;
  const age = snap?.lastSuccessfulSyncAgeSeconds ?? state.overview?.trust?.lastSuccessfulSyncAgeSeconds;
  setText(shell.syncPill, lastSync ? `Last sync ${state.tk.stamp(lastSync)}${age !== null && age !== undefined ? ` · ${Math.round(age / 60)}m` : ''}` : 'No successful sync yet');
  setText(shell.revPill, `rev ${state.revision ? String(state.revision).slice(0, 12) : '—'}`);
  shell.pendingPill.hidden = !state.pendingRefresh;
  shell.refreshBtn.disabled = state.refreshing || state.actionBusy;
  setBtnLabel(shell.refreshBtn, state.refreshing ? 'Refreshing…' : 'Refresh');
  shell.syncBtn.disabled = state.syncRequested || state.actionBusy;
  setBtnLabel(shell.syncBtn, state.syncRequested ? 'Sync requested' : 'Request sync');
}

function updateTrustBanner() {
  const shell = state.shell;
  if (!shell) return;
  const trust = state.snapshot?.trust || state.overview?.trust || null;
  if (!trust) { if (shell.bannerHost.childElementCount) shell.bannerHost.replaceChildren(); shell.bannerHost.dataset.sig = ''; return; }
  const key = JSON.stringify([trust.visibilityHealthy, trust.headline, trust.problems, trust.lastSuccessfulSyncAt, trust.lastSuccessfulSyncAgeSeconds, trust.disclaimers?.length]);
  if (shell.bannerHost.dataset.sig === key) return;
  shell.bannerHost.dataset.sig = key;
  const tk = state.tk;
  const banner = tk.el('div', `ops-banner ${trust.visibilityHealthy ? 'ok' : 'danger'}`);
  const body = tk.el('div', 'ops-banner-body');
  body.append(tk.el('strong', '', trust.visibilityHealthy ? 'Observation sources are fresh and complete — not a release-health claim' : 'Evidence collection is incomplete or stale'), tk.el('span', '', trust.headline));
  if (trust.problems?.length) {
    const list = tk.el('ul', 'ops-note-list');
    for (const problem of trust.problems.slice(0, 4)) list.append(tk.el('li', 'ops-small', `${problem.name}: ${problem.problem}${problem.detail ? ` (${problem.detail})` : ''}`));
    body.append(list);
  }
  banner.append(body);
  if (trust.lastSuccessfulSyncAt) banner.append(tk.el('span', 'ops-small mono', `${tk.stamp(trust.lastSuccessfulSyncAt)}${trust.lastSuccessfulSyncAgeSeconds !== null && trust.lastSuccessfulSyncAgeSeconds !== undefined ? ` · ${Math.round(trust.lastSuccessfulSyncAgeSeconds / 60)}m ago` : ''}`));
  shell.bannerHost.replaceChildren(banner);
}

function updateTabCounts() {
  const shell = state.shell;
  if (!shell) return;
  const counts = state.snapshot?.counts || state.overview?.counts || null;
  if (!counts) return;
  const values = {
    agents: [counts.persistentAgents, `${counts.persistentAgents ?? 0}`],
    timeline: [counts.timelineEvents, `${counts.timelineEvents ?? 0}`],
    verification: [counts.verificationBacklog, counts.verificationBacklog ? `${counts.verificationBacklog}` : ''],
    drift: [counts.unresolvedFindings, `${counts.unresolvedFindings ?? 0}`],
    releases: [counts.outstandingBlockers, counts.outstandingBlockers ? `${counts.outstandingBlockers}` : ''],
    decisions: [counts.pendingOwnerDecisions, `${counts.pendingOwnerDecisions ?? 0}`],
  };
  for (const [tab, [value, label]] of Object.entries(values)) {
    const span = shell.tabCounts.get(tab);
    if (!span) continue;
    const show = value !== null && value !== undefined && String(label) !== '';
    span.hidden = !show;
    if (show) setText(span, label);
    span.classList.toggle('calm', !value);
  }
  shell.tabCounts.get('overview') && (shell.tabCounts.get('overview').hidden = true);
  shell.tabCounts.get('graph') && (shell.tabCounts.get('graph').hidden = true);
}
function updateTabsActive() {
  const shell = state.shell;
  if (!shell) return;
  for (const [id, button] of shell.tabButtons) {
    const active = id === state.tab;
    button.setAttribute('aria-selected', String(active));
    button.classList.toggle('is-active', active);
    button.tabIndex = active ? 0 : -1;
  }
}

function skeletonNode(tk, tab) {
  const panel = tk.el('div', 'ops-tab-panel ops-skeleton');
  panel.setAttribute('aria-busy', 'true');
  panel.setAttribute('aria-label', `Loading ${tab} view`);
  panel.append(tk.el('div', 'ops-skeleton-bar short'));
  const grid = tk.el('div', 'ops-skeleton-grid');
  for (let i = 0; i < 4; i += 1) grid.append(tk.el('div', 'ops-skeleton-card'));
  const list = tk.el('div', 'ops-skeleton-list');
  for (let i = 0; i < 3; i += 1) list.append(tk.el('div', 'ops-skeleton-row'));
  panel.append(grid, list);
  return panel;
}

function showSkeleton(tab) {
  const shell = state.shell;
  if (!shell) return;
  shell.contentHost.dataset.tab = tab;
  shell.contentHost.replaceChildren(skeletonNode(state.tk, tab));
  state.activeHash = null;
  state.activeMeta = null;
}

function renderErrorPanel(tab, message) {
  const tk = state.tk;
  const shell = state.shell;
  if (!shell) return;
  const panel = tk.el('div', 'ops-tab-panel');
  const box = tk.el('div', 'ops-error');
  box.append(tk.el('strong', '', 'Could not load Operations data'), tk.el('p', '', message || 'Unknown error.'));
  const retry = tk.btn('Retry', () => { state.errors.delete(tab); void enterTab(tab, { navStart: nowMs(), force: true }); }, 'btn-sm');
  box.append(tk.el('div', 'ops-link-row', retry));
  panel.append(box);
  shell.contentHost.dataset.tab = tab;
  shell.contentHost.replaceChildren(panel);
}

// Patch only changed overview regions; unchanged regions keep DOM nodes,
// expanded <details>, selection and scroll position.
function patchOverview(existing, newRoot) {
  const newChildren = [...newRoot.children];
  const oldByKey = new Map();
  for (const child of [...existing.children]) if (child.dataset?.region) oldByKey.set(child.dataset.region, child);
  let changed = false;
  const ordered = [];
  for (const child of newChildren) {
    const key = child.dataset.region;
    if (!key) { ordered.push(child); changed = true; continue; }
    const old = oldByKey.get(key);
    if (old && old.tagName === child.tagName && old.dataset.sig === child.dataset.sig) {
      oldByKey.delete(key);
      ordered.push(old);
    } else {
      changed = true;
      if (old) old.replaceWith(child); else existing.append(child);
      oldByKey.delete(key);
      ordered.push(child);
    }
  }
  for (const leftover of oldByKey.values()) { leftover.remove(); changed = true; }
  if (changed) {
    // Ensure order without touching nodes already correctly positioned.
    let cursor = existing.firstElementChild;
    for (const node of ordered) {
      if (cursor === node) { cursor = cursor.nextElementSibling; continue; }
      existing.insertBefore(node, cursor || null);
    }
  }
  return changed;
}

function recordNavigation(tab, info) {
  state.metrics.navigations.push({ tab, at: new Date().toISOString(), ...info });
  if (state.metrics.navigations.length > 30) state.metrics.navigations.shift();
  syncGlobalMetrics();
}

function paintActiveTab({ dataOverride = null, cached = false, navStart = null, initial = false, hash = null, meta = null } = {}) {
  const tk = state.tk;
  const shell = state.shell;
  if (!tk || !shell) return false;
  const tab = state.tab;
  let data = dataOverride || activeDataFor(tab);
  if (!data) { showSkeleton(tab); return false; }
  const focus = captureFocus();
  const scrollY = window.scrollY;
  const renderStart = nowMs();
  let panel;
  if (tab === 'overview') {
    const viewData = { ...data, _metrics: metricsSnapshot() };
    panel = renderOverviewTab(tk, { data: viewData, state, actions });
  } else if (tab === 'hydration') panel = renderHydrationTab(tk, { data, state, actions });
  else if (tab === 'intelligence') panel = renderIntelligenceTab(tk, { data, state, actions });
  else if (tab === 'agents') panel = renderAgentsTab(tk, { data, state, actions });
  else if (tab === 'timeline') panel = renderTimelineTab(tk, { data, state, actions });
  else if (tab === 'verification') panel = renderVerificationTab(tk, { data, state, actions });
  else if (tab === 'drift') panel = renderDriftTab(tk, { data, state, actions });
  else if (tab === 'releases') panel = renderReleasesTab(tk, { data, state, actions });
  else if (tab === 'decisions') panel = renderDecisionsTab(tk, { data, state, actions });
  else if (tab === 'graph') {
    const wrapper = tk.el('div', 'ops-tab-panel');
    wrapper.append(renderGraphTab({ tk, data, ui: state.graphUi, findingsOptions: state.graphFindings, callbacks: graphCallbacks }));
    panel = wrapper;
  }
  if (!panel) return false;
  let changed = true;
  if (tab === 'overview') {
    const existing = shell.contentHost.querySelector('.ops-overview');
    if (existing && shell.contentHost.dataset.tab === 'overview') {
      changed = patchOverview(existing, panel);
      if (changed) { shell.contentHost.dataset.tab = 'overview'; restoreScroll(scrollY); restoreFocus(focus); requestAnimationFrame(() => restoreScroll(scrollY)); }
    } else {
      shell.contentHost.replaceChildren(panel);
      shell.contentHost.dataset.tab = 'overview';
      restoreScroll(scrollY); restoreFocus(focus);
      requestAnimationFrame(() => restoreScroll(scrollY));
    }
  } else {
    const existingPanel = shell.contentHost.firstElementChild;
    if (existingPanel && shell.contentHost.dataset.tab === tab && state.activeHash && hash && state.activeHash === hash && !initial && tab !== 'hydration') {
      changed = false;
    } else {
      shell.contentHost.replaceChildren(panel);
      shell.contentHost.dataset.tab = tab;
      restoreScroll(scrollY); restoreFocus(focus);
      requestAnimationFrame(() => restoreScroll(scrollY));
    }
  }
  const renderMs = nowMs() - renderStart;
  if (hash) state.activeHash = hash;
  if (meta) state.activeMeta = meta;
  syncGlobalMetrics();
  const domNodes = state.metrics.domNodes;
  state.metrics.renders.push({ tab, at: new Date().toISOString(), renderMs: round(renderMs), domNodes, changed, cached });
  if (state.metrics.renders.length > 60) state.metrics.renders.shift();
  if (initial && tab === 'overview') {
    state.metrics.initial = {
      durationMs: round(nowMs() - state.metrics.mountedAt), fetchMs: meta?.fetchMs ?? null, parseMs: meta?.parseMs ?? null,
      renderMs: round(renderMs), bytes: meta?.bytes ?? null, serverTiming: meta?.serverTiming || null,
      domNodes, revision: data.revision || state.revision, cache: meta?.cache || null,
    };
    syncGlobalMetrics();
  }
  if (navStart !== null && navStart !== undefined) {
    recordNavigation(tab, { cached, totalMs: round(nowMs() - navStart), renderMs: round(renderMs), domNodes, changed });
  }
  if (state.navigationStart?.tab === tab) state.navigationStart = null;
  // After initial overview, refresh the diagnostics region with the completed
  // render measurement (only that one region changes; content stays stable).
  if (initial && tab === 'overview') {
    requestAnimationFrame(() => {
      if (state.tab === 'overview' && state.shell?.view?.isConnected && state.overview && shell.contentHost.dataset.tab === 'overview') {
        const nextPanel = renderOverviewTab(tk, { data: { ...state.overview, _metrics: metricsSnapshot() }, state, actions });
        const existing = shell.contentHost.querySelector('.ops-overview');
        if (existing) patchOverview(existing, nextPanel);
      }
    });
  }
  return changed;
}

function activeDataFor(tab) {
  if (tab === 'overview') return state.overviewRevision === state.revision || !state.revision ? state.overview : null;
  if (tab === 'hydration') return state.hydrationUi;
  if (tab === 'intelligence') return state.intelligenceUi;
  if (tab === 'timeline') return state.timelineUi.loadedRevision === state.revision ? state.timelineUi.data : null;
  if (tab === 'drift') return state.findingsUi.loadedRevision === state.revision ? state.findingsUi.data : null;
  if (tab === 'graph') return state.activeGraphData || cacheGet('graph', paramsKeyFor('graph'))?.data || null;
  return cacheGet(tab, '')?.data || null;
}

// ---------- data loading / revision refresh ----------
function seedSnapshot(snap, { etag = null, fromOverview = false } = {}) {
  const prev = state.revision;
  state.snapshot = snap;
  if (etag) state.snapshotEtag = etag;
  if (snap?.revision && snap.revision !== state.revision) {
    state.revision = snap.revision;
    pruneCaches(state.revision);
    if (prev) state.snapshotEtag = null;
  }
  updateHeader(); updateTrustBanner(); updateTabCounts();
}

function seedOverviewSnapshot(data, { resetEtag = false } = {}) {
  const prev = state.revision;
  const mini = {
    configured: true, projectId: data.projectId, revision: data.revision, generatedAt: data.generatedAt,
    trust: data.trust, sync: data.sync, counts: data.counts,
    lastSuccessfulSyncAt: data.trust?.lastSuccessfulSyncAt,
    lastSuccessfulSyncAgeSeconds: data.trust?.lastSuccessfulSyncAgeSeconds,
    lastReconciledAt: data.trust?.lastReconciledAt, lastFullSyncAt: data.trust?.lastFullSyncAt,
  };
  state.snapshot = mini;
  if (data.revision && data.revision !== state.revision) {
    state.revision = data.revision;
    pruneCaches(state.revision);
    if (prev || resetEtag) state.snapshotEtag = null;
  } else if (resetEtag) state.snapshotEtag = null;
}

async function ensureSnapshot() {
  if (state.snapshot && state.revision) return state.snapshot;
  const res = await opsFetch(`${basePath()}/snapshot`);
  if (!res.ok && !res.notModified) throw new Error('Could not load Operations snapshot.');
  if (res.notModified) return state.snapshot;
  seedSnapshot(res.data, { etag: res.etag });
  return res.data;
}

async function fetchOverview({ initial = false, force = false, navStart = null } = {}) {
  if (state.overviewPromise && !force) return state.overviewPromise;
  const seq = ++state.overviewSeq;
  if (initial) showSkeleton('overview');
  state.overviewPromise = (async () => {
  try {
    const res = await opsFetch(`${basePath()}/overview`, { ifNoneMatch: !force && state.overviewEtag ? state.overviewEtag : null });
    if (res.notModified) { state.navigationStart = null; return null; }
    if (seq !== state.overviewSeq) return null;
    const previousRev = state.revision;
    state.overview = res.data; state.overviewRevision = res.data.revision;
    state.overviewEtag = res.etag; state.overviewHash = res.rawHash; state.overviewMeta = res;
    seedOverviewSnapshot(res.data, { resetEtag: false });
    if (previousRev && res.data.revision !== previousRev) state.snapshotEtag = null;
    state.errors.delete('overview');
    if (state.tab === 'overview') {
      const sameDom = state.shell?.contentHost?.dataset.tab === 'overview' && state.activeHash === res.rawHash && !initial;
      if (sameDom) {
        state.activeHash = res.rawHash; state.activeMeta = res; state.navigationStart = null;
        if (navStart !== null) recordNavigation('overview', { cached: false, totalMs: round(nowMs() - navStart), renderMs: 0, domNodes: state.metrics.domNodes, changed: false });
      } else {
        paintActiveTab({ dataOverride: res.data, cached: false, navStart: initial ? null : navStart, initial, hash: res.rawHash, meta: res });
      }
    }
    updateHeader(); updateTrustBanner(); updateTabCounts();
    markVisited(res.data.revision);
    return res;
  } catch (error) {
    state.metrics.errors += 1;
    state.errors.set('overview', error.message);
    if (state.tab === 'overview' && (!state.overview || initial)) renderErrorPanel('overview', error.message);
    if (initial) throw error;
    return null;
  }
  })();
  try { return await state.overviewPromise; } finally { state.overviewPromise = null; }
}

async function fetchFixedTab(tab, { navStart = null, force = false } = {}) {
  const endpoints = { agents: 'agents', verification: 'verifications', releases: 'releases', decisions: 'decisions' };
  if (!state.revision) { try { await ensureSnapshot(); } catch (error) { renderErrorPanel(tab, error.message); return null; } }
  try {
    const res = await opsFetch(`${basePath()}/${endpoints[tab]}`);
    if (!res.notModified) cacheSet(tab, '', res.data, res);
    if (state.tab !== tab) return res;
    if (!res.notModified && state.shell?.contentHost?.dataset.tab === tab && state.activeHash === res.rawHash) {
      state.activeMeta = res; state.navigationStart = null;
      if (navStart !== null) recordNavigation(tab, { cached: false, totalMs: round(nowMs() - navStart), renderMs: 0, domNodes: state.metrics.domNodes, changed: false });
      return res;
    }
    if (!res.notModified) paintActiveTab({ dataOverride: res.data, cached: false, navStart, hash: res.rawHash, meta: res });
    state.errors.delete(tab);
    return res;
  } catch (error) {
    state.metrics.errors += 1;
    state.errors.set(tab, error.message);
    if (state.tab === tab) renderErrorPanel(tab, error.message);
    return null;
  }
}

async function fetchTimeline({ reset = false, append = false, filters = null, navStart = null, force = false } = {}) {
  const ui = state.timelineUi;
  if (!state.revision) { try { await ensureSnapshot(); } catch (error) { renderErrorPanel('timeline', error.message); return null; } }
  if (filters) Object.assign(ui, filters);
  if (reset) { ui.data = null; ui.loadedRevision = null; ui.loadingMore = false; }
  if (!append && !reset && !force && ui.loadedRevision === state.revision && ui.data) {
    if (state.tab === 'timeline') paintActiveTab({ dataOverride: ui.data, cached: true, navStart, hash: ui.data._hash || null, meta: { fetchMs: 0, parseMs: 0, cache: 'client-state' } });
    return ui.data;
  }
  const query = new URLSearchParams();
  query.set('limit', '30');
  if (ui.kind && ui.kind !== 'all') query.set('kind', ui.kind);
  if (ui.role && ui.role !== 'all') query.set('role', ui.role);
  if (ui.q) query.set('q', ui.q);
  if (append && ui.data?.pageInfo?.nextCursor) query.set('cursor', ui.data.pageInfo.nextCursor);
  try {
    const res = await opsFetch(`${basePath()}/timeline?${query}`);
    if (!res.notModified) {
      const data = res.data;
      const existing = append && ui.data ? ui.data : null;
      const merged = existing ? {
        ...data, items: [...(existing.items || []), ...(data.items || [])], _hash: `${(existing.items || []).length + (data.items || []).length}:${res.rawHash}`,
      } : { ...data, _hash: res.rawHash };
      ui.data = merged; ui.loadedRevision = state.revision; ui.loadingMore = false;
      if (state.tab === 'timeline') paintActiveTab({ dataOverride: merged, cached: false, navStart, hash: merged._hash, meta: res });
      state.errors.delete('timeline');
    }
    return ui.data;
  } catch (error) {
    state.metrics.errors += 1; ui.loadingMore = false; state.errors.set('timeline', error.message);
    if (state.tab === 'timeline') {
      if (!ui.data) renderErrorPanel('timeline', error.message); else paintActiveTab({ dataOverride: ui.data, cached: true });
    }
    return null;
  }
}

async function fetchFindings({ reset = false, append = false, navStart = null, force = false } = {}) {
  const ui = state.findingsUi;
  if (!state.revision) { try { await ensureSnapshot(); } catch (error) { renderErrorPanel('drift', error.message); return null; } }
  if (reset) { ui.data = null; ui.loadedRevision = null; ui.loadingMore = false; }
  if (!append && !reset && !force && ui.loadedRevision === state.revision && ui.data) {
    if (state.tab === 'drift') paintActiveTab({ dataOverride: ui.data, cached: true, navStart, hash: ui.data._hash || null, meta: { fetchMs: 0, parseMs: 0, cache: 'client-state' } });
    return ui.data;
  }
  const query = new URLSearchParams();
  query.set('limit', '25');
  query.set('state', ui.state || 'unresolved');
  if (ui.category && ui.category !== 'all') query.set('category', ui.category);
  if (ui.severity && ui.severity !== 'all') query.set('severity', ui.severity);
  if (ui.product && ui.product !== 'all') query.set('product', ui.product);
  if (ui.q) query.set('q', ui.q);
  if (ui.incident) query.set('incident', ui.incident);
  if (append && ui.data?.pageInfo?.nextCursor) query.set('cursor', ui.data.pageInfo.nextCursor);
  try {
    const res = await opsFetch(`${basePath()}/findings?${query}`);
    if (!res.notModified) {
      const data = res.data;
      const existing = append && ui.data ? ui.data : null;
      const merged = existing ? {
        ...data,
        items: [...(existing.items || []), ...(data.items || [])],
        _hash: `${(existing.items || []).length + (data.items || []).length}:${res.rawHash}`,
      } : { ...data, _hash: res.rawHash };
      ui.data = merged; ui.loadedRevision = state.revision; ui.loadingMore = false;
      if (state.tab === 'drift') paintActiveTab({ dataOverride: merged, cached: false, navStart, hash: merged._hash, meta: res });
      state.errors.delete('drift');
    }
    return ui.data;
  } catch (error) {
    state.metrics.errors += 1; ui.loadingMore = false; state.errors.set('drift', error.message);
    if (state.tab === 'drift') {
      if (!ui.data) renderErrorPanel('drift', error.message); else paintActiveTab({ dataOverride: ui.data, cached: true });
    }
    return null;
  }
}

function graphQueryString() {
  const ui = state.graphUi;
  const query = new URLSearchParams();
  query.set('view', ui.view || 'team');
  if (ui.view === 'investigation' && ui.findingId) query.set('findingId', ui.findingId);
  if (ui.expand?.length) query.set('expand', [...ui.expand].sort().join(','));
  return query.toString();
}

async function ensureGraphFindingsOptions(selectedFinding = null) {
  if (state.graphFindingsLoaded) {
    if (selectedFinding && !state.graphFindings.some((item) => item.id === selectedFinding.id)) {
      state.graphFindings = [{ id: selectedFinding.id, category: selectedFinding.category, severity: selectedFinding.severity, title: selectedFinding.title }, ...state.graphFindings];
    }
    return;
  }
  try {
    const res = await opsFetch(`${basePath()}/findings?state=unresolved&limit=100`);
    const items = (res.data?.items || []).map((item) => ({ id: item.id, category: item.category, severity: item.severity, title: item.title }));
    if (selectedFinding && !items.some((item) => item.id === selectedFinding.id)) items.unshift({ id: selectedFinding.id, category: selectedFinding.category, severity: selectedFinding.severity, title: selectedFinding.title });
    state.graphFindings = items;
    state.graphFindingsTotal = res.data?.pageInfo?.total ?? items.length;
    state.graphFindingsLoaded = true;
  } catch {
    if (selectedFinding) state.graphFindings = [{ id: selectedFinding.id, category: selectedFinding.category, severity: selectedFinding.severity, title: selectedFinding.title }];
    state.graphFindingsLoaded = true;
  }
}

async function fetchGraph({ navStart = null, force = false, initial = false } = {}) {
  const params = paramsKeyFor('graph');
  const seq = ++state.graphSeq;
  if (!state.revision) { try { await ensureSnapshot(); } catch (error) { renderErrorPanel('graph', error.message); return null; } }
  try {
    const res = await opsFetch(`${basePath()}/graph?${graphQueryString()}`);
    if (res.notModified) return null;
    cacheSet('graph', params, res.data, res);
    if (seq !== state.graphSeq || params !== paramsKeyFor('graph')) return res;
    state.activeGraphData = res.data;
    if (state.graphUi.view === 'investigation') {
      await ensureGraphFindingsOptions(res.data.selectedFinding || null);
      if (seq !== state.graphSeq) return res;
    }
    state.errors.delete('graph');
    if (state.tab === 'graph') {
      const sameHash = state.shell?.contentHost?.dataset.tab === 'graph' && state.activeHash === res.rawHash && !initial;
      if (sameHash) {
        state.activeHash = res.rawHash; state.activeMeta = res; state.navigationStart = null;
        if (navStart !== null) recordNavigation('graph', { cached: false, totalMs: round(nowMs() - navStart), renderMs: 0, domNodes: state.metrics.domNodes, changed: false });
      } else {
        paintActiveTab({ dataOverride: res.data, cached: false, navStart, initial, hash: res.rawHash, meta: res });
      }
    }
    return res;
  } catch (error) {
    state.metrics.errors += 1; state.errors.set('graph', error.message);
    if (state.tab === 'graph') renderErrorPanel('graph', error.message);
    return null;
  }
}

async function loadIntelligence({ force = true } = {}) {
  if (!force && state.intelligenceUi.completeness && state.intelligenceUi.freshness) return state.intelligenceUi;
  const ui = state.intelligenceUi;
  ui.loading = true; ui.error = null;
  try {
    const [completeness, freshness, coordinate] = await Promise.all([
      state.tk.request(state.tk.localPath('operations/completeness')),
      state.tk.request(state.tk.localPath('operations/source-freshness')),
      state.tk.request(state.tk.localPath('operations/coordinate')),
    ]);
    ui.completeness = completeness; ui.freshness = freshness; ui.coordinate = coordinate;
  } catch (error) {
    ui.error = error?.message || 'Could not load operational intelligence.';
  } finally {
    ui.loading = false;
    if (state.tab === 'intelligence') paintActiveTab({ dataOverride: ui, hash: 'intelligence' });
  }
  return ui;
}

async function loadHydrationPreview({ force = true } = {}) {
  if (!force && state.hydrationUi.preview) return state.hydrationUi.preview;
  try {
    const preview = await state.tk.request(state.tk.localPath('operations/hydration/preview'));
    state.hydrationUi.preview = preview;
    state.hydrationUi.error = null;
  } catch (error) {
    state.hydrationUi.error = error?.message || 'Could not load hydration preview.';
  }
  if (state.tab === 'hydration') paintActiveTab({ dataOverride: state.hydrationUi, hash: 'hydration' });
  return state.hydrationUi.preview;
}

async function refreshActiveForNewRevision({ force = true } = {}) {
  const tab = state.tab;
  if (!state.shell?.view?.isConnected) return;
  if (tab === 'overview') return fetchOverview({ force: true, silent: true });
  if (tab === 'hydration') return loadHydrationPreview({ force });
  if (tab === 'intelligence') return loadIntelligence({ force });
  if (tab === 'timeline') return fetchTimeline({ reset: true, force: true });
  if (tab === 'drift') return fetchFindings({ reset: true, force: true });
  if (tab === 'graph') return fetchGraph({ force: true });
  return fetchFixedTab(tab, { force: true });
}

async function enterTab(tab, { navStart = null, initial = false, force = false } = {}) {
  if (!TAB_IDS.has(tab)) return;
  if (tab === 'overview') {
    if (!force && state.overview && state.overviewRevision === state.revision && state.revision) {
      paintActiveTab({ dataOverride: state.overview, cached: true, navStart, hash: state.overviewHash, meta: state.overviewMeta });
      return;
    }
    if (state.overviewPromise) { await state.overviewPromise; return; }
    if (!state.revision) { await fetchOverview({ initial, navStart, force: true }); return; }
    if (!initial) showSkeleton('overview');
    await fetchOverview({ initial, navStart, force });
    return;
  }
  if (!state.revision) {
    try { await ensureSnapshot(); } catch (error) { renderErrorPanel(tab, error.message); return; }
    if (!initial) showSkeleton(tab);
  }
  if (tab === 'hydration') {
    if (!initial) showSkeleton('hydration');
    await loadHydrationPreview({ force: true });
    if (!state.hydrationUi.preview && state.hydrationUi.error) paintActiveTab({ dataOverride: state.hydrationUi, hash: 'hydration' });
    return;
  }
  if (tab === 'intelligence') {
    if (!initial) showSkeleton('intelligence');
    await loadIntelligence({ force: true });
    return;
  }
  if (tab === 'timeline') {
    if (!force && state.timelineUi.loadedRevision === state.revision && state.timelineUi.data) {
      paintActiveTab({ dataOverride: state.timelineUi.data, cached: true, navStart, hash: state.timelineUi.data._hash || null, meta: { fetchMs: 0, parseMs: 0, cache: 'client-state' } });
      return;
    }
    if (!initial) showSkeleton('timeline');
    await fetchTimeline({ reset: true, navStart, force, initial });
    return;
  }
  if (tab === 'drift') {
    if (!force && state.findingsUi.loadedRevision === state.revision && state.findingsUi.data) {
      paintActiveTab({ dataOverride: state.findingsUi.data, cached: true, navStart, hash: state.findingsUi.data._hash || null, meta: { fetchMs: 0, parseMs: 0, cache: 'client-state' } });
      return;
    }
    if (!initial) showSkeleton('drift');
    await fetchFindings({ reset: true, navStart, force, initial });
    return;
  }
  if (tab === 'graph') {
    const cached = cacheGet('graph', paramsKeyFor('graph'));
    if (!force && cached) {
      state.activeGraphData = cached.data;
      if (state.graphUi.view === 'investigation') await ensureGraphFindingsOptions(cached.data.selectedFinding || null);
      paintActiveTab({ dataOverride: cached.data, cached: true, navStart, hash: cached.hash, meta: cached });
      return;
    }
    if (!initial) showSkeleton('graph');
    await fetchGraph({ navStart, force, initial });
    return;
  }
  const cached = cacheGet(tab, '');
  if (!force && cached) {
    paintActiveTab({ dataOverride: cached.data, cached: true, navStart, hash: cached.hash, meta: cached });
    return;
  }
  if (!initial) showSkeleton(tab);
  await fetchFixedTab(tab, { navStart, force });
}

function hasImmediateData(tab) {
  if (tab === 'overview') return Boolean(state.overview && (state.overviewRevision === state.revision || !state.revision));
  if (tab === 'timeline') return Boolean(state.timelineUi.loadedRevision === state.revision && state.timelineUi.data);
  if (tab === 'drift') return Boolean(state.findingsUi.loadedRevision === state.revision && state.findingsUi.data);
  if (tab === 'graph') return Boolean(cacheGet('graph', paramsKeyFor('graph')));
  return Boolean(cacheGet(tab, ''));
}

function navigate(tab, opts = {}) {
  if (!TAB_IDS.has(tab) || !state.tk) return;
  if (state.shell?.view?.isConnected) state.tabScroll.set(state.tab, window.scrollY);
  if (tab === 'drift' && opts.incident !== undefined) {
    state.findingsUi.incident = opts.incident; state.findingsUi.loadedRevision = null; state.findingsUi.data = null;
  }
  if (tab === 'graph' && opts.findingId !== undefined) {
    state.graphUi.view = 'investigation'; state.graphUi.findingId = opts.findingId || '';
  }
  state.tab = tab;
  if (location.hash !== `#operations/${tab}`) history.replaceState(null, '', `#operations/${tab}`);
  updateTabsActive();
  const navStart = nowMs();
  state.navigationStart = { tab, start: navStart };
  const targetScroll = state.tabScroll.get(tab) ?? 0;
  if (!hasImmediateData(tab)) showSkeleton(tab);
  restoreScroll(targetScroll);
  void enterTab(tab, { navStart });
}

async function openInvestigation(findingId) {
  closeModal();
  state.graphUi.view = 'investigation'; state.graphUi.findingId = findingId || '';
  state.graphUi.selectedId = null; state.graphUi.transform = null; state.graphUi.layout = null; state.graphUi.layoutKey = null;
  state.graphUi.collapsed = new Set(); state.graphUi.expand = [];
  if (state.tab !== 'graph') { navigate('graph', { findingId: findingId || '' }); return; }
  const navStart = nowMs(); state.navigationStart = { tab: 'graph', start: navStart };
  const cached = cacheGet('graph', paramsKeyFor('graph'));
  if (cached) {
    state.activeGraphData = cached.data;
    await enterTab('graph', { navStart });
  } else {
    showSkeleton('graph');
    await enterTab('graph', { navStart, initial: true, force: true });
  }
}

graphCallbacks = {
  setInteracting(value) { state.interacting = value === true; if (!value) scheduleFlush(); },
  onViewChange(view) {
    if (!['team', 'product', 'release', 'investigation'].includes(view)) return;
    state.graphUi.view = view;
    if (view === 'investigation' && !state.graphUi.findingId) state.graphUi.findingId = state.graphUi.selectedFindingId || '';
    state.graphUi.expand = []; state.graphUi.selectedId = null; state.graphUi.transform = null; state.graphUi.layout = null; state.graphUi.layoutKey = null; state.graphUi.collapsed = new Set();
    const navStart = nowMs(); state.navigationStart = { tab: 'graph', start: navStart };
    const cached = cacheGet('graph', paramsKeyFor('graph'));
    if (cached) { state.activeGraphData = cached.data; void enterTab('graph', { navStart }); }
    else { showSkeleton('graph'); void enterTab('graph', { navStart, initial: true }); }
  },
  onFindingChange(id) {
    state.graphUi.findingId = id || ''; state.graphUi.selectedId = null; state.graphUi.transform = null; state.graphUi.layout = null; state.graphUi.layoutKey = null; state.graphUi.collapsed = new Set();
    const navStart = nowMs(); state.navigationStart = { tab: 'graph', start: navStart };
    const cached = cacheGet('graph', paramsKeyFor('graph'));
    if (cached) { state.activeGraphData = cached.data; void enterTab('graph', { navStart }); }
    else { showSkeleton('graph'); void enterTab('graph', { navStart, initial: true }); }
  },
  onExpand(group) {
    if (!group) return;
    if (!state.graphUi.expand.includes(group)) state.graphUi.expand = [...state.graphUi.expand, group];
    state.graphUi.transform = null; state.graphUi.selectedId = null;
    const navStart = nowMs(); state.navigationStart = { tab: 'graph', start: navStart };
    showSkeleton('graph'); void enterTab('graph', { navStart, initial: true, force: true });
  },
  onReload({ expand } = {}) {
    state.graphUi.expand = Array.isArray(expand) ? expand : []; state.graphUi.transform = null; state.graphUi.selectedId = null;
    const navStart = nowMs(); state.navigationStart = { tab: 'graph', start: navStart };
    showSkeleton('graph'); void enterTab('graph', { navStart, initial: true, force: true });
  },
  onOpenFinding(id) { void openFindingModal(id); },
  onOpenRecord(type, id) { void openRecordModal(type, id); },
  onInvestigate(id) { void openInvestigation(id); },
  onNodeActivate() { /* selection is handled in the graph inspector */ },
};

actions = {
  navigate,
  openFinding(id) { void openFindingModal(id); },
  openRecord(type, id) { void openRecordModal(type, id); },
  openInvestigation(id) { void openInvestigation(id); },
  selectIncident(key) {
    state.findingsUi.incident = key || null;
    state.findingsUi.loadedRevision = null; state.findingsUi.data = null;
    if (state.tab !== 'drift') { navigate('drift'); return; }
    const navStart = nowMs(); state.navigationStart = { tab: 'drift', start: navStart };
    showSkeleton('drift');
    void fetchFindings({ reset: true, navStart, force: true });
  },
  setFindingsFilters(patch) {
    Object.assign(state.findingsUi, patch || {});
    if (patch && patch.incident !== undefined) state.findingsUi.incident = patch.incident || null;
    state.findingsUi.loadedRevision = null; state.findingsUi.data = null;
    if (state.tab !== 'drift') return;
    const navStart = nowMs(); state.navigationStart = { tab: 'drift', start: navStart };
    showSkeleton('drift');
    void fetchFindings({ reset: true, navStart, force: true });
  },
  setFindingFilter(patch) {
    Object.assign(state.findingsUi, patch || {});
    state.findingsUi.loadedRevision = null; state.findingsUi.data = null;
  },
  async findingsLoadMore() {
    if (state.findingsUi.loadingMore) return;
    if (!state.findingsUi.data?.pageInfo?.hasMore) return;
    state.findingsUi.loadingMore = true;
    paintActiveTab({ cached: true });
    await fetchFindings({ append: true, force: true });
  },
  async loadTimeline(filters, reset = true) {
    Object.assign(state.timelineUi, filters || {});
    state.timelineUi.loadedRevision = null; state.timelineUi.data = null; state.timelineUi.loadingMore = false;
    if (state.tab !== 'timeline') { navigate('timeline'); return; }
    showSkeleton('timeline');
    await fetchTimeline({ reset, force: true });
  },
  async timelineLoadMore() {
    if (state.timelineUi.loadingMore) return;
    if (!state.timelineUi.data?.pageInfo?.hasMore) return;
    state.timelineUi.loadingMore = true;
    paintActiveTab({ cached: true });
    await fetchTimeline({ append: true, force: true });
  },
  async assignAgentRole(deviceId, logicalRoleKey) {
    if (state.actionBusy || !deviceId || !logicalRoleKey) return;
    state.actionBusy = true; updateHeader();
    try {
      await state.tk.request(state.tk.localPath('operations/agent-bindings'), { deviceId, logicalRoleKey });
      state.tk.announce?.(`Assigned logical role ${logicalRoleKey} to agent device ${deviceId}.`, '');
      await afterMutation({ refreshActive: true });
    } catch (error) {
      state.tk.announce?.('', error?.message || 'Could not assign agent role binding.');
    } finally { state.actionBusy = false; updateHeader(); scheduleFlush(); }
  },
  async revokeAgentBinding(deviceId) {
    if (state.actionBusy || !deviceId) return;
    state.actionBusy = true; updateHeader();
    try {
      await state.tk.request(state.tk.localPath(`operations/agent-bindings/${encodeURIComponent(deviceId)}/revoke`), {});
      state.tk.announce?.('Agent role binding revoked.', '');
      await afterMutation({ refreshActive: true });
    } catch (error) {
      state.tk.announce?.('', error?.message || 'Could not revoke agent role binding.');
    } finally { state.actionBusy = false; updateHeader(); scheduleFlush(); }
  },
  async identityCorrect(payload) {
    if (state.actionBusy) return;
    state.actionBusy = true; updateHeader();
    try {
      await state.tk.request(state.tk.localPath('operations/identities/correct'), payload);
      state.tk.announce?.('Local identity correction saved and reconciliation updated.', '');
      await afterMutation({ refreshActive: true });
    } catch (error) {
      state.tk.announce?.('', error?.message || 'Could not save identity correction.');
    } finally { state.actionBusy = false; updateHeader(); scheduleFlush(); }
  },
  async identityRevoke(id) {
    if (state.actionBusy) return;
    state.actionBusy = true; updateHeader();
    try {
      await state.tk.request(state.tk.localPath(`operations/identities/${encodeURIComponent(id)}/revoke`), {});
      state.tk.announce?.('Identity correction revoked.', '');
      await afterMutation({ refreshActive: true });
    } catch (error) {
      state.tk.announce?.('', error?.message || 'Could not revoke identity correction.');
    } finally { state.actionBusy = false; updateHeader(); scheduleFlush(); }
  },
  async intelligenceRefresh() { await loadIntelligence({ force: true }); },
  async intelligenceInvestigate(anchor = null, question = null, refresh = false) {
    if (state.actionBusy) return;
    state.actionBusy = true; state.intelligenceUi.error = null; updateHeader();
    try {
      const path = refresh ? 'operations/investigate' : `operations/investigate?${new URLSearchParams({ ...(anchor ? {anchor} : {}), ...(question ? {question} : {}) })}`;
      const result = refresh
        ? await state.tk.request(state.tk.localPath('operations/investigate'), { anchor, question, enqueue: true })
        : await state.tk.request(state.tk.localPath(path));
      state.intelligenceUi.investigation = result;
      state.intelligenceUi.notice = result.queued ? `Bounded targeted refresh queued as request ${result.syncRequestId}.` : (result.plan?.status || 'Investigation plan built.');
    } catch (error) { state.intelligenceUi.error = error?.message || 'Could not build investigation plan.'; }
    finally { state.actionBusy = false; updateHeader(); if (state.tab === 'intelligence') paintActiveTab({ dataOverride: state.intelligenceUi, hash: 'intelligence' }); }
  },
  async intelligenceExplain(target) {
    if (!target) { state.intelligenceUi.error = 'Enter or select an obligation, recommendation, package digest, comment id or finding to inspect.'; if (state.tab === 'intelligence') paintActiveTab({ dataOverride: state.intelligenceUi, hash: 'intelligence' }); return; }
    if (state.actionBusy) return;
    state.actionBusy = true; state.intelligenceUi.error = null; state.intelligenceUi.notice = '';
    try {
      const params = new URLSearchParams({ target: String(target) });
      const result = await state.tk.request(state.tk.localPath(`operations/explain?${params}`));
      state.intelligenceUi.explanation = result;
      state.intelligenceUi.notice = result.found ? `Decision inspection loaded for ${result.summary?.title || target}.` : `No current target matched “${target}”.`;
    } catch (error) { state.intelligenceUi.error = error?.message || 'Could not load decision explanation.'; }
    finally { state.actionBusy = false; updateHeader(); if (state.tab === 'intelligence') paintActiveTab({ dataOverride: state.intelligenceUi, hash: 'intelligence' }); }
  },
  async hydrationPreview() {
    if (state.actionBusy) return;
    state.actionBusy = true; state.hydrationUi.error = null; updateHeader();
    try { state.hydrationUi.preview = await state.tk.request(state.tk.localPath('operations/hydration/preview')); state.hydrationUi.notice = 'Hydration preview refreshed from current Operations evidence. Nothing was written.'; }
    catch (error) { state.hydrationUi.error = error?.message || 'Could not refresh hydration preview.'; }
    finally { state.actionBusy = false; updateHeader(); if (state.tab === 'hydration') paintActiveTab({ dataOverride: state.hydrationUi, hash: 'hydration' }); }
  },
  async hydrationAction(endpoint, body, successMessage) {
    if (state.actionBusy) return;
    state.actionBusy = true; state.hydrationUi.error = null; state.hydrationUi.notice = 'Working…'; updateHeader();
    if (state.tab === 'hydration') paintActiveTab({ dataOverride: state.hydrationUi, hash: 'hydration' });
    try {
      const result = await state.tk.request(state.tk.localPath(`operations/hydration/${endpoint}`), body || {});
      state.hydrationUi.notice = result?.explanation || successMessage || 'Hydration action completed.';
      if (endpoint !== 'reset') { state.hydrationUi.preview = await state.tk.request(state.tk.localPath('operations/hydration/preview')); state.hydrationUi.conflicts = null; state.hydrationUi.mappings = null; }
      state.tk.announce?.(result?.explanation || successMessage || 'Hydration action completed.', '');
    } catch (error) {
      state.hydrationUi.error = error?.message || 'Hydration action failed.';
      state.tk.announce?.('', state.hydrationUi.error);
    } finally {
      state.actionBusy = false; updateHeader();
      if (state.tab === 'hydration') paintActiveTab({ dataOverride: state.hydrationUi, hash: 'hydration' });
    }
  },
  async hydrationConflicts() {
    if (state.actionBusy) return;
    state.actionBusy = true; state.hydrationUi.error = null;
    try { state.hydrationUi.conflicts = await state.tk.request(state.tk.localPath('operations/hydration/conflicts')); state.hydrationUi.notice = ''; }
    catch (error) { state.hydrationUi.error = error?.message || 'Could not load reconciliation conflicts.'; }
    finally { state.actionBusy = false; if (state.tab === 'hydration') paintActiveTab({ dataOverride: state.hydrationUi, hash: 'hydration' }); }
  },
  async hydrationMappings(query = '') {
    if (state.actionBusy) return;
    state.actionBusy = true; state.hydrationUi.error = null; state.hydrationUi.mappingsQuery = query;
    try { state.hydrationUi.mappings = await state.tk.request(state.tk.localPath(`operations/hydration/source-mappings${query ? `?q=${encodeURIComponent(query)}` : ''}`)); state.hydrationUi.notice = ''; }
    catch (error) { state.hydrationUi.error = error?.message || 'Could not load source mappings.'; }
    finally { state.actionBusy = false; if (state.tab === 'hydration') paintActiveTab({ dataOverride: state.hydrationUi, hash: 'hydration' }); }
  },
};

// ---------- modal, evidence & actions ----------
function pruneValue(value) {
  if (Array.isArray(value)) return value.map(pruneValue).filter((item) => item !== null && item !== undefined);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === null || item === undefined) continue;
      const pruned = pruneValue(item);
      if (Array.isArray(pruned) && !pruned.length) continue;
      if (pruned && typeof pruned === 'object' && !Array.isArray(pruned) && !Object.keys(pruned).length) continue;
      out[key] = pruned;
    }
    return out;
  }
  return value;
}

function ensureModal() {
  let dialog = state.modalEl;
  if (dialog && document.body.contains(dialog)) return dialog;
  dialog = document.createElement('dialog');
  dialog.className = 'ops-modal';
  document.body.append(dialog);
  dialog.addEventListener('close', () => {
    state.modalOpen = false;
    if (state.modalEl === dialog) state.modalEl = null;
    const callback = state.modalOnClose; state.modalOnClose = null;
    if (typeof callback === 'function') { try { callback(); } catch { /* ignore */ } }
    scheduleFlush();
  });
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  state.modalEl = dialog;
  return dialog;
}

function openModal(titleText) {
  const dialog = ensureModal();
  const wrap = document.createElement('div');
  wrap.className = 'ops-modal-shell';
  const header = document.createElement('header');
  header.className = 'ops-modal-head';
  const title = document.createElement('h2');
  title.textContent = titleText;
  const close = document.createElement('button');
  close.type = 'button'; close.className = 'btn btn-sm btn-quiet'; close.textContent = 'Close';
  close.setAttribute('aria-label', 'Close dialog');
  close.addEventListener('click', () => dialog.close());
  header.append(title, close);
  const body = document.createElement('div');
  body.className = 'ops-modal-body';
  wrap.append(header, body);
  dialog.replaceChildren(wrap);
  state.modalOpen = true;
  if (!dialog.open) {
    try { dialog.showModal(); } catch { dialog.setAttribute('open', ''); }
  }
  return { dialog, body, title, close };
}

function closeModal() {
  if (state.modalEl?.open) state.modalEl.close();
  else { state.modalOpen = false; state.modalEl?.remove?.(); state.modalEl = null; scheduleFlush(); }
}

async function afterMutation({ refreshActive = true } = {}) {
  try { await pollSnapshot({ force: true, autoRefresh: false }); } catch { /* header stays on last good snapshot */ }
  if (refreshActive) {
    state.metrics.poll.refreshRequests += 1;
    try { await refreshActiveForNewRevision({ force: true }); } catch { /* active tab shows its own error */ }
  }
  scheduleFlush();
}

async function openFindingModal(findingId, { titlePrefix = 'Finding detail' } = {}) {
  const tk = state.tk;
  const { dialog, body, title } = openModal(`${titlePrefix} · ${findingId}`);
  body.append(skeletonNode(tk, 'finding'));
  let result;
  try {
    result = await opsFetch(`${basePath()}/findings/${encodeURIComponent(findingId)}`);
  } catch (error) {
    if (state.modalEl !== dialog) return;
    body.replaceChildren(tk.el('div', 'ops-error', error.message || 'Could not load finding.'));
    return;
  }
  if (state.modalEl !== dialog || !dialog.open) return;
  const data = result.data;
  const finding = data.finding;
  title.textContent = `${finding.category} · ${finding.severity} · ${finding.title}`;
  body.replaceChildren();
  const top = tk.el('div', 'stack-sm');
  const meta = tk.el('div', 'ops-finding-meta');
  appendSafe(meta, tk.badge(`Rule ${finding.category}`, 'neutral'), tk.badge(finding.severity, ['critical', 'high'].includes(finding.severity) ? 'danger' : finding.severity === 'medium' ? 'warn' : 'info'), tk.badge(finding.state, finding.state === 'resolved' ? 'ok' : finding.state === 'dismissed' ? 'neutral' : 'warn'), finding.humanIntervention ? tk.badge('human action indicated', 'warn') : null, finding.confidence ? tk.badge(`confidence: ${finding.confidence}`, 'neutral') : null);
  top.append(meta, tk.el('h3', '', finding.title), tk.el('p', 'ops-item-summary', finding.summary || ''));
  top.append(kv(tk, [
    ['Finding ID', finding.id],
    ['Incident grouping', finding.incidentTitle || finding.incidentKey],
    ['Product', finding.productName || finding.productKey],
    ['Responsible role', finding.responsibleRoleName || finding.responsibleRoleKey],
    ['Subject', finding.subjectKey],
    ['First observed', finding.firstObservedAt ? tk.stamp(finding.firstObservedAt) : null],
    ['Last reconciled', finding.lastReconciledAt ? tk.stamp(finding.lastReconciledAt) : null],
    ['Occurrences', finding.occurrenceCount],
    ['State reason', finding.stateReason],
    ['Confidence rationale', finding.confidenceRationale],
    ['Revisions', finding.revisions?.length ? finding.revisions.join(', ') : null],
  ]));
  if (finding.suggestedResolution) top.append(tk.el('div', 'ops-closure', tk.el('strong', '', 'Suggested resolution'), tk.el('span', '', finding.suggestedResolution)));
  if (finding.closureCondition) top.append(tk.el('div', 'ops-closure', tk.el('strong', '', 'Closure condition'), tk.el('span', '', finding.closureCondition)));

  // Evidence with on-demand raw record loading
  const evidenceSection = tk.el('div', 'stack-xs');
  evidenceSection.append(tk.el('h4', 'label-caps', `Evidence (${finding.evidence?.length || 0})`));
  const evidence = finding.evidence || [];
  if (!evidence.length) evidenceSection.append(tk.el('p', 'ops-muted', 'No evidence links recorded.'));
  for (const item of evidence) {
    const row = tk.el('div', 'ops-evidence-row');
    const url = typeof item.url === 'string' && /^https?:\/\//i.test(item.url) ? item.url : null;
    if (url) {
      const a = tk.el('a', '', item.label || item.type || 'Evidence source');
      a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
      row.append(a);
    } else row.append(tk.el('span', '', item.label || item.type || 'Evidence'));
    const metaRow = tk.el('div', 'ops-item-meta');
    metaRow.append(tk.el('span', '', `type: ${item.type || item.sourceType || 'unknown'}`));
    if (item.sourceType && item.sourceId) metaRow.append(tk.btn('Load raw record', () => { void openRecordModal(item.sourceType, item.sourceId); }, 'btn-sm btn-quiet'));
    row.append(metaRow);
    if (item.excerpt) row.append(tk.el('p', 'ops-small ops-muted', String(item.excerpt)));
    evidenceSection.append(row);
  }
  top.append(evidenceSection);

  // Action controls (local lifecycle transitions only)
  const actionSection = tk.el('div', 'ops-form-inline');
  actionSection.append(tk.el('strong', '', 'Local finding lifecycle action'));
  actionSection.append(tk.el('p', 'ops-small ops-muted', 'Actions only change this local Rizzforge finding record and history; they never write to GitHub.'));
  const reasonInput = tk.el('textarea'); reasonInput.placeholder = 'Reason (required for dismiss; optional otherwise)'; reasonInput.maxLength = 2000; reasonInput.dataset.focusKey = 'finding-reason';
  const actionError = tk.el('div', 'ops-error'); actionError.hidden = true;
  const actionRow = tk.el('div', 'ops-link-row');
  const actionButtons = [];
  const addAction = (action, label, cls = 'btn-sm') => {
    const button = tk.btn(label, () => { void submitFindingAction({ dialog, findingId, action, reasonInput, actionError, actionButtons }); }, cls);
    actionButtons.push(button); actionRow.append(button);
  };
  if (finding.state === 'open') { addAction('acknowledge', 'Acknowledge'); addAction('resolve', 'Resolve'); addAction('dismiss', 'Dismiss with reason', 'btn-sm btn-quiet'); }
  else if (finding.state === 'acknowledged') { addAction('resolve', 'Resolve'); addAction('reopen', 'Reopen'); addAction('dismiss', 'Dismiss with reason', 'btn-sm btn-quiet'); }
  else if (finding.state === 'dismissed') { addAction('reopen', 'Reopen'); }
  else if (finding.state === 'resolved') { addAction('reopen', 'Reopen'); }
  actionSection.append(reasonInput, actionRow, actionError);
  top.append(actionSection);

  // History loaded on demand with the detail response
  const historySection = tk.el('div', 'stack-xs');
  historySection.append(tk.el('h4', 'label-caps', `Lifecycle history (${data.historyTotal ?? data.history?.length ?? 0})`));
  if (!data.history?.length) historySection.append(tk.el('p', 'ops-muted', 'No lifecycle transitions recorded.'));
  else {
    const ul = tk.el('ul', 'ops-history');
    for (const item of data.history) {
      const li = tk.el('li');
      appendSafe(li, tk.badge(txt(item.kind), item.kind === 'resolved' ? 'ok' : 'warn'), tk.el('span', '', tk.stamp(item.at)), item.actorId ? tk.el('span', 'mono', short(item.actorId, 14)) : null, item.note ? tk.el('span', '', item.note) : null);
      ul.append(li);
    }
    historySection.append(ul);
  }
  top.append(historySection);

  // Related findings in incident + raw evidence (pruned)
  if (data.relatedFindings?.length) {
    const related = tk.el('div', 'stack-xs');
    related.append(tk.el('h4', 'label-caps', `Related records in incident (${data.relatedFindings.length})`));
    const ul = tk.el('ul', 'ops-list');
    for (const relatedFinding of data.relatedFindings) {
      const li = tk.el('li', 'ops-list-item');
      li.append(tk.el('div', 'ops-item-title', `${relatedFinding.category} · ${relatedFinding.severity} · ${relatedFinding.state}`), tk.el('div', 'ops-item-summary', relatedFinding.title));
      li.append(tk.el('div', 'ops-link-row', tk.btn('Open', () => { void openFindingModal(relatedFinding.id); }, 'btn-sm btn-quiet'), tk.btn('Investigate', () => { closeModal(); void openInvestigation(relatedFinding.id); }, 'btn-sm btn-quiet')));
      ul.append(li);
    }
    related.append(ul);
    top.append(related);
  }
  const rawDetails = tk.el('details', 'ops-disclosure');
  rawDetails.append(tk.el('summary', '', 'Raw finding record (rule inputs, cleaned display)'), tk.el('pre', 'ops-json', JSON.stringify(pruneValue(finding.raw), null, 2) || '{}'));
  top.append(rawDetails);

  const footerRow = tk.el('div', 'ops-link-row');
  if (data.incident?.key) footerRow.append(tk.btn('Filter incident in Drift', () => { closeModal(); navigate('drift', { incident: data.incident.key }); }, 'btn-sm'));
  footerRow.append(tk.btn('Investigate in graph', () => { closeModal(); void openInvestigation(finding.id); }, 'btn-sm btn-quiet'));
  top.append(footerRow);
  body.append(top);
}

async function submitFindingAction({ dialog, findingId, action, reasonInput, actionError, actionButtons }) {
  if (state.actionBusy) return;
  const reason = reasonInput?.value?.trim() || '';
  if (action === 'dismiss' && reason.length < 3) {
    actionError.hidden = false; actionError.textContent = 'Dismissing a finding requires a reason of at least 3 characters.';
    reasonInput?.focus(); return;
  }
  actionError.hidden = true;
  state.actionBusy = true;
  actionButtons.forEach((button) => { button.disabled = true; });
  try {
    const body = action === 'dismiss' || reason ? { reason } : {};
    await state.tk.request(state.tk.localPath(`operations/findings/${encodeURIComponent(findingId)}/${action}`), body);
    state.tk.announce?.(`Finding ${action} recorded in local history.`, '');
    await afterMutation({ refreshActive: true });
    if (state.modalEl === dialog && dialog.open) await openFindingModal(findingId);
  } catch (error) {
    if (state.modalEl === dialog && dialog.open) { actionError.hidden = false; actionError.textContent = error?.message || 'Could not update finding.'; }
  } finally {
    state.actionBusy = false;
    actionButtons.forEach((button) => { button.disabled = false; });
    updateHeader();
  }
}

async function openRecordModal(sourceType, sourceId) {
  const tk = state.tk;
  const { dialog, body, title } = openModal(`Observed record · ${sourceType} / ${sourceId}`);
  body.append(skeletonNode(tk, 'record'));
  try {
    const res = await opsFetch(`${basePath()}/records/${encodeURIComponent(sourceType)}/${encodeURIComponent(sourceId)}`);
    if (state.modalEl !== dialog) return;
    body.replaceChildren();
    body.append(tk.el('p', 'ops-small ops-muted', 'Raw observed record loaded on demand. Null/undefined values are omitted from this display; source links are preserved in the finding detail.'));
    body.append(tk.el('pre', 'ops-json', JSON.stringify(pruneValue(res.data), null, 2) || '{}'));
  } catch (error) {
    if (state.modalEl !== dialog) return;
    body.replaceChildren(tk.el('div', 'ops-error', error.message || 'Could not load raw record.'));
  }
}

// ---------- snapshot polling, refresh, sync request ----------
function markVisited(revision) {
  if (!revision || state.markedRevision === revision || !state.tk) return;
  state.markedRevision = revision;
  Promise.resolve(state.tk.request(state.tk.localPath('operations/visit'), {})).catch(() => {});
}

async function pollSnapshot({ force = false, autoRefresh = true } = {}) {
  if (state.pollPromise) return state.pollPromise;
  state.pollPromise = (async () => {
    const started = nowMs();
    const res = await opsFetch(`${basePath()}/snapshot`, { ifNoneMatch: !force && state.snapshotEtag ? state.snapshotEtag : null });
    if (res.notModified) {
      state.metrics.poll.count += 1; state.metrics.poll.notModified += 1;
      state.metrics.poll.last = { at: new Date().toISOString(), status: 304, ms: round(nowMs() - started) };
      syncGlobalMetrics();
      return { notModified: true };
    }
    const data = res.data;
    const prevRev = state.revision;
    if (!prevRev && data.revision) {
      state.revision = data.revision; pruneCaches(state.revision);
      state.snapshot = data; state.snapshotEtag = res.etag;
      updateHeader(); updateTrustBanner(); updateTabCounts();
      return { notModified: false, data };
    }
    state.snapshot = data; state.snapshotEtag = res.etag;
    state.metrics.poll.count += 1;
    if (data.revision && prevRev && data.revision !== prevRev) {
      state.revision = data.revision; pruneCaches(state.revision); state.metrics.poll.changed += 1;
      state.metrics.poll.last = { at: new Date().toISOString(), status: 200, ms: round(nowMs() - started), changed: true, revision: data.revision };
      updateHeader(); updateTrustBanner(); updateTabCounts();
      if (autoRefresh) {
        const task = async () => { state.metrics.poll.refreshRequests += 1; await refreshActiveForNewRevision({ force: true }); };
        if (state.modalOpen || state.interacting || state.actionBusy || isTypingTarget()) {
          state.pendingRefresh = task; updateHeader(); scheduleFlush();
        } else {
          await task();
        }
      }
    } else {
      state.metrics.poll.last = { at: new Date().toISOString(), status: 200, ms: round(nowMs() - started), changed: false, revision: data.revision };
      updateHeader(); updateTrustBanner(); updateTabCounts();
    }
    syncGlobalMetrics();
    return { notModified: false, data };
  })();
  try { return await state.pollPromise; } finally { state.pollPromise = null; }
}

async function manualRefresh() {
  if (state.refreshing || state.actionBusy) return;
  state.refreshing = true; state.errors.delete(state.tab); updateHeader();
  try {
    await pollSnapshot({ force: true, autoRefresh: false });
    state.metrics.poll.refreshRequests += 1;
    await refreshActiveForNewRevision({ force: true });
    state.metrics.manuals += 1;
  } catch (error) {
    state.metrics.errors += 1;
    state.tk?.announce?.('', error?.message || 'Refresh failed.');
    if (!state.shell?.contentHost?.firstElementChild) renderErrorPanel(state.tab, error?.message || 'Refresh failed.');
  } finally {
    state.refreshing = false; updateHeader(); syncGlobalMetrics();
  }
}

async function requestSync() {
  if (state.syncRequested || state.actionBusy) return;
  state.syncRequested = true; updateHeader();
  try {
    await state.tk.request(state.tk.localPath('operations/sync'), {});
    state.tk.announce?.('Synchronization request queued for the read-only worker.', '');
    setTimeout(() => { state.syncRequested = false; updateHeader(); void pollSnapshot({ force: true, autoRefresh: true }).catch(() => {}); }, 5000);
  } catch (error) {
    state.syncRequested = false; updateHeader();
    state.tk.announce?.('', error?.message || 'Could not queue synchronization request.');
  }
}

function startPolling() {
  stopPolling();
  state.timer = setInterval(() => {
    if (!state.shell?.view?.isConnected) { stopPolling(); return; }
    if (document.visibilityState !== 'visible' || state.actionBusy) return;
    void pollSnapshot({ force: false, autoRefresh: true }).catch(() => {});
  }, POLL_INTERVAL_MS);
  state.visibilityHandler = () => {
    if (document.visibilityState === 'visible' && state.shell?.view?.isConnected) {
      const lastAt = state.metrics.poll.last?.at ? Date.parse(state.metrics.poll.last.at) : 0;
      if (Date.now() - lastAt > POLL_INTERVAL_MS - 1000) void pollSnapshot({ force: false, autoRefresh: true }).catch(() => {});
    }
  };
  document.addEventListener('visibilitychange', state.visibilityHandler);
}

function stopPolling() {
  if (state.timer) { clearInterval(state.timer); state.timer = null; }
  if (state.visibilityHandler) { document.removeEventListener('visibilitychange', state.visibilityHandler); state.visibilityHandler = null; }
}

function tabFromHash() {
  const raw = (location.hash || '').replace(/^#/, '');
  const [view, sub] = raw.split('/');
  if (view !== 'operations' || !sub) return null;
  let decoded = sub;
  try { decoded = decodeURIComponent(sub); } catch { /* ignore */ }
  const parts = decoded.split('/').filter(Boolean);
  const tab = parts[0];
  if (!TAB_IDS.has(tab)) return null;
  if (tab === 'graph' && parts[1]) {
    if (['team', 'product', 'release', 'investigation'].includes(parts[1])) state.graphUi.view = parts[1];
    if (parts[1] === 'investigation' && parts[2]) state.graphUi.findingId = parts[2];
  }
  return tab;
}

export function renderOperationsView(tk) {
  if (state.projectId && state.projectId !== tk.projectId) {
    stopPolling();
    closeModal();
    state = freshState();
    actions = null;
  }
  const firstMount = !state.projectId;
  if (firstMount) {
    state.projectId = tk.projectId;
    state.metrics.mountedAt = nowMs();
    state.mountCount = 0;
  }
  state.tk = tk;
  const view = tk.el('section', 'ops-view');
  view.setAttribute('aria-label', 'Operations dashboard');
  if (state.mountCount === 0) {
    const hashTab = tabFromHash();
    if (hashTab) state.tab = hashTab;
  }
  state.view = view;
  state.mountCount += 1;
  buildShell(tk, view);
  if (state.mountCount === 1) state.metrics.mountedAt = nowMs();
  updateHeader(); updateTrustBanner(); updateTabCounts();
  for (const [id, button] of state.shell.tabButtons) {
    const indicator = state.shell.tabCounts.get(id);
    if (indicator) indicator.hidden = id === 'overview' || id === 'graph';
  }
  updateTabCounts();
  syncGlobalMetrics();
  const initialTab = state.tab;
  if (state.mountCount === 1) {
    if (initialTab === 'overview') {
      void (async () => {
        try { await enterTab('overview', { initial: true, force: true }); }
        catch { /* rendered error panel */ }
        finally { startPolling(); }
      })();
    } else {
      showSkeleton(initialTab);
      const navStart = nowMs(); state.navigationStart = { tab: initialTab, start: navStart };
      void (async () => {
        try { await ensureSnapshot(); await enterTab(initialTab, { navStart, initial: true }); }
        catch (error) { renderErrorPanel(initialTab, error?.message || 'Could not load Operations snapshot.'); }
        finally { startPolling(); }
      })();
    }
  } else {
    const navStart = nowMs(); state.navigationStart = { tab: initialTab, start: navStart };
    void enterTab(initialTab, { navStart, initial: false }).finally(() => startPolling());
  }
  return [view];
}
