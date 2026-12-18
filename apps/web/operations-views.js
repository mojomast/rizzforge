// Renderers for lazy Operations dashboard tabs. All content is rendered with
// DOM text nodes; external URLs are opened only when they are valid http(s).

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
const cleanProse = (value) => sanitizeDisplay(String(value ?? '')
  .replace(/```[\s\S]*?```/g, ' ')
  .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
  .replace(/[*_`>#]+/g, '')
  .replace(/\s+/g, ' ')
  .trim());
const safeUrl = (value) => (typeof value === 'string' && /^https?:\/\//i.test(value) ? value : null);
const bytesLabel = (bytes) => {
  if (bytes === null || bytes === undefined) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
};
const msLabel = (value) => (value === null || value === undefined ? '—' : `${Math.round(value)} ms`);
const ageLabel = (seconds) => {
  if (seconds === null || seconds === undefined) return 'unknown';
  if (seconds < 90) return `${Math.round(seconds)}s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
};
const SEV_TONE = { critical: 'danger', high: 'danger', medium: 'warn', low: 'info', info: 'neutral' };
const STATE_TONE = { open: 'warn', acknowledged: 'info', dismissed: 'neutral', resolved: 'ok' };
const APP_TONE = {
  verified_current_candidate: 'ok', verified: 'ok', current_candidate: 'ok',
  not_verified_current_candidate: 'warn', historical_not_current_candidate: 'warn', stale: 'warn',
  failed_current_candidate: 'danger', failed: 'danger', partial_current_candidate: 'warn', partial: 'warn',
  independent_product_evidence: 'info', verified_independent: 'ok',
};

function extLink(tk, url, label, cls = '') {
  const href = safeUrl(url);
  if (!href) return tk.el('span', cls, label);
  const a = tk.el('a', cls, label);
  a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer';
  return a;
}

function appendSafe(node, ...children) { node.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false)); return node; }

function evidenceInline(tk, evidence, limit = 3) {
  const wrap = tk.el('div', 'ops-link-row');
  let shown = 0;
  for (const item of evidence || []) {
    if (shown >= limit) break;
    const url = safeUrl(item.url);
    if (!url) continue;
    wrap.append(extLink(tk, url, item.label || item.type || 'Evidence source', 'ops-small'));
    shown += 1;
  }
  if (!shown) wrap.append(tk.el('span', 'ops-small ops-muted', 'No linked evidence URL recorded.'));
  return wrap;
}

function detailsBox(tk, state, key, summary, ...children) {
  const details = tk.el('details', 'ops-disclosure');
  if (state.expanded?.has(key)) details.open = true;
  details.dataset.expandKey = key;
  details.append(tk.el('summary', '', summary), ...children);
  return details;
}

function kv(tk, rows) {
  const dl = tk.el('dl', 'ops-kv');
  for (const [key, value, raw = false] of rows) {
    if (value === null || value === undefined || value === '') continue;
    dl.append(tk.el('dt', '', key), tk.el('dd', '', raw ? value : txt(value)));
  }
  return dl;
}

function region(tk, key, sig, className, ...children) {
  const node = tk.el('section', className);
  node.dataset.region = key;
  node.dataset.sig = String(sig);
  node.append(...children);
  return node;
}

function productCard(tk, product, state, actions) {
  const card = tk.el('article', `ops-product-card${product.independent ? ' independent' : ''}`);
  card.dataset.product = product.key;
  const head = tk.el('div', 'ops-product-head');
  const titleBox = tk.el('div', 'ops-product-title');
  titleBox.append(tk.el('h3', '', product.name, tk.badge(product.independent ? 'Independent product' : `${product.version ? `v${product.version} ` : ''}primary release`, product.independent ? 'info' : 'neutral')));
  titleBox.append(tk.el('span', 'ops-small ops-muted', `Version ${txt(product.version)} · ${txt(product.docUrl ? 'Readiness document linked' : 'No readiness document URL')}`));
  head.append(titleBox);
  head.append(tk.badge(product.reconciled?.releaseReady ? 'Reconciled: release-ready' : product.reconciled?.releaseReady === false ? 'Reconciled: not release-ready' : 'Reconciled: unknown', product.reconciled?.releaseReady ? 'ok' : 'warn'));
  card.append(head);
  if (product.independent) card.append(tk.el('p', 'ops-small ops-muted', `${product.name} is tracked independently. Primary-product frontend/candidate metadata is never applied to this product.`));

  const grid = tk.el('div', 'ops-state-grid');
  // Documented state
  const doc = tk.el('div', 'ops-state ops-state-documented');
  doc.append(tk.el('span', 'ops-state-label', 'Documented state'), tk.el('span', 'ops-small ops-muted', `${txt(product.documented?.source)} · ${product.documented?.generatedAt ? tk.stamp(product.documented.generatedAt) : 'time unknown'}`));
  doc.append(kv(tk, [
    ['Status', product.documented?.status],
    ['Version', product.documented?.version],
    ['Candidate', product.documented?.candidateRevision ? short(product.documented.candidateRevision, 16) : (product.independent ? 'Not applicable (independent)' : 'No candidate selected')],
    ['Frontend', product.independent ? 'Not applicable (independent)' : txt(product.documented?.intendedFrontend, 'Not recorded')],
    ['Documented gates', `${txt(product.documented?.openGateCount, '0')} open`],
  ]));
  if (product.documented?.sourceUrl) doc.append(evidenceInline(tk, [{ label: 'Readiness source', url: product.documented.sourceUrl }], 1));
  grid.append(doc);

  // Latest observed state
  const obs = tk.el('div', 'ops-state ops-state-observed');
  obs.append(tk.el('span', 'ops-state-label', 'Latest observed state'), tk.el('span', 'ops-small ops-muted', txt(product.latestObserved?.source)));
  obs.append(kv(tk, [
    ['Candidate', product.independent ? 'Not applicable (independent)' : (product.latestObserved?.candidateRevision ? short(product.latestObserved.candidateRevision, 16) : 'None observed')],
    ['Frontend', product.independent ? 'Not applicable (independent)' : txt(product.latestObserved?.intendedFrontend, 'Not recorded')],
    ['Declared', product.latestObserved?.declaredAt ? `${tk.stamp(product.latestObserved.declaredAt)} · ${txt(product.latestObserved.declaredByRoleName || product.latestObserved.declaredByRoleKey, 'role unknown')}` : null],
    ['Branch', product.latestObserved?.branch ? `${product.latestObserved.branch}${product.latestObserved.branchHead ? ` · head ${short(product.latestObserved.branchHead, 12)}` : ''}` : null],
    ['Version bump', product.latestObserved?.versionBumped === true ? 'in candidate' : product.latestObserved?.versionBumped === false ? 'not observed' : null],
    ['Windows gate', product.latestObserved?.verification?.windows?.label || (product.independent ? product.latestVerification?.windowsLabel : null)],
    ['Observed at', product.latestObserved?.declaredAt ? tk.stamp(product.latestObserved.declaredAt) : null],
  ]));
  if (product.latestObserved?.sourceUrl) obs.append(evidenceInline(tk, [{ label: 'Candidate/evidence source', url: product.latestObserved.sourceUrl }], 1));
  grid.append(obs);

  // Reconciled state
  const rec = tk.el('div', `ops-state ops-state-reconciled${product.reconciled?.releaseReady ? ' is-ready' : ''}`);
  rec.append(tk.el('span', 'ops-state-label', 'Reconciled operational state'), tk.el('p', 'ops-item-summary', txt(product.reconciled?.headline)));
  const discrepancies = product.reconciled?.discrepancies || [];
  if (discrepancies.length) {
    const list = tk.el('ul', 'ops-discrepancy-list');
    for (const discrepancy of discrepancies) {
      const li = tk.el('li', `ops-discrepancy tone-${discrepancy.tone || 'warn'}`);
      li.append(tk.el('strong', '', txt(discrepancy.title)));
      if (discrepancy.detail) li.append(tk.el('span', 'ops-small ops-muted', discrepancy.detail));
      const links = tk.el('div', 'ops-link-row');
      if (discrepancy.findingId) links.append(tk.btn('Open finding', () => actions.openFinding(discrepancy.findingId), 'btn-sm btn-quiet'));
      if (discrepancy.findingId) links.append(tk.btn('Investigate', () => actions.openInvestigation(discrepancy.findingId), 'btn-sm btn-quiet'));
      if (discrepancy.evidenceUrl) links.append(extLink(tk, discrepancy.evidenceUrl, 'Evidence', 'ops-small'));
      if (links.childElementCount) li.append(links);
      list.append(li);
    }
    rec.append(tk.el('h4', 'label-caps', `Conflicts / evidence caveats (${product.reconciled?.discrepancyTotal ?? discrepancies.length})`), list);
    if ((product.reconciled?.discrepancyTotal ?? discrepancies.length) > discrepancies.length) rec.append(tk.el('p', 'ops-small ops-muted', `${product.reconciled.discrepancyTotal - discrepancies.length} additional conflict(s) are listed in Releases and Drift.`));
  }
  if (product.reconciled?.notes?.length) {
    const notes = tk.el('ul', 'ops-note-list');
    for (const note of product.reconciled.notes) notes.append(tk.el('li', 'ops-small', note));
    rec.append(tk.el('h4', 'label-caps', 'Operational notes'), notes);
  }
  if (product.reconciled?.nextStep) rec.append(tk.el('p', 'ops-small', tk.el('strong', '', 'Next step: '), product.reconciled.nextStep));
  if (product.reconciled?.currentCandidateVerification) {
    const ccv = product.reconciled.currentCandidateVerification;
    rec.append(tk.el('div', 'ops-ccv', tk.badge(txt(ccv.label), ccv.status === 'verified' ? 'ok' : ccv.status === 'failed' ? 'danger' : ccv.status === 'not_applicable' ? 'neutral' : 'warn'), tk.el('span', 'ops-small ops-muted', txt(ccv.detail))));
  }
  grid.append(rec);
  card.append(grid);
  const actionsRow = tk.el('div', 'ops-link-row');
  actionsRow.append(tk.btn(product.independent ? `Open ${product.name} readiness details` : `Open ${product.name} release details`, () => { state.releaseProduct = product.key; actions.navigate('releases'); }, 'btn-sm'));
  if (!product.independent) actionsRow.append(tk.btn('Verification evidence', () => actions.navigate('verification'), 'btn-sm btn-quiet'));
  const findingCount = product.driftFindingCount ?? product.driftFindingIds?.length ?? 0;
  if (findingCount) actionsRow.append(tk.btn(`Open findings (${findingCount})`, () => actions.navigate('drift'), 'btn-sm btn-quiet'));
  card.append(actionsRow);
  return card;
}

