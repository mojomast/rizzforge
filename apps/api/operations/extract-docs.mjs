// Deterministic extraction from versioned planning and coordination documents.
// Documents are untrusted data; parsers only extract structured facts and links.

import { independentProducts, ownerRoleKey, primaryProductKey, productForText, productMap } from './config.mjs';
import { extractDocumentAcceptanceClaims } from './document-discovery.mjs';
import {
  branchNameFromText, createShaResolver, extractFullShas, extractRequestsFromText, firstLine, normalizeText,
  parseTableBlocks, parseVerificationText, stripMarkdown, tokenSet, topicOverlap,
} from './parsing.mjs';
import { truncate } from './evidence.mjs';

export function mapOwnerRole(config, ownerName) {
  return ownerRoleKey(config, ownerName) || null;
}

export function resolveDocUrl(repo, doc) {
  const ref = doc.refSha || doc.ref || 'main';
  return `${repo.htmlUrl}/blob/${ref}/${doc.path}`;
}

export function parseReadinessDocument(config, doc, { repository, resolver, model }) {
  let data;
  try { data = JSON.parse(doc.content); } catch { return { error: 'readiness_json_invalid', releaseBlockers: [], verificationRequests: [], knownDefects: [], sourceInputs: [], artifacts: [], products: [], pins: [] }; }
  if (!data || typeof data !== 'object' || !data.release) return { error: 'readiness_schema_missing', releaseBlockers: [], verificationRequests: [], knownDefects: [], sourceInputs: [], artifacts: [], products: [], pins: [] };
  const docUrl = resolveDocUrl(repository, doc);
  const generatedAt = data.release.generated_utc || doc.refHeadCommittedAt || doc.observedAt || null;
  const primaryKey = primaryProductKey(config);
  const independentKey = independentProducts(config)[0]?.key || null;
  const humanRoleKey = (config.roles || []).find((role) => role.kind === 'human')?.key || null;
  const release = {
    version: data.release.version || config.release?.version || null,
    status: data.release.status || null,
    generatedAt,
    generatedUtc: data.release.generated_utc || null,
    baselineVersion: data.release.baseline_version || null,
    baselineRevision: data.release.baseline_revision || null,
    candidateSourceRevision: data.release.candidate_source_revision || null,
    candidateTree: data.release.candidate_tree || null,
    intendedFrontend: data.release.intended_frontend || null,
    supportedOperatingSystems: data.release.supported_operating_systems || [],
    buildToolchain: data.release.build_toolchain || [],
    docUrl,
    docPath: doc.path,
    docRef: doc.ref,
    docRefSha: doc.refSha,
  };
  const evidenceList = (items) => (Array.isArray(items) ? items : []).map((item) => ({
    label: truncate(stripMarkdown(item.label || item.path || item.url || 'evidence'), 180),
    type: item.type || null,
    url: item.url || (item.path ? `${repository.htmlUrl}/blob/${doc.refSha || doc.ref}/${item.path}` : null),
    path: item.path || null,
  })).filter((item) => item.url || item.label);
  const revisionsIn = (text) => {
    const found = new Set(extractFullShas(text));
    for (const sha of resolver.resolvePrefixes(text)) found.add(sha);
    return [...found];
  };
  const linkBranch = (id, title, extra = '') => {
    const haystack = `${id} ${title} ${extra}`.toLowerCase();
    for (const branch of model.branches || []) {
      const last = branch.name.split('/').at(-1).toLowerCase();
      if (last.length >= 8 && haystack.includes(last.replace(/^v?\d+(?:\.\d+)*-/, '').replace(/^\d+-/, ''))) return branch;
    }
    return null;
  };
  const productFor = (item, defaultProduct = primaryKey) => {
    const id = `${item.id || ''} ${item.title || ''} ${item.impact || ''}`;
    const owner = mapOwnerRole(config, item.owner);
    const ownerRole = (config.roles || []).find((role) => role.key === owner);
    if (ownerRole && Array.isArray(ownerRole.productKeys) && ownerRole.productKeys.length === 1) return ownerRole.productKeys[0];
    return productForText(config, id, { fallback: defaultProduct || primaryKey });
  };

  const releaseBlockers = (data.release_blockers || []).map((item) => {
    const productKey = productFor(item, primaryKey);
    const linked = linkBranch(item.id, item.title, item.required_verification);
    const revisions = revisionsIn(`${item.id} ${item.title} ${item.required_verification} ${JSON.stringify(item.evidence || [])}`);
    if (linked && !revisions.includes(linked.headSha)) revisions.push(linked.headSha);
    return {
      id: item.id,
      key: item.id,
      gateType: 'release_blocker',
      title: item.title,
      status: item.status || 'blocked',
      ownerLabel: item.owner || null,
      ownerRoleKey: mapOwnerRole(config, item.owner),
      impact: item.impact || null,
      resolution: item.recommended_resolution || null,
      requiredVerification: item.required_verification || null,
      evidence: evidenceList(item.evidence),
      productKey,
      docId: doc.entityId,
      docUrl,
      docPath: doc.path,
      docRef: doc.ref,
      docRefSha: doc.refSha,
      docGeneratedAt: generatedAt,
      linkedBranch: linked?.name || null,
      primaryRevision: revisions[0] || linked?.headSha || null,
      revisions,
      sourceId: `readiness:release_blocker:${item.id}`,
      searchText: truncate(`${item.id} ${item.title} ${item.impact || ''} ${item.recommended_resolution || ''} ${item.required_verification || ''}`, 4000),
    };
  });

  const verificationRequests = (data.verification_requirements || []).map((item) => {
    const productKey = productFor(item, primaryKey);
    const linked = linkBranch(item.id, item.title, item.gate_type);
    const revisions = revisionsIn(`${item.id} ${item.title} ${JSON.stringify(item.evidence || [])}`);
    if (linked && !revisions.includes(linked.headSha)) revisions.push(linked.headSha);
    const status = ({ pending: 'open', in_progress: 'in_progress', blocked: 'blocked', passed: 'completed', failed: 'failed', explicitly_deferred: 'deferred' })[item.status] || item.status || 'open';
    return {
      id: `readiness:verification:${item.id}`,
      requirementId: item.id,
      title: item.title,
      summary: item.title,
      gateType: item.gate_type || null,
      ownerRoleKey: mapOwnerRole(config, item.owner),
      ownerLabel: item.owner || null,
      status,
      sourceStatus: item.status || 'pending',
      productKey,
      primaryRevision: revisions[0] || linked?.headSha || null,
      primaryBranch: linked?.name || null,
      revisions,
      evidence: evidenceList(item.evidence),
      requestedAt: generatedAt,
      source: { type: 'document', id: doc.entityId, url: docUrl, path: doc.path, ref: doc.ref, refSha: doc.refSha },
      searchText: truncate(`${item.id} ${item.title} ${(item.evidence || []).map((e) => e.label).join(' ')}`, 4000),
      confidence: 'confirmed',
      extractionMethod: 'readiness_json',
    };
  });

  const knownDefects = (data.known_defects || []).map((item) => ({
    id: item.id,
    key: item.id,
    gateType: 'known_defect',
    title: item.title,
    status: item.status || 'in_progress',
    ownerLabel: item.owner || null,
    ownerRoleKey: mapOwnerRole(config, item.owner),
    impact: item.impact || null,
    resolution: item.impact || null,
    requiredVerification: null,
    evidence: evidenceList(item.evidence),
    productKey: productFor(item, primaryKey),
    docId: doc.entityId,
    docUrl,
    docPath: doc.path,
    docRef: doc.ref,
    docRefSha: doc.refSha,
    docGeneratedAt: generatedAt,
    linkedBranch: null,
    primaryRevision: revisionsIn(`${item.id} ${item.title} ${JSON.stringify(item.evidence || [])}`)[0] || null,
    revisions: revisionsIn(`${item.id} ${item.title} ${JSON.stringify(item.evidence || [])}`),
    sourceId: `readiness:known_defect:${item.id}`,
    searchText: truncate(`${item.id} ${item.title} ${item.impact || ''}`, 4000),
  }));

  const distributionEntry = Object.entries(data).find(([key, value]) => value && typeof value === 'object' && !Array.isArray(value) && /distribution|product_requirements|requirements/i.test(key) && productForText(config, key, { fallback: null }));
  const distributionKey = distributionEntry ? productForText(config, distributionEntry[0], { fallback: null }) : independentKey;
  const forge = distributionEntry?.[1] || null;
  const forgeRequirements = (forge?.requirements || []).map((item) => {
    const linked = linkBranch(item.id, item.title, '');
    const revisions = revisionsIn(item.title);
    return {
      id: item.id,
      key: item.id,
      gateType: 'forge_requirement',
      title: item.title,
      status: item.status || 'pending',
      ownerLabel: item.owner || null,
      ownerRoleKey: mapOwnerRole(config, item.owner),
      impact: null,
      resolution: item.title,
      requiredVerification: item.title,
      evidence: evidenceList(item.evidence),
      productKey: distributionKey || independentKey,
      docId: doc.entityId,
      docUrl,
      docPath: doc.path,
      docRef: doc.ref,
      docRefSha: doc.refSha,
      docGeneratedAt: generatedAt,
      linkedBranch: linked?.name || null,
      primaryRevision: revisions[0] || linked?.headSha || null,
      revisions,
      sourceId: `readiness:product_requirement:${distributionKey || 'independent'}:${item.id}`,
      searchText: truncate(item.title, 4000),
    };
  });

  const artifacts = (data.artifacts || []).map((item) => ({
    id: item.id,
    title: item.title,
    status: item.status || 'pending',
    ownerRoleKey: mapOwnerRole(config, item.owner),
    sha256: item.sha256 || null,
    evidence: evidenceList(item.evidence),
    productKey: productForText(config, `${item.id || ''} ${item.title || ''}`, { fallback: primaryKey }),
  }));

  const sourceInputs = (data.source_inputs || []).map((item) => {
    const match = /^([^·]+?)\s*·\s*([0-9a-f]{7,40})\s*$/i.exec(String(item.branch_revision || '').trim());
    const branch = match ? match[1].trim() : null;
    const revision = match ? (resolver.resolve(match[2]) || match[2].toLowerCase()) : null;
    const productKey = productForText(config, `${item.id} ${item.title}`, { branch, fallback: primaryKey });
    return {
      id: item.id,
      title: item.title,
      status: item.status || null,
      ownerRoleKey: mapOwnerRole(config, item.owner),
      ownerLabel: item.owner || null,
      branch,
      revision,
      includeDecision: item.include_decision || null,
      evidence: evidenceList(item.evidence),
      productKey,
      docId: doc.entityId,
      docUrl,
      docPath: doc.path,
      docRef: doc.ref,
      docRefSha: doc.refSha,
      docGeneratedAt: generatedAt,
    };
  });

  const pins = sourceInputs.filter((item) => item.branch && item.revision).map((item) => ({
    docPath: doc.path,
    docRef: doc.ref,
    docRefSha: doc.refSha,
    docUrl,
    docGeneratedAt: generatedAt,
    label: `${item.id}: ${item.title}`,
    branch: item.branch,
    revision: item.revision,
    status: item.status,
    historical: item.status === 'passed' || /compatibility control/i.test(item.includeDecision || '') || /^v?\d+\.\d+\.\d+/.test(item.branch || ''),
  }));

  const ownership = (data.ownership || []).map((item) => ({
    roleKey: mapOwnerRole(config, item.role),
    roleLabel: item.role,
    status: item.status || null,
    responsibilities: item.responsibilities || [],
    evidence: evidenceList(item.evidence),
    productKey: productForText(config, `${item.role || ''} ${item.responsibilities?.join(' ') || ''}`, { fallback: primaryKey }),
  }));

  const primaryConfig = (config.products || []).find((product) => product.key === primaryKey) || { key: primaryKey, name: config.displayName || primaryKey, kind: 'product', independent: false, version: release.version, baselineVersion: release.baselineVersion };
  const product = {
    ...primaryConfig,
    key: primaryConfig.key,
    name: primaryConfig.name,
    kind: primaryConfig.kind || 'product',
    independent: primaryConfig.independent === true,
    version: release.version || primaryConfig.version || null,
    baselineVersion: release.baselineVersion || primaryConfig.baselineVersion || null,
    baselineRevision: release.baselineRevision,
    candidateRevision: release.candidateSourceRevision,
    candidateTree: release.candidateTree,
    intendedFrontend: release.intendedFrontend,
    readinessStatus: release.status,
    generatedAt: release.generatedAt,
    docUrl,
    artifacts,
    release,
    supportedOperatingSystems: release.supportedOperatingSystems,
    buildToolchain: release.buildToolchain,
    sourceInputs,
    deferredFeatures: (data.deferred_features || []).map((item) => ({
      id: item.id, title: item.title, status: item.status, ownerRoleKey: mapOwnerRole(config, item.owner),
      reason: item.reason || null, evidence: evidenceList(item.evidence), productKey: productFor(item, primaryKey),
    })),
    knownDefects,
  };
  const independentProductConfigs = (config.products || []).filter((item) => item.independent === true && item.key !== primaryKey);
  const independentProductEntities = independentProductConfigs.map((productConfig) => ({
    ...productConfig,
    key: productConfig.key,
    name: productConfig.name || productConfig.key,
    kind: productConfig.kind || 'independent-product',
    independent: true,
    version: productConfig.version || null,
    baselineVersion: productConfig.baselineVersion || null,
    candidateRevision: null,
    candidateTree: null,
    readinessStatus: productConfig.key === distributionKey ? (forge?.status || 'unknown') : 'not_reported',
    releaseDependency: productConfig.key === distributionKey && forge?.release_dependency === true,
    generatedAt,
    docUrl,
    requirements: productConfig.key === distributionKey ? forgeRequirements : [],
    artifacts: [],
    sourceInputs: sourceInputs.filter((item) => item.productKey === productConfig.key),
    knownDefects: knownDefects.filter((item) => item.productKey === productConfig.key),
  }));

  return { release, releaseBlockers, verificationRequests, knownDefects, forgeRequirements, artifacts, sourceInputs, pins, ownership, products: [product, ...independentProductEntities], error: null };
}

