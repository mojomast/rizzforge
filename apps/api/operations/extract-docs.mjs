// Deterministic extraction from versioned planning and coordination documents.
// Documents are untrusted data; parsers only extract structured facts and links.

import { ownerRoleKey, productMap } from './config.mjs';
import {
  createShaResolver, extractFullShas, extractRequestsFromText, firstLine, normalizeText,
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
  const release = {
    version: data.release.version || null,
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
      if (last.length >= 8 && haystack.includes(last.replace(/^091-/, ''))) return branch;
    }
    return null;
  };
  const productFor = (item, defaultProduct) => {
    const id = String(item.id || '');
    const owner = mapOwnerRole(config, item.owner);
    if (owner === 'forge-plugin' || /^forge-|^defect-forge|forge-msvc|forge-vst3|forge_vst3/i.test(id)) return 'forge-vst3';
    return defaultProduct;
  };

  const releaseBlockers = (data.release_blockers || []).map((item) => {
    const productKey = productFor(item, 'rizzdaw-desktop');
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
    const productKey = productFor(item, 'rizzdaw-desktop');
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
    productKey: productFor(item, 'rizzdaw-desktop'),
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

  const forge = data.forge_vst3_distribution || null;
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
      productKey: 'forge-vst3',
      docId: doc.entityId,
      docUrl,
      docPath: doc.path,
      docRef: doc.ref,
      docRefSha: doc.refSha,
      docGeneratedAt: generatedAt,
      linkedBranch: linked?.name || null,
      primaryRevision: revisions[0] || linked?.headSha || null,
      revisions,
      sourceId: `readiness:forge_requirement:${item.id}`,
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
    productKey: /forge/i.test(item.id || '') ? 'forge-vst3' : 'rizzdaw-desktop',
  }));

  const sourceInputs = (data.source_inputs || []).map((item) => {
    const match = /^([^·]+?)\s*·\s*([0-9a-f]{7,40})\s*$/i.exec(String(item.branch_revision || '').trim());
    const branch = match ? match[1].trim() : null;
    const revision = match ? (resolver.resolve(match[2]) || match[2].toLowerCase()) : null;
    const productKey = /forge/i.test(`${item.id} ${item.title}`) ? 'forge-vst3' : 'rizzdaw-desktop';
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
    productKey: 'rizzdaw-desktop',
  }));

  const product = {
    key: 'rizzdaw-desktop',
    name: 'RizzDAW Desktop',
    kind: 'desktop-application',
    independent: false,
    version: release.version,
    baselineVersion: release.baselineVersion,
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
      reason: item.reason || null, evidence: evidenceList(item.evidence), productKey: productFor(item, 'rizzdaw-desktop'),
    })),
    knownDefects,
  };

  const forgeProduct = {
    key: 'forge-vst3',
    name: 'Forge VST3',
    kind: 'audio-plugin',
    independent: true,
    version: '0.1.0',
    baselineVersion: '0.1.0',
    candidateRevision: null,
    candidateTree: null,
    readinessStatus: forge?.status || 'unknown',
    releaseDependency: forge?.release_dependency === true,
    generatedAt,
    docUrl,
    requirements: forgeRequirements,
    artifacts: [],
    sourceInputs: sourceInputs.filter((item) => item.productKey === 'forge-vst3'),
    knownDefects: knownDefects.filter((item) => item.productKey === 'forge-vst3'),
  };

  return { release, releaseBlockers, verificationRequests, knownDefects, forgeRequirements, artifacts, sourceInputs, pins, ownership, products: [product, forgeProduct], error: null };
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
          ownerRoleKey: 'linux-coordinator',
          sourceUrl: docUrl, docRefSha: doc.refSha,
        });
      }
    }
  }
  const textPins = [];
  const textPinPatterns = [
    /`task\/forge-plugin`\s*(?:at|@)?\s*`?([0-9a-f]{7,40})`?/gi,
    /\[Plugin runtime and adapter\][^\n]*?`([0-9a-f]{7,40})`/gi,
  ];
  for (const regex of textPinPatterns) {
    for (const match of value.matchAll(regex)) {
      const sha = resolver.resolve(match[1]);
      if (sha && !textPins.includes(sha)) textPins.push(sha);
    }
  }
  const noRcSelected = /\bNo RC selected\b/i.test(value);
  const acknowledged = /All six roles acknowledged/i.test(value) || /All six roles acknowledged/i.test(value);
  const openGpu = [...value.matchAll(/\[([^\]]*seven Windows GPU differences[^\]]*)\]/gi)].map((m) => m[1]);
  const pinsOut = pins.map((pin) => ({ ...pin }));
  // Keep active textual current pins separate so historical baselines above remain valid.
  const activePluginPins = baselineRows.filter((pin) => !pin.historical && /plugin|forge/i.test(pin.label));
  return {
    pins: pinsOut,
    activePins: [...activePluginPins, ...textPins.map((sha) => ({
      docPath: doc.path, docRef: doc.ref, docRefSha: doc.refSha, docUrl,
      docGeneratedAt: doc.refHeadCommittedAt || doc.observedAt || null,
      label: 'Plugin runtime and adapter (ownership map)', branch: 'task/forge-plugin', revision: sha,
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
    if (path.endsWith('091-readiness.json')) {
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
    } else if (path.endsWith('091-ownership.md')) {
      const parsed = parseOwnershipDocument(config, contextDoc, { repository, resolver, model });
      fragments.ownership = parsed;
      ownership.push(...parsed.ownership);
      tempWorkers.push(...parsed.temporaryWorkers);
      pins.push(...parsed.pins, ...parsed.activePins);
      if (parsed.release) fragments.release = parsed.release;
    } else if (path.endsWith('dispatch.json')) {
      try {
        const data = JSON.parse(doc.content);
        const cards = Array.isArray(data.cards) ? data.cards : [];
        fragments.dispatch = { ...data, cards, docUrl: resolveDocUrl(repository, doc), docRef: doc.ref, docRefSha: doc.refSha, sourceId: docEntityId };
      } catch { parseErrors.push({ path, error: 'dispatch_json_invalid' }); }
    } else if (path.endsWith('ledger.md')) {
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
        for (const row of block.rows) {
          const card = stripMarkdown(row.cells[cardI]).replace(/\s+/g, '');
          if (!/^[A-Z]+\d+$/.test(card)) continue;
          const stateText = stripMarkdown(row.cells[stateI]).toLowerCase();
          const stateMatch = /\b(accepted|review|active|blocked|deferred|superseded|cancelled|canceled)\b/.exec(stateText);
          if (!stateMatch) continue;
          const scope = scopeI >= 0 ? row.cells[scopeI] : '';
          const urlMatch = /\((https?:\/\/[^)]+)\)/.exec(scope) || /(https?:\/\/[^\s)]+)/.exec(scope);
          rows.push({
            card, state: stateMatch[1], task: taskI >= 0 ? stripMarkdown(row.cells[taskI]) : null,
            builder: builderI >= 0 ? stripMarkdown(row.cells[builderI]) : null,
            reviewer: reviewI >= 0 ? stripMarkdown(row.cells[reviewI]) : null,
            scope: stripMarkdown(scope), evidenceUrl: urlMatch ? urlMatch[1] : null,
            line: row.line,
          });
        }
      }
      fragments.ledger = { rows, docUrl: resolveDocUrl(repository, doc), docRef: doc.ref, docRefSha: doc.refSha, sourceId: docEntityId };
    } else if (path.endsWith('forge-consumers.md')) {
      const requirements = [...doc.content.matchAll(/require(?:\s+all)?\s+(\d+)\s+named\s+(?:Linux\s+)?plugin\s+tests/gi)].map((m) => ({ tests: Number(m[1]), text: truncate(stripMarkdown(m[0]), 160) }));
      fragments.forgeGate = { docUrl: resolveDocUrl(repository, doc), docRef: doc.ref, docRefSha: doc.refSha, requirements, text: doc.content, sourceId: docEntityId };
    }
  }
  return {
    documentEntities, releaseBlockers, verificationRequests, knownDefects, forgeRequirements, sourceInputs, artifacts, products,
    pins, ownership, tempWorkers, fragments, parseErrors, authoritativeDocs: Object.fromEntries([...authoritative.entries()].map(([path, doc]) => [path, doc])),
  };
}

