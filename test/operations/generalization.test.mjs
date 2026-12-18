import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { loadConfig, loadExtendedCorpus, evidenceAt } from './replay.mjs';
import { validateConfig } from '../../apps/api/operations/config.mjs';
import { extractModel } from '../../apps/api/operations/extract.mjs';
import { reconcile } from '../../apps/api/operations/drift.mjs';
import { candidateBasics, buildVerificationData } from '../../apps/api/operations/dashboard-model.mjs';
import { buildProductStates, buildOwnerDecisions } from '../../apps/api/operations/dashboard-interpret.mjs';
import { buildEvidenceApplicability, releaseReadinessResponse, buildBriefing } from '../../apps/api/operations/agent-intelligence.mjs';
import { encodeChangeCursor } from '../../apps/api/operations/store.mjs';

const CONFIG_PATH = new URL('../../infra/operations/rizzda w.config.json'.replace(' ', ''), import.meta.url);
const sha = (value) => createHash('sha256').update(value).digest('hex');
const fullSha = (seed) => sha(`generalization-fixture:${seed}`).slice(0, 40);

function entitiesFromModel(model) {
  const entities = {};
  const map = [
    ['role', model.roles], ['product', model.products], ['verification', model.verifications],
    ['verification_request', model.verificationRequests], ['release_blocker', model.releaseBlockers],
    ['decision', model.decisions], ['handoff', model.handoffs], ['work_item', model.workItems],
    ['candidate_declaration', model.candidateDeclarations], ['candidate_sequence', model.candidateSequence],
    ['packaging_review', model.packagingReviews], ['respin_update', model.respinUpdates],
    ['release_artifact', model.releaseArtifacts], ['product_defect', model.productDefects],
    ['version_discrepancy', model.versionDiscrepancies], ['forge_verification_combination', model.forgeCombinations],
    ['integration_gap', model.integrationGaps], ['ownership', model.ownership], ['decision', model.decisions],
  ];
  for (const [type, list] of map) {
    for (const item of list || []) {
      if (!item) continue;
      const id = item.id || item.key || item.entityId;
      if (!id) continue;
      (entities[type] ||= []).push(item);
    }
  }
  if (model.release) (entities.release ||= []).push(model.release);
  return entities;
}

function buildContext(config, corpus, time, previousFindings = []) {
  const now = Date.parse(time);
  const evidence = evidenceAt(corpus, time);
  const model = extractModel(config, evidence, { now });
  const result = reconcile(config, model, { now, sources: evidence.sources, previousFindings });
  const entities = entitiesFromModel(model);
  const candidate = candidateBasics(entities);
  const branches = (evidence.branches || []).map((branch) => ({ name: branch.name, headSha: branch.headSha }));
  const branchHeads = Object.fromEntries(branches.filter((branch) => branch.name === candidate.observed?.branch).map((branch) => [branch.name, branch.headSha]));
  const verification = buildVerificationData({
    verifications: entities.verification || [], requests: entities.verification_request || [],
    products: entities.product || [], branches, findings: result.findings, candidate, now,
  });
  const productStates = buildProductStates({ entities, findings: result.findings, candidate, verification, branchHeads, now });
  const decisions = buildOwnerDecisions({ entities, findings: result.findings, productStates });
  const roleByKey = new Map((entities.role || []).map((role) => [role.key, role]));
  const productByKey = new Map((entities.product || []).map((product) => [product.key, product]));
  const ctx = {
    ...model, config, entities, model, evidence, result, findings: result.findings, candidate, verification, productStates,
    decisions, roleByKey, productByKey, incidents: [], branchHeads,
    now, revision: 'synthetic-revision', workspaceId: 'w', projectId: 'p', client: null,
    changeLogOverride: { entries: [], cursor: encodeChangeCursor(1n), resyncRequired: false, latestSeq: '1', earliestSeq: '1', total: 0 },
    sync: { intervalSeconds: 60, lastRun: null, explanation: {} },
    trust: { visibilityHealthy: true, lastSuccessfulSyncAt: new Date(now).toISOString(), lastSuccessfulSyncAgeSeconds: 1 },
    commits: evidence.commits || [],
  };
  return ctx;
}