export function renderOverviewTab(tk, { data, state, actions }) {
  const root = tk.el('div', 'ops-tab-panel ops-overview');
  if (!data?.configured) {
    root.append(tk.el('div', 'ops-empty', 'Operations is not configured for this project.'));
    return root;
  }
  const counts = data.counts || {};
  const desktop = (data.products || []).find((product) => product.independent !== true) || null;
  const releaseState = data.release?.reconciledState || desktop?.reconciled || null;
  const q = data.ownerQuestions || {};

  // 1. Hero / answers
  const hero = tk.el('div', 'ops-hero');
  const heroTop = tk.el('div', 'ops-hero-head');
  heroTop.append(
    tk.el('div', 'stack-xs',
      tk.el('span', 'label-caps', 'Owner answer · current operational state'),
      tk.el('h2', '', releaseState?.releaseReady ? 'Reconciled state supports release readiness' : 'Not release-ready — action required'),
      tk.el('p', 'ops-subtitle', releaseState?.headline || 'No reconciled release state is available yet.')),
    tk.el('div', 'ops-link-row',
      tk.btn('Release details', () => actions.navigate('releases'), 'btn-sm btn-primary'),
      tk.btn('Investigate blockers', () => actions.navigate('drift'), 'btn-sm'),
      tk.btn('Dependency graph', () => actions.navigate('graph'), 'btn-sm btn-quiet')),
  );
  hero.append(heroTop);
  const kpis = tk.el('div', 'ops-kpis');
  const kpi = (value, label, sub, tab, tone = '') => {
    const card = tk.el('button', `ops-kpi${tone ? ` tone-${tone}` : ''}`);
    card.type = 'button'; card.dataset.clickable = 'true';
    card.append(tk.el('span', 'ops-kpi-value', txt(value)), tk.el('span', 'ops-kpi-label', label), tk.el('span', 'ops-kpi-sub', txt(sub)));
    card.addEventListener('click', () => actions.navigate(tab));
    return card;
  };
  const ccv = data.currentCandidateVerification || desktop?.reconciled?.currentCandidateVerification || {};
  const candidateRevision = desktop?.reconciled?.candidateRevision || desktop?.latestObserved?.candidateRevision || desktop?.documented?.candidateRevision || null;
  const candidateTree = desktop?.reconciled?.candidateTree || desktop?.latestObserved?.candidateTree || desktop?.documented?.candidateTree || null;
  kpis.append(
    kpi(counts.incidentsTotal ?? 0, 'Open incidents', `${counts.unresolvedFindings ?? 0} finding record(s) grouped`, 'drift', (counts.incidentsTotal || 0) > 0 ? 'warn' : 'ok'),
    kpi(counts.pendingOwnerDecisions ?? 0, 'Needs your decision', (data.ownerDecisions || []).some((item) => item.derived) ? 'Licensing policy pending' : 'Owner decision register', 'decisions', (counts.pendingOwnerDecisions || 0) > 0 ? 'danger' : 'ok'),
    kpi(ccv.status === 'verified' ? 'Verified' : ccv.status === 'not_verified' ? 'Not verified' : txt(ccv.status, 'Unknown'), 'Current-candidate verification', candidateRevision ? `${short(candidateRevision, 12)} / tree ${short(candidateTree, 12)}` : 'No declared candidate', 'verification', ccv.status === 'verified' ? 'ok' : 'warn'),
    kpi(desktop?.reconciled?.openGateCount ?? 0, 'Open documented gates', 'Readiness manifest records', 'releases', (desktop?.reconciled?.openGateCount || 0) > 0 ? 'warn' : 'ok'),
    kpi(counts.persistentAgents ?? 0, 'Persistent agents', `${counts.stalledAgentsObserved ?? 0} stale observed / ${counts.temporaryWorkers ?? 0} temp workers`, 'agents', 'info'),
  );
  hero.append(kpis);
  root.append(region(tk, 'hero', JSON.stringify([counts, releaseState?.headline, ccv.status, desktop?.reconciled?.openGateCount]), 'ops-region', hero));

  // 2. What changed since last visit
  const changed = q.whatChanged || {};
  const changes = tk.el('div', 'ops-section');
  changes.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'What changed since your last visit?'), tk.btn('Full timeline', () => actions.navigate('timeline'), 'btn-sm btn-quiet')));
  if (changed.available) {
    changes.append(tk.el('div', 'ops-change-strip',
      tk.badge(`${changed.newEvents ?? 0} new event(s)`, (changed.newEvents || 0) > 0 ? 'info' : 'neutral'),
      tk.badge(`${changed.findingChanges ?? 0} finding change(s)`, (changed.findingChanges || 0) > 0 ? 'warn' : 'neutral'),
      tk.badge(`${changed.newFindings ?? 0} new finding(s)`, (changed.newFindings || 0) > 0 ? 'warn' : 'neutral'),
      tk.el('span', 'ops-small ops-muted', `Since your previous visit ${tk.stamp(changed.since)}`)));
    const events = changed.events || [];
    if (events.length) changes.append(eventList(tk, events, 6));
    else changes.append(tk.el('p', 'ops-muted', 'No new observed events or finding lifecycle changes since your previous visit.'));
  } else {
    changes.append(tk.el('p', 'ops-muted', txt(changed.note, 'No previous visit recorded. Showing the most recent observed changes.')));
    changes.append(eventList(tk, changed.events || data.recentChanges || [], 5));
  }
  root.append(region(tk, 'changes', JSON.stringify([changed.available, changed.newEvents, changed.findingChanges, changed.newFindings, (changed.events || []).map((event) => event.id)]), 'ops-region', changes));

  // 3. Owner decisions
  const decisions = tk.el('div', 'ops-section ops-decisions-needed');
  decisions.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'What needs your decision?'), tk.btn('Decision register', () => actions.navigate('decisions'), 'btn-sm btn-quiet')));
  const pending = data.ownerDecisions || [];
  if (!pending.length) decisions.append(tk.el('p', 'ops-muted', 'No owner decisions are pending in the observed record. New licensing, policy or conflict requests will appear here.'));
  else {
    const list = tk.el('div', 'ops-decision-list');
    for (const item of pending.slice(0, 4)) {
      const card = tk.el('article', `ops-decision-card${item.derived ? ' derived' : ''}`);
      const head = tk.el('div', 'ops-finding-head');
      head.append(tk.el('div', 'stack-xs', tk.el('div', 'ops-item-meta', tk.badge(item.derived ? 'Derived from evidence' : 'Recorded request', item.derived ? 'warn' : 'info'), item.blocking ? tk.badge(`Blocks: ${item.blocking}`, 'danger') : null), tk.el('h3', '', txt(item.title))));
      if (item.sourceUrl) head.append(extLink(tk, item.sourceUrl, 'Source', 'ops-small'));
      card.append(head, tk.el('p', 'ops-item-summary', txt(cleanProse(item.text))));
      if (item.options?.length) {
        const ul = tk.el('ul', 'ops-option-list');
        for (const option of item.options) ul.append(tk.el('li', '', option));
        card.append(tk.el('span', 'label-caps', 'Options'), ul);
      }
      if (item.evidence?.length) card.append(evidenceInline(tk, item.evidence, 3));
      list.append(card);
    }
    decisions.append(list);
    if (pending.length > 4) decisions.append(tk.el('p', 'ops-small ops-muted', `${pending.length - 4} more pending decision(s) in the Decision register.`));
  }
  root.append(region(tk, 'decisions', JSON.stringify(pending.map((item) => [item.id, item.title, item.blocking])), 'ops-region', decisions));

  // 4. Release blockers and three-state product cards
  const blockers = tk.el('div', 'ops-section');
  blockers.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'What is blocking the next release?'), tk.el('div', 'ops-link-row', tk.btn('Releases', () => actions.navigate('releases'), 'btn-sm btn-quiet'), tk.btn('Graph', () => actions.navigate('graph'), 'btn-sm btn-quiet'))));
  if (releaseState) {
    blockers.append(tk.el('p', 'ops-item-summary', releaseState.headline));
    const split = tk.el('div', 'ops-blocker-grid');
    const discrepancyBox = tk.el('div', 'ops-blocker-box');
    discrepancyBox.append(tk.el('h3', 'label-caps', 'Documented vs observed conflicts'));
    if (!releaseState.discrepancies?.length) discrepancyBox.append(tk.el('p', 'ops-muted', 'No documented/observed conflicts detected.'));
    else {
      const ul = tk.el('ul', 'ops-discrepancy-list');
      for (const item of releaseState.discrepancies.slice(0, 8)) {
        const li = tk.el('li', `ops-discrepancy tone-${item.tone || 'warn'}`);
        li.append(tk.el('strong', '', txt(item.title)));
        if (item.detail) li.append(tk.el('span', 'ops-small ops-muted', txt(item.detail)));
        const row = tk.el('div', 'ops-link-row');
        if (item.findingId) row.append(tk.btn('Open finding', () => actions.openFinding(item.findingId), 'btn-sm btn-quiet'), tk.btn('Investigate', () => actions.openInvestigation(item.findingId), 'btn-sm btn-quiet'));
        if (item.evidenceUrl) row.append(extLink(tk, item.evidenceUrl, 'Evidence', 'ops-small'));
        if (row.childElementCount) li.append(row);
        ul.append(li);
      }
      discrepancyBox.append(ul);
    }
    const gateBox = tk.el('div', 'ops-blocker-box');
    gateBox.append(tk.el('h3', 'label-caps', `Open readiness gates (${releaseState.openGateCount ?? 0})`));
    const gates = (desktop?.documented?.openGates || []).slice(0, 6);
    if (!gates.length) gateBox.append(tk.el('p', 'ops-muted', 'No open readiness gates in the documented manifest.'));
    else {
      const ul = tk.el('ul', 'ops-note-list');
      for (const gate of gates) ul.append(tk.el('li', 'ops-small', tk.el('strong', '', txt(gate.title)), ` — ${txt(gate.status)}${gate.ownerRoleKey ? ` · ${txt(gate.ownerRoleKey)}` : ''}`));
      gateBox.append(ul);
      if ((releaseState.openGateCount || 0) > gates.length) gateBox.append(tk.el('p', 'ops-small ops-muted', `${releaseState.openGateCount - gates.length} more open gate(s) listed in Releases.`));
    }
    if (releaseState.notes?.length) {
      gateBox.append(tk.el('h3', 'label-caps', 'Packaging & licensing notes'));
      const ul = tk.el('ul', 'ops-note-list');
      for (const note of releaseState.notes) ul.append(tk.el('li', 'ops-small', note));
      gateBox.append(ul);
    }
    split.append(discrepancyBox, gateBox);
    blockers.append(split);
  } else blockers.append(tk.el('p', 'ops-muted', 'No reconciled release state available.'));
  root.append(region(tk, 'blockers', JSON.stringify([releaseState?.headline, releaseState?.discrepancies?.map((item) => item.key), releaseState?.notes]), 'ops-region', blockers));

  const productRegion = tk.el('div', 'ops-section');
  productRegion.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Documented · Latest observed · Reconciled'), tk.el('span', 'ops-small ops-muted', 'Three separate concepts with provenance; discrepancies are highlighted.')));
  const productGrid = tk.el('div', 'ops-product-grid');
  for (const product of data.products || []) productGrid.append(productCard(tk, product, state, actions));
  productRegion.append(productGrid);
  root.append(region(tk, 'products', JSON.stringify((data.products || []).map((product) => [product.key, product.documented, product.latestObserved?.candidateRevision, product.latestObserved?.intendedFrontend, product.reconciled?.releaseReady, product.reconciled?.discrepancies?.map((item) => [item.key, item.title, item.tone])])), 'ops-region', productRegion));

  // 5. Agent work
  const agentSection = tk.el('div', 'ops-section');
  agentSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'What is each agent working on?'), tk.btn('Agents & coordination', () => actions.navigate('agents'), 'btn-sm btn-quiet')));
  const agentWork = q.agentWork || [];
  const agentGrid = tk.el('div', 'ops-agent-work-grid');
  for (const agent of agentWork) {
    const card = tk.el('button', 'ops-agent-work-card');
    card.type = 'button';
    card.addEventListener('click', () => actions.navigate('agents'));
    card.append(tk.el('div', 'ops-item-meta', tk.el('strong', '', txt(agent.name)), agent.stalledObserved ? tk.badge('observed inactivity', 'warn') : null));
    card.append(tk.el('span', 'ops-item-title', txt(agent.workingOn?.title, 'No current task observed')));
    if (agent.workingOn?.summary) card.append(tk.el('span', 'ops-small ops-muted', agent.workingOn.summary));
    card.append(tk.el('span', 'ops-small ops-muted', `Last observed ${ageLabel(agent.observedAgeSeconds)}${agent.workingOn?.branch ? ` · ${agent.workingOn.branch}${agent.workingOn.revision ? ` @ ${short(agent.workingOn.revision, 10)}` : ''}` : ''}`));
    if (agent.openFindingCount) card.append(tk.el('span', 'ops-small', tk.badge(`${agent.openFindingCount} open finding(s)`, 'warn')));
    agentGrid.append(card);
  }
  if (!agentWork.length) agentSection.append(tk.el('p', 'ops-muted', 'No persistent agents configured.'));
  else agentSection.append(agentGrid);
  root.append(region(tk, 'agents', JSON.stringify(agentWork.map((agent) => [agent.key, agent.workingOn?.title, agent.observedAgeSeconds, agent.stalledObserved, agent.openFindingCount])), 'ops-region', agentSection));

  // 6. Verified against current candidate
  const verified = tk.el('div', 'ops-section');
  verified.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'What has been verified against the current candidate?'), tk.btn('Verification evidence', () => actions.navigate('verification'), 'btn-sm btn-quiet')));
  const v = q.verifiedAgainstCurrentCandidate || {};
  const desktopV = v.desktop || ccv;
  const vb = tk.el('div', 'ops-verification-summary');
  vb.append(tk.el('div', 'ops-blocker-box', tk.el('h3', 'label-caps', 'Primary product'),
    tk.el('div', 'ops-link-row', tk.badge(txt(desktopV.label, 'Unknown'), desktopV.status === 'verified' ? 'ok' : 'warn'), tk.el('span', 'ops-small mono', `${short(desktopV.candidateRevision || desktop?.candidateRevision, 16)} / ${short(desktopV.candidateTree || desktop?.candidateTree, 16)}`)),
    tk.el('p', 'ops-item-summary', txt(desktopV.detail)),
    desktopV.historicalPass ? tk.el('div', 'ops-historical-note', tk.badge('Historical — not current candidate', 'warn'), tk.el('span', 'ops-small', `${txt(desktopV.historicalPass.title)} · revision ${short(desktopV.historicalPass.revision, 12)} · ${tk.stamp(desktopV.historicalPass.occurredAt)}`), desktopV.historicalPass.sourceUrl ? extLink(tk, desktopV.historicalPass.sourceUrl, 'Source', 'ops-small') : null) : null,
  ));
  const forgeCoverage = v.forge || [];
  const forgeBox = tk.el('div', 'ops-blocker-box');
  forgeBox.append(tk.el('h3', 'label-caps', 'Independent products'));
  if (!forgeCoverage.length) forgeBox.append(tk.el('p', 'ops-muted', 'No independent-product coverage records.'));
  else for (const row of forgeCoverage) {
    forgeBox.append(tk.el('div', 'ops-item-meta', tk.badge(`${txt(row.platform)}: ${txt(row.status)}`, APP_TONE[row.status] || 'neutral'), tk.el('span', 'ops-small', row.latestVerificationResult ? `${row.latestVerificationResult} @ ${short(row.revision, 12)}` : 'no record'), row.staleForHead ? tk.badge('stale for branch head', 'warn') : null, row.sourceUrl ? extLink(tk, row.sourceUrl, 'Source', 'ops-small') : null));
    if (row.latestVerificationResult === 'passed' && row.staleForHead) forgeBox.append(tk.el('span', 'ops-small ops-muted', 'Latest pass is older than the observed branch head.'));
  }
  vb.append(forgeBox);
  verified.append(vb);
  root.append(region(tk, 'verification', JSON.stringify([desktopV.status, desktopV.label, desktopV.historicalPass?.id, forgeCoverage.map((row) => [row.platform, row.status, row.staleForHead])]), 'ops-region', verified));

  // 7. Actionable findings / incidents
  const incidentsSection = tk.el('div', 'ops-section');
  const incidents = data.incidents || [];
  incidentsSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Which findings are genuinely actionable?'), tk.el('div', 'ops-link-row', tk.el('span', 'ops-small ops-muted', `Top ${Math.min(incidents.length, 8)} of ${data.incidentsTotal ?? incidents.length} open incident(s)`), tk.btn('All drift findings', () => actions.navigate('drift'), 'btn-sm btn-quiet'))));
  if (!incidents.length) incidentsSection.append(tk.el('p', 'ops-muted', 'No unresolved findings match the current evidence.'));
  else {
    const incidentGrid = tk.el('div', 'ops-incident-grid');
    for (const incident of incidents.slice(0, 8)) incidentGrid.append(incidentCard(tk, incident, state, actions, { compact: true }));
    incidentsSection.append(incidentGrid);
  }
  root.append(region(tk, 'incidents', JSON.stringify(incidents.slice(0, 8).map((item) => [item.key, item.severity, item.counts?.unresolved, item.leadFindingId])), 'ops-region', incidentsSection));

  // 8. Stalled work
  const stalled = q.stalled || { agents: [], findings: [] };
  const stalledSection = tk.el('div', 'ops-section');
  stalledSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Which agents or branches appear stalled?'), tk.btn('Drift D13', () => { actions.setFindingFilter?.({ category: 'D13', state: 'unresolved' }); actions.navigate('drift'); }, 'btn-sm btn-quiet')));
  stalledSection.append(tk.el('p', 'ops-small ops-muted', 'Absence of GitHub activity does not prove an agent stopped working; stalled-agent flags use the configured stall threshold over observed activity only.'));
  if (!stalled.agents?.length && !stalled.findings?.length) stalledSection.append(tk.el('p', 'ops-muted', 'No agents with stale observed activity and no D13 stalled-work findings.'));
  if (stalled.agents?.length) {
    const ul = tk.el('ul', 'ops-note-list');
    for (const agent of stalled.agents) ul.append(tk.el('li', '', tk.el('strong', '', txt(agent.name)), ` — last observed ${ageLabel(agent.observedAgeSeconds)}`));
    stalledSection.append(ul);
  }
  if (stalled.findings?.length) {
    const ul = tk.el('ul', 'ops-note-list');
    for (const finding of stalled.findings) {
      const li = tk.el('li');
      li.append(tk.btn(`${finding.category} · ${finding.title}`, () => actions.openFinding(finding.id), 'btn-sm btn-quiet'));
      ul.append(li);
    }
    stalledSection.append(ul);
  }
  root.append(region(tk, 'stalled', JSON.stringify([stalled.agents?.map((a) => a.key), stalled.findings?.map((f) => f.id)]), 'ops-region', stalledSection));

  // 9. Next steps
  const next = tk.el('div', 'ops-section');
  next.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'What should happen next?'), tk.btn('Decisions', () => actions.navigate('decisions'), 'btn-sm btn-quiet')));
  const steps = data.nextSteps || [];
  if (!steps.length) next.append(tk.el('p', 'ops-muted', 'No next steps derived.'));
  else {
    const ol = tk.el('ol', 'ops-step-list');
    for (const step of steps) ol.append(tk.el('li', '', step));
    next.append(ol);
  }
  root.append(region(tk, 'nextsteps', JSON.stringify(steps), 'ops-region', next));

  // 10. Sync efficiency + diagnostics
  const sync = data.sync || {};
  const lastRun = sync.lastRun || null;
  const syncBox = tk.el('details', 'ops-section ops-sync-details ops-disclosure');
  syncBox.dataset.region = 'sync';
  syncBox.open = state.expanded?.has('overview:sync');
  syncBox.dataset.expandKey = 'overview:sync';
  const budget = lastRun?.limit !== null && lastRun?.remaining !== null ? `${lastRun?.remaining ?? '—'} / ${lastRun?.limit ?? '—'} remaining` : 'rate-limit headers unavailable';
  const syncSummary = `Synchronization efficiency — last run ${lastRun?.requests ?? '—'} request(s) · ${lastRun?.notModified ?? '—'} conditional 304 · ${budget}`;
  syncBox.append(tk.el('summary', '', syncSummary));
  if (lastRun) {
    const grid = tk.el('div', 'ops-sync-grid');
    grid.append(kv(tk, [
      ['Last run', `${tk.stamp(lastRun.at)} · ${txt(lastRun.mode)} · ${txt(lastRun.requests)} requests`],
      ['Conditional / 304', `${txt(lastRun.conditional)} conditional · ${txt(lastRun.notModified)} not-modified (304)`],
      ['Rate-limit budget', budget],
      ['Rate-limit reset', lastRun.resetAt ? `${tk.stamp(lastRun.resetAt)} (${lastRun.resetInSeconds ?? '?'}s)` : null],
      ['Projected hourly use', lastRun.projectedHourlyRequests !== null ? `${lastRun.projectedHourlyRequests} requests/hour raw · ~${lastRun.projectedHourlyBillableRough} billable-estimate/hour` : null],
      ['Poll interval', `${sync.intervalSeconds ?? '—'} s`],
      ['Process counter (cumulative)', `${txt(lastRun.cumulativeProcessRequests)} (not per-run)`],
      ['Per-run delta explained', sync.explanation?.perRunRequests],
    ]));
    const runsTable = tk.el('div', 'ops-table-wrap');
    const table = tk.el('table', 'ops-table ops-table-compact');
    const thead = tk.el('thead'); const hr = tk.el('tr');
    for (const label of ['Run', 'Mode', 'Requests', '304', 'Conditional', 'Changed', 'Status']) hr.append(tk.el('th', '', label));
    thead.append(hr); table.append(thead);
    const tbody = tk.el('tbody');
    for (const run of (sync.recentRuns || []).slice(0, 8)) {
      const tr = tk.el('tr');
      tr.append(tk.el('td', '', tk.stamp(run.startedAt)), tk.el('td', '', txt(run.mode || run.telemetry?.mode)), tk.el('td', 'mono', txt(run.telemetry?.requests)), tk.el('td', 'mono', txt(run.telemetry?.notModified)), tk.el('td', 'mono', txt(run.telemetry?.conditional)), tk.el('td', '', run.telemetry?.rawChanged ? 'yes' : run.telemetry ? 'no (unchanged)' : '—'), tk.el('td', '', txt(run.status)));
      tbody.append(tr);
    }
    table.append(tbody); runsTable.append(table);
    grid.append(runsTable);
    syncBox.append(grid);
  } else syncBox.append(tk.el('p', 'ops-muted', 'No per-run synchronization telemetry recorded yet.'));
  const perf = data._metrics || null;
  const perfText = perf ? [
    ['Initial useful overview', msLabel(perf.initial?.durationMs)],
    ['Overview payload', `${bytesLabel(perf.initial?.bytes)} (identity encoding)`],
    ['JSON parse (client)', msLabel(perf.initial?.parseMs)],
    ['DOM render (client)', msLabel(perf.initial?.renderMs)],
    ['DOM nodes', txt(perf.domNodes)],
    ['JS heap', perf.heapUsedBytes ? bytesLabel(perf.heapUsedBytes) : 'not exposed by this browser'],
    ['Cached tab navigations', perf.navigations?.filter((item) => item.cached).slice(-6).map((item) => `${item.tab} ${msLabel(item.totalMs)}`).join(' · ') || 'none yet'],
    ['Uncached tab navigations', perf.navigations?.filter((item) => !item.cached).slice(-6).map((item) => `${item.tab} ${msLabel(item.totalMs)}`).join(' · ') || 'none yet'],
    ['Snapshot polls', `${perf.polls?.count ?? 0} poll(s) · ${perf.polls?.notModified ?? 0} unchanged 304 · ${perf.polls?.changed ?? 0} changed`],
    ['Refresh requests', `${perf.polls?.refreshRequests ?? 0} active-tab refresh request(s)`],
  ] : [];
  syncBox.append(tk.el('details', 'ops-disclosure', tk.el('summary', '', 'Performance & refresh diagnostics'), perf ? kv(tk, perfText) : tk.el('p', 'ops-muted', 'Metrics will appear after the first client measurement.')));
  syncBox.dataset.sig = JSON.stringify([
    lastRun?.at, lastRun?.requests, lastRun?.notModified, lastRun?.remaining, lastRun?.resetAt,
    (sync.recentRuns || []).length, data.revision,
    perf?.initial?.durationMs ?? null, perf?.initial?.renderMs ?? null, perf?.initial?.bytes ?? null,
    perf?.domNodes ?? null, perf?.polls?.count ?? 0, perf?.polls?.notModified ?? 0,
    (perf?.navigations || []).length, perf?.requests?.count ?? 0,
  ]);
  root.append(syncBox);

  const disclaimer = tk.el('p', 'ops-disclaimer', 'Read-only shadow observation. Fresh synchronization does not imply release health or correctness of every conclusion. Open findings, discrepancies and historical verification applicability separately.');
  root.append(region(tk, 'disclaimer', 'v1', 'ops-region', disclaimer));
  return root;
}