export function parsePullRequestDocument(config, pull, { repository, resolver, model }) {
  const body = normalizeText(pull.body);
  const prUrl = pull.htmlUrl || `${repository.htmlUrl}/pull/${pull.number}`;
  const branch = pull.headRef;
  const productKey = (() => {
    if (/release-engineering|release readiness/i.test(`${branch} ${pull.title}`)) return 'rizzdaw-desktop';
    if (/forge-shared-ui|shared forge|forge editor/i.test(`${branch} ${pull.title}`)) return 'forge-vst3';
    if (/forge-plugin|Forge VST3 adapter/i.test(`${branch} ${pull.title}`)) return 'forge-vst3';
    return 'rizzdaw-desktop';
  })();
  const result = { verification: null, decisions: [], limitations: [], keyFiles: [], scope: null };
  const isDocOnly = /docs?[- ]only|changes documentation only|documentation and evidence only|no (?:application|Rust\/runtime) code/i.test(body);
  if (looksLikePullValidation(body, isDocOnly)) {
    const platform = /Validation actually run|Checks actually run/i.test(body)
      ? (/Forge VST3 adapter|forge-vst3|plugins\/forge-vst3|pluginval|FORGE_PLUGINVAL/i.test(body) ? 'linux' : 'linux')
      : (/Windows|MSVC/i.test(body) ? 'windows' : 'linux');
    const parsed = parseVerificationText(body, { roleKey: pull.ownerRoleKey, platform, branch, productKey, title: pull.title });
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
        roleKey: section.kind === 'accepted_directive' ? (pull.ownerRoleKey || 'human-owner') : 'human-owner',
        decidedAt: section.kind === 'accepted_directive' ? pull.createdAt : null,
        requestedAt: section.kind === 'owner_decision_request' ? pull.createdAt : null,
        sourceUrl: prUrl,
        sourceId: `pull:${pull.number}`,
        pullNumber: pull.number,
        topics: detectDecisionTopics(section.text),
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

export function detectDecisionTopics(text) {
  const value = String(text ?? '').toLowerCase();
  const topics = [];
  const budget = /(?:keep|retain|raise|lower|set)\s+(?:the\s+)?(?:whole[- ]window\s+)?(\d+)[- ]stop/.exec(value) || /(\d+)[- ]stop\b/.exec(value);
  if (budget) {
    const verb = /(raise|lower|increase|decrease)/.exec(value.slice(Math.max(0, value.indexOf(budget[0]) - 40), value.indexOf(budget[0]))) ;
    topics.push({ topic: 'focus-budget-stops', value: `${budget[1]}`, requirement: verb ? verb[1] : 'keep' });
  }
  if (/\bdefer\b[^\n.]{0,80}genre/i.test(value) || /genre packs?[^\n.]{0,40}defer/i.test(value)) topics.push({ topic: 'additional-genre-packs', value: 'deferred' });
  else if (/\b(?:include|ship|implement)\b[^\n.]{0,60}genre packs?/i.test(value)) topics.push({ topic: 'additional-genre-packs', value: 'included' });
  if (/^\s*assign\b[^\n.]{0,120}windows verification/i.test(value) || /windows verification[^\n.]{0,80}(?:queue|msvc)/i.test(value)) topics.push({ topic: 'windows-verification-assignment', value: 'dedicated-devin-windows-vm' });
  return topics;
}

export function parsePrBodyVerification(config, pull, context) {
  return parsePullRequestDocument(config, pull, context);
}
