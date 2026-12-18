import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {validateConfig} from '../../apps/api/operations/config.mjs';
import {extractModel} from '../../apps/api/operations/extract.mjs';
import {reconcile} from '../../apps/api/operations/drift.mjs';
import {candidateBasics, buildVerificationData} from '../../apps/api/operations/dashboard-model.mjs';
import {buildProductStates, buildOwnerDecisions} from '../../apps/api/operations/dashboard-interpret.mjs';
import {releaseReadinessResponse} from '../../apps/api/operations/agent-intelligence.mjs';
import {
  buildHydrationProjection, selectionPreview, reconcileHydration, adoptionArtifactId, observedItemDigest,
  OBSERVED_BOARD_COLUMNS, HYDRATION_SCHEMA_VERSION,
} from '../../apps/api/operations/hydration.mjs';
import {loadConfig, loadExtendedCorpus, evidenceAt, freshSources} from './replay.mjs';

function entitiesFromModel(model) {
  const map = [
    ['role', model.roles], ['identity_link', model.identityLinks], ['temp_worker', model.tempWorkers],
    ['ambiguity', model.ambiguities], ['assignment', model.assignments], ['ownership', model.ownership],
    ['product', model.products], ['milestone', model.milestones], ['work_item', model.workItems],
    ['verification', model.verifications], ['verification_request', model.verificationRequests],
    ['release_blocker', model.releaseBlockers], ['decision', model.decisions], ['handoff', model.handoffs],
    ['acknowledgement', model.acknowledgements], ['status_report', model.statusReports], ['claim', model.claims],
    ['release', model.release ? [model.release] : []], ['pin', model.pins], ['document', model.documents],
    ['reporting_defect', model.reportingDefects], ['reporting_resolution', model.reportingResolutions],
    ['candidate_declaration', model.candidateDeclarations], ['candidate_gate_finding', model.candidateGateFindings],
    ['integration_gap', model.integrationGaps], ['packaging_review', model.packagingReviews],
    ['candidate_sequence', model.candidateSequence], ['release_artifact', model.releaseArtifacts],
    ['product_defect', model.productDefects], ['version_discrepancy', model.versionDiscrepancies],
    ['forge_verification_combination', model.forgeCombinations], ['respin_update', model.respinUpdates],
  ];
  const entities = {};
  for (const [type, list] of map) for (const item of list || []) {
    if (!item) continue;
    const id = item.id || item.key || item.entityId;
    if (!id) continue;
    (entities[type] ||= []).push(item);
  }
  return entities;
}
function contextFromModel({config, model, findings, now, revision = 'fixture-revision', branches = []}) {
  const entities = entitiesFromModel(model);
  const candidate = candidateBasics(entities);
  const verification = buildVerificationData({verifications: entities.verification || [], requests: entities.verification_request || [], products: entities.product || [], branches, findings, candidate, now});
  const productStates = buildProductStates({entities, findings, candidate, verification, branchHeads: {}, now});
  const decisions = buildOwnerDecisions({entities, findings, productStates});
  const ctx = {
    ...model, config, entities, model, findings, candidate, verification, productStates, decisions,
    roleByKey: new Map((entities.role || []).map(r => [r.key, r])),
    productByKey: new Map((entities.product || []).map(p => [p.key, p])), incidents: [], branches,
    commits: [], pullRequests: [], now, revision, workspaceId: 'ws-hydration', projectId: 'proj-hydration',
    snapshot: {revision, lastReconciledAt: new Date(now).toISOString(), summary: {generatedAt: new Date(now).toISOString()}},
    lastSync: new Date(now).toISOString(), configured: true,
  };
  ctx.releaseReadiness = releaseReadinessResponse(ctx);
  return ctx;
}