export function parseOwnershipDocument(config, doc, { repository, resolver, model }) {
  const value = normalizeText(doc.content);
  const docUrl = resolveDocUrl(repository, doc);
  const blocks = parseTableBlocks(value);
  const pins = [];
  const ownership = [];
  const temporaryWorkers = [];
  const baselineRows = [];
  for (const block of blocks) {
    const headers = block.headers;
    if (headers.some((header) => /purpose|branch or tag/.test(header)) && headers.some((header) => /revision/.test(header))) {
      const purposeI = headers.findIndex((header) => /purpose/.test(header));
      const branchI = headers.findIndex((header) => /branch or tag/.test(header));
      const revisionI = headers.findIndex((header) => /revision/.test(header));
      for (const row of block.rows) {
        const purpose = stripMarkdown(row.cells[purposeI]);
        const branch = stripMarkdown(row.cells[branchI]).replace(/`/g, '');
        const revision = resolver.resolve(stripMarkdown(row.cells[revisionI]).replace(/`/g, '')) || stripMarkdown(row.cells[revisionI]).replace(/`/g, '');
        if (!branch || !revision) continue;
        const historical = /control|published|baseline|handed back|later|compatibility|released|historical/i.test(purpose) || /^v?\d+\.\d+\.\d+$/.test(branch) || /^rune-known-good/.test(branch) || /^contracts-/.test(branch);
        const pin = {
          docPath: doc.path, docRef: doc.ref, docRefSha: doc.refSha, docUrl,
          docGeneratedAt: doc.refHeadCommittedAt || doc.observedAt || null,
          label: purpose, branch, revision, historical, status: historical ? 'historical' : 'in_progress',
          sourceType: 'ownership_baseline',
        };
        pins.push(pin); baselineRows.push(pin);
      }
    }
    if (headers.some((header) => /role/.test(header)) && headers.some((header) => /component and decision|component/.test(header))) {
      const roleI = headers.findIndex((header) => /^role$/.test(header));
      const componentI = headers.findIndex((header) => /component/.test(header));
      const transferI = headers.findIndex((header) => /transfer/.test(header));
      for (const row of block.rows) {
        const roleLabel = stripMarkdown(row.cells[roleI]);
        const roleKey = mapOwnerRole(config, roleLabel.replace(/\[|\]/g, ''));
        ownership.push({
          roleKey, roleLabel, component: stripMarkdown(row.cells[componentI]),
          transferStatus: transferI >= 0 ? stripMarkdown(row.cells[transferI]) : null,
          sourceUrl: docUrl, docRefSha: doc.refSha, docGeneratedAt: doc.refHeadCommittedAt || doc.observedAt || null,
        });
      }
    }
    if (headers.some((header) => /^worker$/.test(header)) && headers.some((header) => /last assignment/.test(header))) {
      for (const row of block.rows) {
        const worker = stripMarkdown(row.cells[0]);
        const assignment = stripMarkdown(row.cells[1]);
        const handoff = stripMarkdown(row.cells[2]);
        temporaryWorkers.push({
          id: `doc-worker:${worker.toLowerCase()}`,
          name: worker,
          lastAssignment: assignment,
          handoff,
          status: /released|transferred/i.test(handoff) ? 'released' : 'active',
          ownerRoleKey: (config.roles || []).find((role) => role.dispatchAuthority === true)?.key || (config.roles || []).find((role) => /coordinator/i.test(`${role.key} ${role.name}`))?.key || null,
          sourceUrl: docUrl, docRefSha: doc.refSha,
        });
      }
    }
  }
  const textPins = [];
  for (const line of value.split('\n')) {
    if (!/pin|runtime|adapter|active|head|owned/i.test(line)) continue;
    for (const branch of branchNameFromText(line)) {
      const after = line.slice(line.indexOf(branch) + branch.length, line.indexOf(branch) + branch.length + 100);
      const raw = /\b([0-9a-f]{7,40})\b/i.exec(after)?.[1];
      const sha = raw ? (resolver.resolve(raw) || (/^[0-9a-f]{40}$/i.test(raw) ? raw.toLowerCase() : null)) : null;
      if (sha && !textPins.some((item) => item.branch === branch && item.revision === sha)) textPins.push({ branch, revision: sha, label: truncate(stripMarkdown(line), 120) });
    }
  }
  const noRcSelected = /\bno (?:RC|candidate) selected\b/i.test(value);
  const roleCount = (config.roles || []).length;
  const acknowledged = /all\s+(?:[a-z0-9]+|\d+)\s+roles acknowledged/i.test(value);
  const openGpu = [...value.matchAll(/\[([^\]]*(?:gpu|snapshot)[^\]]*)\]/gi)].map((m) => m[1]);
  const pinsOut = pins.map((pin) => ({ ...pin }));
  // Keep active textual current pins separate so historical baselines above remain valid.
  const activePluginPins = baselineRows.filter((pin) => !pin.historical && /pin|runtime|adapter|active/i.test(pin.label));
  return {
    pins: pinsOut,
    activePins: [...activePluginPins, ...textPins.map((pin) => ({
      docPath: doc.path, docRef: doc.ref, docRefSha: doc.refSha, docUrl,
      docGeneratedAt: doc.refHeadCommittedAt || doc.observedAt || null,
      label: pin.label, branch: pin.branch, revision: pin.revision,
      historical: false, status: 'in_progress', sourceType: 'ownership_text',
    }))].slice(0, 1),
    ownership, temporaryWorkers, baselineRows, noRcSelected, acknowledged, openGpu,
    snapshotAt: doc.refHeadCommittedAt || doc.observedAt || null,
  };
}

export function parseDynamicDocuments(config, documents, { repository, resolver, model }) {
  const documentEntities = [];
  const releaseBlockers = [];
  const verificationRequests = [];
  const knownDefects = [];
  const forgeRequirements = [];
  const sourceInputs = [];
  const artifacts = [];
  const products = [];
  const pins = [];
  const ownership = [];
  const tempWorkers = [];
  const parseErrors = [];
  const fragments = {};
  const byPath = new Map();
  for (const doc of documents) {
    if (!byPath.has(doc.path)) byPath.set(doc.path, []);
    byPath.get(doc.path).push(doc);
  }
  const authoritative = new Map();
  for (const [path, versions] of byPath.entries()) {
    const sorted = versions.slice().sort((a, b) => {
      const at = Date.parse(a.refHeadCommittedAt || a.sourceTimestamp || a.observedAt || 0) || 0;
      const bt = Date.parse(b.refHeadCommittedAt || b.sourceTimestamp || b.observedAt || 0) || 0;
      return bt - at || String(b.observedAt || '').localeCompare(String(a.observedAt || ''));
    });
    authoritative.set(path, sorted[0]);
    documentEntities.push(...versions.map((doc) => ({
      id: `doc:${doc.path}@${doc.ref}@${(doc.refSha || doc.blobSha || '').slice(0, 12)}`,
      path: doc.path, ref: doc.ref, refSha: doc.refSha, blobSha: doc.blobSha, content: doc.content,
      sourceUrl: resolveDocUrl(repository, doc), sourceTimestamp: doc.sourceTimestamp, observedAt: doc.observedAt,
      refHeadCommittedAt: doc.refHeadCommittedAt || null, authoritative: sorted[0] === doc,
      extractionMethod: 'github_rest_contents', provenance: { repository: repository.id, ref: doc.ref, refSha: doc.refSha, blobSha: doc.blobSha },
    })));
  }
  for (const [path, doc] of authoritative.entries()) {
    const docEntityId = `doc:${path}@${doc.ref}@${(doc.refSha || doc.blobSha || '').slice(0, 12)}`;
    const contextDoc = { ...doc, entityId: docEntityId };
    const documentConfig = (config.repositories || []).flatMap((repo) => repo.documents || []).find((item) => item.path === path) || null;
    const docKind = documentConfig?.kind || (path === config.release?.readinessDocument ? 'readiness-json' : path === config.release?.ownershipDocument ? 'ownership-markdown' : null);
    if (docKind === 'readiness-json') {
      const parsed = parseReadinessDocument(config, contextDoc, { repository, resolver, model });
      fragments.readiness = parsed;
      if (parsed.error) parseErrors.push({ path, error: parsed.error });
      releaseBlockers.push(...parsed.releaseBlockers);
      verificationRequests.push(...parsed.verificationRequests);
      knownDefects.push(...parsed.knownDefects);
      forgeRequirements.push(...(parsed.forgeRequirements || []));
      sourceInputs.push(...parsed.sourceInputs);
      artifacts.push(...parsed.artifacts);
      pins.push(...parsed.pins);
      products.push(...parsed.products);
      if (parsed.release) fragments.release = parsed.release;
    } else if (docKind === 'ownership-markdown') {
      const parsed = parseOwnershipDocument(config, contextDoc, { repository, resolver, model });
      fragments.ownership = parsed;
      ownership.push(...parsed.ownership);
      tempWorkers.push(...parsed.temporaryWorkers);
      pins.push(...parsed.pins, ...parsed.activePins);
      if (parsed.release) fragments.release = parsed.release;
    } else if (docKind === 'dispatch-json') {
      try {
        const data = JSON.parse(doc.content);
        const cards = Array.isArray(data.cards) ? data.cards : [];
        fragments.dispatch = { ...data, cards, docUrl: resolveDocUrl(repository, doc), docRef: doc.ref, docRefSha: doc.refSha, sourceId: docEntityId };
      } catch { parseErrors.push({ path, error: 'dispatch_json_invalid' }); }
    } else if (docKind === 'ledger-markdown') {
      const blocks = parseTableBlocks(doc.content);
      const rows = [];
      for (const block of blocks) {
        const cardI = block.headers.findIndex((header) => header === 'card');
        const stateI = block.headers.findIndex((header) => /state|status/.test(header));
        if (cardI < 0 || stateI < 0) continue;
        const taskI = block.headers.findIndex((header) => /task/.test(header));
        const builderI = block.headers.findIndex((header) => /builder/.test(header));
        const reviewI = block.headers.findIndex((header) => /review/.test(header));
        const scopeI = block.headers.findIndex((header) => /scope|evidence/.test(header));
        const detailI = scopeI >= 0 ? scopeI : block.headers.length - 1;
        for (const row of block.rows) {
          const card = stripMarkdown(row.cells[cardI]).replace(/\s+/g, '');
          if (!/^[A-Z]+\d+$/.test(card)) continue;
          const stateText = stripMarkdown(row.cells[stateI]).toLowerCase();
          const stateMatch = /\b(accepted|review|active|blocked|deferred|superseded|cancelled|canceled)\b/.exec(stateText);
          if (!stateMatch) continue;
          const scope = detailI >= 0 ? row.cells[detailI] : '';
          const urlMatch = /\((https?:\/\/[^)]+)\)/.exec(scope) || /(https?:\/\/[^\s)]+)/.exec(scope);
          const normalizeRelative = (target) => {
            const clean = String(target || '').split('#')[0].trim();
            if (/^https?:\/\//i.test(clean)) return {path: null, url: clean};
            if (!clean || /^(?:mailto:|#)/i.test(clean)) return null;
            const parts = doc.path.split('/').slice(0, -1);
            for (const part of clean.split('/')) {
              if (!part || part === '.') continue;
              if (part === '..') parts.pop(); else parts.push(part);
            }
            const path = parts.join('/');
            const base = repository?.htmlUrl || `https://github.com/${repository?.owner || 'owner'}/${repository?.name || 'repo'}`;
            return {path, url: `${String(base).replace(/\/$/, '')}/blob/${doc.refSha || doc.ref || 'main'}/${path}`};
          };
          const links = [...scope.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)].map((m) => ({label: stripMarkdown(m[1]), target: m[2], ...(normalizeRelative(m[2]) || {})})).filter(Boolean);
          const codeShas = [...scope.matchAll(/`([0-9a-f]{7,40})`/gi)].map((m) => m[1].toLowerCase());
          const arrowShas = [...scope.matchAll(/([0-9a-f]{7,40})\s*(?:→|->)\s*`?([0-9a-f]{7,40})`?/gi)].flatMap((m) => [m[1].toLowerCase(), m[2].toLowerCase()]);
          const commitRefs = [...new Set([...codeShas, ...arrowShas])].slice(0, 12);
          const cleanScope = stripMarkdown(scope);
          const reportedChecks = [...cleanScope.matchAll(/\b(\d+(?:\/\d+)?)\s+(tests?|checks?|passed|passing|ignored|renders?|presets?|journeys?|probes?|calls?)\b/gi)].map((m) => m[0]).slice(0, 8);
          const residualPattern = /\b(?:remain(?:s)? open|still open|gate open|remain(?:s)? (?:pending|unverified|biased|a limitation)|pending verification|not yet (?:verified|completed|resolved|observed)|remains? biased|holds? pending|catalog batch[^.\n]{0,40}pending|activation beat diagnostic[^.\n]{0,40}biased|unresolved external sources)\b/i;
          const residualOpenChecks = cleanScope.split(/(?<=[.;])\s+/).map((part) => part.trim()).filter((part) => residualPattern.test(part)).map((part) => truncate(part, 220)).slice(0, 4);
          const acceptanceEvidence = {
            sourcePath: doc.path, sourceRef: doc.ref || null, sourceRefSha: doc.refSha || null,
            sourceUrl: resolveDocUrl(repository, doc), rowLine: row.line || null,
            note: truncate(cleanScope, 700), links,
            reviewEvidencePaths: links.filter(link => /evidence\/|review|approval|sign-off|re-review|audit|changes\//i.test(`${link.label || ''} ${link.path || ''} ${link.url || ''}`)).map(link => link.path || link.url),
            commitRefs, reportedChecks,
            hasReviewOrApprovalWording: /\b(?:review|approval|approved|sign-off|re-review|accepted|passed|verified)\b/i.test(cleanScope),
            hasCheckWording: /\b(?:tests?|checks?|passed|gate|probes?|journeys?|render|assert|validated)\b/i.test(cleanScope),
            residualOpenChecks,
          };
          rows.push({
            card, state: stateMatch[1], task: taskI >= 0 ? stripMarkdown(row.cells[taskI]) : null,
            builder: builderI >= 0 ? stripMarkdown(row.cells[builderI]) : null,
            reviewer: reviewI >= 0 ? stripMarkdown(row.cells[reviewI]) : null,
            scope: cleanScope, evidenceUrl: urlMatch ? urlMatch[1] : (links[0]?.url || null),
            acceptanceEvidence, line: row.line,
          });
        }
      }
      fragments.ledger = { rows, docUrl: resolveDocUrl(repository, doc), docRef: doc.ref, docRefSha: doc.refSha, sourceId: docEntityId };
    } else if (docKind === 'consumer-gate-markdown') {
      const requirements = [...doc.content.matchAll(/require(?:\s+all)?\s+(\d+)\s+named\s+(?:Linux\s+)?plugin\s+tests/gi)].map((m) => ({ tests: Number(m[1]), text: truncate(stripMarkdown(m[0]), 160) }));
      fragments.forgeGate = { docUrl: resolveDocUrl(repository, doc), docRef: doc.ref, docRefSha: doc.refSha, requirements, text: doc.content, sourceId: docEntityId };
    }
  }
  const documentAcceptanceClaims = extractDocumentAcceptanceClaims(documents, {config, repository});
  return {
    documentEntities, releaseBlockers, verificationRequests, knownDefects, forgeRequirements, sourceInputs, artifacts, products,
    pins, ownership, tempWorkers, fragments, parseErrors, authoritativeDocs: Object.fromEntries([...authoritative.entries()].map(([path, doc]) => [path, doc])),
    documentAcceptanceClaims,
  };
}

