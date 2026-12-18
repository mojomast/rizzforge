// Deterministic, read-only projection layer from reconciled Operations state
// into Project Map, Sketch, Board, Studio and proposed-specification views.
// No GitHub I/O, no LLM calls and no mutation of managed project state.
import {createHash} from 'node:crypto';
import {buildEvidenceApplicability, workEligibility} from './agent-intelligence.mjs';
import {summarizeObservedPackages, summarizeRecordedOwnerApproval, summarizeVerificationState, operationalStateFromProjectionData, reconcileWorkCounts} from './operational-state.mjs';
import {
  classifyWorkItem, classifyAssignment, classifyReleaseBlocker, classifyVerificationOutcome,
  classifyVerificationRequest, classifyHandoff, classifyArtifact, classifyDecision,
  summarizeObservedEntityStates, RECONCILED_WORK_STATES,
} from './operational-entities.mjs';

export const HYDRATION_SCHEMA_VERSION = 7;
export const OBSERVED_BOARD_COLUMNS = [
  {key: 'backlog', title: 'Backlog'},
  {key: 'ready', title: 'Ready'},
  {key: 'in_progress', title: 'In Progress'},
  {key: 'awaiting_review', title: 'Awaiting Review'},
  {key: 'awaiting_verification', title: 'Awaiting Verification'},
  {key: 'blocked', title: 'Blocked'},
  {key: 'ready_for_integration', title: 'Ready for Integration'},
  {key: 'integrated', title: 'Integrated'},
  {key: 'completed', title: 'Completed'},
];
const ELIGIBILITY_COLUMN = {
  READY: 'ready', IN_PROGRESS: 'in_progress', AWAITING_REVIEW: 'awaiting_review',
  AWAITING_VERIFICATION: 'awaiting_verification', AWAITING_OWNER: 'blocked',
  POTENTIAL_CONFLICT: 'blocked', BLOCKED: 'blocked', COMPLETED: 'completed',
};
const RECOGNIZED_WORK_STATES = new Set([
  'active', 'in_progress', 'planned', 'backlog', 'ready', 'review', 'accepted', 'completed', 'done',
  'integrated', 'ready_for_integration', 'blocked', 'failed', 'deferred', 'superseded', 'canceled',
  'cancelled', 'retired', 'unknown',
]);
const CONFIDENCE_ORDER = {confirmed: 0, strongly_inferred: 1, tentative: 2};
const TONE = {
  open: 'danger', blocked: 'danger', failed: 'danger', claimed: 'warn', pending: 'warn',
  in_progress: 'info', active: 'info', review: 'warn', accepted: 'ok', completed: 'ok',
  passed: 'ok', integrated: 'ok', resolved: 'ok', planned: 'neutral', deferred: 'neutral',
  superseded: 'neutral', ready: 'info', unknown: 'neutral', not_observed: 'neutral',
};

