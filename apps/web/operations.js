// Operations dashboard module for rizzforge.
// Renders observed (read-only shadow) development operations: overview, agents,
// timeline, verification evidence, drift findings, release readiness, dependency
// graph and decision register. All external content is rendered as text nodes.

const state = {
  projectId: null,
  data: null,
  error: null,
  loading: false,
  loadedAt: 0,
  tab: 'overview',
  timer: null,
  timerHost: null,
  refreshPromise: null,
  findingFilter: { state: 'unresolved', category: 'all', severity: 'all', product: 'all' },
  timelineFilter: { query: '', role: 'all', kind: 'all', limit: 120 },
  verificationFilter: { product: 'all', platform: 'all', result: 'all' },
  releaseProduct: 'all',
  graphGroups: null,
  selectedNodeId: null,
  dismissingId: null,
  correctingId: null,
  actionBusy: false,
};

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
const CONFIDENCE_TONE = { confirmed: 'ok', strongly_inferred: 'info', tentative: 'warn', conflicting: 'danger', unknown: 'neutral' };
const RESULT_TONE = { passed: 'ok', failed: 'danger', partial: 'warn', blocked: 'danger', unknown: 'neutral' };
const STATE_TONE = { open: 'warn', acknowledged: 'info', dismissed: 'neutral', resolved: 'ok' };
const PLATFORM_LABEL = { windows: 'Windows', linux: 'Linux', docs: 'Docs only', unspecified: 'Unspecified' };

const safeHref = value => (typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null);
const shorten = (value, max = 96) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const secondsLabel = value => {
  if (value === null || value === undefined) return 'unknown';
  if (value < 90) return `${Math.round(value)}s ago`;
  if (value < 5400) return `${Math.round(value / 60)}m ago`;
  if (value < 172800) return `${Math.round(value / 3600)}h ago`;
  return `${Math.round(value / 86400)}d ago`;
};

export function renderOperationsView(tk) {
  state.projectId = tk.projectId;
  const view = tk.el('section', 'ops-view');
  view.setAttribute('aria-label', 'Operations dashboard');
  state.timerHost = view;
  if (!state.data || !state.data.projectId || state.data.projectId !== tk.projectId) {
    state.data = null;
    state.error = null;
    state.loadedAt = 0;
    state.tab = 'overview';
    state.selectedNodeId = null;
  }
  const paint = () => { if (view.isConnected) paintView(view, tk); };
  paint();
  const load = async ({ force = false, silent = false } = {}) => {
    if (state.refreshPromise) return state.refreshPromise;
    if (!force && state.data && Date.now() - state.loadedAt < 12000) return null;
    if (!silent) { state.loading = true; state.error = null; paint(); }
    state.refreshPromise = (async () => {
      try {
        const data = await tk.request(tk.localPath('operations/dashboard'));
        if (state.projectId !== tk.projectId) return;
        state.data = data;
        state.error = null;
        state.loadedAt = Date.now();
        state.loading = false;
        paint();
      } catch (error) {
        state.loading = false;
        state.error = error?.message || 'Could not load operations dashboard.';
        paint();
      } finally {
        state.refreshPromise = null;
      }
    })();
    return state.refreshPromise;
  };
  state.load = load;
  state.paint = paint;
  if (!state.data) void load({ force: true });
  else if (Date.now() - state.loadedAt > 20000) void load({ force: true, silent: true });
  if (state.timer) clearInterval(state.timer);
  state.timer = setInterval(() => {
    if (!view.isConnected) { clearInterval(state.timer); state.timer = null; return; }
    if (state.actionBusy || state.dismissingId || state.correctingId) return;
    void load({ force: true, silent: true });
  }, 30000);
  return [view];
}

function paintView(view, tk) {
  const data = state.data;
  view.replaceChildren();
  const header = tk.el('header', 'ops-header');
  const titleBox = tk.el('div', 'stack-xs');
  const title = tk.el('h1', '', tk.icon('pulse'), 'Operations');
  const subtitleText = data?.config?.displayName || 'Observed development operation';
  const subtitle = tk.el('p', 'ops-subtitle', `${subtitleText} — read-only shadow observation. Rizzforge synchronizes public evidence, detects deterministic drift and never mutates observed repositories.`);
  titleBox.append(title, subtitle);
  const meta = tk.el('div', 'ops-header-meta');
  const trust = data?.trust;
  if (data?.configured) {
    meta.append(tk.badge(trust?.visibilityHealthy ? 'Evidence fresh' : 'Evidence incomplete', trust?.visibilityHealthy ? 'ok' : 'danger'));
    meta.append(tk.el('span', 'ops-pill mono', data.overview?.lastSuccessfulSyncAt ? `Last sync ${tk.stamp(data.overview.lastSuccessfulSyncAt)}` : 'No successful sync yet'));
    if (data.overview?.lastSuccessfulSyncAgeSeconds !== null && data.overview?.lastSuccessfulSyncAgeSeconds !== undefined) {
      meta.append(tk.el('span', 'ops-pill', `Freshness ${secondsLabel(data.overview.lastSuccessfulSyncAgeSeconds)}`));
    }
  }
  const refreshBtn = tk.btn(state.loading ? 'Refreshing…' : 'Refresh', () => { void state.load?.({ force: true }); }, 'btn-sm', 'refresh');
  refreshBtn.disabled = state.loading || state.actionBusy;
  meta.append(refreshBtn);
  if (data?.configured) {
    const syncBtn = tk.btn('Request sync', async () => {
      if (state.actionBusy) return;
      state.actionBusy = true;
      try {
        await tk.request(tk.localPath('operations/sync'), {});
        tk.announce('Read-only synchronization request queued.', '');
        setTimeout(() => { void state.load?.({ force: true, silent: true }); }, 6000);
      } catch (error) {
        tk.announce('', error?.message || 'Could not queue synchronization.');
      } finally { state.actionBusy = false; refreshBtn.disabled = false; }
    }, 'btn-sm btn-primary', 'refresh');
    meta.append(syncBtn);
  }
  header.append(titleBox, meta);
  view.append(header);

  if (state.error) {
    view.append(tk.el('div', 'ops-error', `${state.error} Use Refresh to try again.`));
  }
  if (!data) {
    if (state.loading || !state.error) view.append(tk.el('div', 'ops-loading', 'Loading observed operations, evidence and drift reconciliation…'));
    return;
  }
  if (!data.configured) {
    view.append(renderUnconfigured(tk));
    return;
  }
  view.append(renderTrustBanner(tk, data));
  const tabs = [
    ['overview', 'Overview'], ['agents', 'Agents'], ['timeline', 'Timeline'], ['verification', 'Verification'],
    ['drift', `Drift${data.drift.counts.unresolved ? ` (${data.drift.counts.unresolved})` : ''}`],
    ['releases', 'Releases'], ['graph', 'Graph'], ['decisions', `Decisions${data.decisions.pending.length ? ` (${data.decisions.pending.length})` : ''}`],
  ];
  const tabBar = tk.el('div', 'ops-tabs');
  tabBar.setAttribute('role', 'tablist');
  tabBar.setAttribute('aria-label', 'Operations sections');
  for (const [id, label] of tabs) {
    const button = tk.el('button', 'ops-tab', label);
    button.type = 'button';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', state.tab === id ? 'true' : 'false');
    button.addEventListener('click', () => { state.tab = id; state.dismissingId = null; state.correctingId = null; paintView(view, tk); });
    tabBar.append(button);
  }
  view.append(tabBar);
  if (state.loading) view.append(tk.el('div', 'ops-loading', 'Refreshing observations…'));
  let body;
  if (state.tab === 'overview') body = renderOverview(tk, data, view);
  else if (state.tab === 'agents') body = renderAgents(tk, data, view);
  else if (state.tab === 'timeline') body = renderTimeline(tk, data, view);
  else if (state.tab === 'verification') body = renderVerification(tk, data, view);
  else if (state.tab === 'drift') body = renderDrift(tk, data, view);
  else if (state.tab === 'releases') body = renderReleases(tk, data, view);
  else if (state.tab === 'graph') body = renderGraph(tk, data, view);
  else body = renderDecisions(tk, data, view);
  view.append(body);
  view.append(tk.el('p', 'ops-disclaimer', data.trust?.disclaimers?.join(' ') || 'Observed operations are shadow state and never grant authorization.'));
}

function renderUnconfigured(tk) {
  return tk.el('div', 'ops-empty',
    tk.el('h2', '', 'Operations observation is not configured yet'),
    tk.muted('Configure a read-only repository connector and restart the synchronization worker to import evidence. No credentials are requested in chat or stored in the browser.'),
    tk.el('div', 'ops-link-row',
      tk.mono('RIZZFORGE_OPERATIONS_CONFIG=/app/infra/operations/rizzdaw.config.json'),
      tk.mono('RIZZFORGE_OPERATIONS_SYNC=1')));
}

function renderTrustBanner(tk, data) {
  const trust = data.trust;
  const tone = trust.visibilityHealthy ? 'ok' : 'danger';
  const banner = tk.el('div', `ops-banner ${tone}`);
  const body = tk.el('div', 'ops-banner-body');
  body.append(tk.el('strong', '', trust.headline));
  const meta = tk.el('div', 'ops-item-meta');
  meta.append(tk.el('span', '', `Freshness window: ${trust.freshnessMinutes} min`));
  if (trust.lastSuccessfulSyncAt) meta.append(tk.el('span', '', `Last success: ${tk.stamp(trust.lastSuccessfulSyncAt)} (${secondsLabel(trust.lastSuccessfulSyncAgeSeconds)})`));
  if (trust.lastFullSyncAt) meta.append(tk.el('span', '', `Last full reconciliation: ${tk.stamp(trust.lastFullSyncAt)}`));
  meta.append(tk.el('span', '', `Healthy required sources: ${trust.completeness.healthyRequiredSources}/${trust.completeness.requiredSources}`));
  body.append(meta);
  if (!trust.visibilityHealthy && trust.problems.length) {
    const list = tk.el('ul', 'ops-list');
    for (const problem of trust.problems) list.append(tk.el('li', 'ops-item-summary', `${problem.name}: ${problem.problem}${problem.detail ? ` — ${problem.detail}` : ''}`));
    body.append(list);
  } else {
    body.append(tk.el('span', 'ops-small', 'Every required observation source is fresh and complete. Freshness means evidence collection is current; it does not prove live agent execution.'));
  }
  banner.append(body, tk.badge(trust.visibilityHealthy ? 'Trustworthy snapshot' : 'Incomplete visibility', tone === 'ok' ? 'ok' : 'danger'));
  return banner;
}