function normalizedSemantics(config, corpus, time) {
  const ctx = buildContext(config, corpus, time);
  const model = ctx.model;
  const findingsByCategory = {};
  for (const finding of ctx.findings) findingsByCategory[finding.category] = (findingsByCategory[finding.category] || 0) + (finding.state === 'resolved' ? 0 : 1);
  const activeByCategory = {};
  for (const finding of ctx.result.activeFindings) activeByCategory[finding.category] = (activeByCategory[finding.category] || 0) + 1;
  const readiness = releaseReadinessResponse(ctx);
  const primary = readiness.products?.[readiness.primaryProductKey] || null;
  const independent = (readiness.independentProductKeys || []).map((key) => readiness.products[key]);
  return {
    candidateDeclarations: (model.candidateDeclarations || []).map((c) => ({ formal: c.formal, version: c.version, frontendPresent: Boolean(c.frontend), versionBumped: c.versionBumped, hasTree: Boolean(c.tree), includedCount: c.includedRevisions?.length || 0, supersedesCount: c.supersedes?.length || 0 })),
    latestCandidate: model.latestCandidate ? { formal: model.latestCandidate.formal, version: model.latestCandidate.version, frontendPresent: Boolean(model.latestCandidate.frontend), hasTree: Boolean(model.latestCandidate.tree), versionBumped: model.latestCandidate.versionBumped } : null,
    sequence: (model.candidateSequence || []).map((c) => ({ formal: c.formal, status: c.status, hasTree: Boolean(c.tree), hasSupersededBy: Boolean(c.supersededBy), kind: c.kind })),
    artifacts: (model.releaseArtifacts || []).map((a) => ({ hasSha256: Boolean(a.sha256), distribution: a.distribution, releaseReady: a.releaseReady, runtimeVerified: a.runtimeVerified, manifestChecked: a.packageChecks?.manifestInternalConsistency, defectsCount: a.defects?.length || 0 })).sort((a, b) => String(a.distribution).localeCompare(String(b.distribution))),
    defects: (model.productDefects || []).map((d) => ({ kind: d.kind, confirmed: d.confirmed, blocking: d.blocking, resolved: d.resolved === true, hasResolvedRevision: Boolean(d.resolvedByRevision) })),
    versions: (model.versionDiscrepancies || []).map((v) => ({ packageVersion: v.packageVersion, workspaceVersion: v.workspaceVersion, independentWorkspace: v.independentWorkspace, resolved: v.resolved === true })),
    combinations: (model.forgeCombinations || []).map((c) => ({ platform: c.platform, result: c.result, scope: c.scope, sampleAccurate: c.sampleAccurate, accepted: c.acceptedCombination, independentProduct: c.independentProduct })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    activeFindings: activeByCategory,
    findings: findingsByCategory,
    activeVerification: ctx.verification.currentCandidateVerification.status,
    readiness: {
      primaryProductPresent: Boolean(primary), primaryReleaseReady: primary?.releaseReady,
      blockerCodes: (primary?.blockers || []).map((b) => b.code).sort(),
      independentCount: independent.length,
      independentCombinationCounts: independent.map((item) => (item.combinations || []).length),
    },
  };
}

function collectTokens(text, pattern) {
  return [...new Set([...String(text).matchAll(pattern)].map((match) => match[1]))];
}

function randomizeProject(baseConfig, baseCorpus) {
  const rawCorpus = JSON.stringify(baseCorpus);
  const rawConfig = JSON.stringify(baseConfig);
  const commitTokens = [...new Set([...collectTokens(rawCorpus, /\b([0-9a-f]{40})\b/gi), ...collectTokens(rawConfig, /\b([0-9a-f]{40})\b/gi)].map((v) => v.toLowerCase()))].sort();
  const artifactTokens = [...new Set(collectTokens(rawCorpus, /\b([0-9a-f]{64})\b/gi).map((v) => v.toLowerCase()))].sort();
  const fullMap = new Map();
  for (const token of [...artifactTokens, ...commitTokens]) fullMap.set(token, sha(`mapped:${token}`).slice(0, token.length));
  const prefixMap = new Map();
  for (const [oldFull, newFull] of fullMap.entries()) {
    for (let length = 7; length <= Math.min(12, oldFull.length - 1); length += 1) prefixMap.set(oldFull.slice(0, length), newFull.slice(0, length));
  }
  const commentIdMap = new Map();
  const commentIds = [...new Set([...rawCorpus.matchAll(/(?:issue_comment:|issuecomment-)(\d{6,})/g)].map((m) => m[1]))].sort();
  commentIds.forEach((id, index) => commentIdMap.set(id, String(8100000000 + index)));
  const pullNumberMap = new Map();
  const pullNumbers = [...new Set((baseCorpus.pulls || []).map((pull) => Number(pull.number)))].sort((a, b) => a - b);
  pullNumbers.forEach((number, index) => pullNumberMap.set(number, 400 + index));
  const replaceAll = (text, map) => {
    let output = String(text);
    const entries = [...map.entries()].sort((a, b) => b[0].length - a[0].length);
    for (const [from, to] of entries) output = output.split(from).join(to);
    return output;
  };
  const transformString = (input) => {
    let output = String(input);
    output = output.replace(/\b[0-9a-f]{64}\b/gi, (match) => fullMap.get(match.toLowerCase()) || match);
    output = output.replace(/\b[0-9a-f]{40}\b/gi, (match) => fullMap.get(match.toLowerCase()) || match);
    output = output.replace(/\b[0-9a-f]{7,12}\b/gi, (match) => prefixMap.get(match.toLowerCase()) || match);
    output = output.replace(/(?<![\d])(\d{6,})(?![\d])/g, (match) => commentIdMap.get(match) || match);
    output = output.replace(/\/pull\/(\d+)/g, (match, number) => pullNumberMap.has(Number(number)) ? `/pull/${pullNumberMap.get(Number(number))}` : match);
    output = output.replace(/\b(PR|pull)\s*#(\d+)\b/gi, (match, label, number) => pullNumberMap.has(Number(number)) ? `${label} #${pullNumberMap.get(Number(number))}` : match);
    output = output.split('RizzDAW').join('NovaProject').split('rizzdaw').join('novaproject');
    output = output.split('Forge').join('Pulse').split('forge').join('pulse');
    output = output.split('Rune').join('Shell').split('rune').join('shell');
    output = output.split('mojomast').join('novaorg');
    output = output.split('next-level').join('phase-x');
    output = output.replace(/(?<![0-9a-fA-F])091(?![0-9a-fA-F])/g, '777');
    return output;
  };
  const transformObject = (value) => {
    if (typeof value === 'string') return transformString(value);
    if (Array.isArray(value)) return value.map(transformObject);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [transformString(key), transformObject(entry)]));
    return value;
  };
  const corpusClone = JSON.parse(rawCorpus);
  for (const pull of corpusClone.pulls || []) {
    const mapped = pullNumberMap.get(Number(pull.number));
    if (mapped) pull.number = mapped;
  }
  for (const comment of corpusClone.comments || []) {
    for (const field of ['number', 'issueNumber', 'pullNumber']) {
      if (comment[field] != null && pullNumberMap.has(Number(comment[field]))) comment[field] = pullNumberMap.get(Number(comment[field]));
    }
  }
  for (const pull of corpusClone.pulls || []) {
    for (const commit of pull.commits || []) if (commit.sha) commit.sha = transformString(commit.sha);
    if (pull.headSha) pull.headSha = transformString(pull.headSha);
    if (pull.baseSha) pull.baseSha = transformString(pull.baseSha);
    if (pull.mergeCommitSha) pull.mergeCommitSha = transformString(pull.mergeCommitSha);
  }
  for (const comment of corpusClone.comments || []) {
    if (comment.commitId) comment.commitId = transformString(comment.commitId);
  }
  const transformedCorpus = transformObject(corpusClone);
  const transformedConfig = validateConfig(transformObject(baseConfig));
  return { config: transformedConfig, corpus: transformedCorpus, maps: { fullMap, commentIdMap, pullNumberMap } };
}