const sha = value => createHash('sha256').update(typeof value === 'string' ? value : stableStringify(value)).digest('hex');
const hash = (value, n = 12) => sha(value).slice(0, n);
const trim = (value, max = 1200) => {
  const text = String(value ?? '').replace(/\0/g, '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const oneLine = (value, max = 400) => trim(value, max);
const plainKey = value => String(value ?? '').trim();
const iso = value => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
const later = (...values) => values.filter(Boolean).map(v => iso(v)).filter(Boolean).sort().at(-1) || null;
const uniqueBy = (items, keyFn) => {
  const seen = new Set(), out = [];
  for (const item of items) {
    const key = keyFn(item);
    if (key === null || key === undefined || seen.has(key)) continue;
    seen.add(key); out.push(item);
  }
  return out;
};
const sortBy = (items, keyFn) => items.slice().sort((a, b) => String(keyFn(a) ?? '').localeCompare(String(keyFn(b) ?? ''), 'en'));

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function safeIdPart(raw) {
  const value = String(raw ?? '').trim();
  if (/^[A-Za-z0-9][A-Za-z0-9_.-]{0,60}$/.test(value)) return value;
  const cleaned = value.normalize('NFKC').replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 44);
  return `${cleaned || 'id'}-${hash(value, 10)}`;
}
export function observedId(kind, key) {
  return `observed:${kind}:${safeIdPart(key)}`;
}
function slug(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'item';
}
function safeUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : null;
  } catch { return null; }
}
function refText(value, max = 300) {
  const text = oneLine(value, max);
  return /[<>]/.test(text) ? text.replace(/[<>]/g, '') : text;
}
function numberOr(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
function confidenceOf(value, fallback = 'strongly_inferred') {
  return ['confirmed', 'strongly_inferred', 'tentative'].includes(value) ? value : fallback;
}
function statusTone(status) {
  return TONE[String(status || '').toLowerCase()] || 'neutral';
}
function provenanceOf(ctx, {type = 'ops_entity', id = null, sourceType = null, sourceId = null, url = null, path = null, revision = null, observedAt = null, confidence = 'strongly_inferred', extractionMethod = null, label = null} = {}) {
  return {type, id, sourceType, sourceId, url: safeUrl(url), path, revision, observedAt: iso(observedAt), confidence, extractionMethod, label};
}
function evidenceRefs(provenance, limit = 6) {
  const out = [];
  for (const item of provenance || []) {
    if (!item) continue;
    const url = safeUrl(item.url);
    const label = item.label || item.path || (item.sourceType && item.sourceId ? `${item.sourceType}:${item.sourceId}` : item.id) || 'observed evidence';
    if (!url && !item.path && !item.sourceId && !item.id) continue;
    const key = `${url || ''}|${item.path || ''}|${item.sourceType || ''}|${item.sourceId || item.id || ''}`;
    if (out.some(entry => entry.key === key)) continue;
    out.push({key, label: refText(label, 220), url, path: item.path || null, sourceType: item.sourceType || item.type || null, sourceId: item.sourceId || item.id || null, revision: item.revision || null, observedAt: item.observedAt || null, confidence: item.confidence || null});
    if (out.length >= limit) break;
  }
  return out.map(({key, ...rest}) => rest);
}
function entityProvenance(entity, extra = {}) {
  const url = safeUrl(entity.sourceUrl || entity.evidenceUrl || entity.docUrl || entity.source?.url);
  return provenanceOf(null, {
    type: 'ops_entity', id: entity.id || entity.key || null, sourceType: extra.sourceType || entity.extractionMethod || 'entity',
    sourceId: extra.sourceId || entity.id || entity.key || null, url, path: entity.docPath || entity.path || null,
    revision: entity.revision || entity.sourceRef || entity.revisionAt || null,
    observedAt: entity.lastObservedAt || entity.observedAt || extra.observedAt || null,
    confidence: confidenceOf(entity.confidence || extra.confidence, 'strongly_inferred'),
    extractionMethod: entity.extractionMethod || null, label: extra.label || entity.title || null,
  });
}
function docEntity(ctx, path) {
  if (!path) return null;
  const docs = (ctx.entities?.document || []).filter(doc => doc.path === path);
  return docs.sort((a, b) => String(b.observedAt || '').localeCompare(String(a.observedAt || '')))[0] || null;
}
function configUrl(ctx, path) {
  const doc = docEntity(ctx, path);
  if (doc?.sourceUrl) return safeUrl(doc.sourceUrl);
  const repo = ctx.repositories?.[0] || ctx.repository;
  if (repo?.htmlUrl && path) return safeUrl(`${repo.htmlUrl.replace(/\/$/, '')}/blob/${repo.defaultBranch || 'main'}/${path}`);
  return null;
}
function docProvenance(ctx, evidence, fallbackLabel = null) {
  const path = typeof evidence === 'string' ? evidence : evidence?.path || null;
  const doc = docEntity(ctx, path);
  const url = safeUrl(typeof evidence === 'object' ? evidence?.url : null) || doc?.sourceUrl || configUrl(ctx, path);
  return provenanceOf(ctx, {
    type: 'repository_configuration', id: path ? `config:${path}` : null,
    sourceType: doc ? 'repository_document' : 'configuration', sourceId: path || 'config',
    url: safeUrl(url), path, revision: doc?.refSha || doc?.revision || null,
    observedAt: doc?.observedAt || null, confidence: doc ? 'strongly_inferred' : 'tentative',
    extractionMethod: 'repository_configuration', label: fallbackLabel || path || 'Repository configuration',
  });
}
function primaryProducts(ctx) {
  const app = buildEvidenceApplicability(ctx);
  return {app, products: buildProducts(ctx, app)};
}

// ---------- roles, ownership, components ----------
function buildPeople(ctx) {
  const configured = Array.isArray(ctx.config?.roles) ? ctx.config.roles : [];
  const entityRoles = new Map((ctx.entities?.role || []).map(role => [role.key, role]));
  const allKeys = [...new Set([...configured.map(r => r.key), ...entityRoles.keys()])].sort();
  const roles = allKeys.map(key => {
    const cfg = configured.find(role => role.key === key) || {};
    const entity = entityRoles.get(key) || {};
    const kind = cfg.kind || entity.kind || 'persistent';
    const products = cfg.productKeys || entity.productKeys || [];
    const source = entity.key ? entityProvenance(entity) : provenanceOf(ctx, {type: 'repository_configuration', id: `role:${key}`, sourceType: 'configuration', sourceId: key, confidence: 'tentative', label: 'Configured logical role'});
    return {
      id: observedId('role', key), key, name: cfg.name || entity.name || key, kind,
      authority: oneLine(cfg.authority || entity.authority || '', 700),
      responsibilities: (cfg.responsibilities || entity.responsibilities || []).map(x => oneLine(x, 300)).filter(Boolean),
      productKeys: products, productIds: products.map(p => observedId('product', p)),
      branch: entity.branch || cfg.branch || null, revision: entity.revision || null,
      ownerRoleKey: cfg.ownerRole || entity.ownerRoleKey || null,
      sharedLogin: cfg.sharedLogin === true || entity.attribution?.sharedLogin === true,
      liveExecution: entity.attribution?.liveExecution || 'not_determined',
      latestConfidence: entity.attribution?.latestActivityConfidence || source.confidence,
      observedAt: entity.observedAt || entity.latestActivityAt || null,
      activityNote: oneLine(entity.activityNote || '', 400) || null,
      sourceAgentHint: entity.attribution?.note || 'Observed GitHub activity records artifacts; it does not prove a live execution session.',
      provenance: [source], confidence: source.confidence, readOnly: true, origin: 'observed',
    };
  });
  const roleMap = new Map(roles.map(r => [r.key, r]));
  const assignments = sortBy((ctx.entities?.assignment || []).map(item => {
    const prov = entityProvenance(item);
    const role = roleMap.get(item.roleKey);
    const state = String(item.state || 'observed').toLowerCase();
    const active = !['closed', 'completed', 'cancelled', 'canceled', 'expired', 'inactive'].includes(state);
    return {
      id: observedId('assignment', item.id || `${item.roleKey}:assignment`), key: item.id || null,
      title: oneLine(item.title || `${role?.name || item.roleKey || 'Role'} observed assignment`, 300),
      roleKey: item.roleKey || null, roleId: item.roleKey ? observedId('role', item.roleKey) : null,
      roleName: role?.name || item.roleKey || null, state: item.state || 'observed', active,
      basis: oneLine(item.basis || '', 500) || null, branch: item.branch || null,
      revision: item.revision || null, productIds: role?.productIds || [],
      sourceUrl: safeUrl(item.sourceUrl), observedAt: iso(item.observedAt || item.lastObservedAt),
      confidence: confidenceOf(item.confidence),
      entityState: classifyAssignment(item, {now: ctx.now || Date.now(), activeBranchHours: ctx.config?.activeBranchHours || 72}),
      readOnly: true, origin: 'observed', provenance: [prov],
    };
  }), item => item.id);
  return {roles, roleMap, assignments, activeAssignments: assignments.filter(a => a.active)};
}

function buildProducts(ctx, app) {
  const configured = new Map((ctx.config?.products || []).map(p => [p.key, p]));
  const entities = new Map((ctx.entities?.product || []).map(p => [p.key, p]));
  const states = new Map((ctx.productStates || []).map(p => [p.key, p]));
  const keys = [...new Set([...configured.keys(), ...entities.keys(), ...states.keys()])].sort();
  return keys.map(key => {
    const cfg = configured.get(key) || {}, entity = entities.get(key) || {}, state = states.get(key) || {};
    const readiness = app.productStates?.find(p => p.key === key) || null;
    const prov = entity.key ? entityProvenance(entity) : provenanceOf(ctx, {type: 'repository_configuration', id: `product:${key}`, sourceType: 'configuration', sourceId: key, confidence: 'tentative', label: 'Configured product'});
    const docUrl = safeUrl(entity.docUrl || cfg.docUrl || entity.release?.docUrl);
    return {
      id: observedId('product', key), key, name: cfg.name || entity.name || state.name || key,
      kind: cfg.kind || entity.kind || cfg.classification || 'product',
      summary: oneLine(entity.summary || cfg.description || cfg.summary || '', 900) || null,
      independent: Boolean(state.independent ?? entity.independent ?? cfg.independent ?? false),
      version: entity.version || state.version || cfg.version || null,
      platforms: entity.platforms || cfg.platforms || [],
      releaseState: entity.readinessStatus || entity.release?.status || state.reconciled?.headline || entity.release?.status || null,
      candidateRevision: readiness?.reconciled?.candidateRevision || null,
      candidateTree: readiness?.reconciled?.candidateTree || null,
      intendedFrontend: readiness?.reconciled?.intendedFrontend || null,
      releaseReady: false,
      releaseNote: readiness?.reconciled?.headline || entity.summary || null,
      status: entity.readinessStatus || entity.release?.status || 'observed',
      statusTone: statusTone(entity.readinessStatus || entity.release?.status || 'observed'),
      sourceUrl: docUrl, observedAt: iso(entity.observedAt || entity.generatedAt || entity.release?.generatedAt),
      provenance: [prov, ...(docUrl ? [provenanceOf(ctx, {type: 'repository_document', id: `product-doc:${key}`, sourceType: 'document', sourceId: key, url: docUrl, path: entity.release?.docPath || cfg.release?.docPath || null, confidence: 'strongly_inferred', label: 'Product readiness document'})] : [])],
      confidence: confidenceOf(entity.confidence), readOnly: true, origin: 'observed',
    };
  });
}

function buildComponents(ctx, products, people, app) {
  const productKeys = new Set(products.map(p => p.key));
  const productIdByKey = new Map(products.map(p => [p.key, p.id]));
  const arch = ctx.config?.architecture || {};
  const components = new Map();
  const addComponent = (comp) => {
    const existing = components.get(comp.key);
    if (existing) {
      const merged = {...existing, ...comp, name: existing.name || comp.name};
      merged.productKeys = [...new Set([...(existing.productKeys || []), ...(comp.productKeys || [])])].sort();
      merged.productIds = merged.productKeys.map(k => productIdByKey.get(k) || observedId('product', k));
      merged.paths = [...new Set([...(existing.paths || []), ...(comp.paths || [])])].sort();
      merged.roleKeys = [...new Set([...(existing.roleKeys || []), ...(comp.roleKeys || [])])].sort();
      merged.provenance = uniqueBy([...(existing.provenance || []), ...(comp.provenance || [])], x => `${x.type}|${x.id}|${x.url}|${x.path}`);
      merged.evidenceType = existing.evidenceType === 'documented' || comp.evidenceType === 'documented' ? 'documented' : (existing.evidenceType || comp.evidenceType);
      merged.confidence = CONFIDENCE_ORDER[comp.confidence] < CONFIDENCE_ORDER[existing.confidence] ? comp.confidence : existing.confidence;
      merged.summary = existing.summary && existing.summary.length >= (comp.summary || '').length ? existing.summary : (comp.summary || existing.summary);
      components.set(comp.key, merged);
    } else {
      const key = comp.key;
      components.set(key, {
        id: observedId('component', key), key, name: comp.name || key, kind: comp.kind || 'component',
        summary: comp.summary || null, productKeys: [...new Set(comp.productKeys || [])].sort(),
        productIds: [...new Set(comp.productKeys || [])].sort().map(k => productIdByKey.get(k) || observedId('product', k)),
        paths: [...new Set(comp.paths || [])].sort(), roleKeys: [...new Set(comp.roleKeys || [])].sort(),
        layer: Number.isFinite(Number(comp.layer)) ? Number(comp.layer) : 1, group: comp.group || comp.kind || 'component',
        status: comp.status || (comp.paths?.length ? 'observed' : 'documented'),
        statusTone: statusTone(comp.status || 'observed'),
        evidenceType: comp.evidenceType || 'configured', confidence: comp.confidence || 'strongly_inferred',
        provenance: uniqueBy(comp.provenance || [], x => `${x.type}|${x.id}|${x.url}|${x.path}`),
        readOnly: true, origin: 'observed',
      });
    }
  };
  // Explicit repository configuration: documented architecture, if provided.
  for (const comp of arch.components || []) {
    const prov = docProvenance(ctx, comp.evidence || comp.evidencePath || null, `${comp.name} architecture configuration`);
    const doc = docEntity(ctx, comp.evidence?.path || comp.evidencePath);
    addComponent({
      key: comp.key, name: comp.name, kind: comp.kind || 'component', summary: oneLine(comp.summary || '', 900) || null,
      productKeys: comp.productKeys || [], paths: comp.paths || [], layer: comp.layer, group: comp.group,
      evidenceType: doc || comp.evidence?.path ? 'documented' : 'configured',
      confidence: doc || comp.confidence === 'confirmed' ? 'confirmed' : 'strongly_inferred',
      provenance: [prov], status: comp.status || (doc ? 'documented' : 'configured'),
    });
  }
  // Shared technology boundaries are first-class configured components.
  const sharedKeyBySurface = new Map();
  for (const surface of ctx.config?.sharedSurfaces || []) {
    const key = (arch.components || []).some(c => c.key === surface.key) ? surface.key : `shared-${surface.key}`;
    sharedKeyBySurface.set(surface.key, key);
    const path = surface.gateDocument || null;
    const prov = docProvenance(ctx, path, `${surface.name || surface.key} shared surface configuration`);
    const related = [...new Set([...(surface.relatedProducts || []), ...(surface.product ? [surface.product] : [])])].filter(k => productKeys.has(k));
    addComponent({
      key, name: surface.name || surface.key, kind: 'shared_technology',
      summary: oneLine(`Shared technology consumed by ${related.length ? related.join(', ') : (surface.consumers || []).join(', ') || 'multiple products'}.`, 600),
      productKeys: related, paths: surface.paths || [], layer: 2, group: 'Shared technology',
      evidenceType: docEntity(ctx, path) ? 'documented' : 'configured', confidence: 'strongly_inferred',
      provenance: [prov], status: 'configured', surfaceKey: surface.key,
    });
  }
  // Ownership records and configured role components enrich observed components.
  for (const own of ctx.entities?.ownership || []) {
    // Coordination-table role declarations describe role scope/responsibility,
    // not a discrete architecture component. Keep them on role provenance only.
    if (own.componentKey == null && own.extractionMethod === 'coordination_table' && !(own.paths || []).length) continue;
    const roleCfg = people.roleMap.get(own.roleKey);
    const key = own.componentKey || slug(own.component || own.scope || own.roleKey || 'component');
    const prov = entityProvenance(own);
    const configured = own.extractionMethod === 'config';
    addComponent({
      key, name: own.component || own.scope || key, kind: 'owned_component',
      summary: oneLine(own.scope || own.component || '', 500) || null,
      productKeys: own.productKey ? [own.productKey] : (roleCfg?.productKeys || []), paths: own.paths || [],
      roleKeys: own.roleKey ? [own.roleKey] : [], layer: 1, group: 'Owned components',
      evidenceType: configured ? 'configured' : 'observed', confidence: configured ? 'strongly_inferred' : confidenceOf(own.confidence),
      provenance: [prov], status: configured ? 'configured' : (own.transferStatus || 'observed'),
    });
  }
  for (const role of ctx.config?.roles || []) {
    for (const c of role.components || []) {
      const key = c.key || slug(c.name || 'component');
      const prov = provenanceOf(ctx, {type: 'repository_configuration', id: `role-component:${role.key}:${key}`, sourceType: 'configuration', sourceId: role.key, path: c.paths?.[0] || null, confidence: 'tentative', label: `Role component: ${c.name || key}`});
      addComponent({key, name: c.name || key, kind: 'owned_component', productKeys: role.productKeys || [], paths: c.paths || [], roleKeys: [role.key], layer: 1, group: 'Owned components', evidenceType: 'configured', confidence: 'strongly_inferred', provenance: [prov]});
    }
  }
  const list = sortBy([...components.values()], c => c.key);
  const byKey = new Map(list.map(c => [c.key, c]));
  const resolveNode = (key) => {
    if (byKey.has(key)) return byKey.get(key).id;
    if (productIdByKey.has(key)) return productIdByKey.get(key);
    if (sharedKeyBySurface.has(key)) return observedId('component', sharedKeyBySurface.get(key));
    return null;
  };
  const edges = [];
  const edgeSeen = new Set();
  const addEdge = (from, to, type, label, provenance, evidenceType, confidence) => {
    if (!from || !to || from === to) return;
    const key = `${from}|${to}|${type}`;
    if (edgeSeen.has(key)) return;
    edgeSeen.add(key);
    edges.push({id: observedId('edge', hash(key, 14)), from, to, type, label: label || type.replaceAll('_', ' '), evidenceType, confidence: confidenceOf(confidence), provenance: (provenance || []).slice(0, 4), inferred: evidenceType === 'inferred', readOnly: true});
  };
  for (const comp of list) for (const productId of comp.productIds) addEdge(productId, comp.id, 'contains', 'contains', comp.provenance, comp.evidenceType, comp.confidence);
  for (const rel of arch.relationships || []) {
    const from = resolveNode(rel.from), to = resolveNode(rel.to);
    const prov = docProvenance(ctx, rel.evidence || rel.evidencePath || null, rel.label || `${rel.from} → ${rel.to}`);
    const doc = docEntity(ctx, rel.evidence?.path || rel.evidencePath);
    addEdge(from, to, rel.type || 'relates_to', rel.label || rel.type || 'relates to', [prov], rel.evidenceType || (doc ? 'documented' : 'configured'), rel.confidence || (rel.evidenceType === 'inferred' ? 'tentative' : 'strongly_inferred'));
  }
  // Shared technology consumption is explicitly configured, individually labeled.
  for (const surface of ctx.config?.sharedSurfaces || []) {
    const key = sharedKeyBySurface.get(surface.key);
    const comp = byKey.get(key);
    if (!comp) continue;
    for (const productKey of [...new Set([...(surface.relatedProducts || []), ...(surface.product ? [surface.product] : [])])]) {
      const pid = productIdByKey.get(productKey);
      if (pid) addEdge(pid, comp.id, 'consumes', `consumes shared technology`, [docProvenance(ctx, surface.gateDocument || null, 'Shared surface consumers')], docEntity(ctx, surface.gateDocument) ? 'documented' : 'configured', 'strongly_inferred');
    }
  }
  // Ownership records are inferred ownership relations, never execution authority.
  for (const own of ctx.entities?.ownership || []) {
    if (!own.roleKey) continue;
    const cKey = own.componentKey || slug(own.component || own.scope || 'component');
    const comp = byKey.get(cKey);
    if (comp) addEdge(observedId('role', own.roleKey), comp.id, 'owns', 'observed responsibility', [entityProvenance(own)], 'inferred', confidenceOf(own.confidence));
  }
  for (const role of ctx.config?.roles || []) {
    for (const c of role.components || []) {
      const key = c.key || slug(c.name || 'component');
      const comp = byKey.get(key);
      if (comp) addEdge(observedId('role', role.key), comp.id, 'owns', 'configured responsibility', [provenanceOf(ctx, {type: 'repository_configuration', id: `role-component:${role.key}:${key}`, sourceType: 'configuration', sourceId: role.key, confidence: 'tentative'})], 'configured', 'strongly_inferred');
    }
  }
  return {components: list, componentByKey: byKey, architectureEdges: sortBy(edges, e => `${e.from}|${e.type}|${e.to}`), resolveNode, sharedKeyBySurface};
}

// ---------- observed work, verification, release and board projection ----------
function buildMilestones(ctx, products) {
  const productIdByKey = new Map(products.map(p => [p.key, p.id]));
  const entities = sortBy(ctx.entities?.milestone || [], m => m.key || m.id);
  return entities.map(m => {
    const key = m.key || m.id || slug(m.title);
    const prov = entityProvenance(m);
    const latest = m.latestReport ? {
      at: iso(m.latestReport.at), title: oneLine(m.latestReport.title || '', 400) || null,
      total: numberOr(m.latestReport.total), accepted: numberOr(m.latestReport.accepted),
      sourceUrl: safeUrl(m.latestReport.sourceUrl), evidence: m.latestReport.sourceUrl ? {url: safeUrl(m.latestReport.sourceUrl), label: 'Milestone report'} : null,
    } : null;
    const status = m.blocked > 0 ? 'blocked' : (m.active > 0 ? 'in_progress' : (m.review > 0 ? 'review' : (m.remaining > 0 ? 'planned' : 'completed')));
    return {
      id: observedId('milestone', key), key, title: m.title || key, name: m.title || key,
      productKey: m.productKey || null, productId: m.productKey ? productIdByKey.get(m.productKey) || observedId('product', m.productKey) : null,
      counts: {total: numberOr(m.total, 0), active: numberOr(m.active, 0), review: numberOr(m.review, 0), blocked: numberOr(m.blocked, 0), planned: numberOr(m.planned, 0), accepted: numberOr(m.accepted, 0), deferred: numberOr(m.deferred, 0), remaining: numberOr(m.remaining, 0)},
      progressPct: numberOr(m.progressPct, 0), status, statusTone: statusTone(status), latestReport: latest,
      observedAt: latest?.at || iso(m.lastObservedAt || m.observedAt), provenance: [prov], confidence: confidenceOf(m.confidence), readOnly: true, origin: 'observed',
    };
  });
}

function mapFindingRefs(findings) {
  return (findings || []).map(f => ({
    id: f.id, title: oneLine(f.title || '', 300), summary: oneLine(f.summary || '', 700),
    category: f.category || null, severity: f.severity || null, state: f.state || 'open',
    subjectKey: f.subjectKey || null, productKey: f.productKey || null,
    responsibleRoleKey: f.responsibleRoleKey || null, confidence: confidenceOf(f.confidence),
    firstObservedAt: iso(f.firstObservedAt), lastReconciledAt: iso(f.lastReconciledAt || f.resolvedAt),
    humanIntervention: f.humanIntervention === true,
    suggestedResolution: oneLine(f.suggestedResolution || '', 500) || null,
    evidence: (f.evidence || []).slice(0, 6).map(e => ({label: oneLine(e.label || e.type || 'evidence', 200), url: safeUrl(e.url), sourceType: e.sourceType || null, sourceId: e.sourceId || null})),
    raw: f.raw || null,
  }));
}

function buildVerificationData(ctx) {
  let requests = (ctx.verification?.requests || []).map(r => {
    const prov = entityProvenance(r, {sourceType: 'verification_request', sourceId: r.id});
    return {
      id: observedId('verification_request', r.id), key: r.id, title: oneLine(r.title || r.requirementId || r.id, 500),
      summary: oneLine(r.summary || '', 700) || null, requirementId: r.requirementId || null,
      productKey: r.productKey || null, ownerRoleKey: r.ownerRoleKey || null,
      requestedByRoleKey: r.requestedByRoleKey || null, targetRoleKey: r.targetRoleKey || null,
      status: r.status || 'unknown', statusTone: statusTone(r.status), sourceStatus: r.sourceStatus || null,
      gateType: r.gateType || null, isClaim: r.isClaim === true, primaryRevision: r.primaryRevision || null,
      primaryBranch: r.primaryBranch || null, requestedAt: iso(r.requestedAt || r.claimedAt),
      sourceUrl: safeUrl(r.sourceUrl), matchedVerificationId: r.matchedVerificationId || null,
      matchedVerification: r.matchedVerification ? {id: observedId('verification_outcome', r.matchedVerification.id), title: r.matchedVerification.title, result: r.matchedVerification.result, occurredAt: iso(r.matchedVerification.occurredAt)} : null,
      satisfaction: r.satisfaction || null, coverage: r.coverage || null,
      coversCurrentCandidate: r.coversCurrentCandidate === true, driftFindingIds: r.driftFindingIds || [],
      observedAt: iso(r.requestedAt || r.claimedAt), provenance: [prov], confidence: confidenceOf(r.confidence), readOnly: true, origin: 'observed',
    };
  });
  let outcomes = (ctx.verification?.matrix || []).map(v => {
    const prov = provenanceOf(ctx, {type: 'ops_entity', id: v.id, sourceType: 'verification', sourceId: v.id, url: v.sourceUrl, revision: v.revision, observedAt: v.occurredAt, confidence: v.confidence, label: v.title});
    return {
      id: observedId('verification_outcome', v.id), key: v.id, title: oneLine(v.title || v.id, 500),
      productKey: v.productKey || null, roleKey: v.roleKey || null, verificationRoleKey: v.verificationRoleKey || null,
      platform: v.platform || 'unspecified', result: v.result || 'unknown', resultTone: statusTone(v.result),
      counts: v.counts || null, revision: v.revision || null, treeSha: v.treeSha || null, branch: v.branch || null,
      occurredAt: iso(v.occurredAt), sourceUrl: safeUrl(v.sourceUrl), scope: oneLine(v.scope || '', 500) || null,
      limitations: (v.limitations || []).map(x => oneLine(x, 300)).slice(0, 8), commands: (v.commands || []).map(x => oneLine(x, 300)).slice(0, 8),
      artifacts: v.artifacts || [], confidence: confidenceOf(v.confidence),
      preCandidate: v.preCandidate === true, isDocOnly: v.isDocOnly === true,
      staleForHead: v.staleForHead ?? null, scopeDefect: v.scopeDefect === true,
      coversCurrentCandidate: v.coversCurrentCandidate === true, applicability: v.applicability || 'observed',
      applicabilityLabel: v.applicabilityLabel || null, isHistoricalForCandidate: v.isHistoricalForCandidate === true,
      requestIds: v.requestIds || [], driftFindingIds: v.driftFindingIds || [],
      excerpt: oneLine(v.excerpt || '', 700) || null, provenance: [prov], readOnly: true, origin: 'observed',
    };
  });
  outcomes = outcomes.map(o => ({...o, entityState: classifyVerificationOutcome(o)}));
  const closedAssessments = ctx.closedAssessments || [];
  requests = requests.map(r => ({...r, entityState: classifyVerificationRequest(r, {outcomes, closedAssessments, activeCandidate: ctx.verification?.currentCandidate || null})}));
  const pendingRequests = requests.filter(r => !r.matchedVerificationId && !['completed', 'failed', 'passed', 'deferred'].includes(String(r.status || '').toLowerCase()) && r.entityState?.actionable !== false);
  return {
    requests: sortBy(requests, r => r.id), outcomes: sortBy(outcomes, r => r.id), pendingRequests,
    coverage: ctx.verification?.coverage || [], currentCandidateVerification: ctx.verification?.currentCandidateVerification || null,
    counts: {requests: requests.length, outcomes: outcomes.length, pendingRequests: pendingRequests.length, records: requests.length + outcomes.length},
  };
}

function textMatchesRef(text, ref) {
  if (!ref || String(ref).length < 2) return false;
  const escaped = String(ref).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^A-Za-z0-9_-])${escaped}(?:$|[^A-Za-z0-9_-])`, 'i').test(String(text || ''));
}

function workVerificationStatus(verification, refs) {
  const reqs = verification.requests.filter(r => {
    if (r.requirementId && refs.includes(r.requirementId)) return true;
    return refs.some(ref => textMatchesRef(`${r.title} ${r.summary || ''}`, ref));
  });
  if (!reqs.length) return {status: 'not_observed', request: null, outcome: null, evidence: []};
  const matchedOutcomeIds = new Set(reqs.map(r => r.matchedVerification?.id).filter(Boolean));
  const outcomes = verification.outcomes.filter(o => matchedOutcomeIds.has(o.id) || reqs.some(r => r.matchedVerificationId && observedId('verification_outcome', r.matchedVerificationId) === o.id));
  const outcome = outcomes.sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')))[0] || null;
  const req = reqs.sort((a, b) => String(b.observedAt || '').localeCompare(String(a.observedAt || '')))[0];
  const status = outcome?.result || req.status || 'requested';
  return {status, request: req, outcome, evidence: [...(req ? req.provenance : []), ...(outcome ? outcome.provenance : [])]};
}

function completionEvidenceFor(item, ver, applicableVerificationPass) {
  const acceptance = item.acceptanceEvidence || item.documentedAcceptance || null;
  const links = Array.isArray(acceptance?.links) ? acceptance.links : [];
  const reviewLinks = Array.isArray(acceptance?.reviewEvidencePaths) ? acceptance.reviewEvidencePaths : [];
  const reportedChecks = Array.isArray(acceptance?.reportedChecks) ? acceptance.reportedChecks : [];
  const residualOpenChecks = Array.isArray(acceptance?.residualOpenChecks) ? acceptance.residualOpenChecks : [];
  const linkedPass = ver?.status === 'passed' && applicableVerificationPass === true && Boolean(ver.outcome);
  const hasLedgerEvidence = Boolean(links.length || reviewLinks.length || reportedChecks.length || acceptance?.hasReviewOrApprovalWording);
  let classification;
  if (linkedPass) classification = 'explicit_card_verification_result_linked';
  else if (hasLedgerEvidence) classification = 'ledger_acceptance_evidence_recorded_not_linked_to_verification_entity';
  else classification = 'reported_acceptance_without_linked_verification_or_review_evidence';
  return {
    classification,
    linkedVerification: linkedPass && ver.outcome ? {
      requestId: ver.request?.id || null, outcomeId: ver.outcome.id, result: ver.outcome.result,
      occurredAt: ver.outcome.occurredAt || null, sourceUrl: ver.outcome.sourceUrl || null,
      applicability: ver.outcome.applicability || null,
    } : null,
    ledgerAcceptanceEvidence: acceptance ? {
      sourcePath: acceptance.sourcePath || null, sourceRef: acceptance.sourceRef || null, sourceRefSha: acceptance.sourceRefSha || null,
      sourceUrl: acceptance.sourceUrl || item.sourceUrl || null, note: acceptance.note || null,
      links: links.slice(0, 8), reviewEvidencePaths: reviewLinks.slice(0, 8), commitRefs: (acceptance.commitRefs || []).slice(0, 12),
      reportedChecks: reportedChecks.slice(0, 8), residualOpenChecks: residualOpenChecks.slice(0, 4),
      hasReviewOrApprovalWording: acceptance.hasReviewOrApprovalWording === true,
      hasCheckWording: acceptance.hasCheckWording === true,
    } : null,
    independentVerificationEstablished: linkedPass,
    residualOpenChecks,
    linkingNote: linkedPass
      ? 'A passed verification result is explicitly linked to this work-package card/task reference in the observed verification matrix.'
      : hasLedgerEvidence
        ? 'Ledger acceptance row records review/check evidence links and reported results, but those review documents are not modeled as verification entities and verification outcomes are release/candidate-scoped rather than keyed to individual card IDs. This is primarily an extraction/linking limitation, not proof that no review or tests occurred.'
        : 'No linked verification record or ledger review/check evidence was found for this accepted card; independent verification is genuinely not established from the observed evidence.',
  };
}

function entityStateForItem(item, elig, ver, ctx, applicableVerificationPass = true) {
  const verificationForState = ver?.status === 'passed' && applicableVerificationPass === false
    ? {...ver, status: 'historical_passed'}
    : ver;
  return classifyWorkItem(item, {
    eligibility: elig?.eligibility || null, verification: verificationForState,
    now: ctx.now || Date.now(), activeBranchHours: ctx.config?.activeBranchHours || 72,
  });
}

function buildBoardAndWork(ctx, {products, milestones, verification, findings, people, architecture, branches, pulls}) {
  const productByKey = new Map(products.map(p => [p.key, p]));
  const productIdByKey = new Map(products.map(p => [p.key, p.id]));
  const milestoneByKey = new Map(milestones.map(m => [m.key, m]));
  const eligibility = workEligibility(ctx);
  const eligibilityById = new Map(eligibility.map(e => [e.id, e]));
  const entityByCard = new Map((ctx.entities?.work_item || []).map(item => [item.cardId || item.id, item]));
  const branchByHead = new Map();
  for (const b of branches || []) if (b.headSha) branchByHead.set(b.headSha, b);
  const pullByNumber = new Map((pulls || []).map(p => [String(p.number), p]));
  const linkedPull = (item) => {
    const refs = [item.cardId, item.taskId, item.id].filter(Boolean);
    return (pulls || []).find(pr => refs.some(ref => textMatchesRef(`${pr.title || ''} ${pr.body || ''}`, ref)));
  };
  const sourceFor = (item) => {
    const url = safeUrl(item.sourceUrl || item.evidenceUrl || item.source?.url);
    const p = entityProvenance(item, {sourceType: 'work_item', sourceId: item.id || item.cardId});
    return [p, ...(url && p.url !== url ? [provenanceOf(ctx, {type: 'ops_entity', id: item.id || item.cardId, sourceType: 'work_item', sourceId: item.id || item.cardId, url, revision: item.sourceRef || null, observedAt: item.lastObservedAt || item.firstObservedAt, confidence: confidenceOf(item.confidence), label: 'Observed work source'})] : [])];
  };
  const workPackages = sortBy((ctx.entities?.work_item || []).map(item => {
    const key = item.cardId || item.id || item.title;
    const refs = [item.cardId, item.taskId, item.id].filter(Boolean);
    const elig = eligibilityById.get(item.id) || {};
    const ver = workVerificationStatus(verification, refs);
    const applicableVerificationPass = ver.status === 'passed' && ver.outcome?.coversCurrentCandidate !== false && ver.outcome?.isDocOnly !== true;
    const linkedPulls = (pulls || []).filter(pr => refs.some(ref => textMatchesRef(`${pr.title || ''} ${pr.body || ''}`, ref))).map(pr => ({number: pr.number, title: oneLine(pr.title, 300), state: pr.state || null, headRef: pr.headRef || null, headSha: pr.headSha || null, url: safeUrl(pr.url), observedAt: pr.observedAt || pr.updatedAt || null}));
    const linkedBranch = item.branch || linkedPulls.find(pr => pr.headRef)?.headRef || (item.sourceRef && branchByHead.get(item.sourceRef)?.name) || null;
    const depRefs = Array.isArray(item.requires) ? item.requires.map(String) : [];
    const depItems = depRefs.map(ref => {
      const target = entityByCard.get(ref) || (ctx.entities?.work_item || []).find(w => w.cardId === ref || w.taskId === ref || w.id === ref);
      return target ? {ref, id: observedId('work', target.cardId || target.id), title: oneLine(target.title || ref, 300), state: target.state || 'unknown', status: target.state || 'unknown', resolved: true} : {ref, id: null, title: ref, state: 'not_observed', status: 'not_observed', resolved: false};
    });
    const relatedFindings = (findings || []).filter(f => f.state !== 'resolved' && (
      refs.some(ref => textMatchesRef(f.subjectKey || '', ref) || textMatchesRef(`${f.title} ${f.summary || ''}`, ref) || f.raw?.cardId === ref || f.raw?.workItemId === ref)
    )).map(f => ({id: f.id, title: oneLine(f.title, 300), category: f.category || null, severity: f.severity || null, state: f.state, humanIntervention: f.humanIntervention === true}));
    const rawState = String(item.state || 'unknown').toLowerCase();
    const preColumn = rawState === 'integrated' ? 'integrated' : rawState === 'ready_for_integration' ? 'ready_for_integration'
      : rawState === 'review' && applicableVerificationPass ? 'ready_for_integration'
      : ELIGIBILITY_COLUMN[String(elig.eligibility || '').toUpperCase()] || null;
    const completionEvidence = completionEvidenceFor(item, ver, applicableVerificationPass);
    const baseSemantic = entityStateForItem(item, elig, ver, ctx, applicableVerificationPass);
    const semantic = {
      ...baseSemantic,
      completion: {
        ...baseSemantic.completion,
        acceptanceEvidence: completionEvidence,
        level: completionEvidence.classification === 'explicit_card_verification_result_linked'
          ? baseSemantic.completion.level
          : completionEvidence.classification === 'ledger_acceptance_evidence_recorded_not_linked_to_verification_entity'
            ? 'reported_complete_with_ledger_acceptance_evidence'
            : baseSemantic.completion.level,
      },
    };
    let hidden = null;
    if (semantic.reconciledState === 'Superseded') hidden = 'superseded';
    else if (semantic.reconciledState === 'Deferred') hidden = 'deferred';
    else if (semantic.reconciledState === 'Unknown' || !RECOGNIZED_WORK_STATES.has(rawState)) hidden = 'ambiguous';
    const column = hidden || semantic.boardColumn || preColumn || 'backlog';
    const reasons = (elig.reasons || []).map(r => r.detail || r.code).filter(Boolean);
    const blockingReason = column === 'blocked' || hidden === 'ambiguous'
      ? (reasons[0] || (relatedFindings[0]?.title) || null)
      : (relatedFindings.length && ['blocked', 'failed'].includes(relatedFindings[0].severity) ? relatedFindings[0].title : null);
    const prov = sourceFor(item);
    const confidence = confidenceOf(item.confidence);
    const priority = item.tier || item.priority || null;
    return {
      id: observedId('work', key), key, cardId: item.cardId || null, taskId: item.taskId || null,
      title: oneLine(item.title || key, 500), description: oneLine(item.summary || item.description || '', 900) || null,
      kind: item.kind || 'work_package', productKey: item.productKey || null,
      productId: item.productKey ? productIdByKey.get(item.productKey) || observedId('product', item.productKey) : null,
      milestoneKey: item.milestone || null,
      milestoneId: item.milestone && milestoneByKey.has(item.milestone) ? milestoneByKey.get(item.milestone).id : (item.milestone ? observedId('milestone', item.milestone) : null),
      responsibleRoleKey: item.ownerRoleKey || item.roleKey || null,
      responsibleRoleId: item.ownerRoleKey ? observedId('role', item.ownerRoleKey) : null,
      responsibleRoleName: item.ownerRoleKey ? (people.roleMap.get(item.ownerRoleKey)?.name || item.ownerRoleKey) : null,
      priority, tier: item.tier || null, builder: oneLine(item.builder || '', 120) || null, reviewer: oneLine(item.reviewer || '', 120) || null,
      branch: linkedBranch, revision: item.sourceRef || item.revision || linkedPulls[0]?.headSha || null,
      dependencies: depItems, dependencyIds: depItems.map(d => d.id).filter(Boolean),
      verificationStatus: ver.status, verificationTone: statusTone(ver.status),
      verificationApplicableToCurrentCandidate: ver.outcome ? ver.outcome.coversCurrentCandidate === true : null,
      verificationRequest: ver.request ? {id: ver.request.id, title: ver.request.title, status: ver.request.status, statusTone: ver.request.statusTone, sourceUrl: ver.request.sourceUrl} : null,
      verificationOutcome: ver.outcome ? {id: ver.outcome.id, title: ver.outcome.title, result: ver.outcome.result, occurredAt: ver.outcome.occurredAt, sourceUrl: ver.outcome.sourceUrl, applicability: ver.outcome.applicability} : null,
      lastMeaningfulActivity: later(item.lastObservedAt, item.firstObservedAt, item.sourceTimestamp, linkedPulls[0]?.observedAt),
      blockingReason: blockingReason ? oneLine(blockingReason, 500) : null,
      sourceEvidence: evidenceRefs([...prov, ...(ver.evidence || []), ...linkedPulls.map(pr => provenanceOf(ctx, {type: 'ops_pull_request', sourceType: 'pull_request', sourceId: String(pr.number), url: pr.url, label: `PR #${pr.number}`}))], 8),
      relatedFindings, linkedPullRequests: linkedPulls,
      rawState: item.state || null, status: item.state || 'unknown', eligibility: elig.eligibility || null,
      column, hidden, hiddenReason: hidden === 'ambiguous' ? 'Insufficient metadata or unrecognized state; kept out of active lanes.' : (hidden === 'superseded' ? 'Superseded historical work; kept out of current lanes.' : hidden === 'deferred' ? 'Explicitly deferred work; kept out of current lanes.' : null),
      historicalCompletion: column === 'completed' && hidden === null,
      active: !hidden && !['completed', 'integrated'].includes(column),
      owns: Array.isArray(item.owns) ? item.owns.map(p => oneLine(p, 220)).slice(0, 32) : [],
      observedAt: later(item.firstObservedAt, item.lastObservedAt), provenance: prov, confidence,
      acceptanceEvidence: completionEvidence.ledgerAcceptanceEvidence,
      completionEvidence,
      entityState: semantic,
      readOnly: true, origin: 'observed', executable: false,
    };
  }), w => w.id);

  const columns = OBSERVED_BOARD_COLUMNS.map(c => ({...c, cardIds: workPackages.filter(w => !w.hidden && w.column === c.key).map(w => w.id)}));
  const hidden = {
    deferred: workPackages.filter(w => w.hidden === 'deferred'),
    superseded: workPackages.filter(w => w.hidden === 'superseded'),
    ambiguous: workPackages.filter(w => w.hidden === 'ambiguous'),
  };
  const mappedWorkIds = new Map(workPackages.flatMap(w => [w.cardId, w.taskId, w.key].filter(Boolean).map(k => [String(k), w.id])));
  const edges = [];
  for (const w of workPackages) for (const dep of w.dependencies) if (dep.id) edges.push({id: observedId('edge', hash(`${w.id}|depends_on|${dep.id}`, 14)), from: w.id, to: dep.id, type: 'depends_on', label: 'configured prerequisite', evidenceType: 'configured', confidence: w.confidence, provenance: w.provenance, inferred: false, readOnly: true, basis: 'declared prerequisite in observed dispatch/ledger work package metadata; not proof of runtime dependency'});
  for (const m of milestones) {
    if (m.productId) edges.push({id: observedId('edge', hash(`${m.productId}|contains|${m.id}`, 14)), from: m.productId, to: m.id, type: 'contains', label: 'milestone', evidenceType: 'observed', confidence: m.confidence, provenance: m.provenance, readOnly: true});
    for (const w of workPackages.filter(x => x.milestoneId === m.id)) edges.push({id: observedId('edge', hash(`${m.id}|tracks|${w.id}`, 14)), from: m.id, to: w.id, type: 'tracks', label: 'work package', evidenceType: 'observed', confidence: w.confidence, provenance: w.provenance, readOnly: true});
  }
  for (const w of workPackages) if (w.milestoneId && !milestoneByKey.has(w.milestoneKey)) edges.push({id: observedId('edge', hash(`${w.milestoneId}|tracks|${w.id}`, 14)), from: w.milestoneId, to: w.id, type: 'tracks', label: 'milestone', evidenceType: 'inferred', confidence: 'tentative', provenance: w.provenance, inferred: true, readOnly: true});
  for (const w of workPackages) if (w.responsibleRoleId) edges.push({id: observedId('edge', hash(`${w.responsibleRoleId}|assigned|${w.id}`, 14)), from: w.responsibleRoleId, to: w.id, type: 'assigned', label: 'observed role', evidenceType: 'observed', confidence: w.confidence, provenance: w.provenance, readOnly: true});
  for (const c of architecture.components) for (const p of c.productIds) edges.push({id: observedId('edge', hash(`${p}|contains|${c.id}`, 14)), from: p, to: c.id, type: 'contains', label: 'contains', evidenceType: c.evidenceType, confidence: c.confidence, provenance: c.provenance, inferred: c.evidenceType === 'inferred', readOnly: true});
  const unmapped = [];
  const ambiguous = [];
  for (const w of workPackages) {
    if (w.hidden === 'ambiguous') ambiguous.push({id: w.id, kind: 'work_package', title: w.title, reason: w.hiddenReason || 'Ambiguous observed work state', sourceEvidence: w.sourceEvidence});
    for (const dep of w.dependencies) if (!dep.resolved) unmapped.push({id: observedId('unmapped', `${w.key}:${dep.ref}`), kind: 'dependency', title: `${w.key} depends on ${dep.ref}`, reason: 'Dependency referenced by observed work was not found in observed work items', relatedId: w.id, sourceEvidence: w.sourceEvidence});
    if (w.milestoneKey && !milestoneByKey.has(w.milestoneKey)) unmapped.push({id: observedId('unmapped', `milestone:${w.milestoneKey}`), kind: 'milestone', title: `Unknown milestone ${w.milestoneKey}`, reason: 'Work package references a milestone that was not observed', relatedId: w.id, sourceEvidence: w.sourceEvidence});
    if (!w.responsibleRoleKey) ambiguous.push({id: observedId('ambiguous', `role:${w.key}`), kind: 'assignment', title: w.title, reason: 'No responsible role observed for this work package', relatedId: w.id});
  }
  const filters = {
    agents: uniqueBy(workPackages.filter(w => w.responsibleRoleKey).map(w => ({key: w.responsibleRoleKey, label: w.responsibleRoleName || w.responsibleRoleKey})), x => x.key).sort((a, b) => a.label.localeCompare(b.label)),
    milestones: [...new Set([...milestones.map(m => m.key), ...workPackages.map(w => w.milestoneKey).filter(Boolean)])].sort().map(key => ({key, label: milestoneByKey.get(key)?.title || key})),
    products: products.map(p => ({key: p.key, label: p.name})),
    priorities: [...new Set(workPackages.map(w => w.priority).filter(v => v !== null && v !== undefined))].map(String).sort(),
    verificationStates: [...new Set(workPackages.map(w => w.verificationStatus))].sort(),
    releaseCandidates: [],
  };
  return {workPackages, columns, hidden, filters, dependencies: sortBy(edges, e => e.id), unmapped, ambiguous};
}