function fixtureContext() {
  const config = loadConfig();
  const corpus = loadExtendedCorpus();
  const time = (corpus.documents || []).flatMap(d => [d.sourceTimestamp, d.committedAt, d.observedAt]).filter(Boolean).sort().at(-1);
  const now = Date.parse(time);
  const evidence = evidenceAt(corpus, time);
  const model = extractModel(config, evidence, {now});
  const result = reconcile(config, model, {now, sources: evidence.sources, previousFindings: []});
  const branches = (evidence.branches || []).map(b => ({name: b.name, headSha: b.headSha}));
  return contextFromModel({config, model, findings: result.findings, now, revision: 'replay-rev', branches});
}

function syntheticConfig() {
  return validateConfig({
    schemaVersion: 1, projectKey: 'atlas-hydration', displayName: 'Atlas Synthetic Project',
    description: 'An independent synthetic repository for hydration generalization.',
    repositories: [{provider: 'github', owner: 'example', name: 'atlas', alias: 'atlas', defaultBranch: 'main'}],
    roles: [
      {key: 'lead', name: 'Lead Engineer', kind: 'persistent', responsibilities: ['Architecture'], productKeys: ['atlas-app'], components: [{key: 'core', name: 'Core runtime', paths: ['src/core/']}]},
      {key: 'verifier', name: 'Verifier', kind: 'persistent', responsibilities: ['Verification'], productKeys: ['atlas-app']},
      {key: 'operator', name: 'Operator', kind: 'human', responsibilities: ['Owner review']},
    ],
    products: [{key: 'atlas-app', name: 'Atlas Application', kind: 'desktop-application', aliases: ['Atlas'], productionPaths: ['src/']}],
    sharedSurfaces: [{key: 'atlas-shared', name: 'Atlas shared runtime', paths: ['src/shared/'], relatedProducts: ['atlas-app'], gateDocument: 'docs/shared.md'}],
    milestones: [{key: 'M1', label: 'M1 · Foundation', patterns: ['M1'], productKey: 'atlas-app'}],
    architecture: {
      components: [
        {key: 'core', name: 'Core runtime', kind: 'runtime', layer: 1, productKeys: ['atlas-app'], paths: ['src/core/'], summary: 'Core services', evidence: {path: 'docs/shared.md'}},
        {key: 'atlas-shared', name: 'Atlas shared runtime', kind: 'shared_technology', layer: 2, productKeys: ['atlas-app'], paths: ['src/shared/']},
      ],
      relationships: [{from: 'atlas-app', to: 'core', type: 'uses', label: 'uses core runtime', evidence: {path: 'docs/shared.md'}}],
    },
  });
}
function baseSyntheticEntities(overrides = {}) {
  const document = {id: 'doc:docs/shared.md@main@abc', path: 'docs/shared.md', ref: 'main', refSha: 'a'.repeat(40), sourceUrl: 'https://github.com/example/atlas/blob/abc/docs/shared.md', observedAt: '2026-01-02T00:00:00.000Z', confidence: 'confirmed'};
  const product = {key: 'atlas-app', name: 'Atlas Application', kind: 'desktop-application', summary: 'Atlas product', version: '1.2.0', platforms: ['linux'], sourceUrl: document.sourceUrl, confidence: 'confirmed', observedAt: '2026-01-02T00:00:00.000Z'};
  const roles = [
    {id: 'role:lead', key: 'lead', name: 'Lead Engineer', kind: 'persistent', authority: 'Architecture', responsibilities: ['Architecture'], productKeys: ['atlas-app'], confidence: 'confirmed', observedAt: '2026-01-02T00:00:00.000Z'},
    {id: 'role:verifier', key: 'verifier', name: 'Verifier', kind: 'persistent', authority: 'Verification', responsibilities: ['Verification'], productKeys: ['atlas-app'], confidence: 'confirmed', observedAt: '2026-01-02T00:00:00.000Z'},
  ];
  const workItems = [
    {id: 'card:T1', cardId: 'T1', kind: 'work_package', title: 'Foundation task', summary: 'Build foundation', state: 'active', productKey: 'atlas-app', milestone: 'M1', ownerRoleKey: 'lead', requires: [], sourceRef: 'b'.repeat(40), sourceUrl: 'https://github.com/example/atlas/issues/1', confidence: 'confirmed', lastObservedAt: '2026-01-02T00:00:00.000Z'},
    {id: 'card:T2', cardId: 'T2', kind: 'work_package', title: 'Dependent task', summary: 'Waits on T1', state: 'planned', productKey: 'atlas-app', milestone: 'M1', ownerRoleKey: 'verifier', requires: ['T1'], sourceUrl: 'https://github.com/example/atlas/issues/2', confidence: 'confirmed'},
    {id: 'card:T0', cardId: 'T0', kind: 'work_package', title: 'Old superseded task', summary: 'Superseded', state: 'superseded', productKey: 'atlas-app', milestone: 'M1', requires: ['MISSING'], confidence: 'tentative'},
  ];
  const entities = {
    document: [document], product: [product], role: roles, work_item: workItems,
    milestone: [{id: 'milestone:M1', key: 'M1', title: 'M1 · Foundation', productKey: 'atlas-app', total: 3, active: 1, review: 0, blocked: 0, planned: 1, accepted: 0, deferred: 0, remaining: 3, progressPct: 0, confidence: 'confirmed'}],
    ownership: [{id: 'ownership:lead:core', roleKey: 'lead', componentKey: 'core', component: 'Core runtime', productKey: 'atlas-app', paths: ['src/core/'], confidence: 'strongly_inferred'}],
    assignment: [{id: 'assignment:lead', roleKey: 'lead', title: 'PR #4: Foundation', branch: 'task/foundation', state: 'open pull request', revision: 'c'.repeat(40), confidence: 'strongly_inferred', observedAt: '2026-01-02T00:00:00.000Z', sourceUrl: 'https://github.com/example/atlas/pull/4'}],
    verification_request: [{id: 'verify:T1', title: 'Verify T1 foundation on Linux', requirementId: 'T1', status: 'pending', productKey: 'atlas-app', targetRoleKey: 'verifier', evidence: [], source: {url: 'https://github.com/example/atlas/issues/1'}}],
    verification: [{id: 'verification:1', title: 'Full gate for T1', result: 'passed', platform: 'linux', productKey: 'atlas-app', primaryRevision: 'b'.repeat(40), occurredAt: '2026-01-01T00:00:00.000Z', confidence: 'confirmed'}],
    release_blocker: [{id: 'blocker:docs', key: 'blocker:docs', title: 'Docs incomplete', impact: 'Release needs docs', status: 'open', productKey: 'atlas-app', ownerRoleKey: 'lead', confidence: 'confirmed'}],
    release_artifact: [],
    decision: [{id: 'decision:1', title: 'Use deterministic hydration', text: 'Adopt deterministic projection.', status: 'accepted', kind: 'accepted_directive', roleKey: 'operator', decidedAt: '2026-01-01T00:00:00.000Z', sourceUrl: 'https://github.com/example/atlas/issues/9'}],
    candidate_declaration: [{id: 'candidate:1', revision: 'd'.repeat(40), tree: 'e'.repeat(40), branch: 'main', version: '1.2.0', declaredAt: '2026-01-02T00:00:00.000Z', sourceUrl: 'https://github.com/example/atlas/issues/10', confidence: 'confirmed', formal: true}],
    release: [{version: '1.2.0', status: 'in_progress', candidateSourceRevision: 'd'.repeat(40), candidateTree: 'e'.repeat(40), docUrl: document.sourceUrl, generatedAt: '2026-01-02T00:00:00.000Z'}],
    ...overrides,
  };
  return entities;
}
function syntheticContext({entities = baseSyntheticEntities(), findings = [], now = Date.parse('2026-01-02T00:00:00.000Z'), revision = 'synthetic-rev'} = {}) {
  const config = syntheticConfig();
  const products = entities.product || [];
  const candidate = candidateBasics(entities);
  const verification = buildVerificationData({verifications: entities.verification || [], requests: entities.verification_request || [], products, branches: [], findings, candidate, now});
  const productStates = buildProductStates({entities, findings, candidate, verification, branchHeads: {}, now});
  const decisions = buildOwnerDecisions({entities, findings, productStates});
  const ctx = {
    config, entities, findings, candidate, verification, productStates, decisions,
    roleByKey: new Map((entities.role || []).map(r => [r.key, r])),
    productByKey: new Map(products.map(p => [p.key, p])), incidents: [], branches: [], commits: [],
    pullRequests: [{number: 4, title: 'PR #4: Foundation for T1', state: 'open', headRef: 'task/foundation', headSha: 'c'.repeat(40), url: 'https://github.com/example/atlas/pull/4', observedAt: new Date(now).toISOString()}],
    now, revision, workspaceId: 'ws-synthetic', projectId: 'proj-synthetic',
    snapshot: {revision, lastReconciledAt: new Date(now).toISOString(), summary: {generatedAt: new Date(now).toISOString()}},
    lastSync: new Date(now).toISOString(), configured: true,
  };
  ctx.releaseReadiness = releaseReadinessResponse(ctx);
  return ctx;
}