function renderOverview(tk, data, view) {
  const wrap = tk.el('div', 'stack');
  const counts = data.overview.counts;
  const kpis = tk.el('div', 'ops-kpis');
  const kpi = (label, value, sub, tab, tone = '') => {
    const node = tk.el('button', `ops-kpi ${tone ? `tone-${tone}` : ''}`.trim(),
      tk.el('span', 'ops-kpi-label', label), tk.el('span', 'ops-kpi-value', String(value)), sub && tk.el('span', 'ops-kpi-sub', sub));
    node.type = 'button';
    node.dataset.clickable = 'true';
    node.addEventListener('click', () => { state.tab = tab; paintView(view, tk); });
    return node;
  };
  kpis.append(
    kpi('Persistent agents', counts.persistentAgents, `${counts.temporaryWorkers} temporary worker records`, 'agents', 'info'),
    kpi('Unresolved drift', counts.unresolvedFindings, `${counts.openFindings} open · ${counts.acknowledgedFindings} acknowledged · ${counts.dismissedFindings} dismissed`, 'drift', counts.openFindings ? 'danger' : counts.unresolvedFindings ? 'warn' : 'ok'),
    kpi('Verification backlog', counts.verificationBacklog, `${counts.verificationRecords} evidence records`, 'verification', counts.verificationBacklog ? 'warn' : 'ok'),
    kpi('Owner decisions', counts.pendingOwnerDecisions, `${data.decisions.all.length} decisions observed`, 'decisions', counts.pendingOwnerDecisions ? 'warn' : 'ok'),
    kpi('Open release gates', counts.outstandingBlockers, 'RizzDAW + Forge tracked separately', 'releases', counts.outstandingBlockers ? 'warn' : 'ok'),
    kpi('Work packages accepted', counts.workPackagesAccepted, `${counts.workPackagesInReview} review · ${counts.workPackagesActive} active · ${counts.workPackagesBlocked} blocked`, 'overview', counts.workPackagesAccepted ? 'ok' : ''),
  );
  wrap.append(kpis);

  // Product readiness: strictly separate per product, never a combined percentage.
  const productsGrid = tk.el('div', 'ops-grid-2');
  for (const product of data.releases.products || []) {
    const card = tk.el('article', `ops-product-card${product.independent ? ' independent' : ''}`);
    const head = tk.el('div', 'ops-product-head');
    const titleBox = tk.el('div', 'ops-product-title');
    titleBox.append(tk.el('h3', '', product.name, tk.badge(product.independent ? 'Independent product' : 'Desktop release', product.independent ? 'info' : 'neutral')));
    titleBox.append(tk.el('span', 'ops-muted', `${product.version ? `Version ${product.version}` : 'Version unknown'}${product.baselineVersion ? ` · baseline ${product.baselineVersion}` : ''}${product.intendedFrontend ? ` · frontend: ${shorten(product.intendedFrontend, 100)}` : ''}`));
    const stateTone = /blocked|not.?ready/i.test(product.readinessStatus || '') ? 'danger' : /in_progress|in progress/i.test(product.readinessStatus || '') ? 'warn' : 'neutral';
    head.append(titleBox, tk.badge((product.readinessStatus || 'unknown').replace(/_/g, ' '), stateTone));
    card.append(head);
    if (product.independenceNote) card.append(tk.el('p', 'ops-small', product.independenceNote));
    const stats = tk.el('div', 'ops-product-stats');
    stats.append(
      tk.el('span', 'ops-pill', `Candidate: ${product.candidateRevision ? shorten(product.candidateRevision, 12) : 'not selected'}`),
      tk.el('span', 'ops-pill', `${product.blockers.length} release blockers`),
      tk.el('span', 'ops-pill', `${product.requirements.length} requirements`),
      tk.el('span', 'ops-pill', `${product.knownDefects.length} known defects`),
      tk.el('span', 'ops-pill', `${product.manualWork.length} manual/hardware items`),
    );
    card.append(stats);
    const latestW = product.latestVerification?.windows;
    const latestL = product.latestVerification?.linux;
    const latestList = tk.el('ul', 'ops-list');
    for (const [platform, item] of [['Windows', latestW], ['Linux', latestL]]) {
      if (!item) { latestList.append(tk.el('li', 'ops-list-item', tk.el('span', 'ops-item-summary', `${platform}: no passing evidence recorded`))); continue; }
      latestList.append(tk.el('li', 'ops-list-item',
        tk.el('div', 'ops-item-meta', tk.badge(`${platform} latest: ${item.result}`, RESULT_TONE[item.result] || 'neutral'), tk.el('span', 'mono', item.revision ? item.revision.slice(0, 12) : 'unknown revision'), item.staleForHead === true ? tk.badge('branch head moved', 'warn') : null),
        tk.el('div', 'ops-item-title', shorten(item.title, 130)),
        tk.el('div', 'ops-item-meta', tk.el('span', '', tk.stamp(item.occurredAt)), item.sourceUrl ? safeAnchor(tk, item.sourceUrl, 'evidence') : null)));
    }
    card.append(tk.el('div', 'stack-xs', tk.el('span', 'label-caps', 'Latest applicable verification by platform'), latestList));
    const openBlockers = product.blockers.filter((gate) => !['passed', 'closed', 'done', 'resolved', 'explicitly_deferred'].includes(gate.status));
    if (openBlockers.length) {
      const list = tk.el('ul', 'ops-list');
      for (const gate of openBlockers.slice(0, 4)) {
        list.append(tk.el('li', 'ops-list-item',
          tk.el('div', 'ops-item-meta', tk.badge(gate.status.replace(/_/g, ' '), gate.status === 'blocked' ? 'danger' : 'warn'), gate.ownerLabel ? tk.el('span', '', gate.ownerLabel) : null),
          tk.el('div', 'ops-item-title', shorten(gate.title, 150)),
          gate.driftFindingIds?.length ? tk.el('div', 'ops-item-meta', tk.el('span', '', 'Drift:'), ...gate.driftFindingIds.map((id) => tk.el('span', 'ops-chip mono', id))) : null));
      }
      card.append(tk.el('div', 'stack-xs', tk.el('span', 'label-caps', 'Outstanding release blockers'), list));
    }
    if (product.docUrl) card.append(tk.el('div', 'ops-link-row', safeAnchor(tk, product.docUrl, 'Readiness document'), product.generatedAt ? tk.el('span', 'ops-small ops-muted', `generated ${tk.stamp(product.generatedAt)}`) : null));
    productsGrid.append(card);
  }
  wrap.append(productsGrid);

  const lower = tk.el('div', 'ops-grid-2');
  // Milestones.
  const milestoneSection = tk.el('div', 'ops-section');
  milestoneSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Current milestones'), tk.el('span', 'ops-small ops-muted', 'Dispatch board + ledger + latest status reports')));
  const milestoneList = tk.el('ul', 'ops-list');
  for (const milestone of data.milestones || []) {
    if (milestone.key === 'all') continue;
    const row = tk.el('li', 'ops-list-item');
    const head = tk.el('div', 'ops-item-meta');
    head.append(tk.el('strong', '', milestone.title), tk.badge(`${milestone.accepted}/${milestone.total} accepted`, milestone.accepted === milestone.total && milestone.total ? 'ok' : milestone.active || milestone.blocked ? 'warn' : 'neutral'));
    if (milestone.review) head.append(tk.el('span', '', `${milestone.review} in review`));
    if (milestone.active) head.append(tk.el('span', '', `${milestone.active} active`));
    if (milestone.blocked) head.append(tk.el('span', '', `${milestone.blocked} blocked`));
    const progress = tk.el('progress');
    progress.max = Math.max(1, milestone.total); progress.value = milestone.accepted;
    progress.setAttribute('aria-label', `${milestone.title}: ${milestone.accepted} of ${milestone.total} accepted`);
    row.append(head, tk.el('div', 'ops-progress', progress, tk.el('div', 'ops-progress-meta',
      tk.el('span', '', `${milestone.progressPct ?? 0}% accepted in ledger`),
      tk.el('span', '', milestone.latestReport ? `latest report ${milestone.latestReport.accepted}/${milestone.latestReport.total} · ${tk.stamp(milestone.latestReport.at)}` : 'no separate status report'))));
    if (milestone.latestReport?.sourceUrl) row.append(tk.el('div', 'ops-item-meta', safeAnchor(tk, milestone.latestReport.sourceUrl, 'latest report')));
    milestoneList.append(row);
  }
  milestoneSection.append(milestoneList);
  lower.append(milestoneSection);

  // Evidence completeness & recent changes.
  const rightCol = tk.el('div', 'stack');
  const recentSection = tk.el('div', 'ops-section');
  recentSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'What changed recently'), tk.btn('Full timeline', () => { state.tab = 'timeline'; paintView(view, tk); }, 'btn-sm btn-quiet')));
  const recent = tk.el('ul', 'ops-list');
  for (const event of (data.overview.recentChanges || []).slice(0, 9)) recent.append(renderTimelineItem(tk, event));
  if (!recent.childNodes.length) recent.append(tk.el('li', 'ops-muted', 'No timeline events imported yet.'));
  recentSection.append(recent);
  rightCol.append(recentSection);

  const completenessSection = tk.el('div', 'ops-section');
  completenessSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Data completeness & freshness')));
  const srcList = tk.el('ul', 'ops-list');
  for (const source of data.trust.sources.filter((item) => item.required).slice(0, 14)) {
    srcList.append(tk.el('li', 'ops-list-item',
      tk.el('div', 'ops-item-meta', tk.badge(source.healthy ? 'fresh' : source.status || 'stale', source.healthy ? 'ok' : 'danger'), tk.el('strong', '', source.sourceType || source.sourceKey), tk.el('span', 'mono', `${source.itemsSeen} items`)),
      tk.el('div', 'ops-item-meta', tk.el('span', '', source.lastSuccessAt ? `last success ${tk.stamp(source.lastSuccessAt)} (${secondsLabel(source.ageSeconds)})` : 'never succeeded'), source.errorCode ? tk.badge(source.errorCode, 'danger') : null)));
  }
  completenessSection.append(srcList);
  const rawChips = tk.el('div', 'ops-chips');
  for (const [key, value] of Object.entries(data.overview.rawCounts || {})) rawChips.append(tk.el('span', 'ops-chip mono', `${key.replace(/^ops_/, '')}: ${value}`));
  completenessSection.append(tk.el('div', 'stack-xs', tk.el('span', 'label-caps', 'Imported evidence counts'), rawChips));
  if (data.overview.syncRuns?.length) {
    const runs = tk.el('div', 'ops-table-wrap');
    const table = tk.el('table', 'ops-table ops-table-compact');
    const thead = tk.el('thead', '', tk.el('tr', '', ...['Started', 'Mode', 'Trigger', 'Status', 'Requests'].map((label) => tk.el('th', '', label))));
    const tbody = tk.el('tbody');
    for (const run of data.overview.syncRuns.slice(0, 5)) {
      tbody.append(tk.el('tr', '',
        tk.el('td', '', tk.stamp(run.startedAt)),
        tk.el('td', '', run.mode),
        tk.el('td', '', run.trigger),
        tk.el('td', '', tk.badge(run.status, run.status === 'ok' ? 'ok' : run.status === 'partial' ? 'warn' : 'danger')),
        tk.el('td', 'mono', String(run.summary?.requests ?? '—'))));
    }
    table.append(thead, tbody); runs.append(table); completenessSection.append(runs);
  }
  rightCol.append(completenessSection);
  lower.append(rightCol);
  wrap.append(lower);
  return wrap;
}