function buildPullRequests(ctx, branches) {
  const branchByHead = new Map((branches || []).map(b => [b.headSha, b.name]));
  return sortBy(ctx.pullRequests || [], pr => String(pr.number).padStart(6, '0')).map(pr => {
    const prov = provenanceOf(ctx, {type: 'ops_pull_request', id: `pull:${pr.number}`, sourceType: 'pull_request', sourceId: String(pr.number), url: pr.url, observedAt: pr.observedAt || pr.updatedAt, confidence: 'confirmed', label: `PR #${pr.number}`});
    return {
      id: observedId('pull_request', pr.number), key: String(pr.number), number: pr.number,
      title: oneLine(pr.title, 500), state: pr.state || 'open', draft: pr.draft === true, merged: pr.merged === true,
      baseRef: pr.baseRef || null, headRef: pr.headRef || null, headSha: pr.headSha || null,
      branch: pr.headRef || branchByHead.get(pr.headSha) || null, authorLogin: pr.authorLogin || null,
      sourceUrl: safeUrl(pr.url), createdAt: iso(pr.createdAt), updatedAt: iso(pr.updatedAt), observedAt: iso(pr.observedAt || pr.updatedAt),
      provenance: [prov], confidence: 'confirmed', readOnly: true, origin: 'observed',
    };
  });
}

function buildRelease(ctx, app, products) {
  const candidates = (app?.candidates || []).map(c => ({
    id: observedId('release_candidate', c.revision || c.key || c.status), key: c.revision || null,
    revision: c.revision || null, tree: c.tree || null, branch: c.branch || null, version: c.version || null,
    frontend: c.frontend || null, formal: c.formal === true, kind: c.kind || null, status: c.status || 'observed',
    statusTone: statusTone(c.status), isActiveCandidate: c.isActiveCandidate === true,
    superseded: c.state?.superseded === true || /superseded/i.test(String(c.status || '')),
    declaredAt: iso(c.declaredAt), observedAt: iso(c.observedAt || c.declaredAt), sourceUrl: safeUrl(c.sourceUrl),
    confidence: confidenceOf(c.confidence), state: c.state || {}, verification: c.verification || null,
    artifact: c.artifact || null, declaredByRoleKey: c.declaredByRoleKey || null,
    provenance: [provenanceOf(ctx, {type: 'ops_entity', id: c.revision || null, sourceType: 'candidate_declaration', sourceId: c.revision || c.kind || null, url: c.sourceUrl, revision: c.revision, observedAt: c.declaredAt || c.observedAt, confidence: confidenceOf(c.confidence), label: 'Release candidate declaration'})],
    readOnly: true, origin: 'observed',
  }));
  const transfers = ctx.artifactTransfers || [];
  const artifacts = (app?.artifacts || []).map(a => ({
    id: observedId('release_artifact', a.id), key: a.id, name: a.name || a.id, sha256: a.sha256 || null,
    revision: a.revision || null, tree: a.tree || null, distribution: a.distribution || null,
    delivered: a.delivered === true, publicRelease: a.publicRelease === true,
    manifestChecked: a.packageManifestChecked === true, manifestEntries: a.manifestEntries ?? null,
    currentForActiveCandidate: a.currentForActiveCandidate === true, supersededBy: a.supersededBy || null,
    state: a.state || {}, blockedByDefect: a.blockedByDefect === true, releaseReady: false,
    reportedAt: iso(a.reportedAt), sourceUrl: safeUrl(a.sourceUrl), provenance: [provenanceOf(ctx, {type: 'ops_entity', id: a.id, sourceType: 'release_artifact', sourceId: a.id, url: a.sourceUrl, revision: a.revision, observedAt: a.reportedAt, confidence: 'confirmed', label: a.name || a.id})],
    confidence: 'confirmed', readOnly: true, origin: 'observed',
    entityState: classifyArtifact(a, {activeCandidate: candidates.find(c => c.isActiveCandidate) || null, transfers, verifications: []}),
  }));
  const activeCandidateForBlockers = candidates.find(c => c.isActiveCandidate) || null;
  const primaryProductKey = (products.find(p => !p.independent) || products[0])?.key || null;
  const independentProductKeys = products.filter(p => p.independent).map(p => p.key);
  const blockers = sortBy((ctx.entities?.release_blocker || []).map(b => {
    const prov = entityProvenance(b, {sourceType: 'release_blocker', sourceId: b.id || b.key});
    const status = b.status || 'open';
    const classification = classifyReleaseBlocker(b, {primaryProductKey, independentProductKeys, activeCandidate: activeCandidateForBlockers});
    return {
      id: observedId('release_blocker', b.id || b.key || b.title), key: b.id || b.key || null,
      title: oneLine(b.title || b.impact || b.id, 500), summary: oneLine(b.impact || b.summary || b.resolution || '', 800) || null,
      status, statusTone: statusTone(status), gateType: b.gateType || null,
      productKey: b.productKey || null, ownerRoleKey: b.ownerRoleKey || null, ownerLabel: b.ownerLabel || null,
      linkedBranch: b.linkedBranch || null, revision: b.primaryRevision || b.revision || null, docPath: b.docPath || null,
      sourceUrl: safeUrl(b.docUrl || b.sourceUrl), evidence: (b.evidence || []).slice(0, 6).map(e => ({label: oneLine(e.label || e.type || 'evidence', 200), url: safeUrl(e.url), path: e.path || null})),
      observedAt: later(b.lastObservedAt, b.observedAt, b.docGeneratedAt),
      open: classification.open, category: classification.category, applicability: classification.applicability,
      independentProduct: classification.independentProduct, blocksPrimaryRelease: classification.blocksPrimaryRelease,
      historicalOrPassed: classification.historical, entityState: classification,
      provenance: [prov], confidence: confidenceOf(b.confidence), readOnly: true, origin: 'observed',
    };
  }), b => b.id);
  const canonicalBlockerKey = value => String(value || '').replace(/^(?:defect|blocker|requirement|gate)[-_:]/i, '').replace(/[-_]+/g, '-').toLowerCase();
  const blockerGroups = new Map();
  for (const blocker of blockers) {
    blocker.canonicalKey = canonicalBlockerKey(blocker.key || blocker.id);
    if (!blockerGroups.has(blocker.canonicalKey)) blockerGroups.set(blocker.canonicalKey, []);
    blockerGroups.get(blocker.canonicalKey).push(blocker);
  }
  const duplicateBlockerGroups = [];
  for (const [canonicalKey, list] of blockerGroups) {
    if (list.length < 2) continue;
    const statuses = [...new Set(list.map(b => String(b.status || '').toLowerCase()))];
    const conflict = statuses.length > 1;
    for (const blocker of list) {
      blocker.duplicateGroup = canonicalKey;
      blocker.conflictingWith = list.filter(other => other.id !== blocker.id).map(other => ({id: other.id, status: other.status, title: other.title}));
      blocker.statusConflict = conflict;
    }
    if (conflict) duplicateBlockerGroups.push({canonicalKey, records: list.map(b => ({id: b.id, status: b.status, title: b.title})), reason: 'same canonical requirement key appears with different observed statuses; both records are preserved and flagged for review'});
  }
  const activeCandidateBase = candidates.find(c => c.isActiveCandidate) || null;
  const activeCandidate = activeCandidateBase ? {
    ...activeCandidateBase,
    packagedPrivately: app?.activeCandidate?.packagedPrivately === true,
    confirmedBlockingDefect: app?.activeCandidate?.confirmedBlockingDefect === true,
    publicReleaseBlockedReason: app?.activeCandidate?.publicReleaseBlockedReason || null,
  } : null;
  const readiness = ctx.releaseReadiness || null;
  const publicBlockers = (readiness?.products || {})[products.find(p => !p.independent)?.key || products[0]?.key]?.blockers || [];
  return {
    candidates, activeCandidate, artifacts, blockers,
    duplicateBlockerGroups,
    openBlockers: blockers.filter(b => b.open),
    releaseGates: (publicBlockers || []).map((b, i) => ({id: observedId('release_gate', hash(b)), code: b.code || null, detail: oneLine(b.detail || b.title || '', 700), status: 'blocked', readOnly: true, origin: 'observed'})),
    activeCandidateVerification: app?.activeCandidate?.exactCandidateVerification || null,
    publicReleaseReady: false, releaseReady: false,
    policy: 'Observed candidates, private packages and recorded comments are evidence only; no observed state is an approval, release authorization or merge grant.',
  };
}

