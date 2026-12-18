// Explicit owner-controlled adoption of observed/proposed items into managed
// Studio artifacts. Staging is deterministic and duplicate-safe; application
// uses the existing proposal apply route, preserves base-revision/source checks
// and never approves a specification or touches board authority.
import {canonical} from '../../../packages/contracts/index.mjs';
import {fail} from '../store.mjs';
import {sha256} from './evidence.mjs';
import {observedItemDigest, observedId} from './hydration.mjs';
import {
  ensureHydration, listHydrationAdoptions, recordStagedAdoption, markAdoptionsApplied, selectionPreview,
} from './hydration-store.mjs';
import {currentSnapshotRevision} from './dashboard.mjs';

const ALLOWED_TYPES = new Set(['note', 'requirement', 'acceptance', 'work_package']);
const iso = value => value ? new Date(value).toISOString() : null;

function ensureManaged(state) {
  state.revision ??= 1;
  state.artifacts ??= {};
  state.edges ??= [];
  state.proposals ??= {};
  state.snapshots ??= {};
}

export function actorCanStageObservation(actor) {
  return actor?.actorType === 'human' && ['owner', 'director'].includes(actor.role) &&
    Array.isArray(actor.scopes) && actor.scopes.includes('plan:edit') && actor.scopes.includes('proposal:apply');
}

function normalizeBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(422, 'invalid_input');
  const itemIds = body.itemIds;
  if (!Array.isArray(itemIds) || !itemIds.length || itemIds.length > 200) fail(422, 'invalid_input');
  for (const id of itemIds) if (typeof id !== 'string' || !id || id.length > 160) fail(422, 'invalid_input');
  const edits = {};
  if (body.edits !== undefined) {
    if (!body.edits || typeof body.edits !== 'object' || Array.isArray(body.edits)) fail(422, 'invalid_input');
    const entries = Object.entries(body.edits);
    if (entries.length > 200) fail(422, 'invalid_input');
    for (const [key, value] of entries) {
      if (!key || key.length > 160 || typeof value !== 'string' || value.length > 12000) fail(422, 'invalid_input');
      edits[key] = value;
    }
  }
  return {itemIds: [...new Set(itemIds)].sort(), edits, previewDigest: typeof body.previewDigest === 'string' ? body.previewDigest : null};
}

export async function previewObservedAdoption(ctx) {
  const {client, actor, body, now} = ctx;
  const w = actor.workspaceId, p = actor.projectId;
  const {itemIds, edits} = normalizeBody(body);
  const {projection} = await ensureHydration(client, w, p, {now, auto: true});
  if (!projection) fail(409, 'hydration_not_populated');
  const adoptions = await listHydrationAdoptions(client, w, p);
  const preview = selectionPreview({projection, domainState: ctx.state || {}, adoptions, itemIds, edits});
  return {
    ...preview,
    sourceRevision: projection.sourceRevision, projectionDigest: projection.digest,
    generatedAt: projection.generatedAt, adoptedLineage: adoptions.filter(a => itemIds.includes(a.sourceItemId)).map(a => ({sourceItemId: a.sourceItemId, status: a.status, managedArtifactId: a.managedArtifactId, adoptedAt: a.adoptedAt})),
  };
}