function safeAnchor(tk, url, label, cls = '') {
  const href = safeHref(url);
  if (!href) return tk.el('span', cls, label);
  const anchor = tk.el('a', cls, label);
  anchor.href = href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

function renderTimelineItem(tk, event) {
  const li = tk.el('li', 'ops-list-item');
  const meta = tk.el('div', 'ops-item-meta');
  if (event.roleName || event.roleKey) meta.append(tk.badge(event.roleName || event.roleKey, 'info'));
  meta.append(tk.badge(String(event.kind || 'event').replace(/_/g, ' '), 'neutral'));
  meta.append(tk.el('span', '', tk.stamp(event.at)));
  if (event.actorLogin) meta.append(tk.el('span', 'mono', `@${event.actorLogin}`));
  if (event.revision) meta.append(tk.el('span', 'mono', String(event.revision).slice(0, 10)));
  li.append(meta);
  const titleNode = event.sourceUrl ? safeAnchor(tk, event.sourceUrl, event.title || '(no title)', 'ops-item-title') : tk.el('div', 'ops-item-title', event.title || '(no title)');
  li.append(titleNode);
  if (event.summary && event.summary !== event.title) li.append(tk.el('div', 'ops-item-summary', shorten(event.summary, 260)));
  return li;
}

function renderAgents(tk, data, view) {
  const wrap = tk.el('div', 'stack');
  const agents = data.agents;
  const intro = tk.el('div', 'ops-banner info');
  intro.append(tk.el('div', 'ops-banner-body',
    tk.el('strong', '', 'Observed state is not live execution state'),
    tk.el('span', '', 'Each agent card shows what was last observed in GitHub artifacts (comments, reports, PRs, branch heads) and the confidence of logical-role attribution. Shared GitHub accounts are disambiguated by explicit signatures, branch conventions, session links and human corrections. A recent comment proves observed activity, not that an agent is currently running; no recent activity does not prove it stopped.')));
  wrap.append(intro);

  const persistentSection = tk.el('div', 'stack');
  persistentSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `Persistent agents (${agents.persistent.length})`), tk.el('span', 'ops-small ops-muted', 'Human owner, advisory layer and temporary workers shown separately below')));
  const grid = tk.el('div', 'ops-agent-grid');
  for (const role of agents.persistent) grid.append(renderAgentCard(tk, role, view, data));
  persistentSection.append(grid);
  wrap.append(persistentSection);

  const workersSection = tk.el('div', 'ops-section');
  workersSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `Temporary workers (${agents.temporaryWorkers.length})`), tk.el('span', 'ops-small ops-muted', 'Dispatched by Linux coordinator; release and handoff status from ledger/ownership map')));
  const workerGrid = tk.el('div', 'ops-agent-grid');
  for (const worker of agents.temporaryWorkers) {
    const card = tk.el('article', 'ops-agent-card');
    card.dataset.kind = 'temporary';
    const head = tk.el('div', 'ops-agent-head');
    const name = tk.el('div', 'ops-agent-name', tk.el('strong', '', worker.name), tk.el('span', 'ops-muted', worker.environment || 'Temporary worker session'));
    head.append(name, tk.badge(shorten(worker.status || 'observed', 46), /active/i.test(worker.status || '') ? 'warn' : 'neutral'));
    card.append(head);
    if (worker.ownerRoleKey) card.append(tk.el('div', 'ops-item-meta', tk.el('span', '', 'Owner:'), tk.badge(worker.ownerRoleKey, 'neutral')));
    if (worker.responsibilities?.length) card.append(tk.el('p', 'ops-item-summary', worker.responsibilities.join(' · ')));
    if (worker.lastAssignment) card.append(tk.el('p', 'ops-item-summary', `Last assignment: ${worker.lastAssignment}`));
    if (worker.handoff) card.append(tk.el('p', 'ops-item-summary', `Handoff: ${worker.handoff}`));
    if (worker.assignments?.length) {
      const list = tk.el('ul', 'ops-list');
      for (const assignment of worker.assignments.slice(0, 8)) {
        list.append(tk.el('li', 'ops-list-item',
          tk.el('div', 'ops-item-meta', tk.el('span', 'mono', assignment.cardId || ''), assignment.taskId ? tk.el('span', 'mono', assignment.taskId) : null, tk.badge(assignment.state || 'observed', assignment.state === 'active' ? 'info' : 'warn')),
          tk.el('div', 'ops-item-summary', shorten(assignment.title, 150))));
      }
      card.append(list);
    }
    if (worker.confidence) card.append(tk.el('div', 'ops-item-meta', tk.badge(`Attribution: ${(worker.confidence || 'unknown').replace(/_/g, ' ')}`, CONFIDENCE_TONE[worker.confidence] || 'neutral')));
    if (worker.sourceUrl) card.append(tk.el('div', 'ops-link-row', safeAnchor(tk, worker.sourceUrl, 'Source')));
    workerGrid.append(card);
  }
  workersSection.append(workerGrid);
  wrap.append(workersSection);

  const others = [agents.humanOwner, ...agents.advisory].filter(Boolean);
  if (others.length) {
    const otherSection = tk.el('div', 'ops-grid-2');
    for (const role of others) otherSection.append(renderAgentCard(tk, role, view, data));
    wrap.append(otherSection);
  }

  // Identity mapping and corrections.
  const identitySection = tk.el('div', 'ops-section');
  identitySection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Identity mapping & human corrections'), tk.el('span', 'ops-small ops-muted', 'Shared GitHub identities are modeled separately from logical agent roles')));
  if (agents.identityCorrections.length) {
    const list = tk.el('ul', 'ops-list');
    for (const correction of agents.identityCorrections) {
      const item = tk.el('li', 'ops-list-item');
      const meta = tk.el('div', 'ops-item-meta', tk.badge(correction.confidence, CONFIDENCE_TONE[correction.confidence] || 'neutral'), tk.el('span', 'mono', correction.subjectType), tk.el('span', 'mono', shorten(correction.subjectKey, 80)), tk.el('span', '', '→'), tk.badge(correction.roleKey, 'info'), tk.el('span', '', tk.stamp(correction.createdAt)));
      const row = tk.el('div', 'ops-item-meta');
      row.append(tk.el('span', 'ops-item-summary', correction.reason));
      const revoke = tk.btn('Revoke correction', async () => {
        if (state.actionBusy) return;
        state.actionBusy = true;
        try {
          await tk.request(tk.localPath(`operations/identities/${encodeURIComponent(correction.id)}/revoke`), {});
          tk.announce('Attribution correction revoked and reconciliation rerun.', '');
          await state.load?.({ force: true, silent: true });
        } catch (error) { tk.announce('', error?.message || 'Could not revoke correction.'); }
        finally { state.actionBusy = false; }
      }, 'btn-sm btn-danger');
      row.append(revoke);
      item.append(meta, row);
      list.append(item);
    }
    identitySection.append(tk.el('div', 'stack-xs', tk.el('span', 'label-caps', 'Active human overrides'), list));
  }
  const ambiguous = agents.ambiguousRecords || [];
  identitySection.append(tk.el('div', 'stack-xs',
    tk.el('span', 'label-caps', `Ambiguous or unattributed records (${ambiguous.length})`),
    tk.muted('These comments/PRs could not be attributed to one logical role from the shared GitHub accounts. Choose the correct role to record a human correction; reconciliation uses it immediately.')));
  if (ambiguous.length) {
    const list = tk.el('ul', 'ops-list');
    for (const record of ambiguous.slice(0, 60)) {
      const item = tk.el('li', 'ops-list-item');
      const meta = tk.el('div', 'ops-item-meta',
        tk.badge(record.confidence || 'unknown', CONFIDENCE_TONE[record.confidence] || 'neutral'),
        tk.el('span', 'mono', `@${record.authorLogin || 'unknown'}`),
        tk.el('span', '', record.createdAt ? tk.stamp(record.createdAt) : 'unknown time'),
        record.url ? safeAnchor(tk, record.url, 'Open source') : null);
      item.append(meta, tk.el('div', 'ops-item-title', shorten(record.excerpt, 220)));
      if (record.rationale) item.append(tk.el('div', 'ops-item-meta', tk.el('span', '', record.rationale)));
      if (state.correctingId === record.id) {
        const form = tk.el('div', 'ops-form-inline');
        const select = tk.el('select');
        select.setAttribute('aria-label', `Role for ${record.id}`);
        for (const role of [...agents.persistent, agents.humanOwner].filter(Boolean)) select.append(new Option(role.name, role.key));
        const reason = tk.el('input');
        reason.type = 'text'; reason.maxLength = 1000; reason.placeholder = 'Reason for this attribution correction (recorded in audit trail)';
        reason.setAttribute('aria-label', 'Correction reason');
        const actions = tk.el('div', 'ops-link-row');
        const save = tk.btn('Save correction', async () => {
          if (state.actionBusy) return;
          if (reason.value.trim().length < 3) { tk.announce('', 'Provide a short reason for the correction.'); return; }
          state.actionBusy = true;
          try {
            const subjectType = record.id.startsWith('pull:') ? 'pull' : 'record';
            const subjectKey = record.id.startsWith('comment:') ? `comment:issue_comment:${record.id.slice('comment:'.length)}` : record.id;
            await tk.request(tk.localPath('operations/identities/correct'), {
              subjectType, subjectKey, roleKey: select.value, confidence: 'confirmed', reason: reason.value.trim(),
            });
            state.correctingId = null;
            tk.announce('Attribution corrected and reconciliation rerun.', '');
            await state.load?.({ force: true, silent: true });
          } catch (error) { tk.announce('', error?.message || 'Could not save correction.'); }
          finally { state.actionBusy = false; }
        }, 'btn-sm btn-primary');
        const cancel = tk.btn('Cancel', () => { state.correctingId = null; state.paint?.(); }, 'btn-sm btn-quiet');
        actions.append(save, cancel);
        form.append(tk.el('label', '', 'Assign logical role', select), tk.el('label', '', 'Reason', reason), actions);
        item.append(form);
      } else {
        item.append(tk.btn('Correct attribution', () => { state.correctingId = record.id; state.paint?.(); }, 'btn-sm'));
      }
      list.append(item);
    }
    identitySection.append(list);
  } else identitySection.append(tk.muted('No ambiguous records matched the correction heuristics.'));
  wrap.append(identitySection);
  return wrap;
}