function buildFindings(ctx) {
  const list = sortBy(mapFindingRefs(ctx.findings || []).map(f => ({
    ...f,
    provenance: [
      provenanceOf(ctx, {type: 'ops_finding', id: f.id, sourceType: 'finding', sourceId: f.id, observedAt: f.lastReconciledAt, confidence: f.confidence, label: f.title}),
      ...(f.evidence || []).map(ev => provenanceOf(ctx, {type: 'ops_finding_evidence', id: `${f.id}:${ev.label || ev.sourceId || 'evidence'}`, sourceType: ev.sourceType || 'evidence', sourceId: ev.sourceId || null, url: ev.url, observedAt: f.lastReconciledAt, confidence: f.confidence, label: ev.label || 'Finding evidence'})),
    ],
  })), f => f.id);
  return {
    findings: list,
    openFindings: list.filter(f => f.state !== 'resolved'),
    resolvedFindings: list.filter(f => f.state === 'resolved'),
    counts: {total: list.length, open: list.filter(f => f.state !== 'resolved').length, resolved: list.filter(f => f.state === 'resolved').length},
  };
}

function buildDecisions(ctx) {
  const byId = new Map();
  for (const pending of ctx.decisions?.pending || []) {
    const id = pending.id || `pending:${slug(pending.title)}`;
    byId.set(id, {
      id: observedId('decision', id), key: id, title: oneLine(pending.title || pending.text || id, 500),
      text: trim(pending.text || '', 2400), kind: pending.kind || 'decision', status: 'pending', state: 'pending',
      derived: pending.derived === true, blocking: pending.blocking || null, options: pending.options || [],
      requestedAt: iso(pending.requestedAt), decidedAt: null, roleKey: 'human-owner', sourceUrl: safeUrl(pending.sourceUrl),
      evidence: pending.evidence || [], ownerDecision: true, open: true,
      provenance: [provenanceOf(ctx, {type: 'ops_entity', id, sourceType: 'owner_decision', sourceId: id, url: pending.sourceUrl, observedAt: pending.requestedAt, confidence: 'strongly_inferred', label: 'Pending owner decision'})],
      confidence: 'strongly_inferred', readOnly: true, origin: 'observed',
    });
  }
  for (const d of ctx.entities?.decision || []) {
    const id = d.id || d.sourceId || d.title;
    const status = d.status || d.state || 'observed';
    const existing = byId.get(id);
    const prov = entityProvenance(d, {sourceType: 'decision', sourceId: id});
    const item = {
      id: observedId('decision', id), key: id, title: oneLine(d.title || d.text || id, 500),
      text: trim(d.text || '', 2400), kind: d.kind || 'decision', status, state: status,
      derived: d.derived === true, blocking: d.blocking || null, options: d.options || [],
      requestedAt: iso(d.requestedAt), decidedAt: iso(d.decidedAt), roleKey: d.roleKey || null,
      sourceUrl: safeUrl(d.sourceUrl), evidence: d.evidence || [], ownerDecision: d.roleKey === 'human-owner' || /owner/i.test(d.kind || ''),
      open: ['requested', 'pending', 'open', 'proposed'].includes(String(status).toLowerCase()),
      provenance: [prov], confidence: confidenceOf(d.confidence), readOnly: true, origin: 'observed',
    };
    if (!existing || !existing.text || existing.text.length < item.text.length) byId.set(id, item);
    else if (existing) byId.set(id, {...existing, ...item, text: existing.text || item.text, state: existing.open ? 'pending' : item.state, status: existing.open ? 'pending' : item.status, provenance: uniqueBy([...existing.provenance, ...item.provenance], x => x.sourceId)});
  }
  const decisions = sortBy([...byId.values()], d => d.id).map(d => ({...d, entityState: classifyDecision(d)}));
  const openQuestions = decisions.filter(d => d.open).map(d => ({
    id: d.id, title: d.title, text: d.text, kind: d.kind, blocking: d.blocking, requestedAt: d.requestedAt,
    options: d.options, sourceUrl: d.sourceUrl, provenance: d.provenance, confidence: d.confidence,
  }));
  const recordedDecisions = decisions.filter(d => !d.open && ['accepted', 'observed', 'approved', 'recorded'].includes(String(d.status).toLowerCase()));
  return {decisions, openQuestions, recordedDecisions};
}

function buildProposedSpecification({ctx, project, products, components, milestones, work, verification, findings, decisions, release, architecture}) {
  const items = [];
  const seen = new Set();
  const add = (item) => {
    if (!item || seen.has(item.id)) return;
    seen.add(item.id); items.push(item);
  };
  const sourceRevision = ctx.revision || 'unknown';
  const addItem = ({kind, key, title, text, category, provenance, confidence = 'strongly_inferred', status = 'proposed', sourceUrl = null, metadata = {}}) => {
    const id = observedId('proposal', `${kind}:${key}`);
    add({
      id, key: `${kind}:${key}`, kind, category, title: oneLine(title, 500),
      text: trim(text, 8000), sourceRevision, status: 'proposed', observedStatus: status,
      ownerApproved: false, requiresOwnerApproval: true,
      confidence: confidenceOf(confidence), sourceUrl: safeUrl(sourceUrl),
      provenance: provenance || [], evidenceRefs: evidenceRefs(provenance || [], 8),
      evidenceSupport: (() => {
        const refs = evidenceRefs(provenance || [], 8);
        if (!refs.length) return 'none';
        if (refs.some(ref => ref.url || ref.path || ref.sourceId || ref.sourceType)) {
          return (provenance || []).some(item => item.sourceType === 'configuration' || item.type === 'repository_configuration') ? 'configured_or_derived' : 'direct_source_linked';
        }
        return 'entity_reference_only';
      })(),
      metadata, readOnlyObserved: true,
    });
  };
  addItem({kind: 'note', key: 'project-purpose', title: `${project.name} — purpose`, category: 'purpose', text: project.description || `Observed project ${project.name}.`, provenance: [provenanceOf(ctx, {type: 'repository_configuration', id: 'project-description', sourceType: 'configuration', sourceId: 'description', confidence: 'tentative', label: 'Project description'})], confidence: 'strongly_inferred'});
  for (const product of products) addItem({kind: 'note', key: `product:${product.key}`, title: `Product: ${product.name}`, category: 'product', text: `${product.name} (${product.kind}). ${product.summary || 'Observed product.'}`, provenance: product.provenance, confidence: product.confidence, sourceUrl: product.sourceUrl, metadata: {productKey: product.key}});
  for (const comp of components) addItem({kind: 'note', key: `component:${comp.key}`, title: `Component: ${comp.name}`, category: 'component', text: `${comp.name} (${comp.kind}). ${comp.summary || ''}${comp.paths?.length ? ` Paths: ${comp.paths.join(', ')}.` : ''}${comp.roleKeys?.length ? ` Observed role responsibilities: ${comp.roleKeys.join(', ')}.` : ''}`, provenance: comp.provenance, confidence: comp.confidence, metadata: {componentKey: comp.key, productKeys: comp.productKeys}});
  for (const m of milestones) addItem({kind: 'note', key: `milestone:${m.key}`, title: `Milestone: ${m.title}`, category: 'milestone', text: `${m.title}: ${m.counts.accepted}/${m.counts.total} accepted, ${m.counts.active} active, ${m.counts.review} review, ${m.counts.blocked} blocked, ${m.counts.remaining} remaining.`, provenance: m.provenance, confidence: m.confidence, sourceUrl: m.latestReport?.sourceUrl, metadata: {milestoneKey: m.key, productKey: m.productKey, counts: m.counts}});
  for (const b of release.blockers) {
    if (!b.open) continue;
    const blockerProv = [...b.provenance, ...(b.evidence || []).map(ev => provenanceOf(ctx, {type: 'release_blocker_evidence', id: `${b.key}:${ev.label}`, sourceType: 'release_blocker_evidence', sourceId: ev.path || b.key, url: ev.url, path: ev.path, observedAt: b.observedAt, confidence: b.confidence, label: ev.label}))];
    addItem({kind: 'requirement', key: `blocker:${b.key || b.id}`, title: `Release requirement: ${b.title}`, category: 'release-requirement', text: `${b.title}. ${b.summary || ''}${b.status ? ` Observed status: ${b.status}.` : ''}`, provenance: blockerProv, confidence: b.confidence, status: b.status, sourceUrl: b.sourceUrl, metadata: {releaseBlockerId: b.key, productKey: b.productKey, ownerRoleKey: b.ownerRoleKey, gateType: b.gateType, category: b.category, applicability: b.applicability}});
  }
  for (const f of findings.openFindings) {
    if (release.blockers.some(b => b.open && (b.title === f.title || (f.subjectKey && b.key && f.subjectKey.includes(b.key))))) continue;
    addItem({kind: 'requirement', key: `finding:${f.id}`, title: `Finding requirement: ${f.title}`, category: 'drift-finding', text: `${f.title}. ${f.summary || ''}${f.suggestedResolution ? ` Suggested resolution: ${f.suggestedResolution}` : ''}`, provenance: f.provenance || [provenanceOf(ctx, {type: 'ops_finding', id: f.id, sourceType: 'finding', sourceId: f.id, observedAt: f.lastReconciledAt, confidence: f.confidence, label: f.title})], confidence: f.confidence, status: f.state, metadata: {findingId: f.id, category: f.category, severity: f.severity, productKey: f.productKey, responsibleRoleKey: f.responsibleRoleKey}});
  }
  for (const r of verification.requests) {
    if (!r.matchedVerificationId && ['completed', 'failed', 'passed', 'deferred'].includes(String(r.status || '').toLowerCase())) continue;
    if (r.matchedVerificationId) continue;
    if (r.entityState?.actionable === false) continue;
    const documentedCriterion = !r.isClaim && Boolean(r.requirementId || r.gateType);
    addItem({
      kind: documentedCriterion ? 'acceptance' : 'requirement', key: `verification:${r.key}`,
      title: `${documentedCriterion ? 'Acceptance criterion' : 'Verification obligation'}: ${r.title}`,
      category: documentedCriterion ? 'acceptance' : 'verification-obligation',
      text: `${r.title}. ${r.summary || ''} Observed request status: ${r.status}.${r.isClaim ? ' This is an observed verification claim, not documented acceptance evidence.' : ''}`,
      provenance: r.provenance, confidence: r.confidence, status: r.status, sourceUrl: r.sourceUrl,
      metadata: {verificationRequestId: r.key, productKey: r.productKey, targetRoleKey: r.targetRoleKey, gateType: r.gateType, primaryRevision: r.primaryRevision, isClaim: r.isClaim === true, documentedCriterion},
    });
  }
  for (const d of decisions.recordedDecisions) addItem({kind: 'note', key: `decision:${d.key}`, title: `Recorded decision: ${d.title}`, category: 'decision', text: `${d.title}. ${d.text}`, provenance: d.provenance, confidence: d.confidence, status: d.status, sourceUrl: d.sourceUrl, metadata: {decisionId: d.key, kind: d.kind, authority: d.entityState?.authority || 'recorded_evidence', independentlyAuthenticatedOwnerAuthorization: false}});
  for (const w of work.workPackages) {
    if (!w.active) continue;
    const workProv = [...w.provenance, ...(w.sourceEvidence || []).map(ev => provenanceOf(ctx, {type: 'work_source_evidence', id: `${w.id}:${ev.sourceId || ev.label || 'evidence'}`, sourceType: ev.sourceType || 'evidence', sourceId: ev.sourceId || null, url: ev.url, path: ev.path || null, observedAt: ev.observedAt || w.lastMeaningfulActivity, confidence: ev.confidence || w.confidence, label: ev.label || 'Work evidence'}))];
    addItem({kind: 'work_package', key: `work:${w.key}`, title: w.title, category: 'outstanding-work', text: `${w.title}. ${w.description || ''} Latest observed state: ${w.rawState}. Reconciled state: ${w.entityState?.reconciledState || w.column}.${w.blockingReason ? ` Blocking/attention: ${w.blockingReason}` : ''}`, provenance: workProv, confidence: w.confidence, status: w.rawState, sourceUrl: w.sourceEvidence?.[0]?.url || null, metadata: {workKey: w.key, cardId: w.cardId, productKey: w.productKey, milestoneKey: w.milestoneKey, responsibleRoleKey: w.responsibleRoleKey, branch: w.branch, revision: w.revision, priority: w.priority, verificationStatus: w.verificationStatus, verificationApplicability: w.verificationApplicableToCurrentCandidate, dependencies: w.dependencies, observedColumn: w.column, reconciledState: w.entityState?.reconciledState, completion: w.entityState?.completion, owns: w.owns, evidenceRefs: w.sourceEvidence}});
  }
  const knownRequirements = items.filter(i => ['release-requirement', 'drift-finding'].includes(i.category)).map(i => ({id: i.id, title: i.title, text: i.text, category: i.category, status: i.observedStatus, confidence: i.confidence, evidenceRefs: i.evidenceRefs, sourceObserved: true}));
  const acceptanceCriteria = items.filter(i => i.category === 'acceptance').map(i => ({id: i.id, title: i.title, text: i.text, status: i.observedStatus, confidence: i.confidence, evidenceRefs: i.evidenceRefs, sourceObserved: true, documentedCriterion: true}));
  const verificationObligations = items.filter(i => i.category === 'verification-obligation').map(i => ({id: i.id, title: i.title, text: i.text, status: i.observedStatus, isClaim: i.metadata?.isClaim === true, confidence: i.confidence, evidenceRefs: i.evidenceRefs, sourceObserved: true}));
  const completedWork = work.workPackages.filter(w => !w.active && w.column === 'completed').map(w => ({id: w.id, cardId: w.cardId, title: w.title, productKey: w.productKey, milestoneKey: w.milestoneKey, verificationStatus: w.verificationStatus, completion: w.entityState?.completion || null, completionLevel: w.entityState?.completion?.level || 'reported_complete_unverified_scope', observedAt: w.lastMeaningfulActivity, sourceEvidence: w.sourceEvidence}));
  const supersededWork = work.hidden.superseded.map(w => ({id: w.id, title: w.title, reason: w.hiddenReason}));
  const allItems = sortBy(items, i => i.id).map(item => ({
    ...item,
    evidenceSupport: item.evidenceSupport || (item.evidenceRefs?.length ? 'source_linked' : 'none'),
    ownerApproved: false,
  }));
  return {
    id: 'observed-proposed-specification', key: 'observed-proposed-specification',
    title: `${project.name} — proposed specification (observed draft)`, state: 'proposed', approved: false, ownerApproved: false,
    draftOnly: true, requiresOwnerApproval: true, adaptation: 'Owner review, edit and selective adoption through the existing proposal/apply workflow; nothing here is approved or executable.',
    sourceRevision, generatedFrom: 'reconciled-operations-snapshot',
    purpose: {text: project.description || project.name, provenance: items[0]?.provenance || []},
    products: products.map(p => ({id: p.id, key: p.key, name: p.name, summary: p.summary, kind: p.kind, independent: p.independent})),
    components: components.map(c => ({id: c.id, key: c.key, name: c.name, kind: c.kind, summary: c.summary, confidence: c.confidence, evidenceType: c.evidenceType})),
    milestones: milestones.map(m => ({id: m.id, key: m.key, title: m.title, counts: m.counts, progressPct: m.progressPct})),
    knownRequirements, acceptanceCriteria, verificationObligations, completedWork, outstandingWork: work.workPackages.filter(w => w.active).map(w => ({id: w.id, key: w.key, title: w.title, state: w.rawState, column: w.column, reconciledState: w.entityState?.reconciledState, completion: w.entityState?.completion, productKey: w.productKey, milestoneKey: w.milestoneKey, responsibleRoleKey: w.responsibleRoleKey, dependencies: w.dependencies, verificationStatus: w.verificationStatus})),
    supersededWork, deferredWork: work.hidden.deferred.map(w => ({id: w.id, title: w.title})),
    dependencies: work.dependencies.filter(e => e.type === 'depends_on').map(e => ({id: e.id, from: e.from, to: e.to, confidence: e.confidence})),
    releaseRequirements: {candidate: release.activeCandidate ? {revision: release.activeCandidate.revision, tree: release.activeCandidate.tree, verification: release.activeCandidateVerification} : null, blockers: release.openBlockers.map(b => ({id: b.id, title: b.title, status: b.status, gateType: b.gateType, category: b.category, applicability: b.applicability})), gates: release.releaseGates, independentProductRequirementRecords: release.blockers.filter(b => b.independentProduct).length, historicalOrResolvedRecords: release.blockers.filter(b => b.historicalOrPassed).length, policy: release.policy},
    openQuestions: decisions.openQuestions,
    recordedDecisions: decisions.recordedDecisions.map(d => ({id: d.id, title: d.title, text: d.text, status: d.status, decidedAt: d.decidedAt, sourceUrl: d.sourceUrl, confidence: d.confidence})),
    items: allItems,
    counts: {
      items: allItems.length, notes: allItems.filter(i => i.kind === 'note').length,
      requirements: allItems.filter(i => i.kind === 'requirement' && i.category !== 'verification-obligation').length,
      acceptance: allItems.filter(i => i.category === 'acceptance').length,
      verificationObligations: allItems.filter(i => i.category === 'verification-obligation').length,
      workPackages: allItems.filter(i => i.kind === 'work_package').length,
      sourceLinkedItems: allItems.filter(i => ['direct_source_linked', 'configured_or_derived'].includes(i.evidenceSupport)).length,
      entityReferenceOnlyItems: allItems.filter(i => i.evidenceSupport === 'entity_reference_only').length,
      unsupportedItems: allItems.filter(i => i.evidenceSupport === 'none').length,
    },
  };
}