function eventList(tk, events, limit = 5) {
  const list = tk.el('ul', 'ops-list');
  for (const event of (events || []).slice(0, limit)) {
    const li = tk.el('li', 'ops-list-item');
    const title = tk.el('div', 'ops-item-title');
    title.append(tk.badge(txt(event.kind, 'event'), 'neutral'));
    title.append(' ', txt(event.title));
    li.append(title);
    if (event.summary) li.append(tk.el('div', 'ops-item-summary', event.summary));
    const meta = tk.el('div', 'ops-item-meta');
    appendSafe(meta, tk.el('span', '', tk.stamp(event.at)), tk.el('span', '', txt(event.roleName || event.roleKey, 'unattributed')), event.actorLogin ? tk.el('span', 'mono', `@${event.actorLogin}`) : null);
    if (event.revision) meta.append(tk.el('span', 'mono', short(event.revision, 10)));
    if (event.sourceUrl) meta.append(extLink(tk, event.sourceUrl, 'Source', 'ops-small'));
    li.append(meta);
    list.append(li);
  }
  return list;
}

export function incidentCard(tk, incident, state, actions, { compact = false } = {}) {
  const card = tk.el('article', `ops-incident severity-${incident.severity || 'low'}`);
  card.dataset.incident = incident.key;
  const head = tk.el('div', 'ops-finding-head');
  const titleBox = tk.el('div', 'ops-finding-title');
  const meta = tk.el('div', 'ops-finding-meta');
  meta.append(tk.badge(`Incident · ${incident.severity}`, SEV_TONE[incident.severity] || 'neutral'));
  for (const category of incident.categories || []) meta.append(tk.badge(category, 'neutral'));
  if (incident.humanIntervention) meta.append(tk.badge('human decision/action', 'warn'));
  if (incident.counts?.resolved) meta.append(tk.badge(`${incident.counts.resolved} resolved`, 'ok'));
  titleBox.append(meta, tk.el('h3', '', txt(incident.title)));
  head.append(titleBox, tk.el('span', 'ops-small mono', `${incident.counts?.unresolved ?? 0} open / ${incident.findingCount ?? 0} record(s)`));
  card.append(head);
  if (incident.headline) card.append(tk.el('p', 'ops-item-summary', incident.headline));
  const ruleText = Object.entries(incident.ruleCounts || {}).map(([rule, count]) => `${rule}×${count}`).join(' · ');
  if (ruleText) card.append(tk.el('div', 'ops-small ops-muted', `Rule identities preserved: ${ruleText}`));
  if ((incident.productNames?.length || incident.roleNames?.length)) {
    card.append(tk.el('div', 'ops-item-meta', incident.productNames?.length ? tk.el('span', '', `Products: ${incident.productNames.join(', ')}`) : null, incident.roleNames?.length ? tk.el('span', '', `Roles: ${incident.roleNames.join(', ')}`) : null));
  }
  if (!compact && incident.findings?.length) {
    const list = tk.el('ul', 'ops-note-list');
    for (const finding of incident.findings) {
      const li = tk.el('li');
      li.append(tk.btn(`${finding.category} · ${finding.title}`, () => actions.openFinding(finding.id), 'btn-sm btn-quiet'));
      list.append(li);
    }
    card.append(list);
    if (incident.findingCount > incident.findings.length) card.append(tk.el('p', 'ops-small ops-muted', `${incident.findingCount - incident.findings.length} more finding(s) in this incident — open the incident list below to page through every record.`));
  }
  if (incident.action?.length) {
    const ul = tk.el('ul', 'ops-option-list');
    for (const action of incident.action.slice(0, 3)) ul.append(tk.el('li', '', action));
    card.append(tk.el('span', 'label-caps', 'Suggested resolution'), ul);
  }
  if (incident.evidence?.length) card.append(evidenceInline(tk, incident.evidence, 3));
  const row = tk.el('div', 'ops-link-row');
  if (incident.leadFindingId) {
    row.append(tk.btn('Inspect finding', () => actions.openFinding(incident.leadFindingId), 'btn-sm'));
    row.append(tk.btn('Investigate in graph', () => actions.openInvestigation(incident.leadFindingId), 'btn-sm btn-quiet'));
  }
  row.append(tk.btn('Show findings', () => actions.selectIncident(incident.key), 'btn-sm btn-quiet'));
  card.append(row);
  return card;
}

export function renderAgentsTab(tk, { data, state, actions }) {
  const root = tk.el('div', 'ops-tab-panel');
  if (!data?.configured) return root;
  const roles = [...(data.persistent || []), ...(data.advisory || [])];
  const human = data.humanOwner;
  root.append(tk.el('div', 'ops-kpis',
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(data.counts?.persistent)), tk.el('span', 'ops-kpi-label', 'Persistent agents')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(data.counts?.temporaryWorkers)), tk.el('span', 'ops-kpi-label', 'Temporary workers')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(data.counts?.ambiguousRecords)), tk.el('span', 'ops-kpi-label', 'Ambiguous records')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(data.counts?.identityCorrections)), tk.el('span', 'ops-kpi-label', 'Identity corrections')),
  ));
  const cardFor = (role) => agentCard(tk, role, state, actions);
  if (human) {
    const section = tk.el('section', 'ops-section');
    section.append(tk.el('h2', '', 'Human owner'));
    section.append(cardFor(human));
    root.append(section);
  }
  const persistentSection = tk.el('section', 'ops-section');
  persistentSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Persistent agents'), tk.el('span', 'ops-small ops-muted', `Stall threshold: ${data.stallHours ?? 24}h of observed activity. Absence of GitHub activity is not proof of inactivity.`)));
  const grid = tk.el('div', 'ops-agent-grid');
  for (const role of data.persistent || []) grid.append(cardFor(role));
  persistentSection.append(grid);
  const advisory = data.advisory || [];
  if (advisory.length) {
    persistentSection.append(tk.el('h3', '', 'Advisory layer'));
    const ag = tk.el('div', 'ops-agent-grid');
    for (const role of advisory) ag.append(cardFor(role));
    persistentSection.append(ag);
  }
  root.append(persistentSection);
  const tempSection = tk.el('section', 'ops-section');
  tempSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Temporary workers'), tk.el('span', 'ops-small ops-muted', 'Ownership-map assignments; not live heartbeats or execution sessions.')));
  const tempGrid = tk.el('div', 'ops-agent-grid');
  for (const worker of data.temporaryWorkers || []) {
    const card = tk.el('article', 'ops-agent-card');
    card.dataset.kind = 'temporary';
    const head = tk.el('div', 'ops-agent-head');
    head.append(tk.el('div', 'ops-agent-name', tk.el('strong', '', txt(worker.name)), tk.el('span', 'ops-small ops-muted', txt(worker.status, 'observed'))));
    head.append(tk.badge('Temporary worker', 'warn'));
    card.append(head);
    card.append(kv(tk, [
      ['Last assignment', worker.lastAssignment || worker.assignment],
      ['Handoff / release status', worker.handoff],
      ['Owner role', worker.ownerRoleKey || worker.ownerRole || 'unassigned'],
      ['Source', worker.sourceUrl ? extLink(tk, worker.sourceUrl, 'Ownership map', 'ops-small') : null, true],
    ]));
    tempGrid.append(card);
  }
  tempSection.append(tempGrid);
  root.append(tempSection);

  // Explicit owner-assigned logical role bindings for agent device credentials.
  const bindingSection = tk.el('section', 'ops-section');
  bindingSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Agent device role bindings'), tk.el('span', 'ops-small ops-muted', 'Explicit owner-assigned logical role IDs bound to individual agent device credentials. Display names and GitHub logins are never used for authorization.')));
  const bindings = data.agentBindings || [];
  const devices = (data.agentDevices || []).filter((device) => device.state !== 'revoked');
  const logicalRoleOptions = data.logicalRoles || [];
  if (bindings.length) {
    const list = tk.el('ul', 'ops-list');
    for (const binding of bindings) {
      const device = (data.agentDevices || []).find((item) => item.deviceId === binding.deviceId);
      const li = tk.el('li', 'ops-list-item');
      li.append(tk.el('div', 'ops-item-title', `${txt(device?.displayName || binding.actorId)} → ${txt(binding.logicalRoleKey)}`, ' ', tk.badge(binding.active ? 'active' : 'revoked', binding.active ? 'ok' : 'neutral')));
      li.append(tk.el('div', 'ops-item-meta', tk.el('span', 'mono', binding.deviceId), tk.el('span', '', `assigned ${tk.stamp(binding.assignedAt)}`), binding.active ? tk.btn('Revoke binding', () => actions.revokeAgentBinding(binding.deviceId), 'btn-sm btn-quiet') : null));
      list.append(li);
    }
    bindingSection.append(list);
  } else bindingSection.append(tk.el('p', 'ops-muted', 'No explicit agent role bindings yet. Role-scoped agent endpoints return 403 role_binding_required until the owner assigns a logical role to a device.'));
  if (devices.length && logicalRoleOptions.length) {
    const select = tk.el('select'); select.dataset.focusKey = 'agent-binding-device';
    for (const device of devices) { const option = tk.el('option'); option.value = device.deviceId; option.textContent = `${device.displayName} · ${device.deviceId} · ${device.state}`; select.append(option); }
    const roleSelect = tk.el('select'); roleSelect.dataset.focusKey = 'agent-binding-role';
    for (const role of logicalRoleOptions.filter((item) => !['advisory'].includes(item.kind) && !['advisory'].includes(item.key))) { const option = tk.el('option'); option.value = role.key; option.textContent = `${role.name} (${role.key})`; roleSelect.append(option); }
    const assign = tk.btn('Assign logical role to device', () => actions.assignAgentRole(select.value, roleSelect.value), 'btn-sm');
    const form = tk.el('div', 'ops-form-inline');
    form.append(tk.el('div', 'ops-toolbar', tk.el('label', '', 'Agent device', select), tk.el('label', '', 'Logical role', roleSelect), assign));
    bindingSection.append(tk.el('span', 'label-caps', 'Assign / replace binding'), form);
  } else bindingSection.append(tk.el('p', 'ops-small ops-muted', 'No active agent devices available to bind. Enroll an agent device first.'));
  root.append(bindingSection);

  // Identity corrections
  const corrSection = tk.el('section', 'ops-section');
  corrSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Identity attribution & corrections'), tk.el('span', 'ops-small ops-muted', `Ambiguity records: ${data.ambiguityTotal ?? 0}. Corrections apply only to local Rizzforge attribution, never GitHub.`)));
  if (data.identityCorrections?.length) {
    const list = tk.el('ul', 'ops-list');
    for (const correction of data.identityCorrections) {
      const li = tk.el('li', 'ops-list-item');
      li.append(tk.el('div', 'ops-item-title', `${txt(correction.subjectType)} ${txt(correction.subjectKey)} → ${txt(correction.roleKey)}`));
      li.append(tk.el('div', 'ops-item-meta', tk.el('span', '', txt(correction.confidence)), tk.el('span', '', `reason: ${txt(correction.reason)}`), tk.btn('Revoke', () => actions.identityRevoke(correction.id), 'btn-sm btn-quiet')));
      list.append(li);
    }
    corrSection.append(tk.el('h3', '', 'Active corrections'), list);
  }
  const ambiguous = data.ambiguousRecords || [];
  if (ambiguous.length) {
    corrSection.append(detailsBox(tk, state, 'agents:ambiguous', `Ambiguous/provisional records (${data.ambiguityTotal ?? ambiguous.length}) — review & correct`, ambiguousTable(tk, ambiguous, data, actions)));
  }
  root.append(corrSection);
  return root;
}

function agentCard(tk, role, state, actions) {
  const card = tk.el('article', 'ops-agent-card');
  card.dataset.kind = role.kind || 'persistent';
  const head = tk.el('div', 'ops-agent-head');
  const name = tk.el('div', 'ops-agent-name');
  name.append(tk.el('strong', '', txt(role.name)), tk.el('span', 'ops-small ops-muted', txt(role.environment)));
  head.append(name, tk.badge(role.kind === 'human' ? 'Human owner' : role.kind === 'advisory' ? 'Advisory' : 'Persistent', role.kind === 'human' ? 'ok' : role.kind === 'advisory' ? 'neutral' : 'info'));
  card.append(head);
  if (role.authority) card.append(tk.el('p', 'ops-item-summary', role.authority));
  card.append(kv(tk, [
    ['Current observed task', role.currentObservedTask?.title || null],
    ['Task summary', role.currentObservedTask?.summary || role.activityNote || null],
    ['Branch / revision', role.branch ? `${role.branch}${role.revision ? ` @ ${short(role.revision, 12)}` : ''}` : null],
    ['Last activity', role.lastObservedActivity?.at ? `${tk.stamp(role.lastObservedActivity.at)} · ${role.attribution?.latestActivityConfidence || 'unknown'} confidence` : role.activityNote],
    ['Attribution', role.attribution?.rationale || null],
    ['Observed since / until', role.observedSince || role.observedUntil ? `${role.observedSince ? tk.stamp(role.observedSince) : '—'} → ${role.observedUntil ? tk.stamp(role.observedUntil) : '—'}` : null],
    ['Products', role.productKeys?.length ? role.productKeys.join(', ') : null],
    ['Open findings', role.currentTaskFindingIds?.length ? `${role.currentTaskFindingIds.length}` : null],
  ]));
  if (role.responsibilities?.length) card.append(tk.el('div', 'ops-chips', ...role.responsibilities.slice(0, 5).map((item) => tk.el('span', 'ops-chip', item))));
  if (role.currentObservedTask?.sourceUrl) card.append(evidenceInline(tk, [{ label: 'Current task source', url: role.currentObservedTask.sourceUrl }], 1));
  if (role.currentTaskFindingIds?.length) {
    const row = tk.el('div', 'ops-link-row');
    row.append(tk.btn('Inspect findings', () => actions.openFinding(role.currentTaskFindingIds[0]), 'btn-sm btn-quiet'));
    row.append(tk.btn('Findings tab', () => actions.navigate('drift'), 'btn-sm btn-quiet'));
    card.append(row);
  }
  const obs = role.observations || [];
  if (obs.length) {
    const list = tk.el('ul', 'ops-list');
    for (const event of obs.slice(0, 5)) {
      const li = tk.el('li', 'ops-list-item');
      li.append(tk.el('div', 'ops-item-title', tk.badge(txt(event.kind), 'neutral'), ' ', txt(event.title)));
      li.append(tk.el('div', 'ops-item-meta', tk.el('span', '', tk.stamp(event.at)), event.sourceUrl ? extLink(tk, event.sourceUrl, 'Source', 'ops-small') : null));
      list.append(li);
    }
    card.append(detailsBox(tk, state, `agent:obs:${role.key}`, `Recent observed activity (${obs.length})`, list));
  } else if (role.kind !== 'human') card.append(tk.el('p', 'ops-small ops-muted', 'No GitHub activity observed in the imported evidence window; this does not establish that the role has stopped working.'));
  return card;
}

function ambiguousTable(tk, ambiguous, data, actions) {
  const wrap = tk.el('div', 'stack-sm');
  const roles = [...(data.persistent || []), ...(data.humanOwner ? [data.humanOwner] : []), ...(data.advisory || [])].map((role) => ({ key: role.key, name: role.name }));
  const form = tk.el('form', 'ops-form-inline');
  const recordSelect = tk.el('select'); recordSelect.required = true;
  const placeholder = tk.el('option'); placeholder.value = ''; placeholder.textContent = 'Choose an ambiguous record…'; recordSelect.append(placeholder);
  ambiguous.forEach((record, index) => {
    const option = tk.el('option'); option.value = String(index);
    option.textContent = `${txt(record.subjectType)} ${short(record.subjectKey, 60)}${record.authorLogin ? ` · @${record.authorLogin}` : ''} ×${txt(record.occurrenceCount, '1')}`;
    recordSelect.append(option);
  });
  const roleSelect = tk.el('select'); roleSelect.required = true;
  for (const role of roles) { const option = tk.el('option'); option.value = role.key; option.textContent = role.name; roleSelect.append(option); }
  const reasonInput = tk.el('input'); reasonInput.required = true; reasonInput.placeholder = 'Reason for local attribution correction'; reasonInput.maxLength = 1000;
  const submit = tk.btn('Apply local correction', null, 'btn-sm');
  submit.type = 'submit';
  form.append(tk.el('label', '', 'Record', recordSelect), tk.el('label', '', 'Role', roleSelect), tk.el('label', '', 'Reason', reasonInput), tk.el('div', 'row', submit));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const index = Number.parseInt(recordSelect.value, 10);
    const record = Number.isInteger(index) ? ambiguous[index] : null;
    if (!record || !roleSelect.value || reasonInput.value.trim().length < 3) return;
    await actions.identityCorrect({ subjectType: record.subjectType, subjectKey: record.subjectKey, roleKey: roleSelect.value, reason: reasonInput.value.trim() });
  });
  wrap.append(form);
  const list = tk.el('ul', 'ops-list');
  for (const record of ambiguous.slice(0, 12)) {
    const li = tk.el('li', 'ops-list-item');
    li.append(tk.el('div', 'ops-item-title', `${txt(record.subjectType)} · ${short(record.subjectKey, 90)}`));
    li.append(tk.el('div', 'ops-item-meta', tk.el('span', '', `candidates: ${(record.candidates || []).map((item) => typeof item === 'string' ? item : item.roleKey || item.key || '').filter(Boolean).join(', ') || 'unknown'}`), record.sourceUrl ? extLink(tk, record.sourceUrl, 'Source', 'ops-small') : null));
    list.append(li);
  }
  wrap.append(list);
  if (ambiguous.length > 12) wrap.append(tk.el('p', 'ops-small ops-muted', `${ambiguous.length - 12} more ambiguous record(s) available in the selector above.`));
  return wrap;
}