function renderAgentCard(tk, role, view, data) {
  const card = tk.el('article', 'ops-agent-card');
  card.dataset.kind = role.kind || 'persistent';
  const head = tk.el('div', 'ops-agent-head');
  const name = tk.el('div', 'ops-agent-name', tk.el('strong', '', role.name), tk.el('span', 'ops-muted', role.environment || 'Environment not specified'));
  const latestConfidence = role.lastObservedActivity?.confidence || role.attribution?.latestActivityConfidence || 'unknown';
  head.append(name, tk.badge(latestConfidence.replace(/_/g, ' '), CONFIDENCE_TONE[latestConfidence] || 'neutral'));
  card.append(head);
  if (role.responsibilities?.length) {
    const chips = tk.el('div', 'ops-chips');
    for (const item of role.responsibilities) chips.append(tk.el('span', 'ops-chip', item));
    card.append(chips);
  }
  const dl = tk.el('dl', 'ops-kv');
  const add = (label, value) => { if (value === null || value === undefined || value === '') return; dl.append(tk.el('dt', '', label), tk.el('dd', '', value)); };
  if (role.currentObservedTask) {
    const task = role.currentObservedTask;
    const value = tk.el('div', 'stack-xs');
    value.append(tk.el('div', '', shorten(task.title, 180)));
    const meta = tk.el('div', 'ops-item-meta');
    meta.append(tk.badge(task.state || 'observed', 'info'));
    if (task.observedAt) meta.append(tk.el('span', '', tk.stamp(task.observedAt)));
    if (task.branch) meta.append(tk.el('span', 'mono', shorten(task.branch, 42)));
    if (task.revision) meta.append(tk.el('span', 'mono', task.revision.slice(0, 12)));
    if (task.sourceUrl) meta.append(safeAnchor(tk, task.sourceUrl, 'source'));
    value.append(meta);
    if (task.basis) value.append(tk.el('span', 'ops-small ops-muted', `Attribution: ${task.basis}`));
    add('Current observed task', value);
  }
  add('Last observed activity', role.lastObservedActivity ? `${tk.stamp(role.lastObservedActivity.at)} · ${role.lastObservedActivity.kind?.replace(/_/g, ' ') || 'activity'} · ${latestConfidence.replace(/_/g, ' ')}` : 'No GitHub activity observed in imported window');
  add('Branch / revision', role.branch || role.revision ? `${role.branch || 'branch unknown'}${role.revision ? ` @ ${role.revision.slice(0, 12)}` : ''}` : 'Unknown');
  add('Observed activity', role.observedActivityCount ? `${role.observedActivityCount} attributed records · ${role.observedUntil ? `until ${tk.stamp(role.observedUntil)}` : ''}` : 'None in imported evidence');
  if (role.activityNote) add('Note', role.activityNote);
  if (role.attribution?.rationale) add('Attribution confidence', `${(role.attribution.latestActivityConfidence || 'unknown').replace(/_/g, ' ')} — ${role.attribution.rationale}`);
  if (role.dependencies?.length) {
    const value = tk.el('ul', 'ops-list');
    for (const dep of role.dependencies) value.append(tk.el('li', 'ops-item-summary', dep));
    add('Dependencies', value);
  }
  if (role.outstandingRequests?.length) {
    const value = tk.el('ul', 'ops-list');
    for (const req of role.outstandingRequests.slice(0, 6)) {
      const li = tk.el('li', 'ops-item-meta');
      li.append(tk.badge(req.kind?.replace(/_/g, ' ') || 'request', 'warn'), req.sourceUrl ? safeAnchor(tk, req.sourceUrl, shorten(req.title, 105)) : tk.el('span', '', shorten(req.title, 105)), tk.el('span', 'ops-small ops-muted', String(req.state || '').replace(/_/g, ' ')));
      value.append(li);
    }
    add('Outstanding requests', value);
  }
  if (role.recentlyCompleted?.length) {
    const value = tk.el('ul', 'ops-list');
    for (const item of role.recentlyCompleted.slice(0, 4)) {
      const li = tk.el('li', 'ops-item-meta', item.sourceUrl ? safeAnchor(tk, item.sourceUrl, shorten(item.title, 110)) : tk.el('span', '', shorten(item.title, 110)), tk.el('span', 'ops-small ops-muted', item.at ? tk.stamp(item.at) : ''));
      value.append(li);
    }
    add('Recently observed completion', value);
  }
  card.append(dl);
  if (role.identityLinks?.length) {
    const details = tk.el('details', 'ops-disclosure');
    const summary = tk.el('summary', '', `Identity mapping (${role.identityLinks.length})`);
    const list = tk.el('ul', 'ops-list');
    for (const link of role.identityLinks) {
      const label = link.type === 'github_login' ? `GitHub @${link.githubLogin}${link.sharedLogin ? ' (shared account)' : ''}` : link.type === 'branch_pattern' ? `Branch pattern ${link.pattern}` : link.type === 'session' ? `Session ${shorten(link.sessionId, 26)}` : link.type === 'human_override' ? `Human override (${link.subjectType}: ${shorten(link.subjectKey, 40)})` : link.type;
      list.append(tk.el('li', 'ops-item-meta', tk.badge(label, CONFIDENCE_TONE[link.confidence] || 'neutral'), tk.el('span', 'ops-item-summary', link.rationale || '')));
    }
    details.append(summary, list);
    card.append(details);
  }
  if (role.currentTaskFindingIds?.length) {
    const chips = tk.el('div', 'ops-item-meta', tk.el('span', '', 'Open drift:'));
    for (const id of role.currentTaskFindingIds) chips.append(tk.el('span', 'ops-chip mono', id));
    card.append(chips);
  }
  return card;
}

function renderTimeline(tk, data, view) {
  const wrap = tk.el('div', 'stack');
  const filter = state.timelineFilter;
  const toolbar = tk.el('div', 'ops-toolbar');
  const query = tk.el('input'); query.type = 'search'; query.placeholder = 'Search titles, summaries, revisions…'; query.value = filter.query;
  query.addEventListener('change', () => { filter.query = query.value.trim(); filter.limit = 120; paintView(view, tk); });
  const roleSelect = tk.el('select');
  roleSelect.append(new Option('All roles', 'all'));
  for (const role of [...data.agents.persistent, data.agents.humanOwner, ...data.agents.advisory].filter(Boolean)) roleSelect.append(new Option(role.name, role.key));
  for (const worker of data.agents.temporaryWorkers || []) roleSelect.append(new Option(`Temporary: ${worker.name}`, worker.roleKey || `temp:${worker.name}`));
  roleSelect.value = filter.role;
  roleSelect.addEventListener('change', () => { filter.role = roleSelect.value; filter.limit = 120; paintView(view, tk); });
  const kindSelect = tk.el('select');
  for (const [value, label] of [['all', 'All event kinds'], ['verification_report', 'Verification reports'], ['verification_claim', 'Verification claims'], ['status_report', 'Status reports'], ['pull_request_opened', 'Pull requests'], ['commit', 'Commits'], ['handoff', 'Handoffs'], ['acknowledgement', 'Acknowledgements'], ['decision', 'Decisions'], ['document', 'Documents'], ['release', 'Releases & tags'], ['comment', 'Other comments']]) kindSelect.append(new Option(label, value));
  kindSelect.value = filter.kind;
  kindSelect.addEventListener('change', () => { filter.kind = kindSelect.value; filter.limit = 120; paintView(view, tk); });
  toolbar.append(tk.el('label', '', 'Search', query), tk.el('label', '', 'Role', roleSelect), tk.el('label', '', 'Kind', kindSelect));
  wrap.append(toolbar);
  const needle = filter.query.toLowerCase();
  const events = (data.timeline || []).filter((event) => {
    if (filter.role !== 'all' && event.roleKey !== filter.role) return false;
    if (filter.kind !== 'all' && event.kind !== filter.kind) return false;
    if (needle && !`${event.title || ''} ${event.summary || ''} ${event.revision || ''} ${event.actorLogin || ''}`.toLowerCase().includes(needle)) return false;
    return true;
  });
  const section = tk.el('div', 'ops-section');
  section.append(tk.el('div', 'ops-section-head',
    tk.el('h2', '', `Development timeline (${events.length} matching events)`),
    tk.el('span', 'ops-small ops-muted', 'Chronological newest first · replay-safe, deduplicated by stable event key')));
  const list = tk.el('ul', 'ops-list');
  for (const event of events.slice(0, filter.limit)) list.append(renderTimelineItem(tk, event));
  if (!events.length) list.append(tk.el('li', 'ops-muted', 'No timeline events match the selected filters.'));
  section.append(list);
  if (events.length > filter.limit) {
    section.append(tk.btn(`Show more (${events.length - filter.limit} remaining)`, () => { filter.limit += 150; paintView(view, tk); }, 'btn-sm'));
  }
  wrap.append(section);
  return wrap;
}