// ---------- deterministic map perspectives ----------
const MAP_NODE_W = 212;
const MAP_NODE_H = 84;
const MAP_GAP_X = 76;
const MAP_GAP_Y = 28;
const MAP_LAYER_PAD = 73;

function mapNode({id, type, title, subtitle = null, status = 'observed', confidence = 'strongly_inferred', evidenceType = 'configured', provenance = [], layer = 0, group = null, parentId = null, collapsible = false, childCount = 0, metadata = {}}) {
  return {
    id, type, label: oneLine(title, 180), title: oneLine(title, 240), subtitle: subtitle ? oneLine(subtitle, 220) : null,
    status, statusTone: statusTone(status), confidence: confidenceOf(confidence, 'strongly_inferred'), evidenceType,
    evidence: evidenceRefs(provenance || [], 6), origin: 'observed', readOnly: true, layer, group, parentId,
    collapsible, childCount, metadata, x: 0, y: 0, width: MAP_NODE_W, height: MAP_NODE_H,
  };
}
function mapEdge(from, to, type, label, evidenceType = 'configured', confidence = 'strongly_inferred', provenance = []) {
  if (!from || !to || from === to) return null;
  return {id: observedId('mapedge', hash(`${from}|${to}|${type}`, 14)), from, to, type, label: label || type.replaceAll('_', ' '), evidenceType, confidence: confidenceOf(confidence, 'strongly_inferred'), inferred: evidenceType === 'inferred', evidence: evidenceRefs(provenance || [], 4), origin: 'observed', readOnly: true};
}
function layoutMapLayers(nodes) {
  const layers = new Map();
  for (const node of nodes) {
    const layer = Number.isFinite(Number(node.layer)) ? Number(node.layer) : 0;
    node.layer = layer;
    if (!layers.has(layer)) layers.set(layer, []);
    layers.get(layer).push(node);
  }
  const sortedLayers = [...layers.keys()].sort((a, b) => a - b);
  const maxPerColumn = 9;
  const chunksByLayer = new Map();
  for (const layer of sortedLayers) {
    const list = layers.get(layer).sort((a, b) => String(a.group || '').localeCompare(String(b.group || ''), 'en') || String(a.title).localeCompare(String(b.title), 'en') || String(a.id).localeCompare(String(b.id), 'en'));
    const chunks = [];
    for (let i = 0; i < list.length; i += maxPerColumn) chunks.push(list.slice(i, i + maxPerColumn));
    chunksByLayer.set(layer, chunks);
  }
  const maxRows = Math.min(maxPerColumn, Math.max(1, ...[...layers.values()].map(list => list.length)));
  let xCursor = MAP_LAYER_PAD;
  for (const layer of sortedLayers) {
    const chunks = chunksByLayer.get(layer);
    const width = chunks.length * (MAP_NODE_W + MAP_GAP_X) - MAP_GAP_X;
    for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
      const chunk = chunks[chunkIndex];
      const offsetY = ((maxRows - chunk.length) * (MAP_NODE_H + MAP_GAP_Y)) / 2;
      chunk.forEach((node, index) => {
        node.x = xCursor + chunkIndex * (MAP_NODE_W + MAP_GAP_X);
        node.y = MAP_LAYER_PAD + offsetY + index * (MAP_NODE_H + MAP_GAP_Y);
      });
    }
    xCursor += width + MAP_GAP_X + 24;
  }
  return nodes;
}
function mapBounds(nodes) {
  const maxX = Math.max(0, ...nodes.map(n => n.x + n.width));
  const maxY = Math.max(0, ...nodes.map(n => n.y + n.height));
  return {width: Math.max(800, maxX + MAP_LAYER_PAD), height: Math.max(520, maxY + MAP_LAYER_PAD)};
}
function compactPerspective(key, label, description, nodes, edges, groups = []) {
  const cleanEdges = sortBy(uniqueBy(edges.filter(Boolean), e => e.id), e => e.id);
  const ids = new Set(nodes.map(n => n.id));
  const validEdges = cleanEdges.filter(e => ids.has(e.from) && ids.has(e.to));
  const sortedNodes = sortBy(nodes, n => n.id);
  return {key, label, description, nodes: sortedNodes, edges: validEdges, groups, bounds: mapBounds(sortedNodes), layout: {direction: 'LR', algorithm: 'deterministic-hierarchical-v1', nodeWidth: MAP_NODE_W, nodeHeight: MAP_NODE_H}};
}

function buildMapPerspectives(data) {
  const {products, components, roles, assignments, milestones, workPackages, verification, release, decisions, findings, architectureEdges} = data;
  const productById = new Map(products.map(p => [p.id, p]));
  const roleById = new Map(roles.map(r => [r.id, r]));
  const activeCandidate = release.activeCandidate;
  const focusWork = workPackages.filter(w => w.active);
  const workById = new Map(workPackages.map(w => [w.id, w]));
  const milestoneById = new Map(milestones.map(m => [m.id, m]));
  const perspectives = {};

  // 1. Product architecture: products + documented/owned components.
  {
    const nodes = [];
    for (const p of products) nodes.push(mapNode({id: p.id, type: 'product', title: p.name, subtitle: `${p.kind}${p.independent ? ' · independent product' : ''}`, status: p.status, confidence: p.confidence, evidenceType: 'observed', provenance: p.provenance, layer: 0, group: 'Products', metadata: {productKey: p.key, releaseReady: false}}));
    for (const c of components) nodes.push(mapNode({id: c.id, type: 'component', title: c.name, subtitle: `${c.kind}${c.paths?.length ? ` · ${c.paths.length} paths` : ''}`, status: c.status, confidence: c.confidence, evidenceType: c.evidenceType, provenance: c.provenance, layer: c.layer ?? 1, group: c.group || 'Components', metadata: {componentKey: c.key, productKeys: c.productKeys, roleKeys: c.roleKeys, paths: c.paths}}));
    layoutMapLayers(nodes);
    const edges = architectureEdges.map(e => mapEdge(e.from, e.to, e.type, e.label, e.evidenceType, e.confidence, e.provenance));
    perspectives.architecture = compactPerspective('architecture', 'Product architecture', 'Products, documented/configured components and shared technology. Contains edges join products to components; inferred edges are explicitly labelled.', nodes, edges, [{key: 'products', title: 'Products'}, {key: 'components', title: 'Components and shared technology'}]);
  }
  // 2. Roadmap: product → milestone → active work packages.
  {
    const nodes = [], edges = [];
    for (const p of products) nodes.push(mapNode({id: p.id, type: 'product', title: p.name, subtitle: p.releaseState || p.kind, status: p.status, confidence: p.confidence, evidenceType: 'observed', provenance: p.provenance, layer: 0, group: 'Products', metadata: {productKey: p.key}}));
    const groups = new Map();
    for (const m of milestones) {
      const node = mapNode({id: m.id, type: 'milestone', title: m.title, subtitle: `${m.counts.accepted}/${m.counts.total} accepted · ${m.counts.active} active`, status: m.status, confidence: m.confidence, evidenceType: 'observed', provenance: m.provenance, layer: 1, group: 'Milestones', metadata: {milestoneKey: m.key, counts: m.counts}});
      nodes.push(node); groups.set(m.key, node);
      const productId = m.productId || (products[0]?.id ?? null);
      if (productId) edges.push(mapEdge(productId, m.id, 'contains', 'milestone', 'observed', m.confidence, m.provenance));
    }
    const unassigned = focusWork.filter(w => !w.milestoneId || !milestoneById.has(w.milestoneId));
    if (unassigned.length) {
      const node = mapNode({id: observedId('milestone', 'unassigned'), type: 'milestone', title: 'Unassigned milestone', subtitle: `${unassigned.length} active work packages`, status: 'unspecified', confidence: 'tentative', evidenceType: 'inferred', provenance: unassigned[0]?.provenance || [], layer: 1, group: 'Milestones'});
      nodes.push(node); groups.set('__unassigned', node);
    }
    const groupsWithWork = [];
    for (const [key, node] of [...groups.entries()].sort((a, b) => a[1].title.localeCompare(b[1].title))) {
      const children = key === '__unassigned' ? unassigned : focusWork.filter(w => w.milestoneId === node.id);
      node.collapsible = children.length > 0; node.childCount = children.length;
      groupsWithWork.push({key, node, children});
    }
    const productNodes = nodes.filter(n => n.type === 'product');
    productNodes.forEach((node, index) => { node.x = MAP_LAYER_PAD; node.y = MAP_LAYER_PAD + index * (MAP_NODE_H + MAP_GAP_Y); });
    // Keep the overview compact: products at left, milestones in a 2-column grid,
    // and expanded work packages in a separate grid below. Collapsed groups then
    // fit-to-screen with readable labels instead of stretching across a wide canvas.
    const milestoneCols = Math.min(2, Math.max(1, groupsWithWork.length));
    const milestoneColW = MAP_NODE_W + 60, milestoneRowH = MAP_NODE_H + 36;
    const milestoneStartX = MAP_LAYER_PAD + MAP_NODE_W + 52, milestoneStartY = 24;
    groupsWithWork.forEach(({node}, index) => {
      node.x = milestoneStartX + (index % milestoneCols) * milestoneColW;
      node.y = milestoneStartY + Math.floor(index / milestoneCols) * milestoneRowH;
    });
    const milestoneRows = Math.ceil(groupsWithWork.length / milestoneCols);
    const childStartY = milestoneStartY + milestoneRows * milestoneRowH + 36;
    const childCols = 4, childColW = MAP_NODE_W + 44, childRowH = MAP_NODE_H + 24;
    let childIndex = 0;
    for (const {node, children} of groupsWithWork) {
      children.sort((a, b) => String(a.key).localeCompare(String(b.key), 'en'));
      for (const w of children) {
        const child = mapNode({id: w.id, type: 'work_package', title: w.cardId ? `${w.cardId} · ${w.title}` : w.title, subtitle: `${w.entityState?.reconciledState || w.column.replaceAll('_', ' ')}${w.responsibleRoleName ? ` · ${w.responsibleRoleName}` : ''}`, status: w.column, confidence: w.confidence, evidenceType: 'observed', provenance: w.provenance, layer: 2, group: node.title, parentId: node.id, metadata: {cardId: w.cardId, workId: w.key, column: w.column, documentedState: w.entityState?.documentedState, latestObservedState: w.entityState?.latestObservedState, reconciledState: w.entityState?.reconciledState, completion: w.entityState?.completion, productKey: w.productKey, milestoneKey: w.milestoneKey, verificationStatus: w.verificationStatus, verificationApplicability: w.verificationApplicableToCurrentCandidate, blockingReason: w.blockingReason}});
        child.x = MAP_LAYER_PAD + (childIndex % childCols) * childColW;
        child.y = childStartY + Math.floor(childIndex / childCols) * childRowH;
        nodes.push(child);
        edges.push(mapEdge(node.id, child.id, 'tracks', 'work package', 'observed', w.confidence, w.provenance));
        childIndex += 1;
      }
    }
    const placedIds = new Set(nodes.map(n => n.id));
    for (const w of focusWork) for (const dep of w.dependencies) if (dep.id && placedIds.has(dep.id)) edges.push(mapEdge(w.id, dep.id, 'depends_on', 'depends on', 'observed', w.confidence, w.provenance));
    perspectives.roadmap = compactPerspective('roadmap', 'Development roadmap', 'Products, milestones and active/incomplete observed work packages. Completed work is summarised in Board and Specification; expand/collapse milestones in the map.', nodes, edges, [{key: 'products', title: 'Products'}, {key: 'milestones', title: 'Milestones and work packages'}]);
  }
  // 3. Work dependencies: active work plus observed dependency targets.
  {
    const nodeMap = new Map();
    const addWorkNode = (w) => {
      if (!nodeMap.has(w.id)) nodeMap.set(w.id, mapNode({id: w.id, type: 'work_package', title: w.cardId ? `${w.cardId} · ${w.title}` : w.title, subtitle: `${w.entityState?.reconciledState || w.column.replaceAll('_', ' ')} · ${w.responsibleRoleName || 'role not observed'}`, status: w.column, confidence: w.confidence, evidenceType: 'configured', provenance: w.provenance, layer: 0, group: 'Work packages', metadata: {cardId: w.cardId, workId: w.key, column: w.column, documentedState: w.entityState?.documentedState, latestObservedState: w.entityState?.latestObservedState, reconciledState: w.entityState?.reconciledState, completion: w.entityState?.completion, productKey: w.productKey, milestoneKey: w.milestoneKey, blockingReason: w.blockingReason}}));
    };
    for (const w of focusWork) addWorkNode(w);
    const edges = [];
    for (const w of focusWork) {
      for (const dep of w.dependencies) {
        let target = dep.id ? nodeMap.get(dep.id) : null;
        if (!target && dep.id) {
          const targetWork = workById.get(dep.id);
          if (targetWork) { addWorkNode(targetWork); target = nodeMap.get(dep.id); }
        }
        if (!target) {
          const missingId = observedId('work', `missing:${dep.ref}`);
          if (!nodeMap.has(missingId)) nodeMap.set(missingId, mapNode({id: missingId, type: 'missing_dependency', title: dep.ref, subtitle: 'Dependency not observed', status: 'not_observed', confidence: 'tentative', evidenceType: 'inferred', provenance: w.provenance, layer: 0, group: 'Dependencies'}));
          target = nodeMap.get(missingId);
        }
        edges.push(mapEdge(w.id, target.id, 'depends_on', 'depends on', dep.resolved ? 'observed' : 'inferred', dep.resolved ? w.confidence : 'tentative', w.provenance));
      }
    }
    const nodes = [...nodeMap.values()];
    // Longest-path layering with cycle guard: prerequisites appear to the left.
    const outgoing = new Map();
    for (const e of edges) if (e.type === 'depends_on') { if (!outgoing.has(e.from)) outgoing.set(e.from, []); outgoing.get(e.from).push(e.to); }
    const memo = new Map(), visiting = new Set();
    const depth = (id) => {
      if (memo.has(id)) return memo.get(id);
      if (visiting.has(id)) return 0;
      visiting.add(id);
      let d = 0;
      for (const next of outgoing.get(id) || []) d = Math.max(d, depth(next) + 1);
      visiting.delete(id); memo.set(id, d); return d;
    };
    for (const node of nodes) node.layer = depth(node.id);
    layoutMapLayers(nodes);
    perspectives.dependencies = compactPerspective('dependencies', 'Work dependencies', 'Active and incomplete observed work packages with explicit dependency edges. Missing dependencies are shown as inferred not-observed nodes.', nodes, edges, [{key: 'work', title: 'Dependencies'}, {key: 'missing', title: 'Missing / ambiguous dependencies'}]);
  }
  // 4. Agent ownership: roles, owned components and observed active assignments.
  {
    const nodes = [];
    for (const r of roles) nodes.push(mapNode({id: r.id, type: 'role', title: r.name, subtitle: `${r.kind}${r.branch ? ` · ${r.branch}` : ''}`, status: r.liveExecution === 'not_determined' ? 'observed' : r.liveExecution, confidence: r.confidence, evidenceType: 'observed', provenance: r.provenance, layer: 0, group: 'Roles', metadata: {roleKey: r.key, productKeys: r.productKeys, authority: r.authority, responsibilities: r.responsibilities}}));
    for (const c of components) nodes.push(mapNode({id: c.id, type: 'component', title: c.name, subtitle: c.kind, status: c.status, confidence: c.confidence, evidenceType: c.evidenceType, provenance: c.provenance, layer: 1, group: 'Components', metadata: {componentKey: c.key, roleKeys: c.roleKeys}}));
    for (const p of products) nodes.push(mapNode({id: p.id, type: 'product', title: p.name, subtitle: p.kind, status: p.status, confidence: p.confidence, evidenceType: 'observed', provenance: p.provenance, layer: 1, group: 'Products', metadata: {productKey: p.key}}));
    const edges = [];
    for (const a of assignments) {
      const assignedNode = mapNode({id: a.id, type: 'assignment', title: a.title, subtitle: `${a.state}${a.branch ? ` · ${a.branch}` : ''}`, status: a.state, confidence: a.confidence, evidenceType: 'observed', provenance: a.provenance, layer: 2, group: 'Observed assignments', metadata: {roleKey: a.roleKey, branch: a.branch, revision: a.revision, active: a.active, basis: a.basis}});
      nodes.push(assignedNode);
      edges.push(mapEdge(a.roleId, a.id, 'assigned', 'observed assignment', 'observed', a.confidence, a.provenance));
      for (const pid of a.productIds || []) edges.push(mapEdge(a.id, pid, 'concerns', 'product', 'inferred', 'strongly_inferred', a.provenance));
    }
    for (const e of architectureEdges) if (e.type === 'owns') edges.push(mapEdge(e.from, e.to, 'owns', e.label, e.evidenceType, e.confidence, e.provenance));
    layoutMapLayers(nodes);
    perspectives.ownership = compactPerspective('ownership', 'Agent ownership', 'Configured logical roles, observed ownership records, shared components and observed branch/PR assignments. Observed assignments are provenance, never execution authority.', nodes, edges, [{key: 'roles', title: 'Roles'}, {key: 'components', title: 'Components / products'}, {key: 'assignments', title: 'Observed assignments'}]);
  }
  // 5. Release readiness: active candidate, verification, blockers, decisions and artifacts.
  {
    const nodes = [], edges = [];
    const focusProduct = products.find(p => !p.independent) || products[0] || null;
    if (activeCandidate) nodes.push(mapNode({id: activeCandidate.id, type: 'release_candidate', title: `Candidate ${activeCandidate.revision?.slice(0, 12) || activeCandidate.key}`, subtitle: `${activeCandidate.version || 'version not observed'} · ${activeCandidate.branch || 'branch not observed'}`, status: release.activeCandidateVerification || 'not_verified', confidence: activeCandidate.confidence, evidenceType: 'observed', provenance: activeCandidate.provenance, layer: 0, group: 'Release candidate', metadata: {revision: activeCandidate.revision, tree: activeCandidate.tree, branch: activeCandidate.branch, formal: activeCandidate.formal}}));
    else nodes.push(mapNode({id: observedId('release_candidate', 'none'), type: 'release_candidate', title: 'No active candidate', subtitle: 'No formal candidate declaration observed', status: 'not_observed', confidence: 'confirmed', evidenceType: 'observed', provenance: [], layer: 0, group: 'Release candidate'}));
    for (const p of products) nodes.push(mapNode({id: p.id, type: 'product', title: p.name, subtitle: `release readiness · not ready`, status: 'blocked', confidence: p.confidence, evidenceType: 'observed', provenance: p.provenance, layer: 0, group: 'Products', metadata: {productKey: p.key, independent: p.independent}}));
    const candidateId = activeCandidate?.id || observedId('release_candidate', 'none');
    for (const outcome of verification.outcomes.filter(o => o.coversCurrentCandidate || o.applicability === 'verified_current_candidate' || o.applicability === 'failed_current_candidate')) {
      nodes.push(mapNode({id: outcome.id, type: 'verification_outcome', title: outcome.title, subtitle: `${outcome.platform} · ${outcome.result}${outcome.applicabilityLabel ? ` · ${outcome.applicabilityLabel}` : ''}`, status: outcome.result, confidence: outcome.confidence, evidenceType: 'observed', provenance: outcome.provenance, layer: 1, group: 'Verification outcomes', metadata: {result: outcome.result, platform: outcome.platform, revision: outcome.revision, applicability: outcome.applicability}}));
      edges.push(mapEdge(candidateId, outcome.id, 'verified_by', outcome.result === 'passed' ? 'verified by' : 'verification result', 'observed', outcome.confidence, outcome.provenance));
    }
    for (const req of verification.pendingRequests) {
      nodes.push(mapNode({id: req.id, type: 'verification_request', title: req.title, subtitle: `${req.platform || 'platform unspecified'} · ${req.status}`, status: req.status, confidence: req.confidence, evidenceType: 'observed', provenance: req.provenance, layer: 1, group: 'Pending verification', metadata: {targetRoleKey: req.targetRoleKey, primaryRevision: req.primaryRevision, status: req.status}}));
      edges.push(mapEdge(req.id, candidateId, 'verifies', 'verification request', 'observed', req.confidence, req.provenance));
    }
    for (const a of release.artifacts) {
      nodes.push(mapNode({id: a.id, type: 'release_artifact', title: a.name, subtitle: `private artifact${a.currentForActiveCandidate ? ' · current' : a.supersededBy ? ' · superseded' : ''}`, status: a.currentForActiveCandidate ? 'packaged' : 'superseded', confidence: a.confidence, evidenceType: 'observed', provenance: a.provenance, layer: 1, group: 'Artifacts', metadata: {revision: a.revision, sha256: a.sha256, releaseReady: false}}));
      if (a.revision && activeCandidate?.revision) edges.push(mapEdge(a.id, candidateId, 'packages', a.currentForActiveCandidate ? 'packages candidate' : 'historical artifact', 'observed', a.confidence, a.provenance));
    }
    const openBlockers = release.blockers.filter(b => b.open);
    for (const b of openBlockers) {
      nodes.push(mapNode({id: b.id, type: 'release_blocker', title: b.title, subtitle: `${b.status}${b.gateType ? ` · ${b.gateType}` : ''}`, status: b.status, confidence: b.confidence, evidenceType: 'observed', provenance: b.provenance, layer: 2, group: 'Release blockers', metadata: {gateType: b.gateType, productKey: b.productKey, ownerRoleKey: b.ownerRoleKey, status: b.status}}));
      const target = focusProduct?.id || candidateId;
      edges.push(mapEdge(b.id, target, 'blocks', 'blocks release', 'observed', b.confidence, b.provenance));
    }
    for (const gate of release.releaseGates) {
      nodes.push(mapNode({id: gate.id, type: 'release_gate', title: gate.detail, subtitle: gate.code || 'release gate', status: 'blocked', confidence: 'strongly_inferred', evidenceType: 'derived', provenance: [], layer: 2, group: 'Release gates', metadata: {code: gate.code}}));
      edges.push(mapEdge(gate.id, focusProduct?.id || candidateId, 'blocks', 'gate not satisfied', 'derived', 'strongly_inferred', []));
    }
    for (const d of decisions.openQuestions) {
      nodes.push(mapNode({id: d.id, type: 'decision', title: d.title, subtitle: `${d.blocking ? 'blocking ' : ''}${d.kind}`, status: 'pending', confidence: d.confidence, evidenceType: 'observed', provenance: d.provenance, layer: 2, group: 'Open decisions', metadata: {blocking: d.blocking, kind: d.kind}}));
      edges.push(mapEdge(d.id, focusProduct?.id || candidateId, 'blocks', 'decision pending', 'observed', d.confidence, d.provenance));
    }
    layoutMapLayers(nodes);
    perspectives.release = compactPerspective('release', 'Release readiness', 'Active release candidate, exact-candidate verification, pending requests, private artifacts, open blockers, release gates and owner decisions. A private package is never release-ready evidence.', nodes, edges, [{key: 'candidate', title: 'Candidate / products'}, {key: 'evidence', title: 'Verification and artifacts'}, {key: 'blockers', title: 'Blockers, gates and decisions'}]);
  }
  return perspectives;
}