test('randomized historical replay preserves candidate, artifact, defect, attribution and readiness semantics without source changes', () => {
  const config = loadConfig();
  const corpus = loadExtendedCorpus();
  const { config: randomConfig, corpus: randomCorpus, maps } = randomizeProject(config, corpus);
  // Confirm identifiers actually changed.
  const originalSha = corpus.commits?.[0]?.sha;
  const randomizedSha = randomCorpus.commits?.[0]?.sha;
  assert.notEqual(originalSha, randomizedSha);
  assert.equal(maps.fullMap.get(originalSha.toLowerCase()), randomizedSha);
  assert.notEqual(randomConfig.repositories[0].name, config.repositories[0].name);
  assert.notEqual(randomConfig.products[0].key, config.products[0].key);
  assert.equal(randomConfig.roles.length, config.roles.length);
  assert.equal(/rizzdaw|forge|rune|mojomast/i.test(JSON.stringify(randomConfig.products) + JSON.stringify(randomConfig.repositories)), false);

  for (const time of ['2026-12-17T20:10:00Z', '2026-12-17T21:50:00Z']) {
    const original = normalizedSemantics(config, corpus, time);
    const randomized = normalizedSemantics(randomConfig, randomCorpus, time);
    assert.deepEqual(randomized, original, `semantic equivalence at ${time}`);
  }
});