function renderVerification(tk, data, view) {
  const wrap = tk.el('div', 'stack');
  const { matrix, requests, coverage } = data.verifications;
  const filter = state.verificationFilter;

  // Coverage matrix by product and platform.
  const coverageSection = tk.el('div', 'ops-section');
  coverageSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Verification coverage matrix'), tk.el('span', 'ops-small ops-muted', 'Platform and scope are tracked separately: Linux evidence never implies Windows or physical hardware validity')));
  const covWrap = tk.el('div', 'ops-table-wrap');
  const covTable = tk.el('table', 'ops-table');
  covTable.append(tk.el('thead', '', tk.el('tr', '', ...['Product', 'Platform', 'Status', 'Latest evidence', 'Revision', 'Branch', 'Observed', 'Limitations'].map((label) => tk.el('th', '', label)))));
  const covBody = tk.el('tbody');
  for (const row of coverage) {
    const tone = row.status === 'verified' ? 'ok' : row.status === 'stale' ? 'warn' : row.status === 'failed' ? 'danger' : 'neutral';
    const tr = tk.el('tr'); tr.dataset.tone = row.status === 'verified' ? 'ok' : row.status === 'stale' ? 'warn' : row.status === 'failed' ? 'danger' : '';
    tr.append(
      tk.el('td', '', tk.el('strong', '', row.productName)),
      tk.el('td', '', tk.badge(PLATFORM_LABEL[row.platform] || row.platform, row.platform === 'windows' ? 'info' : row.platform === 'linux' ? 'neutral' : 'neutral')),
      tk.el('td', '', tk.badge(row.status, tone)),
      tk.el('td', '', row.latestVerificationId ? (row.sourceUrl ? safeAnchor(tk, row.sourceUrl, shorten(matrix.find((item) => item.id === row.latestVerificationId)?.title || row.latestVerificationId, 95)) : shorten(row.latestVerificationId, 40)) : tk.el('span', 'ops-muted', 'No evidence recorded')),
      tk.el('td', 'mono', row.revision ? row.revision.slice(0, 12) : '—'),
      tk.el('td', 'mono', row.branch || '—'),
      tk.el('td', '', row.occurredAt ? tk.stamp(row.occurredAt) : '—'),
      tk.el('td', '', row.limitations?.length ? shorten(row.limitations[0], 120) : '—'));
    covBody.append(tr);
  }
  covTable.append(covBody); covWrap.append(covTable); coverageSection.append(covWrap);
  wrap.append(coverageSection);

  // Requests & backlog.
  const requestsSection = tk.el('div', 'ops-section');
  requestsSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `Verification requests & backlog (${requests.filter((item) => !item.isClaim && !['completed', 'failed', 'passed', 'deferred'].includes(item.status) && !item.matchedVerificationId).length} in backlog)`), tk.el('span', 'ops-small ops-muted', 'Requests, readiness requirements and observed claims; matched results are linked with applicability scope')));
  const reqWrap = tk.el('div', 'ops-table-wrap');
  const reqTable = tk.el('table', 'ops-table');
  reqTable.append(tk.el('thead', '', tk.el('tr', '', ...['Request', 'Product', 'Owner / claimant', 'Status', 'Target revision', 'Matching evidence', 'Coverage', 'Links'].map((label) => tk.el('th', '', label)))));
  const reqBody = tk.el('tbody');
  const sortedRequests = requests.slice().sort((a, b) => {
    const rank = (request) => request.matchedVerificationId ? 1 : ['in_progress', 'claimed', 'blocked', 'open', 'pending'].includes(request.status) ? 0 : 2;
    return rank(a) - rank(b) || String(b.requestedAt || '').localeCompare(String(a.requestedAt || ''));
  });
  for (const request of sortedRequests) {
    const matched = request.matchedVerification;
    const openStatus = !['completed', 'failed', 'passed', 'deferred'].includes(request.status);
    const staleStatus = openStatus && matched && ['passed', 'failed'].includes(matched.result);
    const tr = tk.el('tr'); tr.dataset.tone = staleStatus ? 'warn' : request.isClaim ? 'warn' : '';
    const titleCell = tk.el('td', '');
    titleCell.append(tk.el('div', 'ops-item-title', shorten(request.title, 150)));
    if (request.isClaim) titleCell.append(tk.el('div', 'ops-item-meta', tk.badge('observed claim', 'warn'), request.matchedVerificationId ? tk.badge('result observed', 'ok') : tk.badge('no matching result observed', 'neutral')));
    if (request.isCommentRequest) titleCell.append(tk.el('div', 'ops-item-meta', tk.badge('coordination request (not authoritative status)', 'neutral')));
    const matchCell = tk.el('td', '');
    if (matched) {
      matchCell.append(tk.el('div', 'ops-item-meta', tk.badge(`${matched.result} · ${matched.platform}`, RESULT_TONE[matched.result] || 'neutral'), matched.counts?.passed != null ? tk.el('span', 'mono', `${matched.counts.passed}${matched.counts.total != null ? `/${matched.counts.total}` : ''} passed`) : null));
      if (matched.sourceUrl) matchCell.append(tk.el('div', 'ops-item-meta', safeAnchor(tk, matched.sourceUrl, shorten(matched.title, 90))));
      if (matched.occurredAt) matchCell.append(tk.el('div', 'ops-item-meta', tk.el('span', '', tk.stamp(matched.occurredAt)), matched.revision ? tk.el('span', 'mono', matched.revision.slice(0, 10)) : null));
    } else matchCell.append(tk.el('span', 'ops-muted', 'No matching completed result observed'));
    const coverageCell = tk.el('td', '');
    if (request.satisfaction) {
      coverageCell.append(tk.badge(request.satisfaction === 'full' ? 'documented scope covered' : 'partial scope only', request.satisfaction === 'full' ? 'ok' : 'warn'));
      if (request.coverage?.uncovered?.length) coverageCell.append(tk.el('div', 'ops-small', `Remaining: ${request.coverage.uncovered.join(', ')}`));
    } else if (request.status === 'completed' || request.sourceStatus === 'passed') coverageCell.append(tk.badge('source status passed', 'ok'));
    else coverageCell.append(tk.el('span', 'ops-muted', '—'));
    const linksCell = tk.el('td', '');
    if (request.sourceUrl) linksCell.append(safeAnchor(tk, request.sourceUrl, 'source'));
    for (const findingId of request.driftFindingIds || []) linksCell.append(tk.el('div', 'ops-item-meta', tk.badge(`${findingId}`, 'warn')));
    tr.append(
      titleCell,
      tk.el('td', '', request.productKey || '—'),
      tk.el('td', '', request.ownerRoleKey || 'unassigned'),
      tk.el('td', '', tk.badge(String(request.status || 'unknown').replace(/_/g, ' '), staleStatus ? 'warn' : request.status === 'completed' ? 'ok' : request.isClaim ? 'warn' : 'neutral'), tk.el('div', 'ops-small ops-muted', request.sourceStatus ? `source: ${String(request.sourceStatus).replace(/_/g, ' ')}` : '')),
      tk.el('td', 'mono', request.primaryRevision ? request.primaryRevision.slice(0, 12) : (request.primaryBranch || '—')),
      matchCell, coverageCell, linksCell);
    reqBody.append(tr);
  }
  reqTable.append(reqBody); reqWrap.append(reqTable); requestsSection.append(reqWrap);
  wrap.append(requestsSection);

  // Evidence matrix.
  const matrixSection = tk.el('div', 'ops-section');
  matrixSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `Verification evidence (${matrix.length} records)`), tk.el('span', 'ops-small ops-muted', 'Exact revisions, trees, platforms, commands, limitations and applicability')));
  const toolbar = tk.el('div', 'ops-toolbar');
  const productSelect = tk.el('select'); productSelect.append(new Option('All products', 'all'));
  for (const product of data.releases.products) productSelect.append(new Option(product.name, product.key));
  productSelect.value = filter.product;
  productSelect.addEventListener('change', () => { filter.product = productSelect.value; paintView(view, tk); });
  const platformSelect = tk.el('select');
  for (const value of ['all', 'windows', 'linux', 'docs', 'unspecified']) platformSelect.append(new Option(value === 'all' ? 'All platforms' : PLATFORM_LABEL[value] || value, value));
  platformSelect.value = filter.platform;
  platformSelect.addEventListener('change', () => { filter.platform = platformSelect.value; paintView(view, tk); });
  const resultSelect = tk.el('select');
  for (const value of ['all', 'passed', 'failed', 'partial', 'blocked', 'unknown']) resultSelect.append(new Option(value === 'all' ? 'All results' : value, value));
  resultSelect.value = filter.result;
  resultSelect.addEventListener('change', () => { filter.result = resultSelect.value; paintView(view, tk); });
  toolbar.append(tk.el('label', '', 'Product', productSelect), tk.el('label', '', 'Platform', platformSelect), tk.el('label', '', 'Result', resultSelect));
  matrixSection.append(toolbar);
  const rows = matrix.filter((row) => (filter.product === 'all' || row.productKey === filter.product) && (filter.platform === 'all' || row.platform === filter.platform) && (filter.result === 'all' || row.result === filter.result));
  const wrapTable = tk.el('div', 'ops-table-wrap');
  const table = tk.el('table', 'ops-table');
  table.append(tk.el('thead', '', tk.el('tr', '', ...['Product / platform', 'Result', 'Verification', 'Revision / tree', 'Role', 'Verified at', 'Applicability', 'Links'].map((label) => tk.el('th', '', label)))));
  const tbody = tk.el('tbody');
  for (const row of rows) {
    const applicability = row.result === 'passed'
      ? (row.staleForHead === true ? tk.badge('stale for current head', 'warn') : row.staleForHead === false ? tk.badge('covers current branch head', 'ok') : tk.badge('historical / combined', 'neutral'))
      : row.result === 'failed' ? tk.badge('failed evidence (kept visible)', 'danger') : row.result === 'partial' ? tk.badge('partial evidence', 'warn') : tk.badge(row.result, RESULT_TONE[row.result] || 'neutral');
    const titleCell = tk.el('td', '');
    titleCell.append(tk.el('div', 'ops-item-title', shorten(row.title, 150)));
    if (row.scope) titleCell.append(tk.el('div', 'ops-small ops-muted', shorten(row.scope, 150)));
    const counts = row.counts?.passed != null ? `${row.counts.passed}${row.counts.total != null ? `/${row.counts.total}` : ''} passed${row.counts.failed ? ` · ${row.counts.failed} failed` : ''}${row.counts.ignored ? ` · ${row.counts.ignored} ignored` : ''}` : null;
    const details = tk.el('details', '');
    details.append(tk.el('summary', '', 'Inspect evidence & limits'));
    const detailList = tk.el('ul', 'ops-list');
    if (row.toolchain) detailList.append(tk.el('li', 'ops-item-meta', tk.el('strong', '', 'Toolchain:'), tk.el('span', '', row.toolchain)));
    if (row.os) detailList.append(tk.el('li', 'ops-item-meta', tk.el('strong', '', 'OS:'), tk.el('span', '', shorten(row.os, 160))));
    if (row.mergeParents?.length) detailList.append(tk.el('li', 'ops-item-meta', tk.el('strong', '', 'Merge parents:'), ...row.mergeParents.map((sha) => tk.el('span', 'ops-chip mono', sha.slice(0, 12)))));
    if (row.integrationCommit) detailList.append(tk.el('li', 'ops-item-meta', tk.el('strong', '', 'Integration commit:'), tk.el('span', 'mono', row.integrationCommit.slice(0, 12))));
    if (row.commands?.length) for (const command of row.commands.slice(0, 5)) detailList.append(tk.el('li', 'ops-item-summary', tk.mono(command.command), command.exit !== null ? tk.el('span', 'ops-muted', `exit ${command.exit}`) : null, command.outcome ? tk.el('span', 'ops-muted', shorten(command.outcome, 120)) : null));
    if (row.artifacts?.length) for (const artifact of row.artifacts.slice(0, 3)) detailList.append(tk.el('li', 'ops-item-summary', shorten(artifact.label, 90), tk.el('span', 'ops-chip mono', artifact.sha256.slice(0, 16))));
    if (row.limitations?.length) {
      detailList.append(tk.el('li', 'ops-item-meta', tk.el('strong', '', 'Limitations / unexecuted scope:')));
      for (const limitation of row.limitations) detailList.append(tk.el('li', 'ops-item-summary', `• ${limitation}`));
    }
    if (row.scopeDefect) detailList.append(tk.el('li', 'ops-item-summary', '⚠ Scope defect recorded in this report (parity report coverage claim); see Drift dashboard.'));
    if (!detailList.childNodes.length) detailList.append(tk.el('li', 'ops-muted', 'No extra detail fields were extracted for this record.'));
    details.append(detailList);
    if (row.excerpt) details.append(tk.el('pre', 'code-block mono', row.excerpt));
    titleCell.append(details);
    const linkCell = tk.el('td', '');
    if (row.sourceUrl) linkCell.append(safeAnchor(tk, row.sourceUrl, 'source'));
    if (row.attribution?.confidence) linkCell.append(tk.el('div', 'ops-item-meta', tk.badge(row.attribution.confidence.replace(/_/g, ' '), CONFIDENCE_TONE[row.attribution.confidence] || 'neutral')));
    for (const findingId of row.driftFindingIds || []) linkCell.append(tk.el('div', 'ops-item-meta', tk.badge(findingId, 'warn')));
    tbody.append(tk.el('tr', '',
      tk.el('td', '', tk.el('div', 'ops-item-title', row.productKey || '—'), tk.badge(PLATFORM_LABEL[row.platform] || row.platform, row.platform === 'windows' ? 'info' : 'neutral')),
      tk.el('td', '', tk.badge(row.result, RESULT_TONE[row.result] || 'neutral'), counts ? tk.el('div', 'ops-small mono ops-muted', counts) : null),
      titleCell,
      tk.el('td', '', tk.el('div', 'mono', row.revision ? row.revision.slice(0, 12) : '—'), row.treeSha ? tk.el('div', 'small mono ops-muted', `tree ${row.treeSha.slice(0, 12)}`) : null, row.branch ? tk.el('div', 'small mono ops-muted', shorten(row.branch, 36)) : null),
      tk.el('td', '', row.verificationRoleKey || '—'),
      tk.el('td', '', row.occurredAt ? tk.stamp(row.occurredAt) : '—'),
      tk.el('td', '', applicability),
      linkCell));
  }
  table.append(tbody); wrapTable.append(table);
  matrixSection.append(rows.length ? wrapTable : tk.muted('No verification evidence matches the selected filters.'));
  wrap.append(matrixSection);
  return wrap;
}

async function performFindingAction(tk, findingId, action, reason = null) {
  if (state.actionBusy) return;
  state.actionBusy = true;
  try {
    await tk.request(tk.localPath(`operations/findings/${encodeURIComponent(findingId)}/${action}`), reason ? { reason } : {});
    state.dismissingId = null;
    tk.announce(`Finding ${action === 'dismiss' ? 'dismissed' : action === 'acknowledge' ? 'acknowledged' : 'reopened'}.`, '');
    await state.load?.({ force: true, silent: true });
  } catch (error) {
    tk.announce('', error?.message || `Could not ${action} finding.`);
  } finally { state.actionBusy = false; }
}