export function parsePullRequestDocument(config, pull, { repository, resolver, model }) {
  const body = normalizeText(pull.body);
  const humanRoleKey = (config.roles || []).find((role) => role.kind === 'human')?.key || null;
  const prUrl = pull.htmlUrl || `${repository.htmlUrl}/pull/${pull.number}`;
  const branch = pull.headRef;
  const primaryKey = primaryProductKey(config);
  const productKey = productForText(config, `${branch || ''} ${pull.title || ''} ${pull.body || ''}`, { branch, fallback: primaryKey });
  const result = { verification: null, decisions: [], limitations: [], keyFiles: [], scope: null };
  const isDocOnly = /docs?[- ]only|changes documentation only|documentation and evidence only|no (?:application|Rust\/runtime) code/i.test(body);
  if (looksLikePullValidation(body, isDocOnly)) {
    const validationRun = /Validation actually run|Checks actually run/i.test(body);
    const nativeWindowsClaimed = /(?:Windows Server|Windows 11|native Windows|native MSVC|MSVC\s+[0-9]|cl\.exe)/i.test(body)
      && !/(?:no MSVC execution|compile-only Windows coverage|x86_64-pc-windows-gnu|does not cover|not run on Windows)/i.test(body);
    const platform = nativeWindowsClaimed ? 'windows' : 'linux';
    const parsed = parseVerificationText(body, { roleKey: pull.ownerRoleKey, platform, branch, productKey, title: pull.title, config });
    const limitations = [...parsed.limitations];
    for (const match of body.matchAll(/(?:Not yet claimed|Not run|Known limits remain explicit):\s*([^\n]+)/gi)) {
      for (const part of stripMarkdown(match[1]).split(/,\s*(?=(?:no |the |native |full |interactive |physical |real |macOS)|complete )/)) {
        const cleaned = truncate(part.trim(), 320);
        if (cleaned.length > 12 && !limitations.some((item) => item.toLowerCase() === cleaned.toLowerCase())) limitations.push(cleaned);
      }
    }
    parsed.limitations = limitations.slice(0, 18);
    if (/no MSVC execution at/i.test(body)) parsed.msvcExecutionNotClaimed = true;
    if (/not live VST3 editor evidence|host-independent harness evidence/i.test(body)) parsed.hostIndependentHarness = true;
    result.verification = {
      id: `verification:pull:${pull.number}`,
      ...parsed,
      productKey,
      primaryRevision: parsed.revisions.primaryRevision || pull.headSha || null,
      primaryBranch: parsed.revisions.primaryBranch || branch,
      roleKey: pull.ownerRoleKey || null,
      verificationRoleKey: pull.ownerRoleKey || null,
      occurredAt: pull.updatedAt || pull.createdAt || null,
      source: { type: 'pull_request', id: `pull:${pull.number}`, url: prUrl, pullNumber: pull.number, revision: pull.headSha },
      extractionMethod: 'pull_request_body_validation',
      confidence: 'strongly_inferred',
      scope: isDocOnly ? 'Documentation-only verification; native build and test gates not run.' : parsed.scope,
      isDocOnly,
      body,
    };
    if (isDocOnly) {
      result.verification.result = 'passed';
      result.verification.summary = 'docs-only change verification';
      result.verification.platform = 'docs';
    }
    result.verification.searchText = truncate(body, 20000);
  }
  // Owner decisions in a plan/decision PR body.
  if (/^## Decision/m.test(body) || /Decisions for the owner/i.test(body)) {
    const sections = [];
    if (/^## Decision\s*\n([\s\S]*?)(?=\n## |$)/m.test(body)) sections.push({ kind: 'accepted_directive', text: body.match(/^## Decision\s*\n([\s\S]*?)(?=\n## |$)/m)[1].trim() });
    if (/Decisions for the owner/i.test(body)) {
      const section = body.split(/Decisions for the owner[^\n]*/i).slice(1).join(' ');
      sections.push({ kind: 'owner_decision_request', text: section.split(/\nValidation:/i)[0].trim() });
    }
    for (const [index, section] of sections.entries()) {
      result.decisions.push({
        id: `decision:pull:${pull.number}:${index}`,
        title: section.kind === 'accepted_directive' ? `PR #${pull.number} decision: ${pull.title}` : `Owner decisions requested in PR #${pull.number}`,
        text: truncate(section.text, 4000),
        kind: section.kind,
        status: section.kind === 'accepted_directive' ? 'accepted' : 'requested',
        roleKey: section.kind === 'accepted_directive' ? (pull.ownerRoleKey || humanRoleKey) : humanRoleKey,
        decidedAt: section.kind === 'accepted_directive' ? pull.createdAt : null,
        requestedAt: section.kind === 'owner_decision_request' ? pull.createdAt : null,
        sourceUrl: prUrl,
        sourceId: `pull:${pull.number}`,
        pullNumber: pull.number,
        topics: detectDecisionTopics(section.text, config),
        supersedes: /supersedes|superseding|replaces/i.test(section.text) ? true : null,
        confidence: 'strongly_inferred',
      });
    }
  }
  return result;
}

function looksLikePullValidation(body, isDocOnly) {
  if (/Validation actually run|Checks actually run|Validation actually run on the current pin/i.test(body)) return true;
  if (isDocOnly && /Verification\s*\n[-*]/i.test(body)) return true;
  if (/Validation\s*:/i.test(body) && /(?:passed|OK|PASS)/i.test(body) && /docs?[- ]only|changes documentation/i.test(body)) return true;
  return false;
}

export function detectDecisionTopics(text, config = null) {
  const value = String(text ?? '').toLowerCase();
  const topics = [];
  for (const rule of config?.conventions?.decisionTopics || []) {
    let matched = false;
    for (const pattern of rule.patterns || []) {
      let regex; try { regex = new RegExp(pattern, 'i'); } catch { continue; }
      const match = regex.exec(value);
      if (!match) continue;
      matched = true;
      let requirement = rule.requirement || 'keep';
      for (const rp of rule.requirementPatterns || []) { try { const m = new RegExp(rp, 'i').exec(value.slice(Math.max(0, match.index - 50), match.index)); if (m) { requirement = m[1] || requirement; break; } } catch { /* optional */ } }
      topics.push({ topic: rule.key, value: rule.valueGroup ? (match[rule.valueGroup] ?? rule.value) : (rule.value ?? null), requirement });
      break;
    }
    if (!matched && (rule.includePatterns || []).some((pattern) => { try { return new RegExp(pattern, 'i').test(value); } catch { return false; } })) {
      topics.push({ topic: rule.key, value: rule.includedValue || 'included', requirement: 'include' });
    }
  }
  return topics;
}

export function parsePrBodyVerification(config, pull, context) {
  return parsePullRequestDocument(config, pull, context);
}