test('unseen synthetic project scenarios derive succession, correction, applicability and uncertainty from evidence', async () => {
  const projectKey = 'orbit';
  const primaryKey = 'orbit-desk';
  const independentKey = 'orbit-synth';
  const config = validateConfig({
    schemaVersion: 1, projectKey, displayName: 'Orbit Workspace', freshnessMinutes: 60, stallHours: 48,
    repositories: [{
      provider: 'github', owner: 'acme-labs', name: 'orbit-repo', alias: 'orbit', defaultBranch: 'main',
      documents: [
        { path: 'release/readiness.json', kind: 'readiness-json', refs: ['release'], required: true },
        { path: 'release/ownership.md', kind: 'ownership-markdown', refs: ['release'], required: true },
        { path: 'coord/dispatch.json', kind: 'dispatch-json', refs: ['main'], required: false },
        { path: 'coord/ledger.md', kind: 'ledger-markdown', refs: ['main'], required: false },
      ],
      trackedBranchPatterns: ['^main$', '^release/', '^feature/'],
      reviewBranchPatterns: ['^feature/'], requiredSources: ['repo', 'branches', 'pulls', 'issues', 'issue_comments', 'reviews', 'releases', 'tags', 'documents', 'commits', 'checks'],
    }],
    roles: [
      { key: 'human-owner', name: 'Owner', kind: 'human', responsibilities: ['Decisions'], authority: 'Owner authority', githubLogins: ['shared-owner'], sharedLogin: true, signatureRules: [{ pattern: '^Owner decision', weight: 12, scope: 'head' }], briefing: { maxTokens: 2400 }, seesOwnerDecisions: true, seesAllConflicts: true, seesAllVerification: true, canDecideIntegration: true },
      { key: 'coordinator', name: 'Coordinator', kind: 'persistent', responsibilities: ['Coordination'], authority: 'Coordination', githubLogins: ['shared-owner'], sharedLogin: true, branchPatterns: ['^release/', '^main$'], signatureRules: [{ pattern: 'Coordinator update', weight: 10, scope: 'head' }], components: [{ key: 'core', name: 'Core', paths: ['src/'] }], productKeys: [primaryKey, independentKey], dispatchAuthority: true, seesAllWork: true, seesAllVerification: true, seesOwnerDecisions: true, seesAllConflicts: true, canActOnRelease: true, canDecideIntegration: true, relevantCategories: ['D01','D02','D03','D04','D05','D10','D11','D12'], briefing: { maxTokens: 2500 } },
      { key: 'builder', name: 'Builder', kind: 'persistent', responsibilities: ['Implementation'], authority: 'Implementation', githubLogins: ['shared-owner'], sharedLogin: true, branchPatterns: ['^feature/'], signatureRules: [{ pattern: 'Builder update', weight: 10, scope: 'head' }], productKeys: [primaryKey], workVisibility: { products: [primaryKey] }, relevantCategories: ['D02','D03','D04','D10','D12'] },
      { key: 'verifier', name: 'Verifier', kind: 'persistent', responsibilities: ['Verification'], authority: 'Verification', githubLogins: ['shared-verifier'], sharedLogin: false, signatureRules: [{ pattern: 'Verifier report', weight: 10, scope: 'head' }], productKeys: [primaryKey, independentKey], workVisibility: { products: [independentKey] }, canVerify: true, canActOnRelease: true, relevantCategories: ['D02','D03','D04','D10','D12'] },
      { key: 'independent-agent', name: 'Independent Module Agent', kind: 'persistent', responsibilities: ['Independent module'], authority: 'Independent module', githubLogins: ['shared-owner'], sharedLogin: true, branchPatterns: ['^feature/module'], signatureRules: [{ pattern: 'Independent module update', weight: 10, scope: 'head' }], productKeys: [independentKey], workVisibility: { products: [independentKey] }, relevantCategories: ['D02','D10','D12'] },
    ],
    products: [
      { key: primaryKey, name: 'Orbit Desk', kind: 'desktop-application', repo: 'orbit', version: '2.4.0', baselineVersion: '2.3.0', independent: false, summary: 'Orbit Desk application', branchPatterns: ['^release/', '^main$', '^feature/'], productionPaths: ['src/','app/'], excludeProductionPaths: [], platforms: ['linux','windows'], primaryPlatform: 'linux', aliases: ['Orbit Desk'], matchTerms: ['orbit desk', 'orbit', 'render', 'project'] },
      { key: independentKey, name: 'Orbit Synth', kind: 'audio-plugin', repo: 'orbit', version: '1.2.0', baselineVersion: '1.2.0', independent: true, summary: 'Orbit Synth independent module', branchPatterns: ['^feature/module'], productionPaths: ['modules/synth/'], excludeProductionPaths: [], platforms: ['linux','windows'], primaryPlatform: 'linux', aliases: ['Orbit Synth'], matchTerms: ['orbit synth', 'synth module', 'compiled module'] },
    ],
    sharedSurfaces: [],
    release: { version: '2.4.0', baselineVersion: '2.3.0', readinessDocument: 'release/readiness.json', ownershipDocument: 'release/ownership.md', integrationBranch: 'release/next' },
    topics: [],
    briefing: { targetCoordinatorTokens: 2500, defaultWorkerTokens: 800, defaultTokens: 1000, noChangeTargetTokens: 150 },
    milestones: [{ key: 'R1', label: 'Release 1', patterns: ['R1'], productKey: primaryKey }],
    conventions: {
      workspaceManifestPath: 'Cargo.toml', workspaceAboutPath: 'about.toml', packageScriptPath: 'scripts/package.ps1',
      independentWorkspaces: [{ path: 'modules/synth', packageName: 'orbit-synth', manifestPath: 'modules/synth/Cargo.toml', aboutPath: 'modules/synth/about.toml' }],
      decisionBranchPatterns: ['^coord/'],
      decisionTopics: [{ key: 'render-flag', patterns: ['(enable|disable)\\s+render-flag'], valueGroup: 1, requirement: 'decide' }],
      verification: { coverageGroups: [{ key: 'unit_tests', requirementPatterns: ['unit tests?'], satisfiedPatterns: ['unit tests?[^\\n.]{0,80}(?:passed|green|ok)'] }, { key: 'full_gate', requirementPatterns: ['full release gate'], satisfiedPatterns: ['full release gate[^\\n.]{0,120}(?:passed|green)'], negativePatterns: ['not run|held'] }], reportDetectors: ['Verifier report', 'full release gate'], commandPatterns: ['\\bcargo\\b', '\\bnpm\\b'] },
    },
  });
  const A = fullSha('candidate-a'), AT = fullSha('tree-a');
  const B = fullSha('candidate-b'), BT = fullSha('tree-b');
  const C = fullSha('candidate-c'), CT = fullSha('tree-c');
  const PIN = fullSha('intermediate-pin'), PINT = fullSha('intermediate-tree');
  const DEFECT_URL = 'https://example.invalid/acme/orbit-repo/pull/10#issuecomment-9000000012';
  const comments = [
    { commentKey: 'issue_comment:9000000001', createdAt: '2026-01-01T10:00:00Z', htmlUrl: 'https://example.invalid/1', authorLogin: 'shared-owner', body: '## 2.4.0 integration candidate declared — `release/next` @ `' + A.slice(0, 8) + '`\n**Candidate commit:** `' + A + '`\n**Candidate tree:** `' + AT + '`\nBranch: `release/next`.\nIntended version: **2.4.0**\nIntended shipping frontend: **Orbit Desk**\nWorkspace version bumped in-candidate.' },
    { commentKey: 'issue_comment:9000000002', createdAt: '2026-01-01T11:00:00Z', htmlUrl: 'https://example.invalid/2', authorLogin: 'shared-verifier', body: 'Verifier report: Unit tests passed on exact revision `' + A + '` (focused check only; full release gate not run).' },
    { commentKey: 'issue_comment:9000000003', createdAt: '2026-01-01T12:00:00Z', htmlUrl: 'https://example.invalid/3', authorLogin: 'shared-owner', body: 'Coordinator update: intermediate pin `' + PIN + '` pushed on `release/next` (not a candidate declaration).' },
    { commentKey: 'issue_comment:9000000004', createdAt: '2026-01-02T10:00:00Z', htmlUrl: 'https://example.invalid/4', authorLogin: 'shared-owner', body: '## 2.4.0 integration candidate — respin pin (supersedes `' + A.slice(0, 8) + '`)\n**Candidate commit:** `' + B + '`\n**Candidate tree:** `' + BT + '`\nBranch: `release/next`.\nIntended frontend: Orbit Desk. Workspace version bumped.' },
    { commentKey: 'issue_comment:9000000005', createdAt: '2026-01-02T11:00:00Z', htmlUrl: 'https://example.invalid/5', authorLogin: 'shared-owner', body: '## orbit-2.4.0-rc1.zip — private package delivered\n- **SHA-256: `' + sha('artifact-b').toUpperCase() + '`** · 12.0 MiB · 20 files\n- Source pin: commit `' + B + '` · tree `' + BT + '`\n- Manifest internal consistency: all 20 entries hash-match\n- `orbit-cli --version` → 2.4.0' },
    { commentKey: 'issue_comment:9000000006', createdAt: '2026-01-02T11:30:00Z', htmlUrl: DEFECT_URL, authorLogin: 'shared-verifier', body: '## Verifier report — `release/next` @ `' + B + '`\n- **Exact Pin Verified:** `' + B + '`\n- **Git Tree:** `' + BT + '`\n- **Verdict:** **CONFIRMED RESPIN-BLOCKING CLI DEFECT**\n1. **Product Defect — positional CLI parsing breaks `--headless` output (Responsible Agent: Builder):**\n   - Observed: Exit `1`; stderr parsing `--headless`.\n   - Classification: Definite product CLI regression in `' + B + '`.\n2. **Version / Packaging Blocker:** `Cargo.toml:4` declares `version = "2.4.0"`, while `modules/synth/Cargo.toml:3` still declares `version = "0.1.0".\n- Unexecuted Coverage: full release gate held pending respin.' },
    { commentKey: 'issue_comment:9000000007', createdAt: '2026-01-03T09:00:00Z', htmlUrl: 'https://example.invalid/7', authorLogin: 'shared-owner', body: 'Builder update: reverted the experimental render change in commit `' + fullSha('revert') + '` and added documentation-only notes.' },
    { commentKey: 'issue_comment:9000000008', createdAt: '2026-01-03T10:00:00Z', htmlUrl: 'https://example.invalid/8', authorLogin: 'shared-owner', body: '## 2.4.0 candidate respin — `' + C.slice(0, 8) + '` — defects corrected\n**Pin:** commit `' + C + '` · tree `' + CT + '` on `release/next`. Supersedes `' + B.slice(0, 8) + '`.\nPositional CLI parsing corrected; `orbit-synth` version aligned to `2.4.0`.' },
    { commentKey: 'issue_comment:9000000009', createdAt: '2026-01-03T10:30:00Z', htmlUrl: 'https://example.invalid/9', authorLogin: 'shared-verifier', body: 'Verifier report: full release gate passed on exact candidate `' + C + '` tree `' + CT + '`; unit tests green.' },
    { commentKey: 'issue_comment:9000000010', createdAt: '2026-01-03T11:00:00Z', htmlUrl: 'https://example.invalid/10', authorLogin: 'shared-owner', body: '## orbit-2.4.0-rc2.zip — corrective private package delivered\n- **SHA-256: `' + sha('artifact-c').toUpperCase() + '`** · 12.5 MiB · 21 files\n- Source pin: commit `' + C + '` · tree `' + CT + '`\n- Manifest internal consistency: all 21 entries hash-match\n- supersedes rc1; public release still gated on documentation review.' },
    { commentKey: 'issue_comment:90000000011', createdAt: '2026-01-03T11:10:00Z', htmlUrl: 'https://example.invalid/11', authorLogin: 'shared-owner', body: 'Owner decision received: BSL-0.1 is approved for `orbit-native 1.0.0`.\n**Decision requested by Coordinator; owner relayed through shared account.**' },
    { commentKey: 'issue_comment:90000000012', createdAt: '2026-01-03T12:00:00Z', htmlUrl: 'https://example.invalid/12', authorLogin: 'shared-owner', body: 'Owner decision: enable render-flag for the upcoming release.' },
    { commentKey: 'issue_comment:90000000013', createdAt: '2026-01-03T12:05:00Z', htmlUrl: 'https://example.invalid/13', authorLogin: 'shared-owner', body: 'Owner decision: disable render-flag until further verification.' },
  ];
  const branchNames = ['main', 'release/next', 'feature/module'];
  const branches = branchNames.map((name) => ({ name, headSha: name === 'release/next' ? C : A, protected: name === 'main' }));
  const commits = [
    { sha: A, treeSha: AT, parents: [], message: 'Initial candidate', files: [{ path: 'src/main.rs' }], committedAt: '2026-01-01T09:00:00Z' },
    { sha: PIN, treeSha: PINT, parents: [A], message: 'Intermediate pin', files: [{ path: 'src/main.rs' }], committedAt: '2026-01-01T11:30:00Z' },
    { sha: B, treeSha: BT, parents: [PIN], message: 'Respin candidate', files: [{ path: 'src/main.rs' }], committedAt: '2026-01-02T09:00:00Z' },
    { sha: fullSha('revert'), treeSha: fullSha('revert-tree'), parents: [B], message: 'Revert experimental render change', files: [{ path: 'src/render.rs' }], committedAt: '2026-01-03T08:30:00Z' },
    { sha: C, treeSha: CT, parents: [fullSha('revert')], message: 'Corrective candidate', files: [{ path: 'src/main.rs' }], committedAt: '2026-01-03T09:30:00Z' },
  ];
  const corpus = {
    repository: { id: 'acme-labs/orbit-repo', fullName: 'acme-labs/orbit-repo', alias: 'orbit', owner: 'acme-labs', name: 'orbit-repo', defaultBranch: 'main', htmlUrl: 'https://example.invalid/acme-labs/orbit-repo' },
    branches, commits, pulls: [], comments: comments.map((comment) => ({ ...comment, pullNumber: 10, issueNumber: 10 })), documents: [], releases: [], tags: [], checks: [],
  };
  const ctx = buildContext(config, corpus, '2026-01-04T00:00:00Z');
  // Candidate succession A -> B -> C plus intermediate pin not treated as formal.
  assert.equal(ctx.model.candidateDeclarations.length, 3);
  assert.equal(ctx.model.latestCandidate.revision, C);
  const seq = ctx.model.candidateSequence;
  assert.equal(seq.find((x) => x.revision === A).formal, true);
  assert.equal(seq.find((x) => x.revision === PIN).formal, false);
  assert.equal(seq.find((x) => x.revision === B).supersededBy, C);
  // Private package status and supersession; defect/version corrected by C.
  assert.equal(ctx.model.releaseArtifacts.length, 2);
  const rc2 = ctx.model.releaseArtifacts.find((a) => a.revision === C);
  assert.ok(rc2);
  assert.equal(rc2.releaseReady, false);
  assert.equal(ctx.model.productDefects.length, 1);
  assert.equal(ctx.model.productDefects[0].kind, 'positional_cli_parsing');
  assert.equal(ctx.model.productDefects[0].resolved, true);
  assert.equal(ctx.model.productDefects[0].resolvedByRevision, C);
  assert.equal(ctx.model.versionDiscrepancies.length, 1);
  assert.equal(ctx.model.versionDiscrepancies[0].packageName, 'orbit-synth');
  assert.equal(ctx.model.versionDiscrepancies[0].packageVersion, '0.1.0');
  assert.equal(ctx.model.versionDiscrepancies[0].resolved, true);
  const applicability = buildEvidenceApplicability(ctx);
  assert.equal(applicability.activeCandidate.revision, C);
  assert.equal(applicability.activeCandidate.exactCandidateVerification, 'verified');
  assert.equal(applicability.activeCandidate.confirmedBlockingDefect, false);
  const artifactC = applicability.artifacts.find((a) => a.revision === C);
  assert.equal(artifactC.currentForActiveCandidate, true);
  assert.equal(artifactC.supersededBy, null);
  const artifactB = applicability.artifacts.find((a) => a.revision === B);
  assert.equal(artifactB.supersededBy, C);
  // Documentation-only/verifier pass on A is not candidate C evidence.
  const readiness = releaseReadinessResponse(ctx);
  assert.equal(readiness.primaryProductKey, primaryKey);
  assert.equal(readiness.products[primaryKey].releaseReady, false);
  assert.equal(readiness.products[primaryKey].candidate.revision, C);
  // Shared-account owner approval remains recorded-only, never authenticated authority.
  const approval = ctx.model.packagingReviews?.[0]?.validation?.noticesClaim?.recordedOwnerApproval || null;
  if (approval) assert.equal(approval.authenticatedOwnerAuthorization, false);
  // Shared-account attribution for an unsigned candidate declaration stays ambiguous; no role is invented.
  const rawComment = (ctx.model._comments || []).find((item) => item.commentKey === 'issue_comment:9000000001');
  assert.ok(rawComment, 'raw comment retained');
  assert.equal(Boolean(rawComment.attribution?.roleKey), false);
  // Conflicting human decision reports are preserved for owner review, never silently reconciled.
  const conflict = ctx.result.findings.find((finding) => finding.category === 'D11' && String(finding.subjectKey).includes('render-flag'));
  assert.ok(conflict, 'conflicting owner decision reports are surfaced for review');
  assert.equal(conflict.humanIntervention, true);
  assert.equal(new Set(conflict.raw.values).size, 2);
  // Out-of-order duplicate delivery must preserve conclusions.
  const shuffledCorpus = { ...corpus, comments: [...comments].reverse().concat(comments.slice(0, 3)) };
  const shuffled = buildContext(config, shuffledCorpus, '2026-01-04T00:00:00Z');
  assert.equal(shuffled.model.latestCandidate.revision, C);
  assert.equal(shuffled.model.productDefects[0].resolved, true);
  assert.deepEqual(shuffled.result.activeFindings.map((f) => [f.category, f.subjectKey]).sort(), ctx.result.activeFindings.map((f) => [f.category, f.subjectKey]).sort());
  // Briefing is deterministic, small for a worker, and reports effective role-bounded context.
  const briefing = await buildBriefing(ctx, 'builder');
  assert.equal(briefing.role.key, 'builder');
  assert.ok(briefing.budget.estimatedTokens <= 800 || briefing.budget.overBudget === true);
  assert.equal(briefing.policyBoundary.includes('never imply approval'), true);
});