test('hydration projection is deterministic, idempotent and evidence-based on historical replay', () => {
  const ctx = fixtureContext();
  const first = buildHydrationProjection(ctx);
  const second = buildHydrationProjection({...ctx});
  assert.equal(first.digest, second.digest);
  assert.equal(first.digest, buildHydrationProjection(ctx).digest);
  assert.equal(first.data.schemaVersion, HYDRATION_SCHEMA_VERSION);
  assert.ok(first.data.products.length >= 2);
  assert.ok(first.data.components.length >= 10);
  assert.ok(first.data.milestones.length >= 3);
  assert.ok(first.data.workPackages.length >= 30);
  assert.ok(first.data.activeAssignments.length >= 1);
  assert.ok(first.data.verificationOutcomes.length > 0);
  assert.ok(first.data.verificationRequests.length > 0);
  assert.ok(first.data.releaseCandidates.length > 0);
  assert.ok(first.data.releaseCandidates.some(c => c.superseded === true), 'superseded candidates remain visible as historical evidence');
  assert.ok(first.data.releaseCandidates.some(c => c.isActiveCandidate === true), 'active candidate is distinguished from superseded candidates');
  assert.deepEqual(Object.keys(first.data.mapPerspectives), ['architecture', 'roadmap', 'dependencies', 'ownership', 'release']);
  assert.equal(first.data.sketchCanvases.length, 5);
  assert.ok(first.data.proposedSpecification.items.length > 20);
  assert.equal(first.data.proposedSpecification.approved, false);
  assert.equal(first.data.proposedSpecification.ownerApproved, false);
  assert.equal(first.data.observedBoard.readOnly, true);
  assert.equal(first.data.observedBoard.executable, false);
  assert.deepEqual(first.data.observedBoard.columns.map(c => c.title), OBSERVED_BOARD_COLUMNS.map(c => c.title));
  // Stable IDs across repeated builds and renamed titles.
  const idById = new Map(first.data.workPackages.map(w => [w.key, w.id]));
  const synthetic = syntheticContext();
  const s1 = buildHydrationProjection(synthetic);
  const renamedSynthetic = syntheticContext({entities: structuredClone(synthetic.entities)});
  renamedSynthetic.entities.work_item[0].title = 'Renamed foundation task';
  const s2 = buildHydrationProjection(renamedSynthetic);
  assert.equal(s1.data.workPackages.find(w => w.cardId === 'T1').id, s2.data.workPackages.find(w => w.cardId === 'T1').id);
  assert.ok(idById.size > 0);
});