export function renderTimelineTab(tk, { data, state, actions }) {
  const root = tk.el('div', 'ops-tab-panel');
  const ui = state.timelineUi;
  const items = ui.items || [];
  const pageInfo = ui.pageInfo || { total: 0, hasMore: false, nextCursor: null };
  const toolbar = tk.el('form', 'ops-toolbar');
  toolbar.setAttribute('aria-label', 'Timeline filters');
  const kindSelect = tk.el('select'); kindSelect.dataset.focusKey = 'timeline-kind';
  const kinds = data.facets?.kinds || [];
  const allKind = tk.el('option'); allKind.value = 'all'; allKind.textContent = 'All kinds'; kindSelect.append(allKind);
  for (const item of kinds) { const option = tk.el('option'); option.value = item.kind; option.textContent = `${txt(item.kind)} (${item.count})`; if ((ui.kind || 'all') === item.kind) option.selected = true; kindSelect.append(option); }
  const roleSelect = tk.el('select'); roleSelect.dataset.focusKey = 'timeline-role';
  const allRole = tk.el('option'); allRole.value = 'all'; allRole.textContent = 'All roles'; roleSelect.append(allRole);
  for (const role of data.facets?.roles || []) { const option = tk.el('option'); option.value = role.key; option.textContent = role.name; if ((ui.role || 'all') === role.key) option.selected = true; roleSelect.append(option); }
  const queryInput = tk.el('input'); queryInput.type = 'search'; queryInput.value = ui.q || ''; queryInput.placeholder = 'Search title, summary, actor…'; queryInput.dataset.focusKey = 'timeline-q';
  const apply = tk.btn('Apply filters', null, 'btn-sm');
  apply.type = 'submit';
  const reset = tk.btn('Reset', () => actions.loadTimeline({ kind: 'all', role: 'all', q: '' }, true), 'btn-sm btn-quiet');
  toolbar.append(tk.el('label', '', 'Kind', kindSelect), tk.el('label', '', 'Role', roleSelect), tk.el('label', '', 'Search', queryInput), tk.el('div', 'row', apply, reset));
  toolbar.addEventListener('submit', (event) => { event.preventDefault(); actions.loadTimeline({ kind: kindSelect.value, role: roleSelect.value, q: queryInput.value.trim() }, true); });
  root.append(toolbar);
  const meta = tk.el('div', 'ops-section-head');
  meta.append(tk.el('span', 'ops-small ops-muted', `Showing ${items.length} of ${pageInfo.total ?? items.length} observed event(s), newest first · ${data.note || ''}`));
  root.append(meta);
  const list = tk.el('ul', 'ops-list');
  if (!items.length) list.append(tk.el('li', 'ops-empty', 'No timeline events match these filters.'));
  for (const event of items) {
    const li = tk.el('li', 'ops-list-item');
    const title = tk.el('div', 'ops-item-title');
    title.append(tk.badge(txt(event.kind, 'event'), 'neutral'), ' ', txt(event.title));
    li.append(title);
    if (event.summary) li.append(tk.el('div', 'ops-item-summary', event.summary));
    const row = tk.el('div', 'ops-item-meta');
    appendSafe(row, tk.el('span', '', tk.stamp(event.at)), tk.el('span', '', txt(event.roleName || event.roleKey, 'unattributed')), event.actorLogin ? tk.el('span', 'mono', `@${event.actorLogin}`) : null);
    if (event.revision) row.append(tk.el('span', 'mono', short(event.revision, 12)));
    if (event.sourceType) row.append(tk.el('span', 'ops-chip mono', txt(event.sourceType)));
    if (event.sourceUrl) row.append(extLink(tk, event.sourceUrl, 'Source', 'ops-small'));
    li.append(row);
    list.append(li);
  }
  root.append(list);
  if (pageInfo.hasMore) {
    const more = tk.el('div', 'ops-link-row');
    const btn = tk.btn(ui.loadingMore ? 'Loading…' : `Load more (${pageInfo.total - items.length} remaining)`, () => actions.timelineLoadMore(), 'btn-sm');
    btn.disabled = ui.loadingMore === true; btn.dataset.focusKey = 'timeline-load-more';
    more.append(btn);
    root.append(more);
  }
  return root;
}

export function renderVerificationTab(tk, { data, state, actions }) {
  const root = tk.el('div', 'ops-tab-panel');
  if (!data?.configured) return root;
  const ccv = data.currentCandidateVerification || {};
  const summary = data.summary || {};
  root.append(tk.el('div', 'ops-kpis',
    tk.el('div', `ops-kpi tone-${ccv.status === 'verified' ? 'ok' : ccv.status === 'not_verified' ? 'warn' : 'info'}`, tk.el('span', 'ops-kpi-value', txt(ccv.status === 'not_verified' ? 'Not verified' : ccv.status, 'Unknown')), tk.el('span', 'ops-kpi-label', 'Current candidate gate'), tk.el('span', 'ops-kpi-sub', ccv.candidateRevision ? `${short(ccv.candidateRevision, 12)} / ${short(ccv.candidateTree, 12)}` : 'No declared candidate')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(summary.historicalPassesForEarlierRevisions ?? 0)), tk.el('span', 'ops-kpi-label', 'Historical passes'), tk.el('span', 'ops-kpi-sub', 'Earlier revisions — not current candidate')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(summary.independentProductEvidence ?? 0)), tk.el('span', 'ops-kpi-label', 'Independent product evidence'), tk.el('span', 'ops-kpi-sub', 'Not desktop candidate gates')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(summary.totalRecords ?? 0)), tk.el('span', 'ops-kpi-label', 'Verification records'), tk.el('span', 'ops-kpi-sub', 'Observed reports and evidence')),
  ));

  const gateSection = tk.el('section', 'ops-section');
  gateSection.append(tk.el('h2', '', 'Current candidate verification applicability'));
  const win = ccv.windows || null;
  const gate = tk.el('div', 'ops-state ops-state-reconciled');
  gateSection.append(gate);
  gate.append(tk.el('div', 'ops-link-row', tk.badge(win?.status === 'verified_current_candidate' ? 'Verified for current candidate' : 'Not verified for current candidate', win?.status === 'verified_current_candidate' ? 'ok' : 'warn'), tk.el('span', 'ops-small mono', `${short(ccv.candidateRevision, 16)} / tree ${short(ccv.candidateTree, 16)}`)));
  gate.append(tk.el('p', 'ops-item-summary', win?.status === 'verified_current_candidate' ? `Matching Windows verification ${txt(win.latestVerificationId)} applies to the declared candidate.` : 'No passed Windows verification matches the currently declared candidate revision or tree. Earlier Windows passes are historical evidence only and are not presented as current verification.'));
  if (win?.historicalLatestPass) {
    const hist = win.historicalLatestPass;
    const box = tk.el('div', 'ops-historical-note');
    box.append(tk.badge('Historical pass — not current candidate', 'warn'), tk.el('strong', '', txt(hist.title)), tk.el('span', 'ops-small', `${txt(hist.platform)} · ${txt(hist.result)} · revision ${short(hist.revision, 12)}${hist.treeSha ? ` · tree ${short(hist.treeSha, 12)}` : ''} · ${tk.stamp(hist.occurredAt)}`));
    if (hist.sourceUrl) box.append(extLink(tk, hist.sourceUrl, 'Verification source', 'ops-small'));
    gate.append(box);
  }
  if (ccv.currentCandidateClaims?.length) {
    gate.append(tk.el('h3', 'label-caps', 'Current candidate claims / requests'));
    const ul = tk.el('ul', 'ops-note-list');
    for (const claim of ccv.currentCandidateClaims) ul.append(tk.el('li', 'ops-small', `${txt(claim.title)} — ${txt(claim.status)}${claim.sourceUrl ? ' · ' : ''}`, claim.sourceUrl ? extLink(tk, claim.sourceUrl, 'source', 'ops-small') : null));
    gate.append(ul);
  }
  gateSection.append(gate);
  const coverageTable = tk.el('div', 'ops-table-wrap');
  const table = tk.el('table', 'ops-table');
  table.append(tk.el('thead', '', tk.el('tr', '', ...['Product', 'Platform', 'Coverage status', 'Applicability', 'Latest verification', 'Historical note'].map((label) => tk.el('th', '', label)))));
  const tbody = tk.el('tbody');
  for (const row of data.coverage || []) {
    const tr = tk.el('tr');
    tr.append(tk.el('td', '', txt(row.productName || row.productKey)), tk.el('td', '', txt(row.platform)));
    tr.append(tk.el('td', '', tk.badge(txt(row.status), APP_TONE[row.status] || 'neutral')));
    tr.append(tk.el('td', '', row.applicability === 'independent_product_evidence' ? 'Independent product evidence' : row.applicability === 'not_verified_current_candidate' ? 'Not verified for current candidate' : txt(row.applicability)));
    const latest = tk.el('td');
    if (row.latestVerificationId) appendSafe(latest, tk.el('div', '', `${txt(row.latestVerificationResult)} · ${short(row.revision, 12)}`), tk.el('div', 'ops-small ops-muted', tk.stamp(row.occurredAt)), row.sourceUrl ? extLink(tk, row.sourceUrl, 'Source', 'ops-small') : null);
    else latest.append(tk.el('span', 'ops-muted', 'No matching record'));
    tr.append(latest);
    const note = tk.el('td');
    if (row.historicalLatestPass) note.append(tk.el('div', 'ops-small', `${row.historicalLatestPass.title}`), tk.el('div', 'ops-small ops-muted', `Historical pass at ${short(row.historicalLatestPass.revision, 12)} (${tk.stamp(row.historicalLatestPass.occurredAt)}) — not current candidate`));
    else if (row.staleForHead) note.append(tk.badge('stale for branch head', 'warn'));
    else note.append(tk.el('span', 'ops-muted', '—'));
    tr.append(note);
    tbody.append(tr);
  }
  table.append(tbody); coverageTable.append(table); gateSection.append(coverageTable);
  root.append(gateSection);

  const matrixSection = tk.el('section', 'ops-section');
  matrixSection.append(tk.el('h2', '', `Verification matrix (${(data.matrix || []).length} records)`));
  const toolbar = tk.el('div', 'ops-toolbar');
  const productSelect = tk.el('select'); productSelect.dataset.focusKey = 'verification-product';
  for (const [value, label] of [['all', 'All products'], ...(data.products || []).map((item) => [item.key, item.name])]) { const option = tk.el('option'); option.value = value; option.textContent = label; productSelect.append(option); }
  const platformSelect = tk.el('select'); platformSelect.dataset.focusKey = 'verification-platform';
  for (const [value, label] of [['all', 'All platforms'], ['windows', 'Windows'], ['linux', 'Linux'], ['docs', 'Docs only'], ['unspecified', 'Unspecified']]) { const option = tk.el('option'); option.value = value; option.textContent = label; platformSelect.append(option); }
  const resultSelect = tk.el('select'); resultSelect.dataset.focusKey = 'verification-result';
  for (const [value, label] of [['all', 'All results'], ['passed', 'Passed'], ['failed', 'Failed'], ['partial', 'Partial'], ['blocked', 'Blocked']]) { const option = tk.el('option'); option.value = value; option.textContent = label; resultSelect.append(option); }
  const appSelect = tk.el('select'); appSelect.dataset.focusKey = 'verification-applicability';
  for (const [value, label] of [['all', 'All applicability'], ['current_candidate', 'Current candidate'], ['historical_not_current_candidate', 'Historical — not current'], ['pre_candidate_evidence', 'Pre-candidate'], ['independent_product_evidence', 'Independent product evidence'], ['observed_product_evidence', 'Other observed']]) { const option = tk.el('option'); option.value = value; option.textContent = label; appSelect.append(option); }
  toolbar.append(tk.el('label', '', 'Product', productSelect), tk.el('label', '', 'Platform', platformSelect), tk.el('label', '', 'Result', resultSelect), tk.el('label', '', 'Applicability', appSelect));
  const tableHost = tk.el('div', 'ops-table-wrap');
  const paintMatrix = () => {
    tableHost.replaceChildren();
    const table = tk.el('table', 'ops-table');
    table.append(tk.el('thead', '', tk.el('tr', '', ...['Record', 'Role / platform', 'Result', 'Counts', 'Scope / revision', 'Applicability', 'Occurred', 'Details'].map((label) => tk.el('th', '', label)))));
    const body = tk.el('tbody');
    const rows = (data.matrix || []).filter((row) => (productSelect.value === 'all' || row.productKey === productSelect.value) && (platformSelect.value === 'all' || row.platform === platformSelect.value) && (resultSelect.value === 'all' || row.result === resultSelect.value) && (appSelect.value === 'all' || row.applicability === appSelect.value));
    for (const row of rows) {
      const tr = tk.el('tr');
      tr.append(tk.el('td', '', tk.el('strong', '', txt(row.title))));
      tr.append(tk.el('td', '', `${txt(row.verificationRoleKey || row.roleKey)} · ${txt(row.platform)}`));
      tr.append(tk.el('td', '', tk.badge(txt(row.result), row.result === 'passed' ? 'ok' : row.result === 'failed' ? 'danger' : row.result === 'partial' ? 'warn' : 'neutral')));
      tr.append(tk.el('td', 'mono', row.counts ? `${txt(row.counts.passed)}/${txt(row.counts.total ?? row.counts.selected ?? row.counts.passed)}${row.counts.failed ? ` · ${row.counts.failed} fail` : ''}` : '—'));
      const scope = tk.el('td');
      if (row.branch) scope.append(tk.el('div', '', row.branch));
      if (row.revision) scope.append(tk.el('div', 'mono ops-small', short(row.revision, 14)));
      if (row.treeSha) scope.append(tk.el('div', 'mono ops-small ops-muted', `tree ${short(row.treeSha, 14)}`));
      if (row.staleForHead) scope.append(tk.badge('stale for branch head', 'warn'));
      tr.append(scope);
      tr.append(tk.el('td', '', tk.badge(txt(row.applicabilityLabel), APP_TONE[row.applicability] || 'neutral')));
      tr.append(tk.el('td', '', tk.stamp(row.occurredAt)));
      const details = tk.el('td');
      const list = tk.el('div', 'stack-xs');
      if (row.sourceUrl) list.append(extLink(tk, row.sourceUrl, 'Source', 'ops-small'));
      if (row.commands?.length) list.append(detailsBox(tk, state, `verification:${row.id}:commands`, `Commands (${row.commands.length})`, tk.el('ul', 'ops-note-list', ...row.commands.map((cmd) => tk.el('li', 'mono ops-small', cmd)))));
      if (row.limitations?.length) list.append(detailsBox(tk, state, `verification:${row.id}:limitations`, `Limitations (${row.limitations.length})`, tk.el('ul', 'ops-note-list', ...row.limitations.map((lim) => tk.el('li', 'ops-small', lim)))));
      if (row.failureClassifications?.length) list.append(detailsBox(tk, state, `verification:${row.id}:failures`, `Failure classification (${row.failureClassifications.length})`, tk.el('ul', 'ops-note-list', ...row.failureClassifications.slice(0, 12).map((item) => tk.el('li', 'ops-small', `${txt(item.text || item.message)} — ${txt(item.classification || item.kind)}`)))));
      if (row.attribution) list.append(tk.el('span', 'ops-small ops-muted', `Attribution: ${txt(row.attribution.confidence)}`));
      details.append(list);
      tr.append(details);
      body.append(tr);
    }
    if (!rows.length) body.append(tk.el('tr', '', tk.el('td', '', 'No verification records match these filters.')));
    table.append(body); tableHost.append(table);
  };
  for (const select of [productSelect, platformSelect, resultSelect, appSelect]) select.addEventListener('change', paintMatrix);
  matrixSection.append(toolbar, tableHost);
  paintMatrix();
  root.append(matrixSection);

  const reqSection = tk.el('section', 'ops-section');
  reqSection.append(detailsBox(tk, state, 'verification:requests', `Verification requests & claims (${(data.requests || []).length})`, requestsTable(tk, data.requests || [])));
  root.append(reqSection);
  const legend = tk.el('section', 'ops-section');
  legend.append(tk.el('h2', '', 'Applicability rules'));
  const ul = tk.el('ul', 'ops-note-list');
  for (const [key, value] of Object.entries(data.applicabilityLegend || {})) ul.append(tk.el('li', 'ops-small', tk.el('strong', 'mono', key), ` — ${value}`));
  legend.append(ul);
  root.append(legend);
  return root;
}

function requestsTable(tk, requests) {
  if (!requests.length) return tk.el('p', 'ops-muted', 'No verification requests observed.');
  const wrap = tk.el('div', 'ops-table-wrap');
  const table = tk.el('table', 'ops-table');
  table.append(tk.el('thead', '', tk.el('tr', '', ...['Request / claim', 'Type', 'Status', 'Role', 'Product', 'Revision', 'Matched verification', 'Source'].map((label) => tk.el('th', '', label)))));
  const body = tk.el('tbody');
  for (const request of requests) {
    const tr = tk.el('tr');
    tr.append(tk.el('td', '', txt(request.title)), tk.el('td', '', `${request.isClaim ? 'claim' : 'request'}${request.gateType ? ` · ${request.gateType}` : ''}`), tk.el('td', '', tk.badge(txt(request.status, 'unknown'), request.status === 'passed' ? 'ok' : request.status === 'failed' ? 'danger' : 'neutral')), tk.el('td', '', txt(request.targetRoleKey || request.ownerRoleKey)), tk.el('td', '', txt(request.productKey)), tk.el('td', 'mono', short(request.primaryRevision, 14)), tk.el('td', '', request.matchedVerification ? `${txt(request.matchedVerification.result)} · ${txt(request.matchedVerification.title)}` : 'not matched'), tk.el('td', '', request.sourceUrl ? extLink(tk, request.sourceUrl, 'Source', 'ops-small') : '—'));
    body.append(tr);
  }
  table.append(body); wrap.append(table); return wrap;
}