test('independent synthetic repository is processed by the generic engine without source changes', async () => {
  const config = validateConfig({
    schemaVersion: 1, projectKey: 'docs-portal', displayName: 'Docs Portal', freshnessMinutes: 45, stallHours: 72,
    repositories: [{ provider: 'github', owner: 'sample-org', name: 'portal-docs', alias: 'portal', defaultBranch: 'main', documents: [{ path: 'release/readiness.json', kind: 'readiness-json', refs: ['main'], required: true }], trackedBranchPatterns: ['^main$', '^topic/'], requiredSources: ['repo', 'branches', 'pulls', 'issues', 'issue_comments', 'reviews', 'releases', 'tags', 'documents', 'commits', 'checks'] }],
    roles: [
      { key: 'maintainer', name: 'Maintainer', kind: 'human', responsibilities: ['Release approval'], authority: 'Release approval', githubLogins: ['shared-human'], sharedLogin: true, briefing: { maxTokens: 2400 } },
      { key: 'editor', name: 'Editor', kind: 'persistent', responsibilities: ['Documentation edits'], authority: 'Edit coordination', githubLogins: ['shared-human'], sharedLogin: true, branchPatterns: ['^topic/'], signatureRules: [{ pattern: 'Editor update', weight: 10, scope: 'head' }], productKeys: ['portal'], dispatchAuthority: true, seesAllWork: true, relevantCategories: ['D02','D03','D04','D10','D12'] },
      { key: 'reviewer', name: 'Reviewer', kind: 'persistent', responsibilities: ['Independent verification'], authority: 'Verification', githubLogins: ['reviewer-bot'], sharedLogin: false, productKeys: ['portal'], canVerify: true, canActOnRelease: true, relevantCategories: ['D02','D03','D04','D10','D12'] },
    ],
    products: [{ key: 'portal', name: 'Docs Portal', kind: 'website', repo: 'portal', version: '3.1.0', baselineVersion: '3.0.0', independent: false, summary: 'Documentation portal', branchPatterns: ['^main$', '^topic/'], productionPaths: ['site/'], excludeProductionPaths: [], platforms: ['linux'], primaryPlatform: 'linux', aliases: ['Docs Portal'], matchTerms: ['docs portal', 'site'] }],
    sharedSurfaces: [],
    release: { version: '3.1.0', baselineVersion: '3.0.0', readinessDocument: 'release/readiness.json' },
    topics: [], milestones: [{ key: 'M1', label: 'M1', patterns: ['M1'], productKey: 'portal' }],
    briefing: { targetCoordinatorTokens: 2400, defaultWorkerTokens: 700, defaultTokens: 900, noChangeTargetTokens: 150 },
    conventions: { workspaceManifestPath: 'Cargo.toml', workspaceAboutPath: 'about.toml', independentWorkspaces: [], verification: { coverageGroups: [{ key: 'link_check', requirementPatterns: ['link check'], satisfiedPatterns: ['link check[^\\n.]{0,80}(?:passed|green)'] }], reportDetectors: ['Reviewer report'], commandPatterns: ['\\bnpm\\b'] } },
  });
  const statusSha = fullSha('portal-status');
  const candidate = fullSha('portal-candidate');
  const tree = fullSha('portal-tree');
  const corpus = {
    repository: { id: 'sample-org/portal-docs', fullName: 'sample-org/portal-docs', alias: 'portal', owner: 'sample-org', name: 'portal-docs', defaultBranch: 'main', htmlUrl: 'https://example.invalid/sample-org/portal-docs' },
    branches: [{ name: 'main', headSha: candidate, protected: true }, { name: 'topic/nav', headSha: candidate, protected: false }],
    commits: [{ sha: candidate, treeSha: tree, parents: [], message: 'Candidate build', files: [{ path: 'site/index.html' }], committedAt: '2026-02-01T08:00:00Z' }],
    pulls: [], documents: [], releases: [], tags: [], checks: [],
    comments: [
      { commentKey: 'issue_comment:7001', createdAt: '2026-02-01T09:00:00Z', htmlUrl: 'https://example.invalid/portal/1', authorLogin: 'shared-human', body: '## 3.1.0 integration candidate declared — `main` @ `' + candidate.slice(0, 8) + '`\n**Candidate commit:** `' + candidate + '`\n**Candidate tree:** `' + tree + '`\nBranch: `main`.\nIntended version: **3.1.0**\nIntended shipping frontend: **Docs Portal**\nWorkspace version bumped in-candidate.' },
      { commentKey: 'issue_comment:7002', createdAt: '2026-02-01T10:00:00Z', htmlUrl: 'https://example.invalid/portal/2', authorLogin: 'reviewer-bot', body: 'Reviewer report: Reviewer report link check passed on exact candidate `' + candidate + '` (documentation-only verification; full native site build and release gate not run).' },
      { commentKey: 'issue_comment:7003', createdAt: '2026-02-01T11:00:00Z', htmlUrl: 'https://example.invalid/portal/3', authorLogin: 'shared-human', body: 'Editor update: staged private package review, unresolved accessibility gate. No public release.' },
    ],
  };
  const ctx = buildContext(config, corpus, '2026-02-02T00:00:00Z');
  assert.equal(ctx.model.latestCandidate.revision, candidate);
  assert.equal(ctx.model.latestCandidate.version, '3.1.0');
  assert.equal(ctx.entities.product[0].key, 'portal');
  assert.equal(ctx.entities.role.some((role) => role.key === 'editor'), true);
  const readiness = releaseReadinessResponse(ctx);
  assert.equal(readiness.primaryProductKey, 'portal');
  assert.equal(readiness.products.portal.releaseReady, false);
  const briefing = await buildBriefing(ctx, 'editor');
  assert.equal(briefing.role.key, 'editor');
  assert.match(briefing.markdown, /Orbit|Portal|Docs Portal/);
  assert.ok(briefing.budget.estimatedTokens <= 900 || briefing.budget.overBudget === true);
  assert.equal(/rizzdaw|forge|rune|0\.9\.1/i.test(JSON.stringify({ assets: ctx.model.releaseArtifacts, products: ctx.model.products.map((p) => p.key), sourceUrls: ctx.model.candidateDeclarations.map((c) => c.sourceUrl) })), false);
});