export async function stageObservedAdoption(ctx) {
  const {client, actor, body, now, state} = ctx;
  if (!actorCanStageObservation(actor)) fail(403, 'owner_or_director_required');
  const w = actor.workspaceId, p = actor.projectId;
  const {itemIds, edits, previewDigest} = normalizeBody(body);
  ensureManaged(state);
  const {projection} = await ensureHydration(client, w, p, {now, auto: true});
  if (!projection) fail(409, 'hydration_not_populated');
  const adoptions = await listHydrationAdoptions(client, w, p);
  const preview = selectionPreview({projection, domainState: state, adoptions, itemIds, edits});
  if (previewDigest && previewDigest !== preview.previewDigest) {
    const err = Object.assign(new Error('stale_adoption_preview'), {status: 409, code: 'stale_adoption_preview'});
    throw err;
  }
  if (!preview.changes.length) fail(422, 'no_adoptable_items');
  if (preview.conflicts.some(c => c.blocking)) fail(409, 'adoption_conflict');
  const proposalId = `obs_${sha256(canonical({w, p, previewDigest: preview.previewDigest})).slice(0, 32)}`;
  const existing = state.proposals[proposalId];
  if (existing) {
    if (existing.kind !== 'observed_adoption') fail(409, 'proposal_conflict');
    return {
      staged: false, reused: true, proposal: existing, preview,
      conflicts: preview.conflicts,
      explanation: 'An identical observed-adoption proposal already exists; no duplicate proposal was created.',
    };
  }
  const proposal = {
    id: proposalId, revision: 1, state: 'open', kind: 'observed_adoption',
    baseRevisions: [{id: 'brief', revision: state.revision ?? 1}],
    sourceIds: preview.changes.map(c => c.artifactId),
    changes: preview.changes.map(change => ({
      type: 'create_observed_artifact', itemId: change.itemId, artifactId: change.artifactId,
      artifactType: change.type, title: change.title, text: change.text, edited: change.edited === true,
      work: change.work || null, source: change.source, metadata: change.metadata || {},
    })),
    provenance: {
      mode: 'observed', projectionKey: 'project', sourceRevision: preview.sourceRevision,
      projectionDigest: preview.projectionDigest, previewDigest: preview.previewDigest,
      itemIds, stagedAt: iso(now), stagedBy: actor.actorId,
      sourceDigest: sha256(canonical(preview.changes.map(c => ({itemId: c.itemId, observedDigest: c.source.observedDigest, effectiveDigest: c.effectiveDigest, artifactId: c.artifactId})))),
    },
    createdAt: iso(now), createdBy: actor.actorId,
  };
  state.proposals[proposalId] = proposal;
  ctx.emit('artifact.updated', proposalId, proposal.revision);
  await recordStagedAdoption(client, w, p, {proposal, preview});
  return {
    staged: true, reused: false, proposal, preview, conflicts: preview.conflicts,
    explanation: 'Staged an observed-adoption proposal. No managed artifact exists yet; apply it explicitly through the proposal workflow to create draft artifacts. The specification remains unapproved.',
  };
}