export function renderDriftTab(tk, { data, state, actions }) {
  const root = tk.el('div', 'ops-tab-panel');
  if (!data?.configured) return root;
  const ui = state.findingsUi;
  const filters = data.filters || {};
  const counts = data.counts || {};
  root.append(tk.el('div', 'ops-kpis',
    tk.el('div', 'ops-kpi tone-warn', tk.el('span', 'ops-kpi-value', txt(counts.overall?.unresolved)), tk.el('span', 'ops-kpi-label', 'Unresolved findings')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(counts.overall?.open)), tk.el('span', 'ops-kpi-label', 'Open')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(counts.overall?.acknowledged)), tk.el('span', 'ops-kpi-label', 'Acknowledged')),
    tk.el('div', 'ops-kpi tone-ok', tk.el('span', 'ops-kpi-value', txt(counts.overall?.resolved)), tk.el('span', 'ops-kpi-label', 'Resolved')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(counts.incidents?.unresolved)), tk.el('span', 'ops-kpi-label', 'Open incidents')),
  ));
  const form = tk.el('form', 'ops-toolbar');
  form.setAttribute('aria-label', 'Finding filters');
  const makeSelect = (key, label, options) => {
    const select = tk.el('select'); select.dataset.focusKey = `findings-${key}`;
    for (const [value, text] of options) { const option = tk.el('option'); option.value = value; option.textContent = text; if ((filters[key] || 'all') === value) option.selected = true; select.append(option); }
    return tk.el('label', '', label, select);
  };
  const stateSelect = makeSelect('state', 'State', [['unresolved', 'Unresolved'], ['all', 'All states'], ['open', 'Open'], ['acknowledged', 'Acknowledged'], ['dismissed', 'Dismissed'], ['resolved', 'Resolved']]);
  const categorySelect = makeSelect('category', 'Rule', [['all', 'All rules'], ...(data.facets?.categories || []).map((code) => [code, code])]);
  const severitySelect = makeSelect('severity', 'Severity', [['all', 'All severities'], ['critical', 'Critical'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low'], ['info', 'Info']]);
  const productSelect = makeSelect('product', 'Product', [['all', 'All products'], ...(data.facets?.products || []).map((item) => [item.key, item.name])]);
  const search = tk.el('input'); search.type = 'search'; search.placeholder = 'Search title, summary, subject…'; search.value = filters.q || ''; search.dataset.focusKey = 'findings-q';
  const apply = tk.btn('Apply', null, 'btn-sm'); apply.type = 'submit';
  const reset = tk.btn('Reset', () => actions.setFindingsFilters({ state: 'unresolved', category: 'all', severity: 'all', product: 'all', q: '', incident: null }), 'btn-sm btn-quiet');
  form.append(stateSelect, categorySelect, severitySelect, productSelect, tk.el('label', '', 'Search', search), tk.el('div', 'row', apply, reset));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    actions.setFindingsFilters({
      state: stateSelect.querySelector('select').value, category: categorySelect.querySelector('select').value,
      severity: severitySelect.querySelector('select').value, product: productSelect.querySelector('select').value,
      q: search.value.trim(), incident: filters.incident || null,
    });
  });
  for (const select of [stateSelect.querySelector('select'), categorySelect.querySelector('select'), severitySelect.querySelector('select'), productSelect.querySelector('select')]) {
    select.addEventListener('change', () => form.requestSubmit());
  }
  root.append(form);
  if (filters.incident) {
    const banner = tk.el('div', 'ops-banner info', tk.el('div', 'ops-banner-body', tk.el('strong', '', `Filtered to incident: ${filters.incident}`)), tk.btn('Clear incident filter', () => actions.selectIncident(null), 'btn-sm btn-quiet'));
    root.append(banner);
  }

  const incidentSection = tk.el('section', 'ops-section');
  incidentSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `Incidents (${(data.incidents || []).length})`), tk.el('span', 'ops-small ops-muted', txt(data.ruleDocumentation))));
  const incidentGrid = tk.el('div', 'ops-incident-grid');
  if (!(data.incidents || []).length) incidentGrid.append(tk.el('p', 'ops-muted', 'No findings match the current filters.'));
  for (const incident of data.incidents || []) incidentGrid.append(incidentCard(tk, incident, state, actions));
  incidentSection.append(incidentGrid);
  root.append(incidentSection);

  const listSection = tk.el('section', 'ops-section');
  const pageInfo = data.pageInfo || {};
  listSection.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `Finding records (${txt(pageInfo.total, 0)})`), tk.el('span', 'ops-small ops-muted', `Page offset ${txt(pageInfo.offset, 0)} · showing ${txt(pageInfo.returned, 0)} · ${txt(pageInfo.limit, 25)} per page`)));
  const list = tk.el('div', 'ops-finding-list');
  for (const item of data.items || []) {
    const card = tk.el('article', 'ops-finding-card');
    card.dataset.severity = item.severity || 'low';
    card.dataset.state = item.state || 'open';
    const head = tk.el('div', 'ops-finding-head');
    const title = tk.el('div', 'ops-finding-title');
    const meta = tk.el('div', 'ops-finding-meta');
    appendSafe(meta, tk.badge(txt(item.category), 'neutral'), tk.badge(txt(item.severity), SEV_TONE[item.severity] || 'neutral'), tk.badge(txt(item.state), STATE_TONE[item.state] || 'neutral'), item.humanIntervention ? tk.badge('owner/human action', 'warn') : null, item.confidence ? tk.badge(`confidence: ${txt(item.confidence)}`, 'neutral') : null);
    title.append(meta, tk.el('h3', '', txt(item.title)));
    head.append(title, tk.el('span', 'ops-small mono', short(item.id, 18)));
    card.append(head);
    if (item.summary) card.append(tk.el('p', 'ops-item-summary', item.summary));
    const info = tk.el('div', 'ops-item-meta');
    appendSafe(info, tk.el('span', '', `Rule ${txt(item.category)}`), tk.el('span', '', `Product: ${txt(item.productKey, 'none')}`), tk.el('span', '', `Role: ${txt(item.responsibleRoleKey, 'unassigned')}`), tk.el('span', '', `Last reconciled ${tk.stamp(item.lastReconciledAt)}`), item.incidentKey ? tk.el('span', 'ops-chip', `incident: ${item.incidentTitle || item.incidentKey}`) : null);
    card.append(info);
    if (item.suggestedResolution) card.append(tk.el('p', 'ops-small', tk.el('strong', '', 'Suggested resolution: '), item.suggestedResolution));
    if (item.evidencePreview?.length) card.append(evidenceInline(tk, item.evidencePreview, 2));
    const actionsRow = tk.el('div', 'ops-link-row');
    actionsRow.append(tk.btn('Details & history', () => actions.openFinding(item.id), 'btn-sm'), tk.btn('Investigate', () => actions.openInvestigation(item.id), 'btn-sm btn-quiet'));
    if (item.incidentKey) actionsRow.append(tk.btn('Filter incident', () => actions.selectIncident(item.incidentKey), 'btn-sm btn-quiet'));
    card.append(actionsRow);
    list.append(card);
  }
  if (!(data.items || []).length) list.append(tk.el('p', 'ops-muted', 'No finding records match the current filters.'));
  listSection.append(list);
  if (pageInfo.hasMore) {
    const btn = tk.btn(ui.loadingMore ? 'Loading…' : `Load more findings (${pageInfo.total - pageInfo.offset - pageInfo.returned} remaining)`, () => actions.findingsLoadMore(), 'btn-sm');
    btn.disabled = ui.loadingMore === true; btn.dataset.focusKey = 'findings-load-more';
    listSection.append(tk.el('div', 'ops-link-row', btn));
  }
  root.append(listSection);
  return root;
}

function statusBadge(tk, label, tone = 'neutral') { return tk.badge(txt(label), tone); }

function gateTable(tk, title, gates, state, actions, { empty = 'None recorded.' } = {}) {
  const wrap = tk.el('div', 'stack-sm');
  wrap.append(tk.el('h4', 'label-caps', `${title} (${gates.length})`));
  if (!gates.length) { wrap.append(tk.el('p', 'ops-muted', empty)); return wrap; }
  const tableWrap = tk.el('div', 'ops-table-wrap');
  const table = tk.el('table', 'ops-table');
  table.append(tk.el('thead', '', tk.el('tr', '', ...['Gate', 'Status', 'Owner', 'Required verification / impact', 'Drift'].map((label) => tk.el('th', '', label)))));
  const body = tk.el('tbody');
  for (const gate of gates) {
    const tr = tk.el('tr');
    tr.append(tk.el('td', '', tk.el('strong', '', txt(gate.title)), gate.id ? tk.el('div', 'ops-small mono ops-muted', txt(gate.id)) : null));
    tr.append(tk.el('td', '', statusBadge(tk, gate.status, ['passed', 'closed', 'done', 'resolved'].includes(String(gate.status || '').toLowerCase()) ? 'ok' : 'warn')));
    tr.append(tk.el('td', '', txt(gate.ownerRoleKey, 'unassigned')));
    tr.append(tk.el('td', '', [gate.requiredVerification, gate.impact].filter(Boolean).join(' · ') || '—'));
    const drift = tk.el('td');
    for (const id of gate.driftFindingIds || []) drift.append(tk.btn('Open finding', () => actions.openFinding(id), 'btn-sm btn-quiet'));
    tr.append(drift);
    body.append(tr);
  }
  table.append(body); tableWrap.append(table); wrap.append(tableWrap);
  return wrap;
}

function packagingPanel(tk, product, state, actions) {
  const packaging = product.reconciled?.packaging;
  if (!packaging) return tk.el('p', 'ops-muted', 'No packaging validation review is attached to this product.');
  const section = tk.el('section', 'ops-section');
  section.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Packaging review validation'), tk.el('div', 'ops-link-row', statusBadge(tk, packaging.validationStatus, packaging.validationStatus === 'validated' ? 'info' : 'warn'), tk.el('span', 'ops-small mono', `reviewed ${short(packaging.reviewedRevision, 12)}`))));
  section.append(kv(tk, [
    ['Reviewed revision', packaging.reviewedRevision],
    ['Reviewed at', packaging.reviewedAt ? tk.stamp(packaging.reviewedAt) : null],
    ['Reviewed by', packaging.reviewedByRoleKey],
    ['Review source', packaging.sourceUrl ? extLink(tk, packaging.sourceUrl, 'Packaging review comment', 'ops-small') : null, true],
  ]));
  if (packaging.studio) {
    const studio = packaging.studio;
    const box = tk.el('div', 'ops-state ops-state-reconciled');
    box.append(tk.el('span', 'ops-state-label', 'Packaging script executable verification'), tk.el('div', 'ops-link-row', statusBadge(tk, studio.status, studio.status === 'source_fixed_pending_declared_candidate' ? 'info' : studio.status === 'not_confirmed' ? 'ok' : 'warn'), studio.findingId ? tk.btn('Open drift finding', () => actions.openFinding(studio.findingId), 'btn-sm btn-quiet') : null));
    box.append(kv(tk, [
      ['Claim validated', studio.validated ? 'yes' : 'no'],
      ['Defect confirmed', studio.confirmed === true ? 'yes' : studio.confirmed === false ? 'no' : 'unvalidated'],
      ['Build line', studio.analysis?.buildLineNumber ? `scripts/package.ps1:${studio.analysis.buildLineNumber}` : null],
      ['Build command', studio.analysis?.buildLine || null],
      ['Copy line', studio.analysis?.copyLineNumber ? `scripts/package.ps1:${studio.analysis.copyLineNumber}` : null],
      ['Copy command', studio.analysis?.copyLine || null],
      ['Locked/offline/target flags', studio.analysis ? `${studio.analysis.buildHasLocked ? 'locked' : 'missing locked'}, ${studio.analysis.buildHasOffline ? 'offline' : 'missing offline'}, ${studio.analysis.buildHasTargetDir ? 'dedicated target' : 'missing target-dir'}` : null],
      ['Fix reported', studio.fixReportedAt ? `${tk.stamp(studio.fixReportedAt)}` : null],
      ['Fix in source revision', studio.fixedInSourceRevision ? short(studio.fixedInSourceRevision, 16) : null],
      ['Package verification', studio.status === 'source_fixed_pending_declared_candidate' ? 'pending on declared candidate package' : txt(studio.status)],
    ]));
    const links = tk.el('div', 'ops-link-row');
    if (studio.evidenceUrl) links.append(extLink(tk, studio.evidenceUrl, 'Build-line evidence', 'ops-small'));
    if (studio.copyEvidenceUrl) links.append(extLink(tk, studio.copyEvidenceUrl, 'Copy-line evidence', 'ops-small'));
    if (studio.fixReportedSourceUrl) links.append(extLink(tk, studio.fixReportedSourceUrl, 'Fix report', 'ops-small'));
    if (studio.fixedInSourceEvidenceUrl) links.append(extLink(tk, studio.fixedInSourceEvidenceUrl, 'Fixed source evidence', 'ops-small'));
    box.append(links);
    section.append(box);
  }
  if (packaging.notices) {
    const notices = packaging.notices;
    const box = tk.el('div', 'ops-state ops-state-reconciled');
    box.append(tk.el('span', 'ops-state-label', 'Workspace notices & licensing policy'), tk.el('div', 'ops-link-row', statusBadge(tk, notices.status, notices.ownerDecisionPending ? 'danger' : notices.resolvedByPolicy ? 'ok' : 'warn'), notices.findingId ? tk.btn('Open drift finding', () => actions.openFinding(notices.findingId), 'btn-sm btn-quiet') : null));
    box.append(kv(tk, [
      ['Independent workspace', notices.workspaceAbout?.workspacePath || 'configured workspace'],
      ['Workspace about/policy file', notices.workspaceAbout?.path || notices.runeAboutPresent ? 'present' : 'absent'],
      ['Workspace accepts attention license', notices.runeAboutAcceptsBsl ? 'yes' : 'no'],
      ['Accepted licenses (root)', notices.acceptedLicenses?.join(', ')],
      ['Affected crates', notices.licensing?.crates?.join(', ')],
      ['Licenses', notices.licensing?.licenses?.join(', ')],
      ['Cargo-about fails', notices.licensing?.cargoAboutFails ? 'yes' : null],
      ['Policy decision', notices.policyDecision ? `${notices.policyDecision.status} · ${notices.policyDecision.roleKey || 'unknown role'} · ${tk.stamp(notices.policyDecision.occurredAt)}` : 'not recorded as first-person policy directive'],
      ['Recorded owner approval', notices.recordedOwnerApproval ? `comment ${notices.recordedOwnerApproval.commentId} · @${notices.recordedOwnerApproval.authorLogin || 'unknown'} · ${notices.recordedOwnerApproval.provenance}` : 'none observed'],
      ['Owner approval provenance', notices.recordedOwnerApproval?.provenanceUncertainty],
      ['Independently authenticated owner authorization', notices.authenticatedOwnerAuthorization?.granted ? 'observed' : 'not established — recorded GitHub comment via shared account is not authenticated RizzForge authority'],
      ['Release Engineering recognition', notices.releaseEngineeringRecognition?.commentId ? `comment ${notices.releaseEngineeringRecognition.commentId}` : 'not observed'],
      ['Configuration implemented', `${notices.configurationImplemented?.status || 'not observed'}`],
      ['Dependency notices generated', `${notices.noticesGenerated?.status || 'not observed'}`],
      ['Packaged notices verified', `${notices.packagedNoticesVerified?.verified ? 'yes' : (notices.packagedNoticesVerified?.status || 'not observed')}`],
      ['Owner decision pending', notices.ownerDecisionPending ? 'yes' : 'no'],
      ['Notices verified', notices.noticesVerified ? 'yes' : 'no'],
      ['Policy decision required', notices.ownerDecisionPending || notices.policyDecisionRequired ? 'yes' : 'no'],
    ]));
    if (notices.licensing?.summary) box.append(tk.el('p', 'ops-item-summary', notices.licensing.summary));
    if (notices.ownerDecisionPending) box.append(tk.el('div', 'ops-banner danger', tk.el('div', 'ops-banner-body', tk.el('strong', '', 'Owner decision required'), tk.el('span', '', `Notice coverage remains incomplete until the ${notices.licensing?.licenses?.join('/') || 'licensing'} policy decision is made by the owner and notices are generated/verified.`))));
    else if (notices.recordedOwnerApproval) box.append(tk.el('div', 'ops-banner info', tk.el('div', 'ops-banner-body', tk.el('strong', '', 'Recorded owner approval present — implementation and provenance caveat'), tk.el('span', '', `${notices.recordedOwnerApproval.provenanceUncertainty} Configuration=${notices.configurationImplemented?.status || 'not_observed'}, notices=${notices.noticesGenerated?.status || 'not_observed'}, packaged verification=${notices.packagedNoticesVerified?.status || 'not_observed'}.`))));
    if (notices.policyDecision?.sourceUrl) box.append(evidenceInline(tk, [{ label: 'Latest policy note', url: notices.policyDecision.sourceUrl }], 1));
    if (notices.recordedOwnerApproval?.sourceUrl) box.append(evidenceInline(tk, [{ label: 'Recorded owner approval comment', url: notices.recordedOwnerApproval.sourceUrl }, ...(notices.releaseEngineeringRecognition?.sourceUrl ? [{ label: 'Release Engineering recognition', url: notices.releaseEngineeringRecognition.sourceUrl }] : [])], 2));
    section.append(box);
  }
  if (packaging.licensingReviews?.length) {
    const list = tk.el('ul', 'ops-list');
    for (const review of packaging.licensingReviews) {
      const li = tk.el('li', 'ops-list-item');
      li.append(tk.el('div', 'ops-item-title', `${txt(review.roleKey)} · ${tk.stamp(review.occurredAt)}`, review.identityVerified ? tk.badge('checksum/SPDX identity reviewed', 'ok') : null, review.policyStillPending ? tk.badge('policy remains with owner', 'warn') : null, review.recommendation ? tk.badge('recommendation only', 'info') : null));
      if (review.note) li.append(tk.el('div', 'ops-item-summary', review.note));
      if (review.sourceUrl) li.append(extLink(tk, review.sourceUrl, 'Licensing review source', 'ops-small'));
      list.append(li);
    }
    section.append(tk.el('h3', '', 'Licensing reviews'), list);
  }
  if (packaging.evidence?.length) {
    const ul = tk.el('ul', 'ops-evidence-list');
    for (const item of packaging.evidence) {
      const li = tk.el('li');
      li.append(extLink(tk, item.url, item.label || 'Packaging evidence', 'ops-small'));
      if (item.excerpt) li.append(tk.el('div', 'ops-small mono ops-muted', String(item.excerpt).slice(0, 180)));
      ul.append(li);
    }
    section.append(tk.el('h3', '', 'Source evidence'), ul);
  }
  return section;
}

