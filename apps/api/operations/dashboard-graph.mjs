// Relationship-aware graph data for the four Operations dashboard views.
// No limits are silent: large collections are explicitly aggregated and can
// be expanded via the API without truncation.

import { isOpenGate } from './dashboard-interpret.mjs';

const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

function graphCollector() {
  const nodes = [];
  const nodeIds = new Set();
  const edges = [];
  const edgeKeys = new Set();
  const addNode = (node) => {
    if (nodeIds.has(node.id)) return nodes.find((item) => item.id === node.id);
    nodeIds.add(node.id);
    const normalized = { provenance: 'observed', ...node };
    nodes.push(normalized);
    return normalized;
  };
  const addEdge = (from, to, type, label, provenance = 'observed', extra = {}) => {
    if (!from || !to || from === to || !nodeIds.has(from) || !nodeIds.has(to)) return;
    const key = `${from}|${to}|${type}|${label || ''}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push({ id: `e${edges.length + 1}`, from, to, type, label: label || type, provenance, ...extra });
  };
  return { nodes, edges, addNode, addEdge, nodeIds, edgeKeys };
}

function limitedGroup(items, limit, group, label) {
  if (items.length <= limit) return { included: items, hidden: [] };
  return { included: items.slice(0, limit), hidden: items.slice(limit) };
}

function addAggregateNode(collector, { id, group, hiddenCount, label, detail, expandKey, layer }) {
  collector.addNode({
    id, type: 'aggregate', group, label: `${hiddenCount} more ${label}`,
    sublabel: 'Explicit aggregation — not omitted or truncated', status: 'collapsed',
    meta: { aggregate: true, hiddenCount, expandGroup: expandKey, detail }, layer,
    summary: `${hiddenCount} additional items are withheld from the default layout to stay legible. They are counted here; request expansion to render every item.`,
    evidence: [],
  });
  return `aggregate:${expandKey}`;
}

export function buildTeamGraph({ entities, roles = [], config, incidents = [] }) {
  const c = graphCollector();
  const roleByKey = new Map(roles.map((role) => [role.key, role]));
  const owner = roles.find((role) => role.kind === 'human') || null;
  const persistent = roles.filter((role) => role.kind === 'persistent');
  const advisory = roles.filter((role) => role.kind === 'advisory');
  const tempWorkers = (entities.temp_worker || []);
  const addRole = (role, layer) => {
    c.addNode({
      id: `role:${role.key}`, type: role.kind === 'human' ? 'owner' : role.kind === 'advisory' ? 'advisory' : 'agent',
      group: role.kind === 'human' ? 'Human owner' : role.kind === 'advisory' ? 'Advisory' : 'Persistent agents',
      label: role.name, sublabel: role.environment, roleKey: role.key, kind: role.kind,
      status: role.currentObservedTask?.state || (role.lastObservedActivity ? 'observed activity' : 'no GitHub activity observed'),
      provenance: 'configured', layer,
      observedAt: role.lastObservedActivity?.at || null,
      summary: role.currentObservedTask?.title || role.currentObservedTask?.summary || role.activityNote || role.authority || 'No current observed task.',
      evidence: role.lastObservedActivity?.sourceUrl || role.currentObservedTask?.sourceUrl ? [{ label: 'Latest observed activity', url: role.lastObservedActivity?.sourceUrl || role.currentObservedTask?.sourceUrl }] : [],
      meta: {
        authority: role.authority || null, environment: role.environment || null, branch: role.branch || null,
        revision: role.revision || null, confidence: role.attribution?.latestActivityConfidence || null,
        currentTask: role.currentObservedTask || null, lastObservedActivity: role.lastObservedActivity || null,
        observedUntil: role.observedUntil || null, activityNote: role.activityNote || null,
        responsibilities: role.responsibilities || [], findingIds: role.currentTaskFindingIds || [],
      },
    });
  };
  if (owner) addRole(owner, 0);
  for (const role of persistent) addRole(role, 1);
  for (const role of advisory) addRole(role, 2);
  const workerList = tempWorkers.length ? tempWorkers : roles.filter((role) => role.kind === 'temporary');
  for (const worker of workerList) {
    const isRole = Boolean(worker.key);
    const id = isRole ? `role:${worker.key}` : `worker:${worker.id}`;
    c.addNode({
      id, type: 'worker', group: 'Temporary workers', label: worker.name,
      sublabel: worker.status || (worker.handoff ? String(worker.handoff).slice(0, 90) : 'temporary worker'),
      roleKey: isRole ? worker.key : null, workerId: worker.id || null,
      status: worker.status || 'observed', provenance: 'configured', layer: 2,
      summary: isRole ? (worker.activityNote || worker.authority || '') : (`${worker.lastAssignment || 'Temporary assignment'}${worker.handoff ? ` · Handoff: ${worker.handoff}` : ''}`),
      evidence: worker.sourceUrl ? [{ label: 'Ownership map', url: worker.sourceUrl }] : [],
      meta: {
        ownerRoleKey: worker.ownerRoleKey || 'linux-coordinator', handoff: worker.handoff || null,
        lastAssignment: worker.lastAssignment || null, assignments: worker.assignments?.length || 0,
        sourceUrl: worker.sourceUrl || null,
      },
    });
  }
  // Ownership boundaries from the ownership map, grouped separately so they can be collapsed.
  const ownership = entities.ownership || [];
  for (const boundary of ownership) {
    if (!boundary.roleKey || !roleByKey.has(boundary.roleKey)) continue;
    const id = `component:${boundary.id}`;
    c.addNode({
      id, type: 'component', group: 'Ownership boundaries', label: boundary.component,
      sublabel: roleByKey.get(boundary.roleKey)?.name || boundary.roleKey, roleKey: boundary.roleKey,
      status: boundary.transferStatus || 'active', provenance: 'configured', layer: 3,
      summary: `Accountable writer: ${roleByKey.get(boundary.roleKey)?.name || boundary.roleKey}.${boundary.scope ? ` ${boundary.scope}` : ''}`,
      evidence: boundary.sourceUrl ? [{ label: 'Ownership map', url: boundary.sourceUrl }] : [],
      meta: { paths: boundary.paths || [], scope: boundary.scope || null, transferStatus: boundary.transferStatus || null, sourceUrl: boundary.sourceUrl || null },
    });
    c.addEdge(`role:${boundary.roleKey}`, id, 'owns', 'accountable writer', 'configured');
  }
  // Configured authority / coordination relationships.
  if (roleByKey.has('human-owner')) {
    if (roleByKey.has('linux-coordinator')) c.addEdge('role:human-owner', 'role:linux-coordinator', 'governs', 'owner priority & coordination authority', 'configured');
    if (roleByKey.has('windows-integrator')) c.addEdge('role:human-owner', 'role:windows-integrator', 'governs', 'release & publication authority', 'configured');
  }
  if (roleByKey.has('linux-coordinator')) {
    for (const worker of workerList) {
      const workerId = worker.key ? `role:${worker.key}` : `worker:${worker.id}`;
      c.addEdge('role:linux-coordinator', workerId, 'dispatches', 'temporary worker ownership / review', 'configured');
    }
    if (roleByKey.has('windows-verification')) c.addEdge('role:linux-coordinator', 'role:windows-verification', 'requests_verification', 'verification queue', 'configured');
    if (roleByKey.has('forge-shared-interface')) c.addEdge('role:linux-coordinator', 'role:forge-shared-interface', 'coordinates', 'shared runtime review', 'inferred');
  }
  if (roleByKey.has('windows-integrator') && roleByKey.has('windows-verification')) {
    c.addEdge('role:windows-integrator', 'role:windows-verification', 'delegates', 'routine MSVC queue; physical checks retained', 'configured');
  }
  if (roleByKey.has('release-engineering') && roleByKey.has('windows-verification')) {
    c.addEdge('role:release-engineering', 'role:windows-verification', 'delegates', 'Windows execution for readiness checks', 'configured');
  }
  if (roleByKey.has('forge-plugin') && roleByKey.has('forge-shared-interface')) {
    c.addEdge('role:forge-plugin', 'role:forge-shared-interface', 'consumes_contract', 'Forge VST3 consumer', 'configured');
  }
  // Explicit observed handoffs (coordinator/extraction records only; not ownership table rows).
  for (const handoff of entities.handoff || []) {
    if (!handoff.fromRoleKey || !handoff.toRoleKey) continue;
    if (!roleByKey.has(handoff.fromRoleKey) || !roleByKey.has(handoff.toRoleKey)) continue;
    c.addEdge(`role:${handoff.fromRoleKey}`, `role:${handoff.toRoleKey}`, 'handoff', `${handoff.status || 'observed'} handoff`, 'observed',
      { sourceUrl: handoff.sourceUrl || null, status: handoff.status || null });
  }
  const unresolvedByRole = new Map();
  for (const incident of incidents || []) {
    for (const roleKey of incident.roleKeys || []) {
      unresolvedByRole.set(roleKey, (unresolvedByRole.get(roleKey) || 0) + incident.counts?.unresolved || 1);
    }
  }
  for (const node of c.nodes) {
    if (node.roleKey && node.type === 'agent') node.meta = { ...node.meta, incidentCount: unresolvedByRole.get(node.roleKey) || 0 };
  }
  return {
    view: 'team', nodes: c.nodes, edges: c.edges,
    totals: { roles: roles.length, persistentAgents: persistent.length, temporaryWorkers: workerList.length, ownershipBoundaries: ownership.length, openHandoffs: (entities.handoff || []).filter((item) => item.status === 'unacknowledged').length },
    aggregated: [], layers: ['Human owner', 'Persistent agents', 'Temporary workers & advisory', 'Ownership boundaries'],
  };
}

export function buildProductGraph({ entities, candidate, verification, productStates, config, findings }) {
  const c = graphCollector();
  const products = candidate.products || [];
  const surfaces = config.sharedSurfaces || [];
  const roleByKey = new Map((entities.role || []).map((role) => [role.key, role]));
  const addProduct = (product) => {
    const state = productStates.find((item) => item.key === product.key);
    c.addNode({
      id: `product:${product.key}`, type: 'product', group: 'Products', label: product.name,
      sublabel: product.independent ? `independent product · v${product.version || '?'}` : `v${product.version || '?'} · 0.9.1`,
      productKey: product.key, status: state?.reconciled?.headline ? (state.reconciled.releaseReady ? 'release-ready' : 'not release-ready') : product.readinessStatus || 'unknown',
      provenance: 'configured', layer: 0,
      summary: state?.reconciled?.headline || product.summary || '',
      evidence: product.docUrl ? [{ label: 'Product readiness document', url: product.docUrl }] : [],
      meta: {
        kind: product.kind || null, version: product.version || null, baselineVersion: product.baselineVersion || null,
        independent: product.independent === true, releaseDependency: product.independent !== true,
        readinessStatus: product.readinessStatus || null,
        documented: state?.documented || null, latestObserved: state?.latestObserved || null, reconciled: state?.reconciled || null,
        openGates: state?.reconciled?.openGateCount ?? null, findings: state?.driftFindingIds || [],
      },
    });
  };
  for (const product of products) addProduct(product);
  for (const surface of surfaces) {
    const id = `shared:${surface.key}`;
    c.addNode({
      id, type: 'shared', group: 'Shared technology', label: surface.name,
      sublabel: (surface.consumers || surface.relatedProducts || []).join(' ↔ ') || 'shared contract',
      status: 'shared interface contract', provenance: 'configured', layer: 1,
      summary: surface.description || surface.summary || `Shared technology boundary: ${surface.name}`,
      evidence: surface.docUrl ? [{ label: 'Shared interface documentation', url: surface.docUrl }] : [],
      meta: { key: surface.key, paths: surface.paths || [], consumers: surface.consumers || [], relatedProducts: surface.relatedProducts || [], product: surface.product || null },
    });
    const related = surface.relatedProducts || (surface.product ? [surface.product] : []);
    for (const productKey of related) c.addEdge(`product:${productKey}`, id, 'uses_shared', 'uses shared technology', 'configured');
    for (const consumer of surface.consumers || []) {
      const role = (entities.role || []).find((item) => item.key === consumer || item.name === consumer);
      if (role) {
        c.addNode({
          id: `role:${role.key}`, type: 'agent', group: 'Consumer roles', label: role.name, sublabel: role.environment,
          roleKey: role.key, status: 'consumer', provenance: 'configured', layer: 2,
          summary: role.authority || '', evidence: [], meta: { branch: role.branch || null, revision: role.revision || null },
        });
        c.addEdge(`role:${role.key}`, id, 'consumes', 'consumer / adapter', 'configured');
      }
    }
  }
  const platforms = new Map();
  for (const product of products) {
    for (const platform of product.platforms || []) {
      if (!platforms.has(platform)) {
        const label = platform === 'windows' ? 'Windows x64 (MSVC)' : platform === 'linux' ? 'Linux x86-64' : platform;
        platforms.set(platform, {
          id: `platform:${platform}`, type: 'platform', group: 'Platforms', label,
          sublabel: platform === 'windows' ? 'intended packaged target' : platform === 'linux' ? 'tested from source / preview' : platform,
          status: 'platform', provenance: 'configured', layer: 1,
          summary: `Observed platform dependency for tracked products (${platform}).`, evidence: [], meta: { platform },
        });
      }
      c.addEdge(`product:${product.key}`, `platform:${platform}`, 'runs_on', platform === 'windows' ? 'packaged target (verification pending)' : 'source/preview platform', 'configured');
    }
  }
  for (const node of platforms.values()) c.addNode(node);
  // Independent product boundary is explicit, not an inferred dependency edge.
  const forge = candidate.forgeProduct;
  const desktop = candidate.desktopProduct;
  if (forge && desktop) {
    c.addEdge('product:forge-vst3', 'product:rizzdaw-desktop', 'independent_track', 'shares Forge technology; separate release track', 'configured');
  }
  const openSharedDrift = (findings || []).filter((finding) => finding.state !== 'resolved' && finding.category === 'D10');
  for (const finding of openSharedDrift) {
    const id = `finding:${finding.id}`;
    c.addNode({
      id, type: 'finding', group: 'Product drift findings', label: finding.category, sublabel: finding.title,
      status: finding.state, severity: finding.severity, findingId: finding.id, productKey: finding.productKey || null,
      provenance: 'observed', layer: 3, summary: finding.summary, evidence: (finding.evidence || []).slice(0, 3).map((item) => ({ label: item.label, url: item.url })),
      meta: { category: finding.category, severity: finding.severity, state: finding.state, roleKey: finding.responsibleRoleKey || null },
    });
    if (finding.productKey) c.addEdge(id, `product:${finding.productKey}`, 'affects', `${finding.category} ${finding.severity}`, 'observed', { sourceUrl: finding.evidence?.[0]?.url || null });
  }
  return {
    view: 'product', nodes: c.nodes, edges: c.edges,
    totals: { products: products.length, sharedSurfaces: surfaces.length, platforms: platforms.size, productDriftFindings: openSharedDrift.length },
    aggregated: [], layers: ['Products', 'Shared technology & platforms', 'Consumer roles', 'Drift findings'],
  };
}

export function buildReleaseGraph({ entities, candidate, verification, productStates, findings, expand = new Set(), branchHeads = {} }) {
  const c = graphCollector();
  const desktop = candidate.effective;
  const manifest = candidate.manifest;
  const aggregated = [];
  const totals = {};
  const addGroup = (items, { limit, group, label, expandKey, layer, nodeFn, edgeFn }) => {
    const expanded = expand.has(expandKey);
    const { included, hidden } = expanded ? { included: items, hidden: [] } : limitedGroup(items, limit, group, label);
    let hiddenCount = hidden.length;
    for (const item of included) nodeFn(item);
    if (hiddenCount > 0) {
      const aggId = `aggregate:${expandKey}`;
      addAggregateNode(c, { id: aggId, group, hiddenCount, label, expandKey, detail: `Expand ${expandKey} to render all ${items.length}.`, layer: layer + 1 });
      aggregated.push({ group: expandKey, groupLabel: group, visible: included.length, hidden: hiddenCount, total: items.length, nodeId: aggId });
      if (edgeFn) edgeFn(aggId, null, true);
    }
  };

  const candidateRevision = desktop?.revision || manifest.candidateRevision || null;
  const candidateTree = desktop?.tree || manifest.candidateTree || null;
  const short = candidateRevision ? candidateRevision.slice(0, 12) : null;
  if (candidateRevision) {
    c.addNode({
      id: 'candidate:selected', type: 'candidate', group: 'Selected candidate', label: `Candidate ${short}`,
      sublabel: `${desktop?.frontend || manifest.frontend || 'frontend unknown'} · version ${desktop?.version || manifest.version || '?'}${desktop?.versionBumped ? ' · version bumped' : ''}`,
      status: desktop ? 'declared' : 'documented only', provenance: desktop ? 'observed' : 'configured', layer: 0,
      revision: candidateRevision, sourceUrl: desktop?.sourceUrl || manifest.docUrl || null,
      summary: desktop ? `Latest observed declaration${desktop.declaredAt ? ` at ${desktop.declaredAt}` : ''} on ${desktop.branch || 'unknown branch'}.` : 'Candidate appears only in documentation; no matching observed declaration.',
      evidence: desktop?.sourceUrl ? [{ label: 'Candidate declaration', url: desktop.sourceUrl }] : [],
      meta: {
        revision: candidateRevision, tree: candidateTree, branch: desktop?.branch || null,
        branchHead: desktop?.branch ? branchHeads[desktop.branch] || null : null,
        frontend: desktop?.frontend || manifest.frontend || null, version: desktop?.version || manifest.version || null,
        versionBumped: desktop?.versionBumped ?? null, declaredAt: desktop?.declaredAt || null,
        declaredByRoleKey: desktop?.declaredByRoleKey || null, confidence: desktop?.confidence || null,
        documentedRevision: manifest.candidateRevision, documentedTree: manifest.candidateTree,
        latestRespin: candidate.latestRespin ? { id: candidate.latestRespin.id, title: candidate.latestRespin.title, reportedAt: candidate.latestRespin.reportedAt, sourceUrl: candidate.latestRespin.sourceUrl } : null,
      },
    });
  } else {
    c.addNode({
      id: 'candidate:none', type: 'candidate', group: 'Selected candidate', label: 'No candidate selected',
      sublabel: 'No observed candidate declaration or documented pin', status: 'none', provenance: 'observed', layer: 0,
      summary: 'No declared candidate exists in observed evidence.', evidence: [], meta: {},
    });
  }
  const candidateId = candidateRevision ? 'candidate:selected' : 'candidate:none';

  // Included changes from declaration + respin composition (deduplicated).
  const changes = [];
  const seenChange = new Set();
  const pushChange = (item, source) => {
    if (!item) return;
    const branch = item.branch || null;
    const revision = item.revision || item.fullRevision || item.sha || null;
    const notes = item.notes || item.title || item.summary || null;
    const key = `${branch || ''}|${revision || ''}|${notes || ''}`;
    if (seenChange.has(key) || (!branch && !revision && !notes)) return;
    seenChange.add(key);
    changes.push({ branch, revision, notes, source });
  };
  for (const item of desktop?.includedRevisions || []) pushChange(item, 'declaration');
  for (const respin of candidate.respinUpdates || []) {
    for (const item of respin.included || respin.includedRevisions || []) pushChange(item, `respin:${respin.commentId || respin.id}`);
    for (const merge of respin.mergeCommits || []) pushChange(typeof merge === 'string' ? { revision: merge, notes: 'respin merge commit' } : merge, `respin:${respin.commentId || respin.id}`);
  }
  totals.includedChanges = changes.length;
  addGroup(changes, {
    limit: 40, group: 'Included changes', label: 'included changes', expandKey: 'included', layer: 1,
    nodeFn: (item, index) => {
      const idx = changes.indexOf(item);
      const id = `change:${idx}`;
      c.addNode({
        id, type: 'change', group: 'Included changes', label: item.branch || (item.revision ? String(item.revision).slice(0, 12) : `Change ${index + 1}`),
        sublabel: item.revision ? String(item.revision).slice(0, 12) : (item.notes ? String(item.notes).slice(0, 90) : 'included revision'),
        status: 'included', provenance: 'observed', layer: 1, revision: item.revision || null,
        summary: item.notes || `${item.branch || 'Change'} included in ${short || 'candidate'}.`,
        evidence: [], meta: { ...item, source: item.source },
      });
      c.addEdge(candidateId, id, 'includes', 'included change', 'observed');
    },
    edgeFn: (aggId, _x, isAgg) => { if (isAgg) c.addEdge(candidateId, aggId, 'includes', 'additional included changes', 'observed'); },
  });
  if (!changes.length) {
    c.addNode({
      id: 'included:unlisted', type: 'aggregate', group: 'Included changes', label: 'Included change list not enumerated',
      sublabel: 'No explicit composition list observed', status: 'unknown', provenance: 'observed', layer: 1,
      summary: 'The declared candidate does not enumerate included change branches/revisions in observed evidence; this is shown explicitly rather than inferred.',
      evidence: desktop?.sourceUrl ? [{ label: 'Candidate declaration', url: desktop.sourceUrl }] : [], meta: { aggregate: false, missing: true },
    });
    c.addEdge(candidateId, 'included:unlisted', 'includes', 'composition list missing', 'observed');
  }

  // Outstanding gates (all open gates, explicit aggregation threshold 40).
  const gates = (entities.release_blocker || []).filter((gate) => gate.productKey === 'rizzdaw-desktop' && isOpenGate(gate))
    .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || String(a.title || '').localeCompare(String(b.title || '')));
  totals.outstandingGates = gates.length;
  addGroup(gates, {
    limit: 40, group: 'Outstanding gates', label: 'outstanding gates', expandKey: 'gates', layer: 1,
    nodeFn: (gate, index) => {
      const id = `gate:${gate.id}`;
      c.addNode({
        id, type: 'release_gate', group: 'Outstanding gates', label: gate.id || `Gate ${index + 1}`,
        sublabel: gate.title, status: gate.status || 'open', severity: gate.severity || null,
        productKey: gate.productKey || null, roleKey: gate.ownerRoleKey || null, provenance: 'configured', layer: 1,
        summary: `${gate.gateType || 'gate'} · ${gate.status || 'open'}${gate.impact ? ` · ${gate.impact}` : ''}`,
        evidence: (gate.evidence || []).slice(0, 3).map((item) => ({ label: item.label || 'Readiness document', url: item.url || null })),
        meta: { gateType: gate.gateType || null, ownerRoleKey: gate.ownerRoleKey || null, requiredVerification: gate.requiredVerification || null, impact: gate.impact || null },
      });
      c.addEdge(id, candidateId, 'blocks', `${gate.gateType || 'gate'} · ${gate.status || 'open'}`, 'configured', { sourceUrl: gate.evidence?.[0]?.url || null });
    },
    edgeFn: (aggId) => c.addEdge(aggId, candidateId, 'blocks', 'additional outstanding gates', 'configured'),
  });

  // Verification requirements for the candidate + pending relevant requests.
  const verReq = verification.requests.filter((request) => request.productKey !== 'forge-vst3' && (
    request.coversCurrentCandidate || (request.primaryRevision && candidateRevision && request.primaryRevision === candidateRevision) ||
    (!request.matchedVerificationId && ['pending', 'claimed', 'requested', 'in_progress', 'unacknowledged'].includes(String(request.status || '').toLowerCase()) && /candidate|respin|091|f539|3bfd/i.test(`${request.title} ${request.summary || ''}`))
  ));
  const uniqueReq = [];
  const seenReq = new Set();
  for (const request of verReq) { if (!seenReq.has(request.id)) { seenReq.add(request.id); uniqueReq.push(request); } }
  totals.verificationRequirements = uniqueReq.length;
  addGroup(uniqueReq, {
    limit: 40, group: 'Verification requirements', label: 'verification requirements', expandKey: 'requirements', layer: 1,
    nodeFn: (request) => {
      const id = `req:${request.id}`;
      c.addNode({
        id, type: 'verification_requirement', group: 'Verification requirements', label: request.title,
        sublabel: `${request.isClaim ? 'claim' : request.gateType || 'request'} · ${request.status || 'unknown'}`,
        status: request.status || 'unknown', productKey: request.productKey || null, roleKey: request.targetRoleKey || request.ownerRoleKey || null,
        provenance: 'observed', layer: 1, sourceUrl: request.sourceUrl || null,
        summary: request.summary || `${request.isClaim ? 'Claim' : 'Request'} by ${request.requestedByRoleKey || 'unknown role'}${request.primaryRevision ? ` for ${String(request.primaryRevision).slice(0, 12)}` : ''}.`,
        evidence: request.sourceUrl ? [{ label: 'Request source', url: request.sourceUrl }] : [],
        meta: { requestId: request.id, requirementId: request.requirementId || null, isClaim: request.isClaim, coverage: request.coverage || null, matchedVerificationId: request.matchedVerificationId || null },
      });
      c.addEdge(id, candidateId, 'requires_verification', request.isClaim ? 'verification claim' : 'verification requirement', 'observed', { sourceUrl: request.sourceUrl || null });
      if (request.matchedVerificationId) {
        const vid = `verification:${request.matchedVerificationId}`;
        const matched = verification.matrix.find((row) => row.id === request.matchedVerificationId);
        if (matched && !c.nodeIds.has(vid)) {
          c.addNode({
            id: vid, type: 'verification', group: 'Verification evidence', label: matched.title || matched.id,
            sublabel: `${matched.platform} · ${matched.result} · ${matched.applicabilityLabel}`, status: matched.result,
            provenance: 'observed', layer: 2, revision: matched.revision || null, sourceUrl: matched.sourceUrl || null,
            summary: `${matched.applicabilityLabel}${matched.coversCurrentCandidate ? '' : ' — not evidence for the selected candidate'}.`,
            evidence: matched.sourceUrl ? [{ label: 'Verification source', url: matched.sourceUrl }] : [],
            meta: { verificationId: matched.id, platform: matched.platform, applicability: matched.applicability, coversCurrentCandidate: matched.coversCurrentCandidate, revision: matched.revision, treeSha: matched.treeSha, occurredAt: matched.occurredAt, counts: matched.counts },
          });
        }
        if (c.nodeIds.has(vid)) c.addEdge(id, vid, 'evidence', matched?.coversCurrentCandidate ? 'current candidate evidence' : 'matched evidence (check applicability)', 'observed');
      }
    },
    edgeFn: (aggId) => c.addEdge(aggId, candidateId, 'requires_verification', 'additional verification requirements', 'observed'),
  });
  // Add latest current or historical verification evidence explicitly even when no request matched.
  const currentV = verification.matrix.filter((row) => row.coversCurrentCandidate && row.productKey !== 'forge-vst3');
  const historicalV = verification.currentCandidateVerification.historicalPasses?.[0] || null;
  totals.currentCandidateVerifications = currentV.length;
  for (const row of currentV) {
    const id = `verification:${row.id}`;
    if (c.nodeIds.has(id)) continue;
    c.addNode({
      id, type: 'verification', group: 'Verification evidence', label: row.title, sublabel: `${row.platform} · ${row.result} · current candidate`,
      status: row.result, provenance: 'observed', layer: 2, revision: row.revision || null, sourceUrl: row.sourceUrl || null,
      summary: `Current-candidate verification (${row.result}).`, evidence: row.sourceUrl ? [{ label: 'Verification source', url: row.sourceUrl }] : [],
      meta: { verificationId: row.id, platform: row.platform, applicability: row.applicability, coversCurrentCandidate: true, revision: row.revision, treeSha: row.treeSha, occurredAt: row.occurredAt, counts: row.counts },
    });
    c.addEdge(id, candidateId, 'verifies', `${row.result} for candidate`, 'observed');
  }
  if (historicalV) {
    const id = `verification:historical:${historicalV.id}`;
    c.addNode({
      id, type: 'verification', group: 'Historical verification (not current)', label: historicalV.title,
      sublabel: `${historicalV.platform} · ${historicalV.result} · ${historicalV.applicabilityLabel}`,
      status: 'historical', provenance: 'observed', layer: 2, revision: historicalV.revision || null, sourceUrl: historicalV.sourceUrl || null,
      summary: 'Historical pass at an earlier revision. It must not be presented as current-candidate verification.',
      evidence: historicalV.sourceUrl ? [{ label: 'Historical verification source', url: historicalV.sourceUrl }] : [],
      meta: { verificationId: historicalV.id, platform: historicalV.platform, applicability: historicalV.applicability, coversCurrentCandidate: false, revision: historicalV.revision, treeSha: historicalV.treeSha, occurredAt: historicalV.occurredAt },
    });
    c.addEdge(id, candidateId, 'historical_evidence_only', 'historical — not current candidate', 'observed');
  }

  // Open candidate/release-affecting findings.
  const blockerFindings = (findings || []).filter((finding) => finding.state !== 'resolved' && finding.productKey === 'rizzdaw-desktop' &&
    (['critical', 'high'].includes(finding.severity) || ['D02', 'D12'].includes(finding.category)));
  totals.releaseBlockers = blockerFindings.length;
  addGroup(blockerFindings, {
    limit: 40, group: 'Drift blockers & contradictions', label: 'drift findings', expandKey: 'blockers', layer: 1,
    nodeFn: (finding) => {
      const id = `finding:${finding.id}`;
      c.addNode({
        id, type: 'finding', group: 'Drift blockers & contradictions', label: `${finding.category} · ${finding.severity}`,
        sublabel: finding.title, status: finding.state, severity: finding.severity, findingId: finding.id,
        productKey: finding.productKey || null, roleKey: finding.responsibleRoleKey || null,
        provenance: 'observed', layer: 1, summary: finding.summary,
        evidence: (finding.evidence || []).slice(0, 4).map((item) => ({ label: item.label || item.type || 'evidence', url: item.url || null })),
        meta: { category: finding.category, state: finding.state, humanIntervention: finding.humanIntervention === true, suggestedResolution: finding.suggestedResolution || null, subjectKey: finding.subjectKey || null },
      });
      c.addEdge(id, candidateId, 'blocks_release', `${finding.category} ${finding.severity}`, 'observed', { sourceUrl: finding.evidence?.[0]?.url || null });
    },
    edgeFn: (aggId) => c.addEdge(aggId, candidateId, 'blocks_release', 'additional drift findings', 'observed'),
  });
  // Packaging review node preserves the reviewed revision vs selected candidate distinction.
  const packaging = desktop?.reconciled?.packaging || productStates.find((item) => item.key === 'rizzdaw-desktop')?.reconciled?.packaging || null;
  if (packaging) {
    const id = 'packaging:review';
    c.addNode({
      id, type: 'packaging_review', group: 'Packaging validation', label: `Packaging review ${String(packaging.reviewedRevision || '').slice(0, 8)}`,
      sublabel: `${packaging.validationStatus} · reviewed ${String(packaging.reviewedRevision || '').slice(0, 8)}`,
      status: packaging.validationStatus, provenance: 'observed', layer: 1, sourceUrl: packaging.sourceUrl || null,
      summary: `${packaging.studio?.status ? `Studio: ${packaging.studio.status}. ` : ''}${packaging.notices?.status ? `Notices: ${packaging.notices.status}.` : ''}`,
      evidence: (packaging.evidence || []).slice(0, 5).map((item) => ({ label: item.label || 'Packaging evidence', url: item.url || null })),
      meta: packaging,
    });
    if (candidateRevision) c.addEdge(id, candidateId, 'reviewed_for_declared_release', `reviewed ${String(packaging.reviewedRevision || '').slice(0, 8)} · status ${packaging.validationStatus}`, 'observed', { sourceUrl: packaging.sourceUrl || null });
  }
  return {
    view: 'release', nodes: c.nodes, edges: c.edges, totals, aggregated,
    layers: ['Selected candidate', 'Included changes / gates / requirements / blockers', 'Verification & packaging evidence'],
  };
}

export function buildInvestigationGraph({ findings, entities, verification, candidate, findingId = null, expand = new Set() }) {
  const c = graphCollector();
  const roleByKey = new Map((entities.role || []).map((role) => [role.key, role.name]));
  const productByKey = new Map((entities.product || []).map((product) => [product.key, product.name]));
  const open = (findings || []).filter((finding) => finding.state !== 'resolved')
    .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || String(b.lastReconciledAt || '').localeCompare(String(a.lastReconciledAt || '')));
  const selected = (findingId && findings.find((finding) => finding.id === findingId || finding.subjectKey === findingId)) || open[0] || (findings || [])[0] || null;
  if (!selected) {
    return { view: 'investigation', selectedId: null, selectedFindingId: null, nodes: [], edges: [], totals: { findings: 0, evidence: 0, relatedFindings: 0 }, aggregated: [], layers: ['Finding', 'Responsible / affected / evidence'] };
  }
  const aggregated = [];
  const totals = { evidence: 0, relatedFindings: 0, revisions: 0 };
  const { incidentMeta } = { incidentMeta: null }; // incident key computed locally
  const keyOf = (finding) => {
    const cat = finding.category || 'D??';
    if (cat === 'D04') return `unverified-changes:${finding.productKey || 'general'}`;
    if (cat === 'D07') return 'handoffs';
    if (cat === 'D12' && String(finding.raw?.subtype || '').startsWith('packaging_')) return 'packaging-091';
    if (cat === 'D12') return 'candidate-readiness';
    if (cat === 'D02' && finding.productKey === 'forge-vst3') return 'forge-readiness';
    return `${cat}:${finding.productKey || finding.subjectKey || 'general'}`;
  };
  const incidentKey = keyOf(selected);
  const related = (findings || []).filter((finding) => finding.id !== selected.id && finding.state !== 'resolved' && keyOf(finding) === incidentKey);
  totals.relatedFindings = related.length;
  const evidence = Array.isArray(selected.evidence) ? selected.evidence : [];
  const revisions = Array.isArray(selected.revisions) ? selected.revisions : [];
  totals.evidence = evidence.length;
  totals.revisions = revisions.length;
  const selectedNode = c.addNode({
    id: `finding:${selected.id}`, type: 'finding', group: 'Selected finding', label: `${selected.category} · ${selected.severity}`,
    sublabel: selected.title, status: selected.state, severity: selected.severity, findingId: selected.id,
    productKey: selected.productKey || null, roleKey: selected.responsibleRoleKey || null, provenance: 'observed', layer: 0,
    summary: selected.summary, evidence: evidence.slice(0, 6).map((item) => ({ label: item.label || item.type || 'evidence', url: item.url || null })),
    meta: {
      category: selected.category, severity: selected.severity, state: selected.state, confidence: selected.confidence || null,
      humanIntervention: selected.humanIntervention === true, suggestedResolution: selected.suggestedResolution || null,
      closureCondition: selected.closureCondition || null, subjectKey: selected.subjectKey || null,
      firstObservedAt: selected.firstObservedAt || null, lastReconciledAt: selected.lastReconciledAt || null,
      stateReason: selected.stateReason || null, ruleCategory: selected.category, evidenceCount: evidence.length,
      revisions, raw: selected.raw || {},
    },
  });
  c.addNode({
    id: `incident:${incidentKey}`, type: 'incident', group: 'Incident grouping', label: incidentKey,
    sublabel: `${related.length + 1} finding record(s) in incident`, status: 'grouped', provenance: 'inferred', layer: 1,
    summary: `Related drift findings share this incident. Each finding keeps its own rule identity and evidence.`,
    evidence: [], meta: { incidentKey, findingCount: related.length + 1, relatedFindingIds: related.map((item) => item.id) },
  });
  c.addEdge(selectedNode.id, `incident:${incidentKey}`, 'grouped_in', 'same incident', 'inferred');
  if (selected.responsibleRoleKey) {
    const role = (entities.role || []).find((item) => item.key === selected.responsibleRoleKey);
    const id = `role:${selected.responsibleRoleKey}`;
    c.addNode({
      id, type: 'agent', group: 'Responsible agent', label: roleByKey.get(selected.responsibleRoleKey) || selected.responsibleRoleKey,
      sublabel: role?.environment || 'role', roleKey: selected.responsibleRoleKey,
      status: role?.currentObservedTask?.state || 'role', provenance: 'inferred', layer: 1,
      summary: role?.authority || 'Accountable role inferred from attribution/ownership.', evidence: [],
      meta: { authority: role?.authority || null, branch: role?.branch || null, revision: role?.revision || null, currentTask: role?.currentObservedTask || null },
    });
    c.addEdge(selectedNode.id, id, 'responsible', 'accountable role', 'inferred');
  }
  if (selected.productKey) {
    const id = `product:${selected.productKey}`;
    c.addNode({
      id, type: 'product', group: 'Affected product', label: productByKey.get(selected.productKey) || selected.productKey,
      sublabel: selected.productKey, productKey: selected.productKey, status: 'affected', provenance: 'observed', layer: 1,
      summary: `Product scope of finding ${selected.id}.`, evidence: [], meta: {},
    });
    c.addEdge(selectedNode.id, id, 'affects', 'product scope', 'observed');
  }
  const expandedEvidence = expand.has('evidence');
  const { included: evidenceInc, hidden: evidenceHidden } = expandedEvidence ? { included: evidence, hidden: [] } : limitedGroup(evidence, 30, 'Selected finding', 'evidence items');
  evidenceInc.forEach((item, index) => {
    const id = `evidence:${selected.id}:${index}`;
    c.addNode({
      id, type: 'evidence', group: 'Evidence', label: String(item.label || item.type || `Evidence ${index + 1}`).slice(0, 120),
      sublabel: item.sourceType || item.type || 'evidence record', status: item.observedAt || null,
      provenance: 'observed', layer: 2, sourceUrl: item.url || null,
      summary: String(item.excerpt || item.label || 'Observed evidence').slice(0, 500),
      evidence: item.url ? [{ label: item.label || 'Open source', url: item.url }] : [],
      meta: { url: item.url || null, sourceType: item.sourceType || item.type || null, sourceId: item.sourceId || null, observedAt: item.observedAt || null, excerpt: item.excerpt || null },
    });
    c.addEdge(selectedNode.id, id, 'has_evidence', item.sourceType || item.type || 'evidence', 'observed', { sourceUrl: item.url || null });
  });
  if (evidenceHidden.length) {
    const id = 'aggregate:evidence';
    addAggregateNode(c, { id, group: 'Evidence', hiddenCount: evidenceHidden.length, label: 'evidence items', expandKey: 'evidence', detail: 'Expand evidence to load every observed evidence record.', layer: 2 });
    aggregated.push({ group: 'evidence', groupLabel: 'Evidence', visible: evidenceInc.length, hidden: evidenceHidden.length, total: evidence.length, nodeId: id });
    c.addEdge(selectedNode.id, id, 'has_evidence', 'additional evidence', 'observed');
  }
  const expandedRev = expand.has('revisions');
  const { included: revInc, hidden: revHidden } = expandedRev ? { included: revisions, hidden: [] } : limitedGroup(revisions, 20, 'Selected finding', 'revisions');
  revInc.forEach((revision, index) => {
    const value = typeof revision === 'string' ? revision : (revision.sha || revision.revision || JSON.stringify(revision));
    const id = `revision:${selected.id}:${index}`;
    c.addNode({
      id, type: 'revision', group: 'Related revisions', label: String(value).slice(0, 12),
      sublabel: typeof revision === 'object' && revision.branch ? revision.branch : 'related revision', status: 'observed',
      provenance: 'observed', layer: 2, revision: String(value), summary: `Revision referenced by ${selected.category} finding ${selected.id}.`,
      evidence: [], meta: { revision, branch: typeof revision === 'object' ? revision.branch || null : null },
    });
    c.addEdge(selectedNode.id, id, 'observed_at_revision', 'revision scope', 'observed');
  });
  if (revHidden.length) {
    const id = 'aggregate:revisions';
    addAggregateNode(c, { id, group: 'Related revisions', hiddenCount: revHidden.length, label: 'revisions', expandKey: 'revisions', detail: 'Expand revisions to render every referenced revision.', layer: 2 });
    aggregated.push({ group: 'revisions', groupLabel: 'Related revisions', visible: revInc.length, hidden: revHidden.length, total: revisions.length, nodeId: id });
    c.addEdge(selectedNode.id, id, 'observed_at_revision', 'additional revisions', 'observed');
  }
  const expandedRelated = expand.has('related');
  const { included: relInc, hidden: relHidden } = expandedRelated ? { included: related, hidden: [] } : limitedGroup(related, 25, 'Incident', 'related findings');
  relInc.forEach((finding) => {
    const id = `finding:${finding.id}`;
    c.addNode({
      id, type: 'finding', group: 'Related findings', label: `${finding.category} · ${finding.severity}`,
      sublabel: finding.title, status: finding.state, severity: finding.severity, findingId: finding.id,
      productKey: finding.productKey || null, roleKey: finding.responsibleRoleKey || null, provenance: 'observed', layer: 1,
      summary: finding.summary, evidence: (finding.evidence || []).slice(0, 3).map((item) => ({ label: item.label || 'evidence', url: item.url || null })),
      meta: { category: finding.category, severity: finding.severity, state: finding.state, humanIntervention: finding.humanIntervention === true, subjectKey: finding.subjectKey || null },
    });
    c.addEdge(id, `incident:${incidentKey}`, 'related_to', finding.category, 'inferred', { sourceUrl: finding.evidence?.[0]?.url || null });
  });
  if (relHidden.length) {
    const id = 'aggregate:related';
    addAggregateNode(c, { id, group: 'Related findings', hiddenCount: relHidden.length, label: 'related findings', expandKey: 'related', detail: 'Expand related findings to render every record in the incident.', layer: 1 });
    aggregated.push({ group: 'related', groupLabel: 'Related findings', visible: relInc.length, hidden: relHidden.length, total: related.length, nodeId: id });
    c.addEdge(id, `incident:${incidentKey}`, 'related_to', 'additional related findings', 'inferred');
  }
  return {
    view: 'investigation', selectedId: selectedNode.id, selectedFindingId: selected.id,
    selectedFinding: {
      id: selected.id, category: selected.category, severity: selected.severity, state: selected.state, title: selected.title,
      summary: selected.summary, suggestedResolution: selected.suggestedResolution || null, closureCondition: selected.closureCondition || null,
      humanIntervention: selected.humanIntervention === true, evidence, revisions, raw: selected.raw || {},
      sourceUrl: evidence[0]?.url || null,
    },
    nodes: c.nodes, edges: c.edges, totals, aggregated,
    layers: ['Selected finding', 'Responsible / affected / incident / related', 'Evidence & revisions'],
  };
}

export function buildGraphData(context, { view = 'team', focus = null, findingId = null, expand = [] } = {}) {
  const expandSet = new Set(Array.isArray(expand) ? expand : String(expand || '').split(',').filter(Boolean));
  const normalizedView = ['team', 'product', 'release', 'investigation'].includes(view) ? view : 'team';
  let graph;
  if (normalizedView === 'team') graph = buildTeamGraph(context);
  else if (normalizedView === 'product') graph = buildProductGraph(context);
  else if (normalizedView === 'release') graph = buildReleaseGraph({ ...context, expand: expandSet });
  else graph = buildInvestigationGraph({ ...context, findingId: findingId || focus, expand: expandSet });
  return {
    ...graph, view: normalizedView, generatedAt: context.generatedAt || null, revision: context.revision || null,
    counts: { nodes: graph.nodes.length, edges: graph.edges.length },
    focus: focus || graph.selectedId || null,
  };
}