// ---------- deterministic editable-preview sketch canvases ----------
function arrangeSketchCanvas(key, title, description, groups, rawElements, rawConnectors) {
  const groupList = groups.map((g, index) => ({...g, key: g.key || `group-${index}`, title: g.title || g.key || `Section ${index + 1}`, order: Number.isFinite(Number(g.order)) ? Number(g.order) : index}));
  groupList.sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
  const groupByKey = new Map(groupList.map(g => [g.key, g]));
  const listByGroup = new Map(groupList.map(g => [g.key, []]));
  for (const el of rawElements) {
    const g = groupByKey.has(el.group) ? el.group : groupList[0]?.key;
    if (g) listByGroup.get(g).push(el);
  }
  const cardW = 300, cardH = 82, gap = 14, groupW = 340, groupPad = 20, groupHead = 52;
  const cols = 2, colGap = 44, rowGap = 36, startX = 48, startY = 48;
  const elements = [];
  let rowY = startY;
  const positionedGroups = [];
  for (let start = 0; start < groupList.length; start += cols) {
    const rowGroups = groupList.slice(start, start + cols);
    const rowMetrics = rowGroups.map((g, i) => {
      const items = listByGroup.get(g.key) || [];
      return {g, i, items, height: groupHead + Math.max(1, items.length) * (cardH + gap) + groupPad};
    });
    const rowH = Math.max(220, ...rowMetrics.map(m => m.height));
    for (const {g, i, items, height} of rowMetrics) {
      const gx = startX + i * (groupW + colGap), gy = rowY;
      positionedGroups.push({key: g.key, title: oneLine(g.title, 100), tone: g.tone || 'neutral', x: gx, y: gy, width: groupW, height});
      items.forEach((el, index) => {
        elements.push({
          ...el, id: el.id, group: g.key, kind: el.kind || 'card',
          title: oneLine(el.title || el.id, 200), body: oneLine(el.body || '', 320),
          status: el.status || 'observed', statusTone: statusTone(el.status || 'observed'),
          confidence: confidenceOf(el.confidence, 'strongly_inferred'), evidenceType: el.evidenceType || 'observed',
          evidenceRefs: el.evidenceRefs || [], generated: true, readOnly: true, origin: 'observed',
          x: gx + (groupW - cardW) / 2, y: gy + groupHead + index * (cardH + gap), width: cardW, height: cardH,
          metadata: el.metadata || {}, sourceId: el.sourceId || el.id, sourceRevision: el.sourceRevision || null,
        });
      });
    }
    rowY += rowH + rowGap;
  }
  const elementIds = new Set(elements.map(e => e.id));
  const connectors = uniqueBy((rawConnectors || []).filter(c => c && elementIds.has(c.from) && elementIds.has(c.to) && c.from !== c.to).map(c => ({
    id: c.id || observedId('sketchconnector', hash(`${c.from}|${c.to}|${c.label || c.type || ''}`, 14)),
    from: c.from, to: c.to, label: oneLine(c.label || c.type || 'relates to', 120), type: c.type || 'relates_to',
    evidenceType: c.evidenceType || 'observed', confidence: confidenceOf(c.confidence, 'strongly_inferred'),
    inferred: (c.evidenceType || 'observed') === 'inferred', evidenceRefs: c.evidenceRefs || [], readOnly: true, origin: 'observed',
  })), c => c.id);
  const maxX = Math.max(600, ...positionedGroups.map(g => g.x + g.width));
  const maxY = Math.max(400, ...positionedGroups.map(g => g.y + g.height));
  return {key, title, description, groups: positionedGroups, elements: sortBy(elements, e => e.id), connectors: sortBy(connectors, c => c.id), bounds: {width: maxX + 48, height: maxY + 48}, readOnlyGenerated: true, editableOverlay: true, generated: true, origin: 'observed'};
}
function capExplicit(items, limit) {
  const shown = items.slice(0, limit);
  const hidden = items.length - shown.length;
  return {shown, hidden};
}

function buildSketchCanvases(data) {
  const {products, components, roles, assignments, milestones, workPackages, verification, release, decisions, findings, architectureEdges} = data;
  const focusWork = workPackages.filter(w => w.active);
  const canvases = [];
  // A. System architecture
  {
    const elements = [], connectors = [];
    const productCap = capExplicit(products, 4);
    for (const p of productCap.shown) elements.push({id: p.id, group: 'products', kind: 'product', title: p.name, body: `${p.kind}${p.independent ? ' · independent product' : ''} · release not ready`, status: p.status, confidence: p.confidence, evidenceType: 'observed', evidenceRefs: evidenceRefs(p.provenance, 4), sourceId: p.key, metadata: {productKey: p.key, releaseReady: false}});
    if (productCap.hidden) elements.push({id: observedId('sketch-summary', 'products'), group: 'products', kind: 'summary', title: `+${productCap.hidden} more products`, body: 'See Project Map for the complete product set.', status: 'observed', confidence: 'confirmed', evidenceType: 'observed'});
    const grouped = new Map();
    for (const c of components) { const g = c.kind === 'shared_technology' ? 'shared' : (Number(c.layer) >= 2 ? 'runtime' : 'components'); if (!grouped.has(g)) grouped.set(g, []); grouped.get(g).push(c); }
    for (const [g, all] of grouped) {
      const cap = capExplicit(all.slice().sort((a, b) => String(a.name).localeCompare(String(b.name))), g === 'shared' ? 4 : 6);
      for (const c of cap.shown) elements.push({id: c.id, group: g, kind: 'component', title: c.name, body: `${c.kind}${c.paths?.length ? ` · ${c.paths.slice(0, 2).join(', ')}` : ''}${c.roleKeys?.length ? ` · ${c.roleKeys.join(', ')}` : ''}`, status: c.status || 'observed', confidence: c.confidence, evidenceType: c.evidenceType, evidenceRefs: evidenceRefs(c.provenance, 4), sourceId: c.key, metadata: {componentKey: c.key, productKeys: c.productKeys}});
      if (cap.hidden) elements.push({id: observedId('sketch-summary', `architecture-${g}`), group: g, kind: 'summary', title: `+${cap.hidden} more observed/configured components`, body: 'Complete component and dependency graph is available in Project Map → Product architecture.', status: 'observed', confidence: 'confirmed', evidenceType: 'observed'});
    }
    for (const e of architectureEdges) if (['uses', 'consumes', 'depends_on', 'packages', 'verifies'].includes(e.type) && e.evidenceType !== 'observed') connectors.push({from: e.from, to: e.to, label: e.label, type: e.type, evidenceType: e.evidenceType, confidence: e.confidence, evidenceRefs: evidenceRefs(e.provenance, 3)});
    canvases.push(arrangeSketchCanvas('system-architecture', 'A · System architecture', 'Observed products, documented/configured components and shared technology. Connectors show key usage/dependency relationships (containment and full ownership edges are in Project Map → Product architecture / Agent ownership); each connector is labelled with its evidence type.', [{key: 'products', title: 'Products', tone: 'info'}, {key: 'components', title: 'Frontend & application components', tone: 'info'}, {key: 'runtime', title: 'Runtime, audio and persistence components', tone: 'neutral'}, {key: 'shared', title: 'Shared technology', tone: 'warn'}], elements, connectors));
  }
  // B. Development team and responsibilities
  {
    const elements = [], connectors = [];
    const persistent = roles.filter(r => r.kind !== 'human' && r.kind !== 'advisory');
    const other = roles.filter(r => r.kind === 'human' || r.kind === 'advisory');
    const persistentCap = capExplicit(persistent, 12), otherCap = capExplicit(other, 8), assignCap = capExplicit(assignments, 12);
    for (const r of persistentCap.shown) elements.push({id: r.id, group: 'persistent', kind: 'role', title: r.name, body: `${r.authority || r.key}${r.responsibilities?.length ? ` · ${r.responsibilities.slice(0, 2).join('; ')}` : ''}`, status: r.liveExecution === 'not_determined' ? 'observed' : r.liveExecution, confidence: r.confidence, evidenceType: 'observed', evidenceRefs: evidenceRefs(r.provenance, 4), sourceId: r.key, metadata: {roleKey: r.key, productKeys: r.productKeys, branch: r.branch}});
    if (persistentCap.hidden) elements.push({id: observedId('sketch-summary', 'persistent-roles'), group: 'persistent', kind: 'summary', title: `+${persistentCap.hidden} more configured roles`, body: 'See the Agent ownership map or Operations agents view for the complete list.', status: 'observed', confidence: 'confirmed', evidenceType: 'observed'});
    for (const r of otherCap.shown) elements.push({id: r.id, group: 'other', kind: 'role', title: r.name, body: r.authority || r.kind, status: 'observed', confidence: r.confidence, evidenceType: 'observed', evidenceRefs: evidenceRefs(r.provenance, 4), sourceId: r.key});
    if (otherCap.hidden) elements.push({id: observedId('sketch-summary', 'other-roles'), group: 'other', kind: 'summary', title: `+${otherCap.hidden} more human/advisory roles`, body: 'Complete role list remains in Operations and the ownership map.', status: 'observed', confidence: 'confirmed', evidenceType: 'observed'});
    for (const a of assignCap.shown) {
      elements.push({id: a.id, group: 'assignments', kind: 'assignment', title: a.title, body: `${a.roleName || a.roleKey || 'role not observed'} · ${a.state}${a.branch ? ` · ${a.branch}` : ''}`, status: a.state, confidence: a.confidence, evidenceType: 'observed', evidenceRefs: evidenceRefs(a.provenance, 4), sourceId: a.key, metadata: {roleKey: a.roleKey, branch: a.branch, active: a.active}});
      connectors.push({from: a.roleId, to: a.id, label: 'observed assignment', type: 'assigned', evidenceType: 'observed', confidence: a.confidence, evidenceRefs: evidenceRefs(a.provenance, 3)});
    }
    if (assignCap.hidden) elements.push({id: observedId('sketch-summary', 'assignments'), group: 'assignments', kind: 'summary', title: `+${assignCap.hidden} more observed assignments`, body: 'See the Agent ownership map or Operations agents view.', status: 'observed', confidence: 'confirmed', evidenceType: 'observed'});
    for (const e of architectureEdges) if (e.type === 'owns') connectors.push({from: e.from, to: e.to, label: e.label, type: 'owns', evidenceType: e.evidenceType, confidence: e.confidence, evidenceRefs: evidenceRefs(e.provenance, 3)});
    canvases.push(arrangeSketchCanvas('team-responsibilities', 'B · Development team and responsibilities', 'Configured logical roles, observed responsibility records and observed assignments. Roles are labels, not device-bound authorization.', [{key: 'persistent', title: 'Persistent roles', tone: 'info'}, {key: 'other', title: 'Human and advisory roles', tone: 'neutral'}, {key: 'assignments', title: 'Observed assignments', tone: 'warn'}], elements, connectors));
  }
  // C. Release verification workflow
  {
    const elements = [], connectors = [];
    const candidate = release.activeCandidate;
    const candidateId = candidate?.id || observedId('release_candidate', 'none');
    elements.push({id: candidateId, group: 'candidate', kind: 'release_candidate', title: candidate ? `Candidate ${candidate.revision?.slice(0, 12) || candidate.key}` : 'No active candidate', body: candidate ? `${candidate.version || 'version not observed'} · ${candidate.branch || 'branch not observed'} · exact gate: ${release.activeCandidateVerification || 'not verified'}` : 'No formal candidate declaration observed', status: release.activeCandidateVerification || 'not_observed', confidence: candidate?.confidence || 'confirmed', evidenceType: 'observed', evidenceRefs: evidenceRefs(candidate?.provenance || [], 4)});
    elements.push({id: observedId('release_gate', 'public-release'), group: 'gate', kind: 'release_gate', title: 'Public release gate: not satisfied', body: `${release.openBlockers.length} open blockers · recorded comments and private packages never authorize release`, status: 'blocked', confidence: 'confirmed', evidenceType: 'derived'});
    const outcomes = verification.outcomes.filter(o => o.coversCurrentCandidate || o.applicability === 'verified_current_candidate' || o.applicability === 'failed_current_candidate');
    const outcomeCap = capExplicit(outcomes, 8);
    for (const o of outcomeCap.shown) {
      elements.push({id: o.id, group: 'outcomes', kind: 'verification_outcome', title: o.title, body: `${o.platform} · ${o.result}${o.applicabilityLabel ? ` · ${o.applicabilityLabel}` : ''}`, status: o.result, confidence: o.confidence, evidenceType: 'observed', evidenceRefs: evidenceRefs(o.provenance, 4)});
      connectors.push({from: candidateId, to: o.id, label: o.result === 'passed' ? 'verified by' : 'result', type: 'verified_by', evidenceType: 'observed', confidence: o.confidence, evidenceRefs: evidenceRefs(o.provenance, 3)});
    }
    if (outcomeCap.hidden) elements.push({id: observedId('sketch-summary', 'outcomes'), group: 'outcomes', kind: 'summary', title: `+${outcomeCap.hidden} more observed/relevant outcomes`, body: 'Complete verification records remain in Operations → Verification.', status: 'observed', confidence: 'confirmed', evidenceType: 'observed'});
    const requestCap = capExplicit(verification.pendingRequests, 8);
    for (const r of requestCap.shown) {
      elements.push({id: r.id, group: 'requests', kind: 'verification_request', title: r.title, body: `${r.platform || 'platform unspecified'} · ${r.status}${r.targetRoleKey ? ` · ${r.targetRoleKey}` : ''}`, status: r.status, confidence: r.confidence, evidenceType: 'observed', evidenceRefs: evidenceRefs(r.provenance, 4)});
      connectors.push({from: r.id, to: candidateId, label: 'verification request', type: 'verifies', evidenceType: 'observed', confidence: r.confidence, evidenceRefs: evidenceRefs(r.provenance, 3)});
    }
    if (requestCap.hidden) elements.push({id: observedId('sketch-summary', 'requests'), group: 'requests', kind: 'summary', title: `+${requestCap.hidden} more pending verification requests`, body: 'Complete requests remain in Operations → Verification and the Release readiness map.', status: 'observed', confidence: 'confirmed', evidenceType: 'observed'});
    const blockerCap = capExplicit(release.openBlockers, 10);
    for (const b of blockerCap.shown) {
      elements.push({id: b.id, group: 'blockers', kind: 'release_blocker', title: b.title, body: `${b.status}${b.gateType ? ` · ${b.gateType}` : ''}${b.ownerLabel ? ` · ${b.ownerLabel}` : ''}`, status: b.status, confidence: b.confidence, evidenceType: 'observed', evidenceRefs: evidenceRefs(b.provenance, 4)});
      connectors.push({from: b.id, to: observedId('release_gate', 'public-release'), label: 'blocks', type: 'blocks', evidenceType: 'observed', confidence: b.confidence, evidenceRefs: evidenceRefs(b.provenance, 3)});
    }
    if (blockerCap.hidden) elements.push({id: observedId('sketch-summary', 'blockers'), group: 'blockers', kind: 'summary', title: `+${blockerCap.hidden} more open observed blockers`, body: 'Complete blocker list remains in Operations → Releases and the Release readiness map.', status: 'blocked', confidence: 'confirmed', evidenceType: 'observed'});
    const decisionCap = capExplicit(decisions.openQuestions, 6);
    for (const d of decisionCap.shown) {
      elements.push({id: d.id, group: 'blockers', kind: 'decision', title: d.title, body: `${d.kind}${d.blocking ? ` · blocking ${d.blocking}` : ''}`, status: 'pending', confidence: d.confidence, evidenceType: 'observed', evidenceRefs: evidenceRefs(d.provenance, 4)});
      connectors.push({from: d.id, to: observedId('release_gate', 'public-release'), label: 'decision pending', type: 'blocks', evidenceType: 'observed', confidence: d.confidence, evidenceRefs: evidenceRefs(d.provenance, 3)});
    }
    if (decisionCap.hidden) elements.push({id: observedId('sketch-summary', 'decisions'), group: 'blockers', kind: 'summary', title: `+${decisionCap.hidden} more open decisions`, body: 'Complete decision register remains in Operations → Decisions.', status: 'pending', confidence: 'confirmed', evidenceType: 'observed'});
    canvases.push(arrangeSketchCanvas('release-verification', 'C · Release verification workflow', 'Candidate → verification requests/outcomes → blockers/decisions → public release gate. Summary cards explicitly state when additional evidence is available in Operations.', [{key: 'candidate', title: 'Active candidate', tone: 'info'}, {key: 'requests', title: 'Pending verification requests', tone: 'warn'}, {key: 'outcomes', title: 'Verification outcomes', tone: 'neutral'}, {key: 'blockers', title: 'Open blockers and decisions', tone: 'danger'}, {key: 'gate', title: 'Release gate', tone: 'danger'}], elements, connectors));
  }
  // D. Current milestone roadmap
  {
    const elements = [], connectors = [];
    const groups = [];
    const includedWork = new Set();
    const unassigned = focusWork.filter(w => !w.milestoneId || !milestones.some(m => m.id === w.milestoneId));
    const columns = [...milestones.map(m => ({key: m.key, title: m.title, node: m, items: focusWork.filter(w => w.milestoneId === m.id)})), ...(unassigned.length ? [{key: 'unassigned', title: 'Unassigned milestone', node: null, items: unassigned}] : [])];
    for (const col of columns) {
      groups.push({key: `milestone-${col.key}`, title: col.title, tone: col.node?.statusTone || 'neutral'});
      if (col.node) elements.push({id: col.node.id, group: `milestone-${col.key}`, kind: 'milestone', title: col.node.title, body: `${col.node.counts.accepted}/${col.node.counts.total} accepted · ${col.node.counts.active} active · ${col.node.counts.review} review · ${col.node.counts.blocked} blocked`, status: col.node.status, confidence: col.node.confidence, evidenceType: 'observed', evidenceRefs: evidenceRefs(col.node.provenance, 4)});
      const cap = capExplicit(col.items.slice().sort((a, b) => String(a.key).localeCompare(String(b.key))), 8);
      for (const w of cap.shown) {
        includedWork.add(w.id);
        elements.push({id: w.id, group: `milestone-${col.key}`, kind: 'work_package', title: w.cardId ? `${w.cardId} · ${w.title}` : w.title, body: `${w.column.replaceAll('_', ' ')}${w.responsibleRoleName ? ` · ${w.responsibleRoleName}` : ''}${w.verificationStatus !== 'not_observed' ? ` · verify: ${w.verificationStatus}` : ''}`, status: w.column, confidence: w.confidence, evidenceType: 'observed', evidenceRefs: evidenceRefs(w.provenance, 4), sourceId: w.key, metadata: {cardId: w.cardId, workId: w.key, column: w.column, productKey: w.productKey, milestoneKey: w.milestoneKey}});
      }
      if (cap.hidden) elements.push({id: observedId('sketch-summary', `milestone-${col.key}`), group: `milestone-${col.key}`, kind: 'summary', title: `+${cap.hidden} more observed work packages`, body: 'Complete lane membership and filters remain available in Observed Work board.', status: 'observed', confidence: 'confirmed', evidenceType: 'observed'});
    }
    for (const w of workPackages) for (const dep of w.dependencies) if (includedWork.has(w.id) && includedWork.has(dep.id)) connectors.push({from: w.id, to: dep.id, label: 'depends on', type: 'depends_on', evidenceType: 'observed', confidence: w.confidence, evidenceRefs: evidenceRefs(w.provenance, 3)});
    canvases.push(arrangeSketchCanvas('milestone-roadmap', 'D · Current milestone roadmap', 'Observed milestones and active/incomplete work packages. Each section displays up to eight items plus an explicit overflow summary; full data stays in Board and Map.', groups, elements, connectors));
  }
  // E. Shared technology and dependency relationships
  {
    const elements = [], connectors = [];
    const shared = components.filter(c => c.kind === 'shared_technology' || c.group === 'Shared technology' || c.key.startsWith('shared-') || (c.roleKeys || []).length > 1);
    const sharedIds = new Set(shared.map(c => c.id));
    const consumers = products.filter(p => shared.some(c => (c.productKeys || []).includes(p.key)));
    for (const c of shared) elements.push({id: c.id, group: 'shared', kind: 'component', title: c.name, body: `${c.summary || c.kind}${c.paths?.length ? ` · ${c.paths.slice(0, 2).join(', ')}` : ''}`, status: c.status || 'configured', confidence: c.confidence, evidenceType: c.evidenceType, evidenceRefs: evidenceRefs(c.provenance, 4), sourceId: c.key});
    for (const p of consumers) elements.push({id: p.id, group: 'consumers', kind: 'product', title: p.name, body: `${p.kind}${p.independent ? ' · independent product' : ''}`, status: p.status, confidence: p.confidence, evidenceType: 'observed', evidenceRefs: evidenceRefs(p.provenance, 4), sourceId: p.key});
    const dependencyComponents = components.filter(c => !sharedIds.has(c.id) && architectureEdges.some(e => (e.from === c.id || e.to === c.id) && (e.type === 'depends_on' || e.type === 'consumes' || e.evidenceType === 'inferred')));
    const cap = capExplicit(dependencyComponents, 8);
    for (const c of cap.shown) elements.push({id: c.id, group: 'dependencies', kind: 'component', title: c.name, body: `${c.kind}${c.roleKeys?.length ? ` · ${c.roleKeys.join(', ')}` : ''}`, status: c.status || 'observed', confidence: c.confidence, evidenceType: c.evidenceType, evidenceRefs: evidenceRefs(c.provenance, 4), sourceId: c.key});
    if (cap.hidden) elements.push({id: observedId('sketch-summary', 'shared-deps'), group: 'dependencies', kind: 'summary', title: `+${cap.hidden} more dependent components`, body: 'See Product architecture map for the complete graph.', status: 'observed', confidence: 'confirmed', evidenceType: 'observed'});
    for (const e of architectureEdges) if (['consumes', 'contains', 'depends_on', 'uses'].includes(e.type) && (sharedIds.has(e.to) || sharedIds.has(e.from) || e.evidenceType === 'inferred')) connectors.push({from: e.from, to: e.to, label: `${e.label} (${e.evidenceType})`, type: e.type, evidenceType: e.evidenceType, confidence: e.confidence, evidenceRefs: evidenceRefs(e.provenance, 3)});
    canvases.push(arrangeSketchCanvas('shared-technology', 'E · Shared technology and dependency relationships', 'Shared technology boundaries, consuming products and explicitly labelled inferred/configured dependencies.', [{key: 'shared', title: 'Shared technology', tone: 'warn'}, {key: 'consumers', title: 'Consuming products', tone: 'info'}, {key: 'dependencies', title: 'Dependencies', tone: 'neutral'}], elements, connectors));
  }
  return canvases;
}