function productReleaseDetail(tk, product, data, state, actions) {
  const box = tk.el('div', 'stack');
  const head = tk.el('section', 'ops-section');
  head.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `${txt(product.name)} · v${txt(product.version)}`), tk.el('div', 'ops-link-row', product.independent ? tk.badge('Independent product', 'info') : tk.badge(`${product.name} release track`, 'neutral'), tk.badge(product.reconciled?.releaseReady ? 'reconciled: release-ready' : 'reconciled: not release-ready', product.reconciled?.releaseReady ? 'ok' : 'warn'), product.docUrl ? extLink(tk, product.docUrl, 'Readiness document', 'ops-small') : null)));
  if (product.independent) head.append(tk.el('p', 'ops-muted', txt(product.independenceNote)));
  head.append(tk.el('p', 'ops-item-summary', txt(product.reconciled?.headline)));
  box.append(head);

  const grid = tk.el('div', 'ops-state-grid');
  const doc = tk.el('div', 'ops-state ops-state-documented');
  doc.append(tk.el('span', 'ops-state-label', 'Documented state'), tk.el('span', 'ops-small ops-muted', txt(product.documented?.source)));
  doc.append(kv(tk, [
    ['Status', product.documented?.status], ['Version', product.documented?.version],
    ['Candidate revision', product.documented?.candidateRevision],
    ['Candidate tree', product.documented?.candidateTree],
    ['Frontend', product.independent ? 'Not applicable (independent product)' : txt(product.documented?.intendedFrontend, 'Not recorded')],
    ['Generated', product.documented?.generatedAt ? tk.stamp(product.documented.generatedAt) : null],
    ['Candidate selected', product.independent ? 'not applicable' : product.documented?.candidateSelected ? 'yes' : 'no'],
    ['No-RC flag in manifest', product.independent ? null : product.documented?.noRcSelected === true ? 'true — manifest says no RC selected' : null],
    ['Open gates', `${txt(product.documented?.openGateCount, '0')}`],
  ]));
  if (product.documented?.sourceUrl) doc.append(evidenceInline(tk, [{ label: 'Readiness source', url: product.documented.sourceUrl }], 1));
  grid.append(doc);

  const obs = tk.el('div', 'ops-state ops-state-observed');
  obs.append(tk.el('span', 'ops-state-label', 'Latest observed state'), tk.el('span', 'ops-small ops-muted', txt(product.latestObserved?.source)));
  obs.append(kv(tk, [
    ['Candidate revision', product.independent ? 'Not applicable (independent product)' : product.latestObserved?.candidateRevision],
    ['Candidate tree', product.independent ? null : product.latestObserved?.candidateTree],
    ['Frontend', product.independent ? 'Not applicable (independent product)' : txt(product.latestObserved?.intendedFrontend, 'Not recorded')],
    ['Declared', product.latestObserved?.declaredAt ? `${tk.stamp(product.latestObserved.declaredAt)} by ${txt(product.latestObserved.declaredByRoleName || product.latestObserved.declaredByRoleKey)}` : null],
    ['Declaration confidence', product.latestObserved?.confidence],
    ['Version bumped', product.latestObserved?.versionBumped === true ? 'yes' : product.latestObserved?.versionBumped === false ? 'no' : null],
    ['Branch', product.latestObserved?.branch],
    ['Branch head (latest observed)', product.latestObserved?.branchHead ? `${product.latestObserved.branchHead}${product.latestObserved.branchHeadBeyondCandidate ? ' (beyond declared candidate)' : ' (matches candidate)'}` : null],
    ['Task / notice', product.latestObserved?.title],
  ]));
  if (product.latestObserved?.sourceUrl) obs.append(evidenceInline(tk, [{ label: 'Latest declaration / evidence source', url: product.latestObserved.sourceUrl }], 1));
  if (product.latestObserved?.latestRespin) {
    const r = product.latestObserved.latestRespin;
    obs.append(tk.el('div', 'ops-closure', tk.el('strong', '', `Latest respin update: ${txt(r.title)}`), tk.el('span', 'ops-small', `${tk.stamp(r.reportedAt)} · branch ${txt(r.branch)} · head ${txt(r.head)}`), tk.el('div', 'ops-link-row', tk.badge(r.lockfileFixed ? 'lockfile fix reported' : 'lockfile fix not observed', r.lockfileFixed ? 'info' : 'neutral'), tk.badge(r.packagingFixed ? 'packaging fix reported' : 'packaging fix not observed', r.packagingFixed ? 'info' : 'neutral'), r.exactPinPending ? tk.badge('exact pin pending', 'warn') : null, r.sourceUrl ? extLink(tk, r.sourceUrl, 'Source', 'ops-small') : null)));
  }
  grid.append(obs);

  const rec = tk.el('div', `ops-state ops-state-reconciled${product.reconciled?.releaseReady ? ' is-ready' : ''}`);
  rec.append(tk.el('span', 'ops-state-label', 'Reconciled operational state'), tk.el('p', 'ops-item-summary', txt(product.reconciled?.headline)));
  rec.append(kv(tk, [
    ['Release-ready (reconciled)', product.reconciled?.releaseReady ? 'yes' : 'no — not a release authorization'],
    ['Candidate aligned with docs', product.reconciled?.candidateAligned === true ? 'yes' : product.reconciled?.candidateAligned === false ? 'no' : null],
    ['Effective candidate', product.reconciled?.candidateRevision],
    ['Candidate tree', product.reconciled?.candidateTree],
    ['Frontend', product.independent ? 'Not applicable (independent product)' : txt(product.reconciled?.intendedFrontend, 'Not recorded')],
    ['Open gates', `${txt(product.reconciled?.openGateCount, '0')} (${txt(product.reconciled?.openGateCounts?.releaseBlockers, '0')} blockers, ${txt(product.reconciled?.openGateCounts?.defects, '0')} defects, ${txt(product.reconciled?.openGateCounts?.requirements, '0')} requirements)`],
  ]));
  if (product.reconciled?.discrepancies?.length) {
    rec.append(tk.el('h4', 'label-caps', `Conflicts & caveats (${product.reconciled.discrepancies.length})`));
    const ul = tk.el('ul', 'ops-discrepancy-list');
    for (const item of product.reconciled.discrepancies) {
      const li = tk.el('li', `ops-discrepancy tone-${item.tone || 'warn'}`);
      li.append(tk.el('strong', '', txt(item.title)), tk.el('span', 'ops-small ops-muted', txt(item.detail)));
      const row = tk.el('div', 'ops-link-row');
      if (item.findingId) row.append(tk.btn('Open finding', () => actions.openFinding(item.findingId), 'btn-sm btn-quiet'), tk.btn('Investigate', () => actions.openInvestigation(item.findingId), 'btn-sm btn-quiet'));
      if (item.evidenceUrl) row.append(extLink(tk, item.evidenceUrl, 'Evidence', 'ops-small'));
      if (row.childElementCount) li.append(row);
      ul.append(li);
    }
    rec.append(ul);
  }
  if (product.reconciled?.notes?.length) {
    rec.append(tk.el('h4', 'label-caps', 'Packaging & licensing notes'));
    const ul = tk.el('ul', 'ops-note-list');
    for (const note of product.reconciled.notes) ul.append(tk.el('li', 'ops-small', note));
    rec.append(ul);
  }
  if (product.reconciled?.nextSteps?.length) {
    rec.append(tk.el('h4', 'label-caps', 'Next steps'));
    const ol = tk.el('ol', 'ops-step-list');
    for (const step of product.reconciled.nextSteps) ol.append(tk.el('li', 'ops-small', step));
    rec.append(ol);
  }
  grid.append(rec);
  box.append(grid);

  // Gates
  const gatesSection = tk.el('section', 'ops-section');
  gatesSection.append(tk.el('h2', '', 'Release gates, requirements & known defects'));
  if (product.independent) gatesSection.append(tk.el('p', 'ops-muted', `${product.name} gates are independent product requirements; they do not block the primary product release unless explicitly selected.`));
  gatesSection.append(gateTable(tk, 'Release blockers', product.blockers || [], state, actions));
  gatesSection.append(gateTable(tk, 'Requirements', product.requirements || [], state, actions, { empty: 'No separate product requirements extracted.' }));
  gatesSection.append(gateTable(tk, 'Known defects', product.knownDefects || [], state, actions));
  gatesSection.append(detailsBox(tk, state, `releases:${product.key}:manual`, `Manual / hardware / interactive work (${(product.manualWork || []).length})`, gateTable(tk, 'Manual work', product.manualWork || [], state, actions, { empty: 'No separate manual/hardware items extracted.' })));
  box.append(gatesSection);

  if ((product.releaseArtifacts || []).length || (product.productDefects || []).length || (product.versionDiscrepancies || []).length || (product.forgeCombinations || []).length) {
    const evSection = tk.el('section', 'ops-section');
    evSection.append(tk.el('h2', '', 'Artifacts, defects and platform evidence'));
    for (const artifact of product.releaseArtifacts || []) {
      evSection.append(tk.el('div', 'ops-state ops-state-reconciled',
        tk.el('span', 'ops-state-label', `Private artifact · ${txt(artifact.name)}`),
        tk.el('div', 'ops-link-row', tk.badge(artifact.distribution || 'private', 'info'), artifact.state?.blocked ? tk.badge('blocked by confirmed defect', 'danger') : null, tk.badge('not public-release evidence', 'warn')),
        kv(tk, [['SHA-256', artifact.sha256], ['Source pin', artifact.revision], ['Git tree', artifact.tree], ['Size / files', artifact.sizeMiB ? `${artifact.sizeMiB} MiB · ${artifact.fileCount ?? '?'} files` : null], ['Package manifest checked', artifact.packageChecks?.manifestInternalConsistency ? `yes (${artifact.packageChecks.manifestEntries ?? '?'} entries)` : 'not confirmed'], ['Runtime verified', artifact.runtimeVerified ? 'yes' : 'no'], ['Release ready', 'no']]),
        artifact.sourceUrl ? evidenceInline(tk, [{ label: 'Artifact delivery report', url: artifact.sourceUrl }], 1) : null));
    }
    for (const defect of product.productDefects || []) {
      evSection.append(tk.el('div', 'ops-state ops-state-reconciled',
        tk.el('span', 'ops-state-label', `Confirmed product defect · ${txt(defect.kind)}`),
        tk.el('div', 'ops-link-row', tk.badge(defect.confirmed ? 'confirmed' : 'unconfirmed', defect.confirmed ? 'danger' : 'warn'), defect.blocking ? tk.badge('respin-blocking', 'danger') : null, tk.badge(defect.fullVerificationComplete ? 'full verification complete' : 'full verification incomplete', 'warn'), defect.replacementCandidateRequired ? tk.badge('replacement candidate required', 'warn') : null),
        tk.el('p', 'ops-item-summary', txt(defect.title)), kv(tk, [['Revision', defect.revision], ['Tree', defect.tree], ['Public release', defect.publicReleaseBlocked ? 'BLOCKED' : 'not blocked by this defect']]),
        defect.sourceUrl ? evidenceInline(tk, [{ label: 'Defect report', url: defect.sourceUrl }], 1) : null));
    }
    for (const versionIssue of product.versionDiscrepancies || []) {
      evSection.append(tk.el('div', 'ops-state ops-state-reconciled', tk.el('span', 'ops-state-label', 'Independent package-version discrepancy'), tk.el('p', 'ops-item-summary', `${txt(versionIssue.packageName)} reports ${txt(versionIssue.packageVersion)} while root workspace reports ${txt(versionIssue.workspaceVersion)} — separate from root workspace version checks.`), versionIssue.sourceUrl ? evidenceInline(tk, [{ label: 'Version report', url: versionIssue.sourceUrl }], 1) : null));
    }
    for (const combo of product.forgeCombinations || []) {
      evSection.append(tk.el('div', 'ops-state ops-state-observed', tk.el('span', 'ops-state-label', `${txt(productName || 'Independent product')} ${txt(combo.platform)} combination`), tk.el('p', 'ops-item-summary', `Adapter ${short(combo.adapterRevision, 12)} · Host ${short(combo.hostRevision, 12)} · Clock ${short(combo.clockRevision, 12)} · ${txt(combo.scope)} · ${txt(combo.result)} (accepted exact-pin combination; independent of Desktop readiness).`), combo.sourceUrl ? evidenceInline(tk, [{ label: 'Combination evidence', url: combo.sourceUrl }], 1) : null));
    }
    box.append(evSection);
  }
  if (!product.independent) {
    box.append(packagingPanel(tk, product, state, actions));
    const declarations = tk.el('section', 'ops-section');
    declarations.append(tk.el('h2', '', `Candidate declarations (${(data.candidateDeclarations || []).length})`));
    if (!(data.candidateDeclarations || []).length) declarations.append(tk.el('p', 'ops-muted', 'No candidate declarations observed.'));
    const list = tk.el('ul', 'ops-list');
    for (const declaration of data.candidateDeclarations || []) {
      const li = tk.el('li', 'ops-list-item');
      li.append(tk.el('div', 'ops-item-title', `${txt(declaration.title)}`), tk.el('div', 'ops-item-meta', tk.badge(`v${txt(declaration.version)}`, 'neutral'), tk.badge(declaration.frontend || 'frontend unknown', 'info'), declaration.versionBumped ? tk.badge('version bumped', 'ok') : tk.badge('version bump not observed', 'warn'), tk.badge(`confidence: ${txt(declaration.confidence)}`, 'neutral'), tk.el('span', '', tk.stamp(declaration.declaredAt))));
      li.append(kv(tk, [['Revision', declaration.revision], ['Tree', declaration.tree], ['Branch', declaration.branch], ['Declared by', declaration.roleName || declaration.declaredByRoleKey], ['Comment', declaration.commentId]]));
      if (declaration.includedRevisions?.length) li.append(detailsBox(tk, state, `declaration:${declaration.id}:included`, `Included revisions (${declaration.includedRevisions.length})`, tk.el('ul', 'ops-note-list', ...declaration.includedRevisions.map((item) => tk.el('li', 'ops-small', `${txt(item.branch)} @ ${short(item.revision, 12)} — ${txt(item.notes)}`)))));
      if (declaration.deferred?.length) li.append(detailsBox(tk, state, `declaration:${declaration.id}:deferred`, `Deferred scope (${declaration.deferred.length})`, tk.el('ul', 'ops-note-list', ...declaration.deferred.map((item) => tk.el('li', 'ops-small', txt(item))))));
      if (declaration.sourceUrl) li.append(extLink(tk, declaration.sourceUrl, 'Declaration source', 'ops-small'));
      list.append(li);
    }
    declarations.append(list);
    box.append(declarations);

    if (product.candidateGateFindings?.length) {
      const section = tk.el('section', 'ops-section');
      section.append(tk.el('h2', '', `Candidate gate findings (${product.candidateGateFindings.length})`));
      const ul = tk.el('ul', 'ops-list');
      for (const item of product.candidateGateFindings) {
        const li = tk.el('li', 'ops-list-item');
        li.append(tk.el('div', 'ops-item-title', `${txt(item.gate || item.kind || 'gate')} · candidate ${short(item.candidateRevision, 12)}`), tk.el('div', 'ops-item-meta', tk.badge(txt(item.status || item.classification || 'recorded'), 'warn'), tk.el('span', '', tk.stamp(item.observedAt || item.reportedAt))));
        if (item.summary || item.note) li.append(tk.el('div', 'ops-item-summary', txt(item.summary || item.note)));
        if (item.sourceUrl) li.append(extLink(tk, item.sourceUrl, 'Source', 'ops-small'));
        if (item.driftFindingIds?.length) li.append(tk.el('div', 'ops-link-row', ...item.driftFindingIds.map((id) => tk.btn('Open drift finding', () => actions.openFinding(id), 'btn-sm btn-quiet'))));
        ul.append(li);
      }
      section.append(ul); box.append(section);
    }
    if (product.integrationGaps?.length) {
      const section = tk.el('section', 'ops-section');
      section.append(tk.el('h2', '', `Integration decisions (${product.integrationGaps.length})`));
      const ul = tk.el('ul', 'ops-list');
      for (const gap of product.integrationGaps) {
        const li = tk.el('li', 'ops-list-item');
        li.append(tk.el('div', 'ops-item-title', `${txt(gap.branch)} @ ${short(gap.revision, 12)} vs candidate ${short(gap.candidateRevision, 12)}`), tk.el('div', 'ops-item-meta', tk.badge(txt(gap.status, 'recorded'), gap.status === 'included' ? 'ok' : gap.status === 'deferred' ? 'neutral' : 'warn'), tk.el('span', '', tk.stamp(gap.detectedAt))));
        li.append(tk.el('div', 'ops-item-summary', txt(gap.note)));
        if (gap.sourceUrl) li.append(extLink(tk, gap.sourceUrl, 'Source', 'ops-small'));
        if (gap.driftFindingIds?.length) li.append(tk.el('div', 'ops-link-row', ...gap.driftFindingIds.map((id) => tk.btn('Open drift finding', () => actions.openFinding(id), 'btn-sm btn-quiet'))));
        ul.append(li);
      }
      section.append(ul); box.append(section);
    }
    if (data.respinUpdates?.length) {
      const section = tk.el('section', 'ops-section');
      section.append(tk.el('h2', '', `Respin updates (${data.respinUpdates.length})`));
      const ul = tk.el('ul', 'ops-list');
      for (const update of data.respinUpdates) {
        const li = tk.el('li', 'ops-list-item');
        li.append(tk.el('div', 'ops-item-title', txt(update.title)), tk.el('div', 'ops-item-meta', tk.el('span', '', tk.stamp(update.reportedAt)), update.branch ? tk.el('span', '', update.branch) : null, update.head ? tk.el('span', 'mono', `head ${short(update.head, 12)}`) : null, update.reportedByRoleKey ? tk.el('span', '', update.reportedByRoleKey) : null));
        if (update.note) li.append(detailsBox(tk, state, `respin:${update.id}`, 'Respin details', tk.el('p', 'ops-item-summary', update.note)));
        if (update.licensing) li.append(tk.el('div', 'ops-small ops-muted', `Licensing: ${txt(update.licensing.summary)}`));
        if (update.sourceUrl) li.append(extLink(tk, update.sourceUrl, 'Source', 'ops-small'));
        ul.append(li);
      }
      section.append(ul); box.append(section);
    }
  }
  return box;
}