function renderDrift(tk, data, view) {
  const wrap = tk.el('div', 'stack');
  const counts = data.drift.counts;
  const summary = tk.el('div', 'ops-section');
  summary.append(tk.el('div', 'ops-section-head',
    tk.el('h2', '', 'Automated drift reconciliation'),
    tk.el('span', 'ops-small ops-muted', `Deterministic rules D01–D14 without model inference · last reconciled ${data.drift.lastReconciledAt ? tk.stamp(data.drift.lastReconciledAt) : 'never'}`)));
  const catChips = tk.el('div', 'ops-chips');
  for (const category of data.drift.categories || []) {
    const count = counts.byCategory?.[category] || 0;
    const chip = tk.el('button', `ops-chip${count ? '' : ' ops-chip-calm'}`.trim(), `${category}${count ? ` · ${count}` : ''}`);
    chip.type = 'button';
    chip.title = `Filter by ${category}`;
    chip.addEventListener('click', () => { state.findingFilter.category = state.findingFilter.category === category ? 'all' : category; state.findingFilter.state = state.findingFilter.state === 'all' ? 'all' : state.findingFilter.state; paintView(view, tk); });
    catChips.append(chip);
  }
  summary.append(catChips);
  const countsRow = tk.el('div', 'ops-product-stats');
  countsRow.append(
    tk.el('span', 'ops-pill', `Open ${counts.open || 0}`),
    tk.el('span', 'ops-pill', `Acknowledged ${counts.acknowledged || 0}`),
    tk.el('span', 'ops-pill', `Dismissed ${counts.dismissed || 0}`),
    tk.el('span', 'ops-pill', `Resolved ${counts.resolved || 0}`),
    tk.el('span', 'ops-pill', `Unresolved ${counts.unresolved || 0}`),
  );
  summary.append(countsRow);
  if (counts.byCategory && Object.keys(counts.byCategory).length) {
    const sevChips = tk.el('div', 'ops-chips');
    for (const [severity, count] of Object.entries(counts.bySeverity || {})) sevChips.append(tk.badge(`${severity}: ${count}`, severity === 'high' || severity === 'critical' ? 'danger' : severity === 'medium' ? 'warn' : 'neutral'));
    summary.append(sevChips);
  }
  wrap.append(summary);

  const filter = state.findingFilter;
  const toolbar = tk.el('div', 'ops-toolbar');
  const stateSelect = tk.el('select');
  for (const [value, label] of [['unresolved', 'Unresolved (open + acknowledged + dismissed)'], ['open', 'Open only'], ['acknowledged', 'Acknowledged'], ['dismissed', 'Dismissed'], ['resolved', 'Resolved history'], ['all', 'All states']]) stateSelect.append(new Option(label, value));
  stateSelect.value = filter.state;
  stateSelect.addEventListener('change', () => { filter.state = stateSelect.value; paintView(view, tk); });
  const categorySelect = tk.el('select'); categorySelect.append(new Option('All categories', 'all'));
  for (const category of data.drift.categories || []) categorySelect.append(new Option(category, category));
  categorySelect.value = filter.category;
  categorySelect.addEventListener('change', () => { filter.category = categorySelect.value; paintView(view, tk); });
  const severitySelect = tk.el('select'); for (const value of ['all', 'critical', 'high', 'medium', 'low', 'info']) severitySelect.append(new Option(value === 'all' ? 'All severities' : value, value));
  severitySelect.value = filter.severity;
  severitySelect.addEventListener('change', () => { filter.severity = severitySelect.value; paintView(view, tk); });
  const productSelect = tk.el('select'); productSelect.append(new Option('All products', 'all'));
  for (const product of data.releases.products) productSelect.append(new Option(product.name, product.key));
  productSelect.value = filter.product;
  productSelect.addEventListener('change', () => { filter.product = productSelect.value; paintView(view, tk); });
  toolbar.append(tk.el('label', '', 'State', stateSelect), tk.el('label', '', 'Category', categorySelect), tk.el('label', '', 'Severity', severitySelect), tk.el('label', '', 'Product', productSelect));
  wrap.append(toolbar);

  const findings = (data.drift.findings || []).filter((finding) => {
    if (filter.state === 'unresolved' && finding.state === 'resolved') return false;
    if (filter.state !== 'unresolved' && filter.state !== 'all' && finding.state !== filter.state) return false;
    if (filter.category !== 'all' && finding.category !== filter.category) return false;
    if (filter.severity !== 'all' && finding.severity !== filter.severity) return false;
    if (filter.product !== 'all' && finding.productKey !== filter.product) return false;
    return true;
  }).sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || String(b.lastReconciledAt || '').localeCompare(String(a.lastReconciledAt || '')) || a.category.localeCompare(b.category) || a.id.localeCompare(b.id));

  if (!findings.length) {
    wrap.append(tk.el('div', 'ops-empty', tk.el('h3', '', 'No drift findings match these filters'), tk.muted(filter.state === 'unresolved' ? 'No unresolved findings were detected. Check the Data completeness panel above; if any source is stale, the absence of findings is not a healthy signal.' : 'Adjust the filters to inspect acknowledged, dismissed or resolved findings.')));
    return wrap;
  }
  for (const finding of findings) {
    const card = tk.el('article', 'ops-finding');
    card.dataset.severity = finding.severity;
    card.dataset.state = finding.state;
    const head = tk.el('div', 'ops-finding-head');
    const titleBox = tk.el('div', 'ops-finding-title');
    const meta = tk.el('div', 'ops-finding-meta');
    meta.append(
      tk.badge(finding.category, 'neutral'), tk.badge(finding.severity, finding.severity === 'high' || finding.severity === 'critical' ? 'danger' : finding.severity === 'medium' ? 'warn' : 'neutral'),
      tk.badge(finding.state, STATE_TONE[finding.state] || 'neutral'),
      tk.badge(`confidence: ${(finding.confidence || 'unknown').replace(/_/g, ' ')}`, CONFIDENCE_TONE[finding.confidence] || 'neutral'),
      tk.el('span', 'ops-chip mono', finding.id),
      finding.productName ? tk.badge(finding.productName, 'info') : null,
      finding.humanIntervention ? tk.badge('human intervention required', 'warn') : null);
    titleBox.append(tk.el('h3', '', finding.title), meta);
    head.append(titleBox);
    card.append(head);

    const body = tk.el('div', 'ops-finding-body');
    body.append(tk.el('p', '', finding.summary));
    if (finding.confidenceRationale) body.append(tk.el('p', 'ops-small ops-muted', `Confidence rationale: ${finding.confidenceRationale}`));
    const kv = tk.el('dl', 'ops-kv');
    const add = (label, value) => { if (!value) return; kv.append(tk.el('dt', '', label), tk.el('dd', '', value)); };
    add('Responsible role', finding.responsibleRoleName || finding.responsibleRoleKey || 'Unknown / unassigned');
    add('First observed', finding.firstObservedAt ? tk.stamp(finding.firstObservedAt) : null);
    add('Last reconciled', finding.lastReconciledAt ? tk.stamp(finding.lastReconciledAt) : null);
    if (finding.reopenedCount) add('Reopened', `${finding.reopenedCount} time(s)${finding.reopenedAt ? ` · last ${tk.stamp(finding.reopenedAt)}` : ''}`);
    if (finding.stateReason) add('State reason', finding.stateReason);
    body.append(kv);

    if (finding.evidence?.length) {
      const evTitle = tk.el('strong', '', 'Supporting evidence');
      const list = tk.el('ul', 'ops-evidence-list');
      for (const item of finding.evidence) {
        const li = tk.el('li', '');
        if (item.url) li.append(safeAnchor(tk, item.url, item.label || item.url));
        else li.append(tk.el('span', '', item.label || 'evidence'));
        if (item.revision) li.append(' ', tk.el('span', 'ops-chip mono', String(item.revision).slice(0, 12)));
        if (item.observedAt) li.append(' ', tk.el('span', 'ops-small ops-muted', tk.stamp(item.observedAt)));
        if (item.excerpt) li.append(tk.el('div', 'ops-small ops-muted', shorten(item.excerpt, 220)));
        list.append(li);
      }
      body.append(evTitle, list);
    }
    if (finding.revisions?.length) {
      const chips = tk.el('div', 'ops-chips');
      chips.append(tk.el('span', 'label-caps', 'Revisions'));
      for (const rev of finding.revisions) {
        if (rev.sha || rev.treeSha) chips.append(tk.el('span', 'ops-chip mono', `${rev.role ? `${rev.role}: ` : ''}${rev.sha ? rev.sha.slice(0, 12) : ''}${rev.treeSha ? ` tree ${rev.treeSha.slice(0, 10)}` : ''}${rev.branch ? ` @ ${shorten(rev.branch, 30)}` : ''}`));
      }
      body.append(chips);
    }
    const closure = tk.el('div', 'ops-closure');
    closure.append(
      tk.el('div', '', tk.el('strong', '', 'Suggested resolution: '), finding.suggestedResolution || 'Review evidence and reconcile records.'),
      tk.el('div', '', tk.el('strong', '', 'Closure condition: '), finding.closureCondition || 'Condition no longer observed with fresh sources.'));
    body.append(closure);

    if (finding.history?.length) {
      const details = tk.el('details', 'ops-disclosure');
      details.append(tk.el('summary', '', `Finding lifecycle history (${finding.history.length})`));
      const hist = tk.el('ul', 'ops-history');
      for (const event of finding.history) hist.append(tk.el('li', '', tk.badge(event.kind, event.kind === 'resolved' ? 'ok' : event.kind === 'reopened' || event.kind === 'detected' ? 'warn' : 'neutral'), tk.el('span', '', tk.stamp(event.at)), tk.el('span', 'ops-muted', event.note || '')));
      details.append(hist);
      body.append(details);
    }
    if (finding.raw && Object.keys(finding.raw).length) {
      const details = tk.el('details', 'ops-disclosure');
      details.append(tk.el('summary', '', 'Inspect reconciliation inputs'), tk.el('pre', 'code-block mono', JSON.stringify(finding.raw, null, 2)));
      body.append(details);
    }
    card.append(body);

    const actions = tk.el('div', 'ops-link-row');
    if (finding.state === 'open' || finding.state === 'acknowledged') {
      if (finding.state !== 'acknowledged') actions.append(tk.btn('Acknowledge', () => { void performFindingAction(tk, finding.id, 'acknowledge'); }, 'btn-sm'));
      actions.append(tk.btn('Dismiss with reason', () => { state.dismissingId = state.dismissingId === finding.id ? null : finding.id; paintView(view, tk); }, 'btn-sm'));
    }
    if (finding.state === 'acknowledged' || finding.state === 'dismissed' || finding.state === 'resolved') {
      actions.append(tk.btn('Reopen', () => { void performFindingAction(tk, finding.id, 'reopen', 'reopened for review from operations dashboard'); }, 'btn-sm'));
    }
    if (actions.childNodes.length) card.append(actions);
    if (state.dismissingId === finding.id) {
      const form = tk.el('div', 'ops-form-inline');
      const label = tk.el('label', '', 'Dismissal reason (required; stored with the finding lifecycle)');
      const textarea = tk.el('textarea');
      textarea.maxLength = 2000; textarea.placeholder = 'Explain why this finding is not actionable or is a false positive in this context.';
      label.append(textarea);
      const row = tk.el('div', 'ops-link-row');
      const save = tk.btn('Confirm dismissal', () => {
        const reason = textarea.value.trim();
        if (reason.length < 3) { tk.announce('', 'Dismissal requires a short reason.'); return; }
        void performFindingAction(tk, finding.id, 'dismiss', reason);
      }, 'btn-sm btn-warn');
      const cancel = tk.btn('Cancel', () => { state.dismissingId = null; paintView(view, tk); }, 'btn-sm btn-quiet');
      row.append(save, cancel);
      form.append(label, row);
      card.append(form);
    }
    wrap.append(card);
  }
  return wrap;
}