// ---------- managed-vs-observed reconciliation ----------
export function adoptionArtifactId(workspaceId, projectId, itemId) {
  return `obs_${hash(`${workspaceId || ''}\u0000${projectId || ''}\u0000${itemId}`, 20)}`;
}
export function observedItemDigest(item) {
  return sha(stableStringify({title: item.title, text: item.text, kind: item.kind}));
}
export function adoptedArtifactDigest(artifact) {
  return observedItemDigest({title: artifact?.title || '', text: artifact?.content?.text || '', kind: artifact?.type || ''});
}
export function reconcileHydration({projection, domainState = {}, adoptions = [], userStates = {}, currentSourceRevision = null} = {}) {
  const data = projection?.data || projection;
  if (!data) return {conflicts: [], summary: {conflicts: 0}, managed: {}, observed: {}};
  const conflicts = [];
  const add = (conflict) => conflicts.push({readOnlyReconciliation: true, ...conflict});
  const artifacts = domainState.artifacts || {};
  const adoptionByItem = new Map(adoptions.map(a => [a.source_item_id || a.sourceItemId, a]));
  const proposedItems = data.proposedSpecification?.items || [];
  for (const item of proposedItems) {
    const artifactId = adoptionArtifactId(data.project.workspaceId, data.project.projectId, item.id);
    const existing = artifacts[artifactId];
    const adoption = adoptionByItem.get(item.id);
    if (adoption?.status === 'applied') {
      const artifact = artifacts[adoption.managed_artifact_id || adoption.managedArtifactId || artifactId];
      if (!artifact) {
        add({id: observedId('conflict', `missing:${item.id}`), kind: 'managed_artifact_missing', severity: 'high', itemId: item.id, title: `Managed artifact missing for adopted item: ${item.title}`, detail: 'The observed item was adopted previously but the managed artifact no longer exists. RizzForge does not recreate it automatically.', observed: {revision: data.source.revision, itemDigest: observedItemDigest(item)}, managed: {artifactExists: false}, resolved: false});
        continue;
      }
      const lineage = artifact.content?.observedSource || null;
      if (!lineage || lineage.itemId !== item.id) add({id: observedId('conflict', `lineage:${item.id}`), kind: 'adoption_lineage_missing', severity: 'medium', itemId: item.id, title: `Managed artifact lineage differs from adoption record: ${item.title}`, detail: 'The managed artifact exists but its observed-source lineage is missing or changed.', managed: {artifactId: artifact.id, revision: artifact.revision}, observed: {revision: data.source.revision}, resolved: false});
      const currentManagedDigest = adoptedArtifactDigest(artifact);
      const adoptedDigest = adoption.adopted_text_digest || adoption.adoptedTextDigest || null;
      if (adoptedDigest && currentManagedDigest !== adoptedDigest) add({id: observedId('conflict', `managed-diverged:${item.id}`), kind: 'managed_diverged_from_adopted', severity: 'medium', itemId: item.id, artifactId: artifact.id, title: `Managed artifact was edited after adoption: ${item.title}`, detail: 'Managed edits are preserved; observed evidence is not overwritten over them.', managed: {artifactId: artifact.id, revision: artifact.revision, textDigest: currentManagedDigest}, observed: {itemDigest: observedItemDigest(item), observedRevision: data.source.revision}, resolved: false});
      const currentObservedDigest = observedItemDigest(item);
      const observedDigest = adoption.observed_text_digest || adoption.observedTextDigest || null;
      if (observedDigest && currentObservedDigest !== observedDigest) add({id: observedId('conflict', `observed-changed:${item.id}`), kind: 'observed_changed_since_adoption', severity: 'low', itemId: item.id, artifactId: artifact.id, title: `Observed evidence changed after adoption: ${item.title}`, detail: 'Observed source changed since adoption; review and re-adopt deliberately if needed. Nothing is overwritten automatically.', managed: {artifactId: artifact.id, revision: artifact.revision}, observed: {itemDigest: currentObservedDigest, observedRevision: data.source.revision}, resolved: false});
    } else if (existing) {
      add({id: observedId('conflict', `duplicate:${item.id}`), kind: 'unrecorded_managed_duplicate', severity: 'medium', itemId: item.id, artifactId: existing.id, title: `Managed artifact already uses the deterministic adoption ID: ${existing.title}`, detail: 'An artifact exists at the target ID without an applied adoption record. Review it before staging another adoption.', managed: {artifactId: existing.id, revision: existing.revision}, observed: {itemDigest: observedItemDigest(item)}, resolved: false});
    }
  }
  for (const artifact of Object.values(artifacts)) {
    const source = artifact.content?.observedSource;
    if (!source?.itemId) continue;
    const adoption = adoptionByItem.get(source.itemId);
    if (!adoption) add({id: observedId('conflict', `orphan-lineage:${artifact.id}`), kind: 'observed_lineage_without_adoption_record', severity: 'medium', itemId: source.itemId, artifactId: artifact.id, title: `Artifact carries observed lineage without a durable adoption record: ${artifact.title}`, detail: 'Adoption lineage is preserved; no automatic repair is applied.', managed: {artifactId: artifact.id, revision: artifact.revision}, resolved: false});
  }
  if (currentSourceRevision && data.source?.revision && currentSourceRevision !== data.source.revision) {
    add({id: observedId('conflict', 'projection-stale'), kind: 'projection_stale', severity: 'info', title: 'Observed projection is stale relative to the Operations snapshot revision', detail: 'Refresh observed projections to materialize the current reconciled evidence. Managed state is not changed.', managed: {projectionRevision: data.source.revision}, observed: {currentSourceRevision}, resolved: false});
  }
  const mapNodeIds = new Set();
  for (const perspective of Object.values(data.mapPerspectives || {})) for (const node of perspective.nodes || []) mapNodeIds.add(node.id);
  const sketchElementIds = new Set((data.sketchCanvases || []).flatMap(c => (c.elements || []).map(e => e.id)));
  for (const [surface, state] of Object.entries(userStates || {})) {
    if (!state) continue;
    const positions = state.positions || {};
    for (const id of Object.keys(positions)) {
      const missing = surface === 'map' ? !mapNodeIds.has(id) : (surface === 'sketch' && !sketchElementIds.has(id) && !(state.userElements || []).some(e => e.id === id));
      if (missing) add({id: observedId('conflict', `orphan-position:${surface}:${id}`), kind: 'orphaned_user_position', severity: 'info', surface, title: `Saved ${surface} position references an observed object no longer present`, detail: 'The saved user positioning is preserved but not rendered against a missing observed item.', managed: {surface, objectId: id}, resolved: false});
    }
  }
  const adoptedApplied = adoptions.filter(a => a.status === 'applied');
  const unadopted = proposedItems.filter(i => !adoptionByItem.has(i.id));
  const managedWorkPackages = Object.values(artifacts).filter(a => a.type === 'work_package');
  return {
    sourceRevision: data.source?.revision || null, projectionDigest: data.digest || projection?.digest || null,
    conflicts: sortBy(conflicts, c => c.id), summary: {conflicts: conflicts.length, blocking: conflicts.filter(c => ['high', 'medium'].includes(c.severity)).length, informational: conflicts.filter(c => c.severity === 'info').length},
    observed: {proposedItems: proposedItems.length, adoptedApplied: adoptedApplied.length, unadopted: unadopted.length, observedWorkPackages: data.workPackages?.length || 0},
    managed: {artifacts: Object.keys(artifacts).length, workPackages: managedWorkPackages.length, approvedDigest: domainState.approvedDigest || null, specificationState: domainState.approvedDigest ? 'approved baseline exists' : 'draft', lineageLinkedArtifacts: Object.values(artifacts).filter(a => a.content?.observedSource?.itemId).length},
    notAdoptedItemIds: unadopted.map(i => i.id).slice(0, 200),
    policy: 'Reconciliation is deterministic and read-only. Managed edits and observed evidence are both preserved; discrepancies require explicit human review.',
  };
}

function buildSourceMappings(core) {
  const mappings = [];
  const add = (objectType, list) => {
    for (const item of list || []) {
      if (!item?.id || !Array.isArray(item.provenance) || !item.provenance.length) continue;
      mappings.push({
        objectId: item.id, objectType, title: item.title || item.name || item.id,
        sourceRevision: core.source.revision, confidence: item.confidence || 'strongly_inferred',
        evidenceType: item.evidenceType || 'observed', observedAt: item.observedAt || item.lastMeaningfulActivity || item.lastReconciledAt || null,
        provenance: item.provenance.slice(0, 6), evidenceRefs: evidenceRefs(item.provenance, 6),
      });
    }
  };
  add('product', core.products); add('component', core.components); add('role', core.roles);
  add('assignment', core.assignments); add('milestone', core.milestones); add('work_package', core.workPackages);
  add('verification_request', core.verificationRequests); add('verification_outcome', core.verificationOutcomes);
  add('release_candidate', core.releaseCandidates); add('release_artifact', core.releaseArtifacts);
  add('release_blocker', core.releaseBlockers); add('decision', core.decisions); add('finding', core.findings);
  return sortBy(mappings, m => `${m.objectType}|${m.objectId}`);
}