export function renderReleasesTab(tk, { data, state, actions }) {
  const root = tk.el('div', 'ops-tab-panel');
  if (!data?.configured) return root;
  const products = data.products || [];
  if (!state.releaseProduct || !products.some((item) => item.key === state.releaseProduct)) state.releaseProduct = products.find((item) => item.independent !== true)?.key || products[0]?.key || null;
  const top = tk.el('section', 'ops-section');
  top.append(tk.el('div', 'ops-section-head', tk.el('h2', '', 'Release & product readiness'), tk.el('span', 'ops-small ops-muted', `Release ${txt(data.release?.version)} · documented ${txt(data.release?.status)} · never implies release authorization`)));
  if (data.release?.docUrl) top.append(evidenceInline(tk, [{ label: 'Release readiness manifest', url: data.release.docUrl }], 1));
  const selector = tk.el('div', 'ops-link-row');
  for (const product of products) {
    const btn = tk.btn(product.name, () => {
      state.releaseProduct = product.key;
      paint();
      selectors.forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.productKey === product.key)));
    }, 'btn-sm');
    btn.dataset.productKey = product.key; btn.dataset.focusKey = `release-product-${product.key}`;
    btn.setAttribute('aria-pressed', String(product.key === state.releaseProduct));
    btn.classList.toggle('btn-primary', product.key === state.releaseProduct);
    selector.append(btn);
  }
  const selectors = [...selector.children];
  top.append(selector);
  const host = tk.el('div', 'stack');
  root.append(top, host);
  const paint = () => {
    const product = products.find((item) => item.key === state.releaseProduct) || null;
    host.replaceChildren();
    if (product) host.append(productReleaseDetail(tk, product, data, state, actions));
    const extra = tk.el('section', 'ops-section');
    extra.append(tk.el('h2', '', 'Policy decisions & findings index'));
    const policy = data.policyDecisions || [];
    if (policy.length) {
      const ul = tk.el('ul', 'ops-list');
      for (const item of policy) {
        const li = tk.el('li', 'ops-list-item');
        li.append(tk.el('div', 'ops-item-title', `${txt(item.status)} · ${txt(item.roleKey)} · ${tk.stamp(item.occurredAt)}`));
        if (item.note) li.append(tk.el('div', 'ops-item-summary', String(item.note).slice(0, 500)));
        if (item.sourceUrl) li.append(extLink(tk, item.sourceUrl, 'Source', 'ops-small'));
        ul.append(li);
      }
      extra.append(tk.el('h3', '', 'Policy decisions parsed from evidence'), ul);
    } else extra.append(tk.el('p', 'ops-muted', 'No policy decision accepted in observed evidence.'));
    if (data.decisions?.pending?.length) {
      const ul = tk.el('ul', 'ops-list');
      for (const decision of data.decisions.pending) {
        const li = tk.el('li', 'ops-list-item');
        li.append(tk.el('div', 'ops-item-title', txt(decision.title)), tk.el('div', 'ops-item-summary', cleanProse(decision.text).slice(0, 400)), tk.el('div', 'ops-link-row', tk.btn('Open decision register', () => actions.navigate('decisions'), 'btn-sm btn-quiet'), decision.sourceUrl ? extLink(tk, decision.sourceUrl, 'Source', 'ops-small') : null));
        ul.append(li);
      }
      extra.append(tk.el('h3', '', `Pending owner decision(s) (${data.decisions.pending.length})`), ul);
    }
    if (data.findingsIndex?.length) {
      const ul = tk.el('ul', 'ops-list');
      for (const finding of data.findingsIndex) {
        const li = tk.el('li', 'ops-list-item');
        li.append(tk.el('div', 'ops-item-title', `${txt(finding.category)} · ${txt(finding.severity)} · ${txt(finding.title)}`), tk.el('div', 'ops-link-row', tk.btn('Details', () => actions.openFinding(finding.id), 'btn-sm btn-quiet'), tk.btn('Investigate', () => actions.openInvestigation(finding.id), 'btn-sm btn-quiet')));
        ul.append(li);
      }
      extra.append(detailsBox(tk, state, 'releases:findings-index', `Open product findings (${data.findingsIndex.length})`, ul));
    }
    host.append(extra);
  };
  paint();
  return root;
}

export function renderDecisionsTab(tk, { data, state, actions }) {
  const root = tk.el('div', 'ops-tab-panel');
  if (!data?.configured) return root;
  root.append(tk.el('div', 'ops-banner info', tk.el('div', 'ops-banner-body', tk.el('strong', '', 'Read-only human decision register'), tk.el('span', '', 'Rizzforge surfaces decisions derived from observed evidence and parsed directives. It does not make decisions, approve licensing policy, or dispatch any action. Record decisions in your normal governance channel.'))));
  root.append(tk.el('div', 'ops-kpis',
    tk.el('div', 'ops-kpi tone-danger', tk.el('span', 'ops-kpi-value', txt(data.counts?.pending)), tk.el('span', 'ops-kpi-label', 'Pending owner decisions')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(data.counts?.derived)), tk.el('span', 'ops-kpi-label', 'Derived from evidence')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(data.counts?.conflicts)), tk.el('span', 'ops-kpi-label', 'Conflicting findings')),
    tk.el('div', 'ops-kpi', tk.el('span', 'ops-kpi-value', txt(data.counts?.total)), tk.el('span', 'ops-kpi-label', 'Recorded decisions/directives')),
  ));
  const pendingSection = tk.el('section', 'ops-section');
  pendingSection.append(tk.el('h2', '', 'Pending decisions'));
  if (!(data.pending || []).length) pendingSection.append(tk.el('p', 'ops-muted', 'No pending owner decisions detected.'));
  const grid = tk.el('div', 'ops-incident-grid');
  for (const item of data.pending || []) {
    const card = tk.el('article', `ops-decision-card${item.derived ? ' derived' : ''}`);
    const head = tk.el('div', 'ops-finding-head');
    head.append(tk.el('div', 'stack-xs', tk.el('div', 'ops-item-meta', tk.badge(item.derived ? 'Derived from evidence' : 'Recorded request', item.derived ? 'warn' : 'info'), item.blocking ? tk.badge(`Blocks: ${item.blocking}`, 'danger') : null, item.requestedAt ? tk.el('span', 'ops-small ops-muted', tk.stamp(item.requestedAt)) : null), tk.el('h3', '', txt(item.title))));
    if (item.sourceUrl) head.append(extLink(tk, item.sourceUrl, 'Source', 'ops-small'));
    card.append(head);
    card.append(tk.el('p', 'ops-item-summary', txt(cleanProse(item.text))));
    if (item.options?.length) {
      const ul = tk.el('ul', 'ops-option-list');
      for (const option of item.options) ul.append(tk.el('li', '', option));
      card.append(tk.el('span', 'label-caps', 'Recorded options'), ul);
    }
    if (item.evidence?.length) card.append(evidenceInline(tk, item.evidence, 4));
    grid.append(card);
  }
  pendingSection.append(grid);
  root.append(pendingSection);

  if (data.conflicts?.length) {
    const section = tk.el('section', 'ops-section');
    section.append(tk.el('h2', '', `Conflicting / human-intervention findings (${data.conflicts.length})`));
    for (const finding of data.conflicts) section.append(tk.el('div', 'ops-link-row', tk.badge(txt(finding.category), 'danger'), tk.el('strong', '', txt(finding.title)), tk.btn('Details', () => actions.openFinding(finding.id), 'btn-sm btn-quiet')));
    root.append(section);
  }

  const directives = tk.el('section', 'ops-section');
  directives.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `Decision & directive record (${(data.all || []).length})`), tk.el('span', 'ops-small ops-muted', 'Owner decisions and coordination directives observed in GitHub comments/PRs')));
  const list = tk.el('ul', 'ops-list');
  for (const item of data.all || []) {
    const li = tk.el('li', 'ops-list-item');
    li.append(tk.el('div', 'ops-item-title', txt(item.title)), tk.el('div', 'ops-item-meta', tk.badge(txt(item.kind), 'neutral'), tk.badge(txt(item.status), item.status === 'accepted' ? 'ok' : item.status === 'requested' ? 'warn' : 'info'), item.roleKey ? tk.el('span', '', item.roleKey) : null, item.decidedAt || item.requestedAt ? tk.el('span', '', tk.stamp(item.decidedAt || item.requestedAt)) : null, item.supersedes ? tk.badge('supersedes prior', 'warn') : null, item.sourceUrl ? extLink(tk, item.sourceUrl, 'Source', 'ops-small') : null));
    if (item.text) li.append(detailsBox(tk, state, `decision:${item.id}`, 'Recorded text', tk.el('p', 'ops-item-summary', cleanProse(item.text))));
    list.append(li);
  }
  directives.append(list);
  root.append(directives);

  const products = tk.el('section', 'ops-section');
  products.append(tk.el('h2', '', 'Reconciled product state (context for decisions)'));
  for (const product of data.productStates || []) {
    products.append(tk.el('div', 'ops-closure', tk.el('strong', '', `${txt(product.name)} — ${product.reconciledState?.releaseReady ? 'release-ready' : 'not release-ready'}`), tk.el('span', 'ops-item-summary', txt(product.reconciledState?.headline)), tk.el('div', 'ops-link-row', tk.btn('Release details', () => { state.releaseProduct = product.key; actions.navigate('releases'); }, 'btn-sm btn-quiet'))));
  }
  root.append(products);
  return root;
}

// Hydration controls: owner-facing preview, populate, refresh, source mappings,
// conflicts and reset. All actions affect only observed projections and user
// presentation state; managed execution state is never changed here.
export function renderHydrationTab(tk, { data, state, actions }) {
  const root = tk.el('div', 'ops-tab-panel ops-hydration-panel');
  const ui = data || {};
  const preview = ui.preview;
  const header = tk.el('div', 'ops-section-head');
  header.append(tk.el('div', 'stack-xs',
    tk.el('h2', '', 'Unified project hydration'),
    tk.el('p', 'ops-muted', 'Preview and maintain read-only observed projections for Project Map, Sketch, Board and the proposed specification. Observed and proposed data never create jobs, release waves, reservations, permissions, approvals or merges.')),);
  root.append(header);
  if (ui.notice) root.append(tk.el('div', 'state-banner neutral', tk.el('span', '', ui.notice)));
  if (ui.error) root.append(tk.el('div', 'state-banner danger', tk.el('span', '', ui.error)));
  if (!preview) {
    root.append(tk.el('div', 'ops-empty', tk.el('p', '', ui.error ? 'Hydration preview could not be loaded.' : 'Loading hydration preview…')));
    if (ui.error) root.append(tk.btn('Retry preview', () => void actions.hydrationAction('preview'), 'btn-sm'));
    return root;
  }
  const counts = preview.counts || {};
  const meta = tk.el('div', 'ops-hydration-meta');
  meta.append(...[
    tk.badge(preview.populated ? 'Projection populated' : 'Not populated yet', preview.populated ? 'ok' : 'warn'),
    tk.badge(preview.changed ? 'Changes available from current evidence' : 'Materialized projection matches current evidence', preview.changed ? 'info' : 'ok'),
    preview.sourceRevisionChanged ? tk.badge('Operations source revision changed', 'info') : null,
    preview.digestChanged ? tk.badge('Projection digest changed', 'info') : null,
    tk.el('span', 'ops-small ops-muted', `source rev ${String(preview.sourceRevision || '').slice(0, 12)} · digest ${String(preview.digest || '').slice(0, 12)}${preview.existingDigest ? ` · stored ${String(preview.existingDigest).slice(0, 12)}` : ''}`),
  ].filter(Boolean));
  root.append(meta);
  const statDefs = [
    ['Products', 'products'], ['Components', 'components'], ['Milestones', 'milestones'], ['Work packages (total)', 'workPackages'],
    ['Unfinished work packages', 'unfinishedWorkPackages'], ['In progress (recorded active)', 'inProgressWorkPackages'],
    ['Observed role associations', 'currentObservedAssociations'], ['Dependencies (incl. configured)', 'dependencies'],
    ['Verification records (requests + outcomes)', 'verificationRecords'], ['Release blocker records (all scopes)', 'releaseBlockers'],
    ['Primary open release blockers', 'primaryOpenReleaseBlockers'], ['Independent-product blocker records', 'independentProductBlockers'],
    ['Decisions', 'decisions'], ['Unmapped or ambiguous', 'unmappedOrAmbiguous'],
  ];
  const grid = tk.el('div', 'ops-hydration-counts');
  for (const [label, key] of statDefs) {
    const value = counts[key] ?? 0;
    const delta = preview.deltas?.[key];
    const card = tk.el('div', 'ops-hydration-count');
    card.append(tk.el('strong', '', String(value)), tk.el('span', '', label));
    if (delta) card.append(tk.badge(`${delta.delta > 0 ? '+' : ''}${delta.delta} vs stored`, 'info'));
    grid.append(card);
  }
  root.append(grid);
  if (preview.populated && preview.storedCounts) {
    const deltaKeys = Object.keys(preview.deltas || {});
    root.append(tk.el('p', 'ops-small ops-muted', deltaKeys.length ? `Count changes from stored projection: ${deltaKeys.map(k => `${k}: ${preview.deltas[k].before} → ${preview.deltas[k].after}`).join(' · ')}` : 'Stored projection counts match the freshly computed preview.'));
  }
  if (preview.semantic) {
    const sem = preview.semantic;
    const box = tk.el('div', 'ops-closure');
    const lines = [];
    lines.push(`Work packages: ${sem.entityStateSummary?.workReliability?.unfinished ?? '—'} unfinished, ${sem.entityStateSummary?.workReliability?.inProgressRecorded ?? '—'} recorded active/in progress, ${sem.entityStateSummary?.workReliability?.completedByReconciliation ?? '—'} completed (${sem.entityStateSummary?.workReliability?.reportedCompleteOnly ?? '—'} reported complete only; independent verification/integration not established), ${sem.entityStateSummary?.workReliability?.integrated ?? 0} integrated.`);
    lines.push(`Assignments: ${sem.entityStateSummary?.assignmentReliability?.currentObservedAssociations ?? '—'} current observed role associations, ${sem.entityStateSummary?.assignmentReliability?.historicalAssociations ?? 0} historical; explicit RizzForge assignments: ${sem.entityStateSummary?.assignmentReliability?.explicitAssignmentsInRizzForge ?? 0}.`);
    lines.push(`Release blockers: ${sem.releaseBlockerReconciliation?.totalRecords ?? '—'} records = ${sem.releaseBlockerReconciliation?.primaryApplicable ?? '—'} primary-scope records + ${sem.releaseBlockerReconciliation?.independentProductRecords ?? '—'} independent-product records + ${sem.releaseBlockerReconciliation?.resolvedOrHistoricalRecords ?? '—'} resolved/historical; conflicting duplicate groups: ${sem.releaseBlockerReconciliation?.duplicateConflictingGroups?.length ?? 0}.`);
    lines.push(`Dependencies: ${sem.dependencyBreakdown?.total ?? '—'} edges; evidence types: ${Object.entries(sem.dependencyBreakdown?.byEvidenceType || {}).map(([k, v]) => `${k}=${v}`).join(', ') || '—'}; work-package declared prerequisites: ${sem.dependencyBreakdown?.workPackageRequires ?? '—'}.`);
    lines.push(`Proposed specification support: ${sem.proposedSpecificationCounts?.sourceLinkedItems ?? '—'} source-linked/configured, ${sem.proposedSpecificationCounts?.entityReferenceOnlyItems ?? 0} entity-reference-only, ${sem.proposedSpecificationCounts?.unsupportedItems ?? 0} unsupported; acceptance criteria (documented): ${sem.proposedSpecificationCounts?.acceptance ?? 0}, verification obligations: ${sem.proposedSpecificationCounts?.verificationObligations ?? 0}.`);
    if (sem.workCountReconciliation?.milestones?.length) lines.push(`Work-count reconciliation: ${sem.workCountReconciliation.milestones.filter(m => m.documented.total > 0 || m.latestReported).map(m => `${m.milestone}: ledger ${m.documented.accepted}/${m.documented.total}${m.documented.sourceRefSha ? ` @${String(m.documented.sourceRefSha).slice(0, 10)}` : ''}; latest report ${m.latestReported ? `${m.latestReported.accepted}/${m.latestReported.total}` : 'none'} (${m.agreement === true ? 'agrees' : m.agreement === false ? 'DISCREPANCY' : 'no matching report'})`).join('; ')}.`);
    for (const line of lines) box.append(tk.el('span', 'ops-item-summary', line));
    root.append(box);
  }
  const actionsRow = tk.el('div', 'ops-hydration-actions');
  const busy = state.actionBusy;
  actionsRow.append(
    tk.btn('Preview project hydration', () => void actions.hydrationPreview(), 'btn-sm btn-quiet'),
    tk.btn('Populate project views', () => void actions.hydrationAction('populate', {}, 'Observed projections populated.'), 'btn-primary btn-sm'),
    tk.btn('Refresh observed projections', () => void actions.hydrationAction('refresh', {}, 'Observed projections refreshed.'), 'btn-sm'),
    tk.btn('Inspect source mappings', () => void actions.hydrationMappings(ui.mappingsQuery || ''), 'btn-sm'),
    tk.btn('Review conflicts', () => void actions.hydrationConflicts(), 'btn-sm'),
    tk.btn('Reset generated projections', () => {
      if (window.confirm('Reset generated hydration layout/filters for your views? Managed project state and human annotations/canvas copies are preserved.')) void actions.hydrationAction('reset', {confirm: true}, 'Generated projections reset.');
    }, 'btn-sm btn-quiet'),
    tk.navAnchor('#specification', 'Review proposed specification / adopt', 'btn btn-sm btn-quiet'),
    tk.navAnchor('#plan', 'Open Observed Work board', 'btn btn-sm btn-quiet'));
  root.append(actionsRow);
  const help = tk.el('div', 'ops-hydration-explain');
  help.append(tk.el('h3', '', 'What each operation changes'));
  const actionList = tk.el('ul', 'ops-list');
  for (const action of preview.actions || []) actionList.append(tk.el('li', 'ops-list-item', tk.el('strong', '', action.label), tk.el('span', 'ops-small', ` — ${action.effect}`)));
  help.append(actionList, tk.el('p', 'ops-small ops-muted', preview.policy || 'Observed data remains read-only and separate from managed execution state.'));
  root.append(help);
  if (ui.conflicts) {
    const conflicts = ui.conflicts;
    const section = tk.el('section', 'ops-section');
    section.append(tk.el('h2', '', `Observed vs managed reconciliation (${conflicts.conflicts?.length || 0} conflict(s))`));
    section.append(tk.el('p', 'ops-small ops-muted', conflicts.policy || 'Deterministic read-only reconciliation.'));
    if (conflicts.conflicts?.length) {
      const list = tk.el('ul', 'ops-list');
      for (const c of conflicts.conflicts) list.append(tk.el('li', 'ops-list-item', tk.badge(txt(c.severity, 'info'), c.severity === 'high' ? 'danger' : c.severity === 'medium' ? 'warn' : 'neutral'), tk.el('strong', '', txt(c.kind).replaceAll('_', ' ')), tk.el('span', 'ops-item-summary', txt(c.title)), tk.el('span', 'ops-small ops-muted', txt(c.detail, ''))));
      section.append(list);
    } else section.append(tk.el('p', 'ops-empty', 'No discrepancies between the observed projection, applied adoption lineage and saved layout.'));
    root.append(section);
  }
  if (ui.mappings) {
    const section = tk.el('section', 'ops-section');
    const mappingCount = ui.mappings.total ?? ui.mappings.mappings?.length ?? 0;
    section.append(tk.el('div', 'ops-section-head', tk.el('h2', '', `Observed source mappings (${mappingCount})`)));
    const form = tk.el('form', 'ops-inline-form');
    const input = tk.el('input');
    input.type = 'search'; input.placeholder = 'Filter mappings by object type, ID or title'; input.value = ui.mappingsQuery || '';
    input.setAttribute('aria-label', 'Filter source mappings');
    form.append(input, tk.el('button', 'btn btn-sm', 'Search mappings'));
    form.addEventListener('submit', event => { event.preventDefault(); void actions.hydrationMappings(input.value.trim()); });
    section.append(form);
    if (ui.mappings.autoRefreshed) section.append(tk.el('p', 'ops-small ops-muted', 'Projection refreshed automatically from current Operations evidence.'));
    const list = tk.el('ul', 'ops-list');
    for (const m of (ui.mappings.mappings || []).slice(0, 100)) {
      const li = tk.el('li', 'ops-list-item');
      li.append(tk.el('div', 'ops-item-title', `${txt(m.objectType).replaceAll('_', ' ')} · ${txt(m.title)}`), tk.el('div', 'ops-item-meta', tk.badge(txt(m.evidenceType), 'neutral'), tk.badge(`confidence: ${txt(m.confidence)}`, 'neutral'), tk.el('span', '', m.objectId), m.provenance?.[0]?.url ? extLink(tk, m.provenance[0].url, 'Source', 'ops-small') : null));
      list.append(li);
    }
    if (!ui.mappings.mappings?.length) list.append(tk.el('li', 'ops-empty', 'No mappings match.'));
    if ((ui.mappings.mappings?.length || 0) > 100) list.append(tk.el('li', 'ops-small ops-muted', `Showing first 100 of ${ui.mappings.mappings.length} mappings. Use search to narrow.`));
    section.append(list);
    root.append(section);
  }
  return root;
}