export async function applyObservedAdoption(ctx, proposal) {
  const {client, actor, body, state, now, params, emit} = ctx;
  if (!actorCanStageObservation(actor)) fail(403, 'owner_or_director_required');
  ensureManaged(state);
  if (proposal.state !== 'open') fail(409, 'stale_proposal');
  if (!body || !Array.isArray(body.baseRevisions) || canonical(body.baseRevisions) !== canonical(proposal.baseRevisions)) fail(409, 'stale_proposal');
  if (body.expectedRevision !== proposal.revision) fail(409, 'stale_revision');
  for (const base of proposal.baseRevisions) {
    if (base.id === 'brief') { if (base.revision !== state.revision) fail(409, 'stale_revision'); }
    else if (!state.artifacts[base.id] || state.artifacts[base.id].revision !== base.revision) fail(409, 'stale_revision');
  }
  const w = actor.workspaceId, p = actor.projectId;
  const stored = await ensureHydration(client, w, p, {now, auto: false});
  const projection = stored.projection;
  if (!projection) fail(409, 'observed_source_unavailable');
  const prov = proposal.provenance || {};
  if (prov.projectionDigest !== projection.digest || prov.sourceRevision !== projection.sourceRevision) fail(409, 'stale_observed_source');
  const snapshotRevision = await currentSnapshotRevision(client, w, p);
  if (snapshotRevision && snapshotRevision !== prov.sourceRevision) fail(409, 'stale_observed_source');
  const items = new Map((projection.data?.proposedSpecification?.items || []).map(i => [i.id, i]));
  if (!Array.isArray(proposal.changes) || !proposal.changes.length) fail(422, 'unsupported_proposal');
  // Preflight all changes before mutating managed state.
  for (const change of proposal.changes) {
    if (change?.type !== 'create_observed_artifact') fail(422, 'unsupported_proposal');
    if (!ALLOWED_TYPES.has(change.artifactType)) fail(422, 'invalid_artifact_type');
    if (!/^obs_[a-f0-9]{20}$/.test(String(change.artifactId || ''))) fail(422, 'invalid_artifact_id');
    if (Object.hasOwn(state.artifacts, change.artifactId)) fail(409, 'duplicate_artifact');
    if (typeof change.title !== 'string' || !change.title.trim() || change.title.length > 256) fail(422, 'invalid_input');
    if (typeof change.text !== 'string' || !change.text.trim() || change.text.length > 12000) fail(422, 'invalid_input');
    const item = items.get(change.itemId);
    if (!item) fail(409, 'stale_observed_source');
    if (observedItemDigest(item) !== change.source?.observedDigest) fail(409, 'stale_observed_source');
    if (change.source?.projectionDigest && change.source.projectionDigest !== projection.digest) fail(409, 'stale_observed_source');
    if (Object.keys(state.artifacts).length >= 2000) fail(422, 'graph_capacity');
  }
  const created = [];
  for (const change of proposal.changes) {
    const effectiveDigest = observedItemDigest({title: change.title, text: change.text, kind: change.artifactType});
    const content = {
      text: change.text.trim(), author: actor.actorId,
      observedSource: {
        kind: 'observed_adoption', projectionKey: 'project', itemId: change.itemId, itemKey: change.source?.itemKey || null,
        category: change.source?.category || null, sourceRevision: projection.sourceRevision, projectionDigest: projection.digest,
        observedDigest: change.source?.observedDigest || null, adoptedDigest: effectiveDigest,
        adoptedAt: iso(now), adoptedBy: actor.actorId, proposalId: proposal.id,
        edited: change.edited === true, evidenceRefs: change.source?.evidenceRefs || [], confidence: change.source?.confidence || null,
      },
    };
    if (change.artifactType === 'work_package') {
      const work = change.work || {};
      content.work = {
        priority: Number.isInteger(work.priority) && work.priority >= 0 ? Math.min(work.priority, 9999) : 1,
        verification: typeof work.verification === 'string' && work.verification.trim() ? work.verification.slice(0, 16000) : 'Verify observed work against current evidence before integration.',
        handoff: typeof work.handoff === 'string' && work.handoff.trim() ? work.handoff.slice(0, 16000) : 'Observed source evidence requires human review before handoff.',
        ownedPaths: [], resources: [], capabilities: [], effortMinutes: null, gate: null,
        requirements: [], acceptance: [],
      };
      content.traceFromEdges = true;
    }
    const provenanceIds = uniqueStrings((change.source?.evidenceRefs || []).map(e => e.sourceId || e.path || e.label).filter(Boolean).map(v => String(v).slice(0, 160)));
    const artifact = {
      id: change.artifactId, type: change.artifactType, revision: 1, title: change.title.trim(),
      provenanceIds: provenanceIds.slice(0, 64), content,
    };
    state.artifacts[change.artifactId] = artifact;
    state.revision = (state.revision ?? 1) + 1;
    created.push(artifact);
    emit('artifact.updated', artifact.id, artifact.revision);
  }
  proposal.state = 'accepted';
  proposal.revision += 1;
  proposal.appliedAt = iso(now);
  proposal.appliedBy = actor.actorId;
  proposal.appliedArtifacts = created.map(a => ({id: a.id, type: a.type, title: a.title, revision: a.revision}));
  emit('artifact.updated', proposal.id, proposal.revision);
  await markAdoptionsApplied(client, w, p, {proposalId: proposal.id, artifacts: created, actorId: actor.actorId, now});
  // Public applyProposal returns the contract Proposal shape; lineage artifacts
  // are visible through the normal project view and reconciliation endpoints.
  return {
    id: proposal.id, revision: proposal.revision, state: proposal.state,
    changes: proposal.changes, baseRevisions: proposal.baseRevisions, sourceIds: proposal.sourceIds,
  };
}

function uniqueStrings(values) {
  return [...new Set(values.map(String))];
}