export function buildHydrationProjection(ctx) {
  const now = ctx.now || Date.now();
  const {app, products} = primaryProducts(ctx);
  const people = buildPeople(ctx);
  const architecture = buildComponents(ctx, products, people, app);
  const branches = sortBy((ctx.branches || []).map(b => ({name: b.name, headSha: b.headSha || b.head_sha || null, protected: b.protected === true})), b => b.name);
  const pulls = buildPullRequests(ctx, branches);
  const milestones = buildMilestones(ctx, products);
  const verificationRaw = buildVerificationData(ctx);
  const findings = buildFindings(ctx);
  const decisions = buildDecisions(ctx);
  const work = buildBoardAndWork(ctx, {products, milestones, verification: verificationRaw, findings: findings.findings, people, architecture, branches, pulls});
  const release = buildRelease(ctx, app, products);
  const project = {
    workspaceId: ctx.workspaceId || null, projectId: ctx.projectId || null,
    key: ctx.config?.projectKey || null, name: ctx.config?.displayName || 'Observed project',
    description: oneLine(ctx.config?.description || '', 1200) || null,
  };
  const sourceRevision = ctx.revision || `legacy-${ctx.lastSync || 'none'}`;
  const snapshotObservedAt = iso(ctx.snapshot?.lastReconciledAt || ctx.snapshot?.summary?.generatedAt || ctx.lastSync);
  const source = {
    kind: 'operations', revision: sourceRevision, observedAt: snapshotObservedAt,
    repository: ctx.repository ? {id: ctx.repository.id, fullName: `${ctx.repository.owner}/${ctx.repository.name}`, url: ctx.repository.htmlUrl, defaultBranch: ctx.repository.defaultBranch} : null,
    configured: ctx.configured !== false,
  };
  const dependencyEdges = work.dependencies.filter(e => ['depends_on', 'consumes'].includes(e.type));
  const handoffs = sortBy((ctx.entities?.handoff || []).map(h => {
    const prov = entityProvenance(h, {sourceType: 'handoff', sourceId: h.id});
    return {
      id: observedId('handoff', h.id || h.key || h.title), key: h.id || h.key || null,
      title: oneLine(h.title || h.id || '', 500), summary: oneLine(h.summary || '', 700) || null,
      fromRoleKey: h.fromRoleKey || null, toRoleKey: h.toRoleKey || null, status: h.status || 'unacknowledged',
      acknowledgement: h.acknowledgement || null, claim: h.claim || null, completion: h.completion || null,
      sourceUrl: safeUrl(h.sourceUrl), observedAt: later(h.requestedAt, h.completion?.occurredAt, h.acknowledgement?.at),
      provenance: [prov], confidence: confidenceOf(h.confidence),
      entityState: classifyHandoff(h, {closures: ctx.handoffClosures || []}),
      readOnly: true, origin: 'observed',
    };
  }), h => h.id);
  const baseData = {
    products, components: architecture.components, architectureEdges: architecture.architectureEdges,
    roles: people.roles, assignments: people.assignments, activeAssignments: people.activeAssignments,
    milestones, workPackages: work.workPackages, dependencies: dependencyEdges, relationships: work.dependencies,
    unmapped: work.unmapped, ambiguous: work.ambiguous,
    verificationRequests: verificationRaw.requests, verificationOutcomes: verificationRaw.outcomes,
    verificationCoverage: verificationRaw.coverage, currentCandidateVerification: verificationRaw.currentCandidateVerification,
    releaseCandidates: release.candidates, activeReleaseCandidate: release.activeCandidate,
    releaseArtifacts: release.artifacts, releaseBlockers: release.blockers, openReleaseBlockers: release.openBlockers,
    releaseBlockerReconciliation: {duplicateConflictingGroups: release.duplicateBlockerGroups, totalRecords: release.blockers.length, primaryApplicable: release.blockers.filter(b => b.applicability === 'current_release_scope').length, independentProductRecords: release.blockers.filter(b => b.independentProduct).length, resolvedOrHistoricalRecords: release.blockers.filter(b => b.historicalOrPassed).length},
    primaryOpenReleaseBlockers: release.blockers.filter(b => b.blocksPrimaryRelease),
    releaseGates: release.releaseGates, releaseReadiness: {activeCandidateVerification: release.activeCandidateVerification, publicReleaseReady: false, releaseReady: false, policy: release.policy},
    decisions: decisions.decisions, openQuestions: decisions.openQuestions, recordedDecisions: decisions.recordedDecisions,
    handoffs,
    findings: findings.findings, openFindings: findings.openFindings, resolvedFindings: findings.resolvedFindings,
    branches, pullRequests: pulls,
  };
  const acceptedWork = work.workPackages.filter(w => w.rawState === 'accepted');
  baseData.completionEvidenceReconciliation = {
    acceptedWorkPackages: acceptedWork.length,
    reportedAcceptedWithLedgerAcceptanceEvidence: acceptedWork.filter(w => w.completionEvidence?.ledgerAcceptanceEvidence && (w.completionEvidence.ledgerAcceptanceEvidence.links?.length || w.completionEvidence.ledgerAcceptanceEvidence.reportedChecks?.length || w.completionEvidence.ledgerAcceptanceEvidence.hasReviewOrApprovalWording)).length,
    reportedAcceptedWithCheckMentions: acceptedWork.filter(w => w.completionEvidence?.ledgerAcceptanceEvidence?.hasCheckWording === true).length,
    reportedAcceptedWithResidualOpenChecks: acceptedWork.filter(w => (w.completionEvidence?.residualOpenChecks || []).length > 0).length,
    linkedToVerificationResult: acceptedWork.filter(w => w.completionEvidence?.classification === 'explicit_card_verification_result_linked').length,
    notLinkedToVerificationEntity: acceptedWork.filter(w => w.completionEvidence?.classification === 'ledger_acceptance_evidence_recorded_not_linked_to_verification_entity').length,
    noLinkedVerificationOrAcceptanceEvidence: acceptedWork.filter(w => w.completionEvidence?.classification === 'reported_acceptance_without_linked_verification_or_review_evidence').length,
    interpretation: 'Accepted is a ledger-reported state, not independent verification. Missing per-card verification links are primarily an extraction/linking limitation when ledger review/check evidence exists; residual open checks remain explicit obligations.',
  };
  baseData.observedPackages = summarizeObservedPackages(ctx.entities, release.activeCandidate);
  baseData.workCountReconciliation = reconcileWorkCounts(ctx.entities, {...ctx.config, now: ctx.now});
  baseData.recordedOwnerApproval = summarizeRecordedOwnerApproval(ctx);
  baseData.verificationState = summarizeVerificationState(ctx.entities);
  baseData.entityStateSummary = summarizeObservedEntityStates({
    workPackages: work.workPackages, verificationOutcomes: verificationRaw.outcomes, releaseBlockers: release.blockers,
    assignments: people.assignments, artifacts: release.artifacts, requests: verificationRaw.requests,
    handoffs, decisions: decisions.decisions,
  });
  const dependencyBreakdown = {
    total: dependencyEdges.length,
    byEvidenceType: dependencyEdges.reduce((acc, edge) => { acc[edge.evidenceType] = (acc[edge.evidenceType] || 0) + 1; return acc; }, {}),
    byType: dependencyEdges.reduce((acc, edge) => { acc[edge.type] = (acc[edge.type] || 0) + 1; return acc; }, {}),
    workPackageRequires: work.workPackages.reduce((sum, w) => sum + w.dependencies.length, 0),
    architectureConfiguredOrDocumented: dependencyEdges.filter(e => !e.provenance?.some?.(p => p.sourceType === 'work_item')).length,
    note: 'Counts include explicit work-package dependency declarations and configured/documented/inferred architecture dependency or consumption edges; they are not all explicit runtime dependencies.',
  };
  baseData.dependencyBreakdown = dependencyBreakdown;
  const proposedSpecification = buildProposedSpecification({ctx, project, products, components: architecture.components, milestones, work, verification: verificationRaw, findings, decisions, release, architecture});
  const mapPerspectives = buildMapPerspectives({...baseData, verification: verificationRaw, release, decisions, findings});
  const sketchCanvases = buildSketchCanvases({...baseData, verification: verificationRaw, release, decisions, findings});
  const counts = {
    products: products.length,
    components: architecture.components.length,
    milestones: milestones.length,
    workPackages: work.workPackages.length,
    activeWorkPackages: work.workPackages.filter(w => w.active).length,
    unfinishedWorkPackages: work.workPackages.filter(w => w.entityState?.unfinished).length,
    inProgressWorkPackages: work.workPackages.filter(w => w.entityState?.inProgress).length,
    plannedWorkPackages: work.workPackages.filter(w => w.entityState?.reconciledState === 'Ready' || w.entityState?.reconciledState === 'Backlog').length,
    awaitingReviewWorkPackages: work.workPackages.filter(w => w.entityState?.reconciledState === 'Awaiting review').length,
    awaitingVerificationWorkPackages: work.workPackages.filter(w => w.entityState?.reconciledState === 'Awaiting verification').length,
    readyForIntegrationWorkPackages: work.workPackages.filter(w => w.entityState?.reconciledState === 'Ready for integration').length,
    blockedWorkPackages: work.workPackages.filter(w => w.entityState?.reconciledState === 'Blocked').length,
    completedWorkPackages: work.workPackages.filter(w => !w.hidden && w.column === 'completed').length,
    reportedCompleteOnlyWorkPackages: work.workPackages.filter(w => w.entityState?.completion?.reported && !w.entityState?.completion?.independentlyVerified).length,
    acceptedWithLedgerAcceptanceEvidenceWorkPackages: acceptedWork.filter(w => w.completionEvidence?.ledgerAcceptanceEvidence).length,
    acceptedWithLinkedVerificationWorkPackages: acceptedWork.filter(w => w.completionEvidence?.classification === 'explicit_card_verification_result_linked').length,
    acceptedNotLinkedToVerificationEntityWorkPackages: acceptedWork.filter(w => w.completionEvidence?.classification === 'ledger_acceptance_evidence_recorded_not_linked_to_verification_entity').length,
    acceptedWithResidualOpenChecksWorkPackages: acceptedWork.filter(w => (w.completionEvidence?.residualOpenChecks || []).length > 0).length,
    activeAssignments: people.activeAssignments.length,
    currentObservedAssociations: people.assignments.filter(a => a.entityState?.current).length,
    historicalObservedAssociations: people.assignments.filter(a => a.entityState?.superseded).length,
    explicitAssignmentsInRizzForge: 0,
    assignments: people.assignments.length,
    roles: people.roles.length,
    dependencies: dependencyEdges.length,
    primaryOpenReleaseBlockers: release.blockers.filter(b => b.blocksPrimaryRelease).length,
    independentProductBlockers: release.blockers.filter(b => b.independentProduct).length,
    resolvedReleaseBlockers: release.blockers.filter(b => b.historicalOrPassed).length,
    conflictingReleaseBlockerGroups: release.duplicateBlockerGroups.length,
    relationships: work.dependencies.length,
    verificationRecords: verificationRaw.counts.records,
    verificationRequests: verificationRaw.counts.requests,
    verificationOutcomes: verificationRaw.counts.outcomes,
    pendingVerificationRequests: verificationRaw.counts.pendingRequests,
    releaseCandidates: release.candidates.length,
    releaseArtifacts: release.artifacts.length,
    releaseBlockers: release.blockers.length,
    openReleaseBlockers: release.openBlockers.length,
    releaseGates: release.releaseGates.length,
    decisions: decisions.decisions.length,
    openDecisions: decisions.openQuestions.length,
    findings: findings.counts.total,
    openFindings: findings.counts.open,
    branches: branches.length,
    pullRequests: pulls.length,
    architectureEdges: architecture.architectureEdges.length,
    proposedSpecificationItems: proposedSpecification.items.length,
    mapPerspectives: Object.keys(mapPerspectives).length,
    sketchCanvases: sketchCanvases.length,
    deferredWork: work.hidden.deferred.length,
    supersededWork: work.hidden.superseded.length,
    ambiguousWork: work.hidden.ambiguous.length,
    unmapped: work.unmapped.length,
    ambiguous: work.ambiguous.length + work.hidden.ambiguous.length,
    unmappedOrAmbiguous: uniqueBy([...work.unmapped, ...work.ambiguous, ...work.hidden.ambiguous], x => x.id).length,
  };
  const observedBoard = {
    mode: 'observed', readOnly: true, executable: false,
    columns: work.columns, cards: work.workPackages, hidden: work.hidden, filters: {...work.filters, releaseCandidates: release.candidates.map(c => ({key: c.key, label: c.revision ? `${c.version || 'candidate'} · ${c.revision.slice(0, 10)}` : c.id}))},
    totals: {all: work.workPackages.length, visible: work.workPackages.filter(w => !w.hidden).length, deferred: work.hidden.deferred.length, superseded: work.hidden.superseded.length, ambiguous: work.hidden.ambiguous.length},
    policy: 'Observed work is read-only evidence. It never creates executable cards, assignments, leases, approvals or released waves.',
  };
  const core = {
    schemaVersion: HYDRATION_SCHEMA_VERSION, source, project,
    stateModel: {
      reconciledStates: RECONCILED_WORK_STATES,
      dimensions: {
        documented: 'state recorded in the source document/ledger at extraction time',
        latestObserved: 'latest observed entity state in Operations evidence',
        reconciled: 'deterministic normalization of observed state plus dependencies and verification/integration evidence',
      },
      caveats: [
        'Unfinished work packages include planned, in-progress, review, blocked and awaiting-verification work; they are not 40 live execution assignments.',
        'Observed role associations are branch/comment evidence, not explicit RizzForge assignments or leases.',
        'Release blocker records include resolved historical records and independent-product requirements; only primaryCurrentOpen counts block the primary release scope.',
        'Dependency counts include explicit work-package declarations and configured/documented/inferred architecture edges.',
        'Reported completion is not equivalent to independent verification or integration.',
        'Accepted work packages include ledger review/evidence links in their source rows; these are reported acceptance evidence and are not yet extracted as verification records or linked by card ID. The completion-evidence reconciliation distinguishes recorded-but-unlinked acceptance evidence from missing evidence and residual open checks.',
      ],
    },
    ...baseData, observedBoard, proposedSpecification, mapPerspectives, sketchCanvases, counts,
  };
  core.sourceMappings = buildSourceMappings(core);
  core.operationalState = operationalStateFromProjectionData(core);
  const digestSource = {...core, source: {kind: core.source.kind, repository: core.source.repository, configured: core.source.configured}, project: {...core.project}};
  const digest = sha(digestSource);
  const data = {...core, digest, projectionGeneratedAt: new Date(now).toISOString()};
  const summary = {
    digest, sourceRevision, observedAt: snapshotObservedAt,
    counts,
    populated: {products: products.length, components: architecture.components.length, milestones: milestones.length, workPackages: work.workPackages.length, activeAssignments: people.activeAssignments.length, dependencies: dependencyEdges.length, verificationRecords: verificationRaw.counts.records, releaseBlockers: release.blockers.length, decisions: decisions.decisions.length, unmappedOrAmbiguous: counts.unmappedOrAmbiguous},
  };
  return {data, digest, summary, sourceRevision, sourceObservedAt: snapshotObservedAt, projectionGeneratedAt: data.projectionGeneratedAt};
}

export function selectionPreview({projection, domainState = {}, adoptions = [], itemIds = [], edits = {}}) {
  const data = projection?.data || projection;
  const items = new Map((data?.proposedSpecification?.items || []).map(i => [i.id, i]));
  const selected = [...new Set(itemIds || [])].sort();
  const adoptionByItem = new Map(adoptions.map(a => [a.source_item_id || a.sourceItemId, a]));
  const changes = [], conflicts = [];
  const workspaceId = data?.project?.workspaceId || '';
  const projectId = data?.project?.projectId || '';
  const artifacts = domainState.artifacts || {};
  for (const itemId of selected) {
    const item = items.get(itemId);
    if (!item) {
      conflicts.push({code: 'unknown_observed_item', itemId, title: 'Selected item is not present in the current observed projection.', blocking: true});
      continue;
    }
    const edited = typeof edits?.[itemId] === 'string' ? edits[itemId].trim() : null;
    const effective = edited !== null && edited.length ? {...item, text: edited} : item;
    if (!effective.text.trim()) {
      conflicts.push({code: 'empty_item_text', itemId, title: `Observed item has no text: ${item.title}`, blocking: true});
      continue;
    }
    if (effective.text.length > 12000 || effective.title.length > 256) {
      conflicts.push({code: 'adopted_text_too_long', itemId, title: `Observed item exceeds managed artifact limits: ${item.title}`, blocking: true});
      continue;
    }
    const artifactId = adoptionArtifactId(workspaceId, projectId, item.id);
    const existing = artifacts[artifactId];
    const adoption = adoptionByItem.get(item.id);
    if (existing || adoption?.status === 'applied') {
      conflicts.push({code: 'already_adopted', itemId, artifactId, blocking: true, title: `Already adopted into managed state: ${item.title}`, detail: 'Managed artifacts are never overwritten by observed hydration. Edit the managed artifact separately or select another item.'});
      continue;
    }
    const title = effective.title.slice(0, 256);
    const text = effective.text.slice(0, 12000);
    const change = {
      action: 'create_artifact', itemId: item.id, artifactId, type: item.kind,
      title, text, edited: edited !== null && edited !== item.text,
      observedDigest: observedItemDigest(item), effectiveDigest: observedItemDigest({...item, title, text}),
      source: {projectionDigest: data.digest || null, sourceRevision: data.source.revision, itemId: item.id, itemKey: item.key, category: item.category,
        observedTitle: item.title, observedText: item.text, observedDigest: observedItemDigest(item), evidenceRefs: item.evidenceRefs || [], confidence: item.confidence},
      metadata: item.metadata || {}, kind: item.kind,
    };
    if (item.kind === 'work_package') {
      change.work = {
        priority: Number.isInteger(Number(item.metadata?.priority)) && Number(item.metadata?.priority) >= 0 ? Number(item.metadata.priority) : 1,
        verification: oneLine(`Observed verification status: ${item.metadata?.verificationStatus || 'not_observed'}; verify before integration.`, 16000),
        handoff: oneLine(`Observed source: ${item.sourceUrl || 'see provenance'}. Re-check observed evidence before starting work.`, 16000),
        ownedPaths: [], resources: [], capabilities: [], effortMinutes: null, gate: null,
      };
    }
    changes.push(change);
  }
  const previewDigest = sha(stableStringify({workspaceId, projectId, projectionDigest: data?.digest || null, sourceRevision: data?.source?.revision || null, baseRevision: domainState.revision ?? 1, changes: changes.map(c => ({artifactId: c.artifactId, type: c.type, title: c.title, textDigest: hash(c.text, 64), source: c.source}))}));
  return {
    state: 'proposed', requiresOwnerApproval: true, approved: false, readOnly: false,
    sourceRevision: data?.source?.revision || null, projectionDigest: data?.digest || null, baseRevision: domainState.revision ?? 1,
    selectedCount: selected.length, changes, conflicts, previewDigest,
    counts: {selected: selected.length, createArtifacts: changes.length, blocks: conflicts.filter(c => c.blocking).length, warnings: conflicts.filter(c => !c.blocking).length},
    policy: 'Preview only. No observed item is approved or added to managed state until an owner stages a proposal and explicitly applies it through the proposal workflow.',
  };
}