// Deterministic operational intelligence: completeness, critical omissions,
// source-specific freshness and compact coordination first screen.
export function renderIntelligenceTab(tk, { data, state, actions }) {
  const root = tk.el('div', 'ops-tab-panel ops-intelligence-panel');
  const ui = data || {};
  const header = tk.el('div', 'ops-section-head');
  header.append(tk.el('div', 'stack-xs', tk.el('h2', '', 'Operational intelligence'), tk.el('p', 'ops-muted', 'Deterministic completeness, source-specific freshness and compact coordination. Categorical conclusions only; no LLM inference, no inferred owner authorization.')));
  root.append(header);
  if (ui.notice) root.append(tk.el('div', 'state-banner neutral', tk.el('span', '', ui.notice)));
  if (ui.error) root.append(tk.el('div', 'state-banner danger', tk.el('span', '', ui.error)));
  root.append(tk.el('div', 'ops-hydration-actions', tk.btn('Refresh intelligence', () => void actions.intelligenceRefresh(), 'btn-sm'), tk.btn('Plan local investigation', () => void actions.intelligenceInvestigate(), 'btn-sm btn-quiet')));
  const explainInput = tk.el('input', 'ops-explain-input');
  explainInput.type = 'text'; explainInput.placeholder = 'Inspect target id, comment #, artifact SHA-256 or finding'; explainInput.setAttribute('aria-label', 'Decision inspection target');
  const explainRow = tk.el('div', 'ops-explain-controls', explainInput, tk.btn('Explain decision', () => void actions.intelligenceExplain(explainInput.value.trim()), 'btn-sm'));
  if (ui.coordinate) {
    const quick = tk.el('div', 'ops-explain-quick');
    for (const action of (ui.coordinate.recommendedActions || []).slice(0, 5)) {
      const target = action.obligationId || action.commentId || action.sourceUrl || action.action;
      quick.append(tk.btn(`Explain #${action.rank}`, () => void actions.intelligenceExplain(target), 'btn-sm btn-quiet'));
    }
    for (const blocker of (ui.coordinate.prioritization?.confirmedBlockers || []).filter(b => b.classification === 'legitimately_unresolved').slice(0, 3)) {
      const target = blocker.id || blocker.artifactSha256 || blocker.artifactName;
      if (target) quick.append(tk.btn(`Explain blocker ${String(blocker.artifactName || blocker.id || 'item').slice(0, 24)}`, () => void actions.intelligenceExplain(target), 'btn-sm btn-quiet'));
    }
    if (quick.childNodes.length) explainRow.append(quick);
  }
  root.append(explainRow);
  if (ui.explanation) {
    const ex = ui.explanation;
    const panel = tk.el('section', 'ops-explanation');
    if (!ex.found) {
      panel.append(tk.el('h3', '', 'Decision inspection — target not found'), tk.el('p', 'ops-small', ex.message || 'No matching target in the current materialized snapshot.'), tk.el('div', 'ops-small ops-muted', `Available targets: ${(ex.availableTargets || []).slice(0, 12).map(t => `${t.id} (${t.queue})`).join(' · ') || 'none'}`));
    } else {
      panel.append(tk.el('div', 'ops-section-head', tk.el('h3', '', `Decision inspection — ${ex.summary.title}`), tk.badge(ex.summary.queue, ex.eligibilityDetermination.eligible ? 'ok' : (ex.eligibilityDetermination.historicalOrExcluded ? 'info' : 'warn'))));
      panel.append(tk.el('p', 'ops-small ops-muted', `Target ${ex.target} · kind=${ex.summary.kind} · lifecycle=${ex.summary.lifecycleState || 'unknown'} · recipient=${ex.finalRecipient.receiverRoleKey || (ex.finalRecipient.receiverCandidates || []).join(', ') || 'unresolved'} (${ex.finalRecipient.confidence}) · revision=${String(ex.revision || '').slice(0, 12)}`));
      const answers = tk.el('div', 'ops-explain-answers');
      for (const [label, value] of [
        ['Why open / current state', ex.answers.whyStillOpen],
        ['Why recommended / not executable', ex.answers.whyRecommended],
        ['Why verification is insufficient', (ex.answers.whyVerificationInsufficient || []).join('; ')],
        ['What changed since previous observation', (ex.answers.whatChangedSincePreviousObservation?.changes || []).map(c => `${c.at || 'time unknown'} ${c.kind || ''} ${c.title || ''}`).join(' | ') || 'No matching materialized change in bounded view.'],
        ['What evidence would close it', ex.answers.whatEvidenceWouldCloseIt],
      ]) answers.append(tk.el('div', 'ops-explain-answer', tk.el('strong', '', label), tk.el('span', '', String(value || ''))));
      panel.append(answers);
      panel.append(tk.el('p', 'ops-small ops-muted', `Eligibility: ${(ex.eligibilityDetermination.reasons || []).join(' · ')}`));
      panel.append(tk.el('p', 'ops-small ops-muted', `Identity: artifact=${ex.normalizedIdentities.artifact.name || 'unknown'} SHA-256=${ex.normalizedIdentities.artifact.sha256 || 'unresolved'} · commit=${ex.normalizedIdentities.targetCommit || 'unresolved'} · tree=${ex.normalizedIdentities.targetTree || 'unresolved'} · product=${ex.normalizedIdentities.productKey || 'unresolved'}`));
      panel.append(tk.el('p', 'ops-small ops-muted', `Scope: platform=${JSON.stringify(ex.applicableVerificationDimensions.platform)} hardware=${JSON.stringify(ex.applicableVerificationDimensions.hardware)} execution=${JSON.stringify(ex.applicableVerificationDimensions.executionScope)} profile=${JSON.stringify(ex.applicableVerificationDimensions.profile)} capability=${JSON.stringify(ex.applicableVerificationDimensions.verifierCapability)} missing=${(ex.applicableVerificationDimensions.missingDimensions || []).join(', ') || 'none recorded'}`));
      panel.append(tk.el('p', 'ops-small', `Priority: ${ex.priorityCalculation.explanation}`));
      panel.append(tk.el('p', 'ops-small', `Suggested action: ${ex.suggestedAction}`));
      if ((ex.originalEvidence || []).length) {
        const list = tk.el('ul', 'ops-list');
        for (const ev of ex.originalEvidence.slice(0, 8)) list.append(tk.el('li', 'ops-list-item', tk.el('strong', '', `${ev.kind}${ev.commentId ? ` #${ev.commentId}` : ''}`), tk.el('span', 'ops-item-summary', `${ev.occurredAt || 'time unknown'} · ${String(ev.excerpt || ev.title || '').slice(0, 180)}`), ev.sourceUrl ? extLink(tk, ev.sourceUrl, 'Source', 'ops-small') : null));
        panel.append(tk.el('h4', '', `Original evidence (${ex.originalEvidence.length})`), list);
      }
      if ((ex.lifecycleTransitions || []).length) panel.append(tk.el('p', 'ops-small ops-muted', `Lifecycle: ${ex.lifecycleTransitions.slice(-8).map(t => `${t.to}${t.evidenceCommentId ? ` #${t.evidenceCommentId}` : ''}`).join(' → ')}`));
      if ((ex.rejectedEvidence || []).length) panel.append(tk.el('p', 'ops-small ops-muted', `Rejected/non-transferable: ${ex.rejectedEvidence.map(r => `${r.kind}: ${r.reason}`).join(' · ')}`));
      if ((ex.supersedingEvidence || []).length) panel.append(tk.el('p', 'ops-small ops-muted', `Superseding evidence: ${ex.supersedingEvidence.map(s => `${s.kind}${s.commentId ? ` #${s.commentId}` : ''}`).join(' · ')}`));
      panel.append(tk.el('p', 'ops-small ops-muted', 'Read-only deterministic advisory inspection. No write, dispatch, approval or assignment authority.'));
    }
    root.append(panel);
  }
  if (ui.investigation) {
    const plan = ui.investigation.plan || ui.investigation;
    root.append(tk.el('div', 'ops-closure stack-xs', tk.el('strong', '', `Investigation plan: ${plan.status || 'unknown'}${ui.investigation.queued ? ` · queued request ${ui.investigation.syncRequestId || ''}` : ''}`), tk.el('span', 'ops-item-summary', `${(plan.localEvidence || []).length} local evidence item(s); ${(plan.targets || []).length} bounded target(s); ${(plan.limitations || []).length} limitation(s); recursive=${plan.recursion === true ? 'yes' : 'no'}.`), ...(plan.targets || []).slice(0, 6).map(t => tk.el('span', 'ops-small ops-muted', `target: ${t.sourceKey || t.kind}${t.commentId ? ` comment ${t.commentId}` : ''} — ${t.reason || ''}`))));
  }
  const comp = ui.completeness;
  const fresh = ui.freshness;
  const coord = ui.coordinate;
  if (comp) {
    const section = tk.el('section', 'ops-section');
    section.append(tk.el('h3', '', `Completeness: ${comp.overall?.status || 'unknown'}`));
    section.append(tk.el('p', 'ops-small ops-muted', `safeToUse=${comp.overall?.safeToUse === true} · critical omissions=${comp.overall?.criticalOmissionsCount ?? 0}${comp.overall?.criticalOmissionsTotal > comp.overall?.criticalOmissionsCount ? ` of ${comp.overall.criticalOmissionsTotal}` : ''} · missing facts=${comp.counts?.missingFacts ?? 0} · conflicting facts=${comp.counts?.conflictingFacts ?? 0}. ${comp.overall?.note || ''}`));
    if (comp.completionEvidenceReconciliation) {
      const rec = comp.completionEvidenceReconciliation;
      section.append(tk.el('p', 'ops-small ops-muted', `Accepted work completion evidence: ${rec.acceptedWorkPackages} accepted; ${rec.reportedAcceptedWithLedgerAcceptanceEvidence} with ledger review/acceptance evidence; ${rec.linkedToVerificationResult} linked to explicit verification; ${rec.notLinkedToVerificationEntity} unlinked (primarily extraction/linking limitation); ${rec.noLinkedVerificationOrAcceptanceEvidence} without linked evidence; ${rec.reportedAcceptedWithResidualOpenChecks} with residual open checks.`));
    }
    if (comp.criticalOmissions?.length) {
      const list = tk.el('ul', 'ops-list');
      for (const gap of comp.criticalOmissions.slice(0, 30)) list.append(tk.el('li', 'ops-list-item', tk.badge(txt(gap.severity, 'high'), gap.severity === 'critical' ? 'danger' : 'warn'), tk.el('strong', '', `${txt(gap.subjectType)} · ${txt(gap.title)}`), tk.el('span', 'ops-item-summary', txt(gap.whatMissing || gap.why, '')), gap.sourceUrl ? extLink(tk, gap.sourceUrl, 'Source', 'ops-small') : null));
      section.append(list);
    } else section.append(tk.el('p', 'ops-empty', 'No role-relevant critical omissions found.'));
    root.append(section);
  }
  if (fresh) {
    const section = tk.el('section', 'ops-section');
    section.append(tk.el('h3', '', `Source freshness: ${fresh.status || 'unknown'}`));
    section.append(tk.el('p', 'ops-small ops-muted', `Local snapshot ${String(fresh.localSnapshotRevision || 'none').slice(0, 12)} · upstream checked recently=${fresh.distinctions?.upstreamCheckedRecently} · upstream validated unchanged=${fresh.distinctions?.upstreamValidatedUnchanged} · unprocessed evidence=${fresh.unprocessedEvidenceCount ?? 0} (required=${fresh.requiredUnprocessedEvidenceCount ?? 0}, optional=${fresh.optionalUnprocessedEvidenceCount ?? 0}) · pending reconciliation=${fresh.pendingReconciliation === true}.`));
    section.append(tk.el('p', 'ops-small ops-muted', fresh.policy || ''));
    const list = tk.el('ul', 'ops-list');
    for (const row of (fresh.sources || []).filter(r => r.required)) {
      list.append(tk.el('li', 'ops-list-item', tk.badge(txt(row.status), row.checkedRecently ? (row.status === 'ok' ? 'ok' : 'info') : 'warn'), tk.el('strong', '', txt(row.sourceName || row.sourceType)), tk.el('span', 'ops-item-summary', `last check ${row.lastConditionalValidation || row.lastSuccessfulRetrieval || row.lastAttemptAt || 'never'} · last success ${row.lastSuccessfulRetrieval || 'never'} · lag ${row.knownSyncLagSeconds ?? '—'}s · pending coverage ${row.pendingCoverage ?? 0} · ${txt(row.upstreamChangeState, '')}`)));
    }
    section.append(list);
    root.append(section);
  }
  if (coord) {
    const section = tk.el('section', 'ops-section');
    section.append(tk.el('h3', '', 'Compact coordination response'));
    if (coord.markdown) section.append(tk.el('details', '', tk.el('summary', '', `First screen: baseline / next pin / package / remaining proof / who owes what (~${coord.budget?.estimatedTokens || '—'} tokens)`), tk.el('pre', 'ops-pre', coord.markdown)));
    root.append(section);
  }
  if (!comp && !fresh && !ui.error) root.append(tk.el('p', 'ops-empty', 'Loading operational intelligence…'));
  return root;
}