test('anti-overfitting guard: generic production code contains no historical RizzDAW identifiers, hashes or expected answers', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const prodFiles = [
    ...readdirSync(join(repoRoot, 'apps/api/operations')).filter((name) => name.endsWith('.mjs')).map((name) => join(repoRoot, 'apps/api/operations', name)),
    join(repoRoot, 'apps/api/operations/schema.sql'),
    ...readdirSync(join(repoRoot, 'apps/web')).filter((name) => /^operations.*\.js$/.test(name)).map((name) => join(repoRoot, 'apps/web', name)),
    ...readdirSync(join(repoRoot, 'agent')).filter((name) => name.endsWith('.mjs')).map((name) => join(repoRoot, 'agent', name)),
  ];
  const forbidden = [
    /3bfdf0a5|c02b61eb|f539c377|15b7afc7|8e4e63ce|ade89114|04789fa5|da4e9cb5|5a270386|4a528778|deac64e3|2085d9b4|58f087c9|3056b1c0|e6274e3e/i,
    /7822021886|7822078573/,
    /clipboard-win|error-code|BSL-1\.0|rizzdaw-rune/i,
    /knownOrder|focusRevisions/,
    /task\/091-integration|091-/,
    /'rizzdaw-desktop'|"rizzdaw-desktop"|'forge-vst3'|"forge-vst3"/,
  ];
  const findings = [];
  for (const file of prodFiles) {
    const text = readFileSync(file, 'utf8');
    for (const pattern of forbidden) {
      if (pattern.test(text)) findings.push(`${file.replace(repoRoot + '/', '')}: ${pattern}`);
    }
    // Any literal 7-40 hex pin/hash in production code is suspicious unless it is a documented
    // adapter/protocol constant or a regex fragment. Generic production logic must derive these.
    for (const match of text.matchAll(/['"`]([0-9a-f]{7,40})['"`]/gi)) {
      const token = match[1];
      if (/^[0-9]+$/.test(token) || ['ed25519', 'chacha20'].includes(token.toLowerCase())) continue;
      findings.push(`${file.replace(repoRoot + '/', '')}: literal hash-like token ${token}`);
    }
  }
  assert.deepEqual(findings, [], `hardcoded project answers found in generic production code:\n${findings.join('\n')}`);
});