function renderGateTable(tk, title, gates, { empty = 'None recorded.', showRequired = false } = {}) {
  const section = tk.el('div', 'stack-xs');
  section.append(tk.el('h4', '', `${title} (${gates.length})`));
  if (!gates.length) { section.append(tk.el('p', 'ops-muted', empty)); return section; }
  const wrap = tk.el('div', 'ops-table-wrap');
  const table = tk.el('table', 'ops-table');
  table.append(tk.el('thead', '', tk.el('tr', '', ...['Item', 'Status', 'Owner', 'Details', 'Drift / evidence'].map((label) => tk.el('th', '', label)))));
  const tbody = tk.el('tbody');
  for (const gate of gates) {
    const tone = ['passed', 'closed', 'done', 'resolved'].includes(gate.status) ? 'ok' : gate.status === 'blocked' || gate.status === 'failed' ? 'danger' : 'warn';
    const itemCell = tk.el('td', '');
    itemCell.append(tk.el('div', 'ops-item-title', shorten(gate.title, 180)), tk.el('div', 'ops-item-meta', tk.el('span', 'ops-chip mono', gate.id), gate.gateType ? tk.badge(gate.gateType.replace(/_/g, ' '), 'neutral') : null));
    const detailCell = tk.el('td', '');
    if (gate.impact) detailCell.append(tk.el('div', 'ops-item-summary', shorten(gate.impact, 180)));
    if (gate.resolution && gate.resolution !== gate.impact) detailCell.append(tk.el('div', 'ops-small ops-muted', `Resolution: ${shorten(gate.resolution, 180)}`));
    if (gate.requiredVerification) detailCell.append(tk.el('div', 'ops-small', `Required: ${shorten(gate.requiredVerification, 200)}`));
    if (gate.recommended_resolution && gate.recommended_resolution !== gate.resolution) detailCell.append(tk.el('div', 'ops-small ops-muted', `Next: ${shorten(gate.recommended_resolution, 180)}`));
    const linksCell = tk.el('td', '');
    if (gate.matchedVerification) {
      const match = gate.matchedVerification;
      linksCell.append(tk.el('div', 'ops-item-meta', tk.badge(`matching evidence: ${match.result} · ${match.platform}`, RESULT_TONE[match.result] || 'neutral'), match.counts?.passed != null ? tk.el('span', 'mono', `${match.counts.passed}${match.counts.total != null ? `/${match.counts.total}` : ''} passed`) : null));
      if (match.sourceUrl) linksCell.append(tk.el('div', 'ops-item-meta', safeAnchor(tk, match.sourceUrl, shorten(match.title, 90))));
    }
    for (const id of gate.driftFindingIds || []) linksCell.append(tk.el('div', 'ops-item-meta', tk.badge(id, 'warn')));
    if (gate.docUrl) linksCell.append(tk.el('div', 'ops-item-meta', safeAnchor(tk, gate.docUrl, 'readiness source')));
    for (const ev of (gate.evidence || []).slice(0, 2)) if (ev.url) linksCell.append(tk.el('div', 'ops-item-meta', safeAnchor(tk, ev.url, shorten(ev.label || 'evidence', 70))));
    tbody.append(tk.el('tr', '', itemCell, tk.el('td', '', tk.badge(String(gate.status || 'unknown').replace(/_/g, ' '), tone)), tk.el('td', '', gate.ownerLabel || gate.ownerRoleKey || 'Unassigned'), detailCell, linksCell));
  }
  table.append(tbody); wrap.append(table); section.append(wrap);
  return section;
}

function renderReleases(tk, data, view) {
  const wrap = tk.el('div', 'stack');
  const release = data.releases.release;
  if (release) {
    const banner = tk.el('div', 'ops-section');
    banner.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `Release readiness — ${release.version || 'current'}`), tk.el('span', 'ops-small ops-muted', release.generatedAt ? `manifest generated ${tk.stamp(release.generatedAt)}` : '')));
    const meta = tk.el('div', 'ops-product-stats');
    meta.append(
      tk.el('span', 'ops-pill', `Status: ${release.status || 'unknown'}`),
      tk.el('span', 'ops-pill', `Declared candidate: ${release.candidateSourceRevision ? release.candidateSourceRevision.slice(0, 12) : 'not selected'}`),
      tk.el('span', 'ops-pill', `Tree: ${release.candidateTree ? release.candidateTree.slice(0, 12) : 'not declared'}`),
      tk.el('span', 'ops-pill', `Intended frontend: ${shorten(release.intendedFrontend || 'pending decision', 100)}`),
      tk.el('span', 'ops-pill', `Baseline ${release.baselineVersion || '—'} @ ${release.baselineRevision ? release.baselineRevision.slice(0, 10) : '—'}`));
    banner.append(meta);
    if (release.noRcSelected) banner.append(tk.el('p', 'ops-small ops-muted', 'The ownership map explicitly states no release candidate is selected. Rizzforge reports each product independently and does not compute a combined completion percentage.'));
    if (release.docUrl) banner.append(tk.el('div', 'ops-link-row', safeAnchor(tk, release.docUrl, 'Open readiness manifest')));
    wrap.append(banner);
  }
  const products = data.releases.products || [];
  if (products.length > 1) {
    const filterBar = tk.el('div', 'ops-toolbar');
    const select = tk.el('select');
    select.append(new Option('All products (separate panels)', 'all'));
    for (const product of products) select.append(new Option(product.name, product.key));
    select.value = state.releaseProduct;
    select.addEventListener('change', () => { state.releaseProduct = select.value; paintView(view, tk); });
    filterBar.append(tk.el('label', '', 'Product', select));
    wrap.append(filterBar);
  }
  for (const product of products.filter((item) => state.releaseProduct === 'all' || item.key === state.releaseProduct)) {
    const section = tk.el('div', 'ops-section');
    const head = tk.el('div', 'ops-section-head');
    const title = tk.el('h2', '', `${product.name}`, tk.badge(product.independent ? 'independent product' : `v${product.version || '?'}`, product.independent ? 'info' : 'neutral'));
    const chips = tk.el('div', 'ops-product-stats');
    chips.append(
      tk.el('span', 'ops-pill', `readiness: ${String(product.readinessStatus || 'unknown').replace(/_/g, ' ')}`),
      tk.el('span', 'ops-pill', `${product.counts.openGates} open gate(s)`),
      tk.el('span', 'ops-pill', `${product.counts.passedGates} passed gate(s)`),
      product.independent ? tk.el('span', 'ops-pill', `release dependency: ${product.releaseDependency ? 'included' : 'not in RizzDAW 0.9.1'}`) : tk.el('span', 'ops-pill', `candidate: ${product.candidateRevision ? product.candidateRevision.slice(0, 10) : 'not selected'}`));
    head.append(title, chips);
    section.append(head);
    if (product.independenceNote) section.append(tk.el('div', 'ops-banner info', tk.el('div', 'ops-banner-body', tk.el('strong', '', 'Independent product readiness'), tk.el('span', '', product.independenceNote))));
    if (product.intendedFrontend) section.append(tk.el('p', 'ops-small', `Intended frontend / selection note: ${product.intendedFrontend}`));
    section.append(renderGateTable(tk, 'Release blockers', product.blockers));
    section.append(renderGateTable(tk, 'Verification requirements', product.requirements));
    section.append(renderGateTable(tk, 'Known defects', product.knownDefects));
    section.append(renderGateTable(tk, 'Manual / hardware / interactive work', product.manualWork, { empty: 'No separate manual/hardware items extracted.' }));
    if (product.artifacts.length) {
      const list = tk.el('ul', 'ops-list');
      for (const artifact of product.artifacts) list.append(tk.el('li', 'ops-list-item',
        tk.el('div', 'ops-item-meta', tk.badge(artifact.status || 'unknown', artifact.status === 'passed' ? 'ok' : artifact.status === 'pending' ? 'warn' : 'neutral'), tk.el('span', 'ops-item-title', artifact.title || artifact.id)),
        tk.el('div', 'ops-item-meta', tk.el('span', 'ops-chip mono', artifact.sha256 ? artifact.sha256.slice(0, 24) : 'sha256 not yet published'), ...(artifact.evidence || []).slice(0, 2).map((ev) => ev.url ? safeAnchor(tk, ev.url, shorten(ev.label || 'evidence', 60)) : tk.el('span', '', ev.label || 'evidence')))));
      section.append(tk.el('div', 'stack-xs', tk.el('h4', '', `Artifacts & checksums (${product.artifacts.length})`), list));
    }
    if (product.sourceInputs.length) {
      const wrapTable = tk.el('div', 'ops-table-wrap');
      const table = tk.el('table', 'ops-table');
      table.append(tk.el('thead', '', tk.el('tr', '', ...['Source input', 'Status', 'Owner', 'Branch / revision', 'Include decision'].map((label) => tk.el('th', '', label)))));
      const tbody = tk.el('tbody');
      for (const input of product.sourceInputs) tbody.append(tk.el('tr', '',
        tk.el('td', '', shorten(input.title || input.id, 140)),
        tk.el('td', '', tk.badge(String(input.status || 'unknown').replace(/_/g, ' '), input.status === 'passed' ? 'ok' : input.status === 'in_progress' ? 'warn' : 'neutral')),
        tk.el('td', '', input.ownerLabel || input.ownerRoleKey || '—'),
        tk.el('td', 'mono', `${input.branch || '—'} @ ${input.revision ? input.revision.slice(0, 10) : '—'}`),
        tk.el('td', '', shorten(input.includeDecision || '—', 150))));
      table.append(tbody); wrapTable.append(table);
      section.append(tk.el('div', 'stack-xs', tk.el('h4', '', `Source inputs (${product.sourceInputs.length})`), wrapTable));
    }
    if (product.deferredFeatures.length) {
      const list = tk.el('ul', 'ops-list');
      for (const feature of product.deferredFeatures) list.append(tk.el('li', 'ops-list-item',
        tk.el('div', 'ops-item-meta', tk.badge(String(feature.status || 'deferred').replace(/_/g, ' '), 'neutral'), tk.el('span', 'ops-item-title', feature.title || feature.id)),
        tk.el('div', 'ops-item-summary', feature.reason || '')));
      section.append(tk.el('div', 'stack-xs', tk.el('h4', '', `Explicitly deferred items (${product.deferredFeatures.length})`), list));
    }
    if (product.docUrl) section.append(tk.el('div', 'ops-link-row', safeAnchor(tk, product.docUrl, 'Product evidence source')));
    wrap.append(section);
  }
  return wrap;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgNode(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) if (value !== null && value !== undefined) node.setAttribute(key, String(value));
  return node;
}

const GRAPH_GROUP_ORDER = [
  'Human owner', 'Persistent agents', 'Temporary workers', 'Products', 'Shared technology',
  'Ownership boundaries', 'Open pull requests', 'Milestones', 'Active work packages',
  'Release gates & blockers', 'Drift findings', 'Advisory',
];