test('independent synthetic project hydrates products, components, roadmap, board, maps, sketches and proposed specification', () => {
  const built = buildHydrationProjection(syntheticContext());
  const data = built.data;
  assert.equal(data.products.length, 1);
  assert.equal(data.products[0].name, 'Atlas Application');
  assert.ok(data.components.some(c => c.key === 'core' && c.name === 'Core runtime'));
  assert.ok(data.components.some(c => c.key === 'atlas-shared'));
  assert.deepEqual(data.milestones.map(m => m.key), ['M1']);
  assert.equal(data.workPackages.length, 3);
  const work = data.workPackages.find(w => w.cardId === 'T1');
  assert.equal(work.column, 'in_progress');
  assert.equal(work.responsibleRoleKey, 'lead');
  assert.equal(work.branch, 'task/foundation');
  assert.equal(work.productKey, 'atlas-app');
  assert.equal(work.milestoneKey, 'M1');
  assert.equal(work.verificationStatus, 'pending');
  assert.ok(work.linkedPullRequests.some(pr => pr.number === 4));
  const dependent = data.workPackages.find(w => w.cardId === 'T2');
  assert.equal(dependent.column, 'blocked'); // unresolved active prerequisite keeps dependent work out of Ready
  assert.ok(dependent.blockingReason);
  assert.equal(dependent.dependencies[0].id, data.workPackages.find(w => w.cardId === 'T1').id);
  assert.equal(data.observedBoard.hidden.superseded.length, 1);
  assert.ok(data.unmapped.some(u => u.reason.includes('Dependency')));
  assert.ok(data.counts.unmappedOrAmbiguous >= 1);
  assert.ok(data.mapPerspectives.architecture.nodes.some(n => n.id === work.productId));
  assert.ok(data.mapPerspectives.architecture.edges.some(e => e.type === 'uses' && e.evidenceType === 'documented'));
  assert.ok(data.mapPerspectives.roadmap.nodes.some(n => n.type === 'milestone'));
  assert.ok(data.mapPerspectives.ownership.nodes.some(n => n.type === 'role' && n.metadata.roleKey === 'lead'));
  assert.ok(data.mapPerspectives.release.nodes.some(n => n.type === 'release_candidate'));
  assert.equal(data.sketchCanvases.length, 5);
  for (const canvas of data.sketchCanvases) {
    assert.ok(canvas.elements.every(el => el.generated === true && el.readOnly === true));
    assert.ok(canvas.elements.every(el => Number.isFinite(el.x) && Number.isFinite(el.y)));
  }
  assert.ok(data.proposedSpecification.items.some(i => i.kind === 'work_package' && i.metadata.cardId === 'T1'));
  assert.ok(data.proposedSpecification.items.some(i => i.kind === 'requirement' && i.category === 'release-requirement'));
  assert.ok(data.sourceMappings.some(m => m.objectType === 'work_package' && m.objectId === work.id));
  // No duplicate card identity across work package, branch and pull request.
  const ids = data.workPackages.map(w => w.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('empty and incomplete observed repositories hydrate honestly without crashing', () => {
  const empty = syntheticContext({entities: {}});
  const built = buildHydrationProjection(empty);
  assert.equal(built.data.workPackages.length, 0);
  assert.equal(built.data.components.length, 2); // documented/configured architecture still available
  assert.ok(built.data.mapPerspectives.architecture.nodes.length >= 3); // configured product + architecture components remain honestly labelled
  assert.equal(built.data.observedBoard.hidden.ambiguous.length, 0);
  assert.ok(built.data.sketchCanvases.every(c => Array.isArray(c.elements)));
  assert.equal(built.data.proposedSpecification.items.some(i => i.category === 'purpose'), true);
  assert.equal(built.data.counts.unmappedOrAmbiguous, 0);
  // Incomplete evidence: missing product metadata / unknown work state is separated as ambiguous, not silently active.
  const incompleteEntities = baseSyntheticEntities({
    work_item: [
      {id: 'card:X', cardId: 'X', title: 'Mystery work', state: 'unrecognized-state', confidence: 'tentative'},
      {id: 'card:Y', cardId: 'Y', title: 'Deferred work', state: 'deferred', productKey: 'atlas-app', requires: ['UNKNOWN']},
    ],
    milestone: [],
  });
  const incomplete = buildHydrationProjection(syntheticContext({entities: incompleteEntities}));
  assert.equal(incomplete.data.observedBoard.hidden.ambiguous.length, 1);
  assert.equal(incomplete.data.observedBoard.hidden.deferred.length, 1);
  assert.ok(incomplete.data.unmapped.some(u => u.kind === 'dependency'));
  assert.ok(incomplete.data.ambiguous.some(a => a.kind === 'assignment'));
});

test('selection preview, edits, conflicts and duplicate prevention are deterministic and non-mutating', () => {
  const ctx = syntheticContext();
  const built = buildHydrationProjection(ctx);
  const items = built.data.proposedSpecification.items;
  const requirement = items.find(i => i.category === 'release-requirement');
  const note = items.find(i => i.category === 'component');
  const domainState = {revision: 3, artifacts: {}, edges: []};
  const before = JSON.stringify(domainState);
  const preview = selectionPreview({projection: built, domainState, adoptions: [], itemIds: [requirement.id, note.id], edits: {[requirement.id]: 'Owner-reviewed requirement edit.'}});
  assert.equal(preview.approved, false);
  assert.equal(preview.requiresOwnerApproval, true);
  assert.equal(preview.counts.createArtifacts, 2);
  assert.equal(preview.counts.blocks, 0);
  assert.equal(preview.changes.length, 2);
  const edited = preview.changes.find(c => c.itemId === requirement.id);
  assert.equal(edited.edited, true);
  assert.equal(edited.text, 'Owner-reviewed requirement edit.');
  assert.equal(edited.source.observedText, requirement.text);
  assert.equal(JSON.stringify(domainState), before);
  const previewAgain = selectionPreview({projection: built, domainState, adoptions: [], itemIds: [note.id, requirement.id], edits: {[requirement.id]: 'Owner-reviewed requirement edit.'}});
  assert.equal(preview.previewDigest, previewAgain.previewDigest);
  const unknown = selectionPreview({projection: built, domainState, adoptions: [], itemIds: ['observed:proposal:nonexistent']});
  assert.ok(unknown.conflicts.some(c => c.code === 'unknown_observed_item' && c.blocking));
  const artifactId = adoptionArtifactId('ws-synthetic', 'proj-synthetic', requirement.id);
  const adoptedArtifact = {id: artifactId, type: requirement.kind, revision: 1, title: preview.changes.find(c => c.itemId === requirement.id).title, content: {text: 'Owner-reviewed requirement edit.', author: 'owner', observedSource: {itemId: requirement.id}}};
  const duplicatePreview = selectionPreview({projection: built, domainState: {revision: 4, artifacts: {[artifactId]: adoptedArtifact}, edges: []}, adoptions: [], itemIds: [requirement.id]});
  assert.ok(duplicatePreview.conflicts.some(c => c.code === 'already_adopted' && c.blocking));
  const adoptionRows = [{sourceItemId: requirement.id, status: 'applied', managedArtifactId: artifactId, observedTextDigest: observedItemDigest(requirement), adoptedTextDigest: observedItemDigest({title: adoptedArtifact.title, text: adoptedArtifact.content.text, kind: adoptedArtifact.type})}];
  const cleanReconciled = reconcileHydration({projection: built, domainState: {revision: 5, artifacts: {[artifactId]: adoptedArtifact}, edges: []}, adoptions: adoptionRows, userStates: {}});
  assert.equal(cleanReconciled.conflicts.some(c => c.kind === 'managed_diverged_from_adopted'), false);
  const reconciled = reconcileHydration({projection: built, domainState: {revision: 5, artifacts: {[artifactId]: {...adoptedArtifact, content: {...adoptedArtifact.content, text: 'Human edited managed text'}}}, edges: []}, adoptions: adoptionRows, userStates: {map: {positions: {'observed:component:removed': {x: 10, y: 20}}}}});
  assert.ok(reconciled.conflicts.some(c => c.kind === 'managed_diverged_from_adopted' && c.itemId === requirement.id));
  assert.ok(reconciled.conflicts.some(c => c.kind === 'orphaned_user_position' && c.surface === 'map'));
  assert.equal(reconciled.observed.adoptedApplied, 1);
  assert.ok(reconciled.observed.unadopted >= 1);
  // Observed change after adoption produces a separate discrepancy; neither side is overwritten.
  const changedBuilt = buildHydrationProjection(syntheticContext({entities: baseSyntheticEntities({release_blocker: [{...baseSyntheticEntities().release_blocker[0], title: 'Docs requirement changed', impact: 'New observed impact'}]})}));
  const changedReq = changedBuilt.data.proposedSpecification.items.find(i => i.key === requirement.key);
  assert.ok(changedReq, 'renamed observed evidence retains stable item key/id');
  const changedRecon = reconcileHydration({projection: changedBuilt, domainState: {revision: 5, artifacts: {[artifactId]: adoptedArtifact}, edges: []}, adoptions: adoptionRows, userStates: {}});
  assert.ok(changedRecon.conflicts.some(c => c.kind === 'observed_changed_since_adoption' && c.itemId === requirement.id));
  assert.equal(changedRecon.conflicts.some(c => c.kind === 'managed_diverged_from_adopted'), false);
});

test('hydration projection remains isolated by workspace/project inputs and removes vanished entities without duplicate identities', () => {
  const a = syntheticContext();
  const b = {...syntheticContext(), workspaceId: 'other-ws', projectId: 'other-proj'};
  const pa = buildHydrationProjection(a), pb = buildHydrationProjection(b);
  assert.equal(pa.data.project.workspaceId, 'ws-synthetic');
  assert.equal(pb.data.project.workspaceId, 'other-ws');
  assert.notEqual(pa.digest, pb.digest);
  const removedEntities = structuredClone(a.entities);
  removedEntities.work_item = removedEntities.work_item.filter(w => w.cardId !== 'T2');
  const removed = buildHydrationProjection({...a, entities: removedEntities});
  assert.equal(removed.data.workPackages.some(w => w.cardId === 'T2'), false);
  assert.ok(removed.data.unmapped.some(u => u.kind === 'milestone' || u.kind === 'dependency'));
  // Changing assignments replaces the observed assignment projection without duplicating work or ownership.
  const changedAssignments = structuredClone(a.entities);
  changedAssignments.assignment = [{id: 'assignment:verifier', roleKey: 'verifier', title: 'PR #5: Verify foundation', branch: 'task/verify-foundation', state: 'open pull request', revision: 'c'.repeat(40), confidence: 'strongly_inferred', observedAt: '2026-01-02T00:00:00.000Z', sourceUrl: 'https://github.com/example/atlas/pull/5'}];
  const reassigned = buildHydrationProjection({...a, entities: changedAssignments, revision: 'synthetic-rev-2'});
  assert.equal(reassigned.data.assignments.length, 1);
  assert.equal(reassigned.data.assignments[0].roleKey, 'verifier');
  assert.equal(reassigned.data.assignments[0].branch, 'task/verify-foundation');
  assert.equal(reassigned.data.assignments[0].roleId, reassigned.data.roles.find(r => r.key === 'verifier').id);
  assert.equal(reassigned.data.workPackages.length, pa.data.workPackages.length);
  // No duplicate IDs anywhere in any projection collection.
  for (const list of [pa.data.workPackages, pa.data.components, pa.data.roles, pa.data.dependencies, pa.data.proposedSpecification.items, ...pa.data.sketchCanvases.map(c => c.elements)]) {
    const ids = list.map(x => x.id);
    assert.equal(new Set(ids).size, ids.length);
  }
});

test('anti-overfitting guard: generic hydration logic contains no historical RizzDAW identifiers or known answers', () => {
  const source = readFileSync(new URL('../../apps/api/operations/hydration.mjs', import.meta.url), 'utf8')
    + readFileSync(new URL('../../apps/api/operations/hydration-store.mjs', import.meta.url), 'utf8')
    + readFileSync(new URL('../../apps/api/operations/hydration-adopt.mjs', import.meta.url), 'utf8');
  for (const token of ['ade89114', '0791f229', '7822021886', '7822078573', 'rizzdaw', 'RizzDAW', 'forge-vst3', 'rizzdaw-desktop', 'mojomast', 'NL1']) {
    assert.equal(source.includes(token), false, `generic hydration code must not contain ${token}`);
  }
});