function renderGraph(tk, data, view) {
  const wrap = tk.el('div', 'stack');
  const graph = data.graph || { nodes: [], edges: [] };
  const groups = [...new Set(graph.nodes.map((node) => node.group))].sort((a, b) => {
    const ai = GRAPH_GROUP_ORDER.indexOf(a), bi = GRAPH_GROUP_ORDER.indexOf(b);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi) || a.localeCompare(b);
  });
  if (!Array.isArray(state.graphGroups)) state.graphGroups = [...groups];
  const activeGroups = new Set(state.graphGroups.filter((group) => groups.includes(group)));
  const toolbar = tk.el('div', 'ops-toolbar');
  const legend = tk.el('div', 'ops-chips');
  for (const group of groups) {
    const button = tk.el('button', `ops-chip ${activeGroups.has(group) ? '' : 'ops-chip-calm'}`.trim(), `${group} (${graph.nodes.filter((node) => node.group === group).length})`);
    button.type = 'button';
    button.setAttribute('aria-pressed', activeGroups.has(group) ? 'true' : 'false');
    button.addEventListener('click', () => {
      if (activeGroups.has(group)) activeGroups.delete(group); else activeGroups.add(group);
      state.graphGroups = groups.filter((item) => activeGroups.has(item));
      paintView(view, tk);
    });
    legend.append(button);
  }
  toolbar.append(tk.el('span', 'label-caps', 'Show/hide groups'), legend);
  const showAll = tk.btn('Show all groups', () => { state.graphGroups = [...groups]; paintView(view, tk); }, 'btn-sm btn-quiet');
  toolbar.append(showAll);
  wrap.append(toolbar);

  const visibleNodes = graph.nodes.filter((node) => activeGroups.has(node.group));
  const visibleIds = new Set(visibleNodes.map((node) => node.id));
  const visibleEdges = graph.edges.filter((edge) => visibleIds.has(edge.from) && visibleIds.has(edge.to));
  if (!visibleNodes.length) {
    wrap.append(tk.el('div', 'ops-empty', tk.el('h3', '', 'No graph nodes selected'), tk.muted('Enable at least one group above to visualize relationships.')));
    return wrap;
  }
  const layout = tk.el('div', 'ops-graph-wrap');
  const canvas = tk.el('div', 'ops-graph-canvas');
  const side = tk.el('aside', 'ops-graph-side');
  side.setAttribute('aria-label', 'Graph node details');
  const NODE_W = 172, NODE_H = 44, COL_GAP = 200, ROW_GAP = 58, PAD = 24;
  const columnGroups = groups.filter((group) => activeGroups.has(group));
  const columns = new Map();
  for (const group of columnGroups) columns.set(group, visibleNodes.filter((node) => node.group === group).sort((a, b) => String(a.label || '').localeCompare(String(b.label || ''))));
  const positions = new Map();
  let maxRows = 0;
  columnGroups.forEach((group, colIndex) => {
    const nodes = columns.get(group);
    maxRows = Math.max(maxRows, nodes.length);
    nodes.forEach((node, rowIndex) => {
      positions.set(node.id, { x: PAD + colIndex * COL_GAP, y: PAD + rowIndex * ROW_GAP, group, colIndex, rowIndex });
    });
  });
  const width = Math.max(600, PAD * 2 + columnGroups.length * COL_GAP - (COL_GAP - NODE_W));
  const height = Math.max(240, PAD * 2 + maxRows * ROW_GAP);
  const svg = svgNode('svg', { viewBox: `0 0 ${width} ${height}`, width, height, role: 'img', 'aria-label': 'Dependency and relationship graph of agents, products, work and verification' });
  const edgeLayer = svgNode('g', { 'aria-hidden': 'true' });
  for (const edge of visibleEdges) {
    const from = positions.get(edge.from), to = positions.get(edge.to);
    if (!from || !to) continue;
    const x1 = from.x + NODE_W, y1 = from.y + NODE_H / 2;
    const x2 = to.x, y2 = to.y + NODE_H / 2;
    const bend = Math.max(34, Math.abs(x2 - x1) * 0.45);
    const d = x2 >= x1
      ? `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`
      : `M ${x1} ${y1} C ${x1 + bend} ${y1}, ${x2 - bend} ${y2}, ${x2} ${y2}`;
    edgeLayer.append(svgNode('path', { d, class: `ops-graph-edge ${String(edge.type || '').replace(/[^a-z_]/gi, '')}` }));
  }
  svg.append(edgeLayer);
  const nodeLayer = svgNode('g', {});
  for (const node of visibleNodes) {
    const pos = positions.get(node.id);
    const group = svgNode('g', { class: 'ops-graph-node', 'data-type': node.type || 'node', transform: `translate(${pos.x},${pos.y})`, tabindex: '0', role: 'button', 'aria-pressed': state.selectedNodeId === node.id ? 'true' : 'false', 'aria-label': `${node.label} — ${node.sublabel || node.type}` });
    const title = svgNode('title', {});
    title.textContent = `${node.label}\n${node.sublabel || ''}\n${node.group}${node.status ? ` · ${node.status}` : ''}`;
    group.append(title);
    group.append(svgNode('rect', { x: 0, y: 0, width: NODE_W, height: NODE_H, rx: 6, ry: 6 }));
    const label = svgNode('text', { x: 8, y: 17 });
    label.textContent = shorten(node.label, 24);
    const sub = svgNode('text', { x: 8, y: 32, class: 'ops-graph-sub' });
    sub.textContent = shorten(node.sublabel || node.type || '', 31);
    group.append(label, sub);
    group.addEventListener('click', () => selectNode(node.id));
    group.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectNode(node.id); } });
    nodeLayer.append(group);
  }
  svg.append(nodeLayer);
  canvas.append(svg);

  function updateSelectionStyles() {
    for (const node of svg.querySelectorAll('.ops-graph-node')) node.setAttribute('aria-pressed', node.getAttribute('aria-pressed') === 'true' && state.selectedNodeId === null ? 'false' : (node.dataset.nodeId === state.selectedNodeId ? 'true' : 'false'));
  }
  // Track node ids on live SVG elements for selection updates.
  let nodeIndex = 0;
  for (const element of svg.querySelectorAll('.ops-graph-node')) { element.dataset.nodeId = visibleNodes[nodeIndex]?.id || ''; nodeIndex += 1; }

  function paintSide() {
    side.replaceChildren();
    const selected = visibleNodes.find((node) => node.id === state.selectedNodeId) || null;
    if (!selected) {
      side.append(tk.el('h3', '', 'Inspect the dependency graph'));
      side.append(tk.muted('Click or focus a node to see its role, status, paths and connected relationships. Filter groups above to make dense graphs navigable.'));
      const totals = tk.el('ul', 'ops-list');
      for (const group of columnGroups) totals.append(tk.el('li', 'ops-item-meta', tk.el('strong', '', group), tk.el('span', 'mono', String(columns.get(group).length))));
      side.append(totals);
      return;
    }
    const head = tk.el('div', 'stack-xs');
    head.append(tk.el('div', 'ops-item-meta', tk.badge(selected.group, 'neutral'), tk.badge(selected.status || 'observed', 'info'), selected.severity ? tk.badge(selected.severity, selected.severity === 'high' ? 'danger' : selected.severity === 'medium' ? 'warn' : 'neutral') : null));
    head.append(tk.el('h3', '', selected.label), tk.el('p', 'ops-item-meta', selected.sublabel || ''));
    side.append(head);
    const kv = tk.el('dl', 'ops-kv');
    if (selected.roleKey) kv.append(tk.el('dt', '', 'Role'), tk.el('dd', '', selected.roleKey));
    if (selected.productKey) kv.append(tk.el('dt', '', 'Product'), tk.el('dd', '', selected.productKey));
    if (selected.observedAt) kv.append(tk.el('dt', '', 'Observed'), tk.el('dd', '', tk.stamp(selected.observedAt)));
    const meta = selected.meta || {};
    for (const [key, value] of Object.entries(meta)) {
      if (value === null || value === undefined || value === '') continue;
      const shown = Array.isArray(value) ? value.join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value);
      kv.append(tk.el('dt', '', key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())), tk.el('dd', '', shorten(shown, 240)));
    }
    if (kv.childNodes.length) side.append(kv);
    const related = visibleEdges.filter((edge) => edge.from === selected.id || edge.to === selected.id);
    if (related.length) {
      const list = tk.el('ul', 'ops-list');
      for (const edge of related) {
        const otherId = edge.from === selected.id ? edge.to : edge.from;
        const other = visibleNodes.find((node) => node.id === otherId);
        if (!other) continue;
        const li = tk.el('li', 'ops-item-meta');
        const link = tk.btn(shorten(other.label, 44), () => selectNode(other.id), 'btn-sm btn-quiet');
        li.append(tk.el('span', 'ops-chip', `${edge.from === selected.id ? '→' : '←'} ${edge.type.replace(/_/g, ' ')}`), link, edge.label ? tk.el('span', 'ops-small ops-muted', edge.label) : null);
        list.append(li);
      }
      side.append(tk.el('div', 'stack-xs', tk.el('span', 'label-caps', 'Relationships'), list));
    }
    if (!related.length) side.append(tk.muted('No visible relationships in the selected groups.'));
  }
  function selectNode(id) {
    state.selectedNodeId = state.selectedNodeId === id ? null : id;
    let index = 0;
    for (const element of svg.querySelectorAll('.ops-graph-node')) {
      element.setAttribute('aria-pressed', visibleNodes[index]?.id === state.selectedNodeId ? 'true' : 'false');
      index += 1;
    }
    paintSide();
  }
  paintSide();
  layout.append(canvas, side);
  wrap.append(layout);
  wrap.append(tk.el('p', 'ops-small ops-muted', `${visibleNodes.length} nodes, ${visibleEdges.length} relationships shown. Edges represent ownership, dispatch, handoff, shared-consumer, dependency, release-gate and drift relationships.`));
  return wrap;
}

function renderDecisions(tk, data, view) {
  const wrap = tk.el('div', 'stack');
  const pending = data.decisions.pending || [];
  const all = data.decisions.all || [];
  const d11 = (data.drift.findings || []).filter((finding) => finding.category === 'D11' && finding.state !== 'resolved');
  if (d11.length) {
    const conflictBanner = tk.el('div', 'ops-banner danger');
    conflictBanner.append(tk.el('div', 'ops-banner-body',
      tk.el('strong', '', `Conflicting decisions require human review (${d11.length})`),
      tk.el('span', '', 'Two accepted or apparently authoritative instructions disagree. Rizzforge flags them without choosing one.'),
      tk.el('div', 'ops-link-row', tk.btn('Open conflicting findings in Drift', () => { state.tab = 'drift'; state.findingFilter.category = 'D11'; state.findingFilter.state = 'unresolved'; paintView(view, tk); }, 'btn-sm btn-danger'))));
    wrap.append(conflictBanner);
  }
  const pendingSection = tk.el('div', 'ops-section');
  pendingSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `Pending owner decisions (${pending.length})`), tk.el('span', 'ops-small ops-muted', 'Requests explicitly addressed to the human owner; no decision is auto-approved')));
  if (!pending.length) pendingSection.append(tk.muted('No pending owner decision requests were extracted from the imported evidence.'));
  for (const decision of pending) {
    const card = tk.el('div', 'ops-list-item');
    const meta = tk.el('div', 'ops-item-meta', tk.badge('owner decision requested', 'warn'), tk.el('span', '', decision.decidedAt || decision.requestedAt ? tk.stamp(decision.decidedAt || decision.requestedAt) : 'time unknown'), decision.roleKey ? tk.badge(decision.roleKey, 'neutral') : null);
    const title = decision.sourceUrl ? safeAnchor(tk, decision.sourceUrl, decision.title, 'ops-item-title') : tk.el('div', 'ops-item-title', decision.title);
    card.append(meta, title);
    if (decision.text) card.append(tk.el('div', 'ops-item-summary', shorten(decision.text, 420)));
    pendingSection.append(card);
  }
  wrap.append(pendingSection);

  const allSection = tk.el('div', 'ops-section');
  allSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `All observed decisions & directives (${all.length})`), tk.el('span', 'ops-small ops-muted', 'Owner directives, PR decision records and coordination directives extracted deterministically')));
  if (!all.length) allSection.append(tk.muted('No decisions were extracted yet.'));
  const list = tk.el('ul', 'ops-list');
  for (const decision of all.slice().sort((a, b) => String(b.decidedAt || b.requestedAt || '').localeCompare(String(a.decidedAt || a.requestedAt || '')))) {
    const item = tk.el('li', 'ops-list-item');
    const meta = tk.el('div', 'ops-item-meta',
      tk.badge(String(decision.kind || 'decision').replace(/_/g, ' '), decision.kind === 'owner_directive' ? 'info' : 'neutral'),
      tk.badge(decision.status || 'observed', decision.status === 'accepted' ? 'ok' : decision.status === 'requested' ? 'warn' : 'neutral'),
      decision.roleKey ? tk.badge(decision.roleKey, 'neutral') : null,
      tk.el('span', '', tk.stamp(decision.decidedAt || decision.requestedAt)),
      decision.supersedes ? tk.badge('references supersession/correction', 'info') : null);
    const title = decision.sourceUrl ? safeAnchor(tk, decision.sourceUrl, decision.title, 'ops-item-title') : tk.el('div', 'ops-item-title', decision.title);
    item.append(meta, title);
    if (decision.topics?.length) {
      const chips = tk.el('div', 'ops-chips');
      for (const topic of decision.topics) chips.append(tk.el('span', 'ops-chip', `${topic.topic}: ${topic.value}`));
      item.append(chips);
    }
    const details = tk.el('details', 'ops-disclosure');
    details.append(tk.el('summary', '', 'Decision text'), tk.el('pre', 'code-block mono', decision.text || ''));
    item.append(details);
    list.append(item);
  }
  allSection.append(list);
  wrap.append(allSection);
  return wrap;
}



