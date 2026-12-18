// Persistence and read/merge helpers for deterministic observed project
// hydration. Generated projections and user presentation state live in
// separate ops_* tables; managed rf_project state is only changed by explicit
// owner-authorized adoption proposals in hydration-adopt.mjs.
import {randomUUID} from 'node:crypto';
import {fail} from '../store.mjs';
import {loadAgentContext, releaseReadinessResponse} from './agent-intelligence.mjs';
import {currentSnapshotRevision} from './dashboard.mjs';
import {loadConfig} from './store.mjs';
import {buildHydrationProjection, selectionPreview, HYDRATION_SCHEMA_VERSION} from './hydration.mjs';

const SURFACES = new Set(['overview', 'map', 'sketch', 'board', 'specification']);
const SNAPSHOT_SURFACES = new Set(['map', 'sketch', 'board', 'specification']);
const iso = value => value ? new Date(value).toISOString() : null;
const maxStateBytes = 300_000;

async function loadProjectionContext(client, w, p, {now = Date.now()} = {}) {
  const config = await loadConfig(client, w, p);
  if (!config) fail(409, 'operations_not_configured');
  const ctx = await loadAgentContext(client, w, p, {now});
  if (!ctx.configured) fail(409, 'operations_not_configured');
  ctx.workspaceId = w; ctx.projectId = p;
  const pulls = await client.query(`SELECT number,title,state,draft,merged,base_ref,head_ref,head_sha,author_login,html_url,
      created_at,updated_at,observed_at FROM ops_pull_requests WHERE w=$1 AND p=$2 ORDER BY number`, [w, p]);
  ctx.pullRequests = pulls.rows.map(row => ({
    number: row.number, title: row.title, state: row.state, draft: row.draft === true, merged: row.merged === true,
    baseRef: row.base_ref, headRef: row.head_ref, headSha: row.head_sha, authorLogin: row.author_login,
    url: row.html_url, createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), observedAt: iso(row.observed_at),
  }));
  try { ctx.releaseReadiness = releaseReadinessResponse(ctx); } catch { ctx.releaseReadiness = null; }
  return ctx;
}

export async function buildFreshHydration(client, w, p, {now = Date.now()} = {}) {
  const ctx = await loadProjectionContext(client, w, p, {now});
  return buildHydrationProjection(ctx);
}

function projectionRow(row) {
  if (!row) return null;
  return {
    key: row.projection_key, schemaVersion: row.schema_version, sourceRevision: row.source_revision,
    sourceObservedAt: iso(row.source_observed_at), digest: row.projection_digest,
    summary: row.summary || {}, data: row.data || {},
    generatedAt: iso(row.generated_at), materializedAt: iso(row.materialized_at), updatedAt: iso(row.updated_at),
  };
}

export async function loadStoredHydration(client, w, p, key = 'project') {
  const {rows} = await client.query('SELECT * FROM ops_hydration_projections WHERE w=$1 AND p=$2 AND projection_key=$3', [w, p, key]);
  return projectionRow(rows[0] || null);
}

export async function materializeHydration(client, w, p, {now = Date.now(), force = false} = {}) {
  const fresh = await buildFreshHydration(client, w, p, {now});
  const existing = await loadStoredHydration(client, w, p);
  if (existing && existing.digest === fresh.digest && existing.schemaVersion === HYDRATION_SCHEMA_VERSION && !force) {
    if (existing.sourceRevision !== fresh.sourceRevision || existing.sourceObservedAt !== fresh.sourceObservedAt) {
      await client.query(`UPDATE ops_hydration_projections SET source_revision=$4, source_observed_at=$5, updated_at=clock_timestamp()
        WHERE w=$1 AND p=$2 AND projection_key=$3`, [w, p, 'project', fresh.sourceRevision, fresh.sourceObservedAt]);
    }
    return {
      changed: false, refreshed: false, materialized: Boolean(existing), sourceRevision: fresh.sourceRevision,
      digest: fresh.digest, counts: fresh.summary.counts, populatedCounts: fresh.summary.populated,
      generatedAt: existing.generatedAt, materializedAt: existing.materializedAt,
    };
  }
  const {rows} = await client.query(`INSERT INTO ops_hydration_projections
      (w,p,projection_key,schema_version,source_revision,source_observed_at,projection_digest,data,summary,generated_at,materialized_at,updated_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp(),clock_timestamp())
    ON CONFLICT (w,p,projection_key) DO UPDATE SET
      schema_version=EXCLUDED.schema_version, source_revision=EXCLUDED.source_revision,
      source_observed_at=EXCLUDED.source_observed_at, projection_digest=EXCLUDED.projection_digest,
      data=EXCLUDED.data, summary=EXCLUDED.summary, generated_at=EXCLUDED.generated_at,
      materialized_at=clock_timestamp(), updated_at=clock_timestamp()
    RETURNING *`, [w, p, 'project', HYDRATION_SCHEMA_VERSION, fresh.sourceRevision, fresh.sourceObservedAt,
    fresh.digest, JSON.stringify(fresh.data), JSON.stringify(fresh.summary), new Date(now).toISOString()]);
  const stored = projectionRow(rows[0]);
  return {
    changed: true, refreshed: Boolean(existing), materialized: true, sourceRevision: fresh.sourceRevision,
    digest: fresh.digest, counts: fresh.summary.counts, populatedCounts: fresh.summary.populated,
    generatedAt: stored.generatedAt, materializedAt: stored.materializedAt,
  };
}

export async function ensureHydration(client, w, p, {now = Date.now(), auto = true} = {}) {
  const existing = await loadStoredHydration(client, w, p);
  const revision = await currentSnapshotRevision(client, w, p);
  if (existing && (!auto || (!revision || existing.sourceRevision === revision) && existing.schemaVersion === HYDRATION_SCHEMA_VERSION)) return {projection: existing, autoRefreshed: false};
  if (!existing && !auto) return {projection: null, autoRefreshed: false};
  const result = await materializeHydration(client, w, p, {now, force: false});
  const projection = await loadStoredHydration(client, w, p);
  return {projection, autoRefreshed: result.changed, materialization: result};
}

export async function hydrationStatus(client, w, p, {now = Date.now()} = {}) {
  const {rows: configRows} = await client.query('SELECT 1 FROM ops_config WHERE w=$1 AND p=$2', [w, p]);
  if (!configRows.length) return {configured: false, populated: false};
  const projection = await loadStoredHydration(client, w, p);
  const revision = await currentSnapshotRevision(client, w, p);
  return {
    configured: true, populated: Boolean(projection),
    stale: Boolean(projection && revision && projection.sourceRevision !== revision),
    sourceRevision: projection?.sourceRevision || revision || null,
    digest: projection?.digest || null, summary: projection?.summary || null,
    updatedAt: projection?.updatedAt || null, generatedAt: projection?.generatedAt || null,
  };
}

export async function previewHydration(client, w, p, {now = Date.now()} = {}) {
  const fresh = await buildFreshHydration(client, w, p, {now});
  const existing = await loadStoredHydration(client, w, p);
  const storedCounts = existing?.summary?.counts || {};
  const deltas = {};
  for (const key of Object.keys(fresh.summary.counts)) {
    const before = Number(storedCounts[key] || 0), after = Number(fresh.summary.counts[key] || 0);
    if (before !== after) deltas[key] = {before, after, delta: after - before};
  }
  const sourceRevision = await currentSnapshotRevision(client, w, p);
  return {
    configured: true, populated: Boolean(existing), populatedNow: Boolean(existing),
    sourceRevision: fresh.sourceRevision, currentSnapshotRevision: sourceRevision || null,
    digest: fresh.digest, existingDigest: existing?.digest || null,
    sourceRevisionChanged: Boolean(existing && existing.sourceRevision !== fresh.sourceRevision),
    digestChanged: Boolean(existing && existing.digest !== fresh.digest),
    changed: !existing || existing.digest !== fresh.digest || existing.sourceRevision !== fresh.sourceRevision,
    counts: fresh.summary.counts, populatedCounts: fresh.summary.populated,
    semantic: {
      stateModel: fresh.data.stateModel,
      entityStateSummary: fresh.data.entityStateSummary,
      dependencyBreakdown: fresh.data.dependencyBreakdown,
      releaseBlockerReconciliation: fresh.data.releaseBlockerReconciliation,
      proposedSpecificationCounts: fresh.data.proposedSpecification?.counts || null,
      workCountReconciliation: fresh.data.workCountReconciliation || null,
    },
    storedCounts, deltas,
    actions: [
      {key: 'preview', label: 'Preview project hydration', effect: 'Builds counts and changes from the reconciled Operations snapshot without writing anything.'},
      {key: 'populate', label: 'Populate project views', effect: 'Materializes read-only observed Project Map, Sketch, Board and proposed specification projections for this workspace/project. Existing managed cards/artifacts are untouched.'},
      {key: 'refresh', label: 'Refresh observed projections', effect: 'Recomputes the materialized projection from current Operations evidence. Repeated hydration of unchanged evidence is a no-op.'},
      {key: 'inspect', label: 'Inspect source mappings', effect: 'Lists stable object IDs and their observed evidence, confidence, source revision and observation timestamps.'},
      {key: 'conflicts', label: 'Review conflicts', effect: 'Deterministically reconciles observed projections with managed artifacts and saved user layout; nothing is overwritten.'},
      {key: 'adopt', label: 'Adopt selected artifacts', effect: 'Stages an owner-reviewed proposal; only explicit application creates managed draft artifacts. No observation is auto-approved.'},
      {key: 'reset', label: 'Reset generated projections', effect: 'Restores generated layout/defaults from current evidence while preserving managed state and (by default) human annotations.'},
    ],
    policy: 'Observed and proposed data never create executable jobs, waves, reservations, permissions, approvals or merges.',
  };
}

// ---------- per-actor presentation state ----------
function validateStateObject(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) fail(422, 'invalid_input');
  const raw = JSON.stringify(state);
  if (Buffer.byteLength(raw) > maxStateBytes) fail(422, 'state_too_large');
  return JSON.parse(raw);
}

export async function loadHydrationState(client, w, p, actorId, surface) {
  if (!SURFACES.has(surface)) fail(422, 'invalid_surface');
  const {rows} = await client.query('SELECT state,revision,updated_at,updated_by FROM ops_hydration_state WHERE w=$1 AND p=$2 AND actor_id=$3 AND surface=$4', [w, p, actorId, surface]);
  const row = rows[0];
  return row ? {surface, state: row.state || {}, revision: row.revision, updatedAt: iso(row.updated_at), updatedBy: row.updated_by} : {surface, state: {}, revision: 0, updatedAt: null, updatedBy: null};
}

export async function loadAllHydrationStates(client, w, p, actorId) {
  const {rows} = await client.query('SELECT surface,state,revision,updated_at,updated_by FROM ops_hydration_state WHERE w=$1 AND p=$2 AND actor_id=$3', [w, p, actorId]);
  const out = {};
  for (const row of rows) out[row.surface] = {surface: row.surface, state: row.state || {}, revision: row.revision, updatedAt: iso(row.updated_at), updatedBy: row.updated_by};
  return out;
}

export async function saveHydrationState(client, w, p, actorId, {surface, state, updatedBy = null} = {}) {
  if (!SURFACES.has(surface)) fail(422, 'invalid_surface');
  const clean = validateStateObject(state);
  const {rows} = await client.query(`INSERT INTO ops_hydration_state (w,p,actor_id,surface,state,revision,updated_by,updated_at)
      VALUES ($1,$2,$3,$4,$5,1,$6,clock_timestamp())
      ON CONFLICT (w,p,actor_id,surface) DO UPDATE SET state=EXCLUDED.state,
        revision=ops_hydration_state.revision+1, updated_by=EXCLUDED.updated_by, updated_at=clock_timestamp()
      RETURNING state,revision,updated_at,updated_by`, [w, p, actorId, surface, JSON.stringify(clean), updatedBy || actorId]);
  const row = rows[0];
  return {surface, state: row.state, revision: row.revision, updatedAt: iso(row.updated_at), updatedBy: row.updated_by};
}

// ---------- immutable frozen snapshots ----------
function surfaceSlice(projection, surface) {
  const data = projection.data;
  if (surface === 'map') return {mapPerspectives: data.mapPerspectives, products: data.products, components: data.components};
  if (surface === 'sketch') return {sketchCanvases: data.sketchCanvases};
  if (surface === 'board') return {observedBoard: data.observedBoard, counts: data.counts};
  if (surface === 'specification') return {proposedSpecification: data.proposedSpecification, counts: data.counts};
  fail(422, 'invalid_surface');
}

export async function listHydrationSnapshots(client, w, p, {surface = null} = {}) {
  const params = [w, p], filter = surface ? ' AND surface=$3' : '';
  if (surface) { if (!SNAPSHOT_SURFACES.has(surface)) fail(422, 'invalid_surface'); params.push(surface); }
  const {rows} = await client.query(`SELECT id,surface,source_revision,projection_digest,name,created_by,created_at,
      (SELECT count(*)::int FROM jsonb_object_keys(data)) AS sections FROM ops_hydration_snapshots WHERE w=$1 AND p=$2${filter} ORDER BY created_at DESC, id DESC LIMIT 50`, params);
  return rows.map(row => ({id: row.id, surface: row.surface, sourceRevision: row.source_revision, projectionDigest: row.projection_digest, name: row.name, createdBy: row.created_by, createdAt: iso(row.created_at), sections: row.sections}));
}

export async function loadHydrationSnapshot(client, w, p, id) {
  const {rows} = await client.query('SELECT * FROM ops_hydration_snapshots WHERE w=$1 AND p=$2 AND id=$3', [w, p, id]);
  const row = rows[0];
  return row ? {id: row.id, surface: row.surface, sourceRevision: row.source_revision, projectionDigest: row.projection_digest, name: row.name, data: row.data, createdBy: row.created_by, createdAt: iso(row.created_at), frozen: true} : null;
}

export async function createHydrationSnapshot(client, w, p, {surface, name, actorId, now = Date.now(), id = null} = {}) {
  if (!SNAPSHOT_SURFACES.has(surface)) fail(422, 'invalid_surface');
  const label = String(name || '').trim().slice(0, 160) || `${surface} observed snapshot`;
  const {projection} = await ensureHydration(client, w, p, {now, auto: true});
  if (!projection) fail(409, 'hydration_not_populated');
  const snapshotId = id || `hydration-snapshot-${randomUUID()}`;
  const data = surfaceSlice(projection, surface);
  const {rows} = await client.query(`INSERT INTO ops_hydration_snapshots (w,p,id,surface,source_revision,projection_digest,name,data,created_by,created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp())
      ON CONFLICT (w,p,id) DO NOTHING RETURNING *`, [w, p, snapshotId, surface, projection.sourceRevision, projection.digest, label, JSON.stringify(data), actorId]);
  if (!rows[0]) fail(409, 'snapshot_conflict');
  const row = rows[0];
  return {id: row.id, surface: row.surface, sourceRevision: row.source_revision, projectionDigest: row.projection_digest, name: row.name, data: row.data, createdBy: row.created_by, createdAt: iso(row.created_at), frozen: true};
}

// ---------- observed sketch projections + user overlay state ----------
export async function loadSketchHydration(client, w, p, actorId, {now = Date.now(), auto = true} = {}) {
  const {projection, autoRefreshed} = await ensureHydration(client, w, p, {now, auto});
  if (!projection) fail(404, 'hydration_not_populated');
  const state = await loadHydrationState(client, w, p, actorId, 'sketch');
  const snapshotId = state.state?.projectionMode === 'live' ? null : (state.state?.frozenSnapshotId || null);
  const snapshot = snapshotId ? await loadHydrationSnapshot(client, w, p, snapshotId) : null;
  const generated = snapshot?.surface === 'sketch' ? snapshot.data?.sketchCanvases || [] : projection.data.sketchCanvases || [];
  const liveCanvases = projection.data.sketchCanvases || [];
  return {
    configured: true, projectionKey: projection.key, sourceRevision: projection.sourceRevision,
    projectionDigest: projection.digest, generatedAt: projection.generatedAt, materializedAt: projection.materializedAt,
    autoRefreshed, canvases: generated, ...(snapshot ? {generatedCanvases: liveCanvases} : {}),
    userState: state.state || {}, stateRevision: state.revision, stateUpdatedAt: state.updatedAt,
    frozenSnapshot: snapshot ? {id: snapshot.id, name: snapshot.name, surface: snapshot.surface, createdAt: snapshot.createdAt, sourceRevision: snapshot.sourceRevision, projectionDigest: snapshot.projectionDigest} : null,
    snapshots: await listHydrationSnapshots(client, w, p, {surface: 'sketch'}),
    policy: 'Generated observed elements are separate from human-authored annotations, positions and duplicated planning copies. User edits are never overwritten by projection refreshes.',
  };
}

export async function duplicateSketchCanvas(client, w, p, actorId, {canvasKey, name, now = Date.now()} = {}) {
  const key = String(canvasKey || '').trim();
  if (!key) fail(422, 'invalid_input');
  const {projection} = await ensureHydration(client, w, p, {now, auto: true});
  if (!projection) fail(409, 'hydration_not_populated');
  const source = (projection.data.sketchCanvases || []).find(c => c.key === key);
  if (!source) fail(404, 'not_found');
  const current = await loadHydrationState(client, w, p, actorId, 'sketch');
  const state = validateStateObject(current.state || {});
  const userCanvases = Array.isArray(state.userCanvases) ? state.userCanvases : [];
  if (userCanvases.length >= 20) fail(409, 'user_canvas_limit');
  const id = `user-canvas-${randomUUID()}`;
  const label = String(name || `${source.title} · planning copy`).trim().slice(0, 160);
  const copy = {
    id, key: id, name: label, title: label, editable: true, origin: 'human-duplicate',
    sourceCanvasKey: source.key, sourceRevision: projection.sourceRevision, projectionDigest: projection.digest,
    createdAt: new Date(now).toISOString(), createdBy: actorId,
    groups: source.groups || [], bounds: source.bounds || {width: 1200, height: 800},
    elements: (source.elements || []).map((el, index) => ({...el, id: `copy:${id}:${index + 1}`, generated: false, readOnly: false, origin: 'human-duplicate', generatedSourceId: el.id, sourceId: el.sourceId || el.id})),
    connectors: (source.connectors || []).map((c, index) => ({...c, id: `copy-connector:${id}:${index + 1}`, from: `copy:${id}:${Math.max(1, (source.elements || []).findIndex(e => e.id === c.from) + 1)}`, to: `copy-connector:${id}:${Math.max(1, (source.elements || []).findIndex(e => e.id === c.to) + 1)}`})),
    annotations: [],
  };
  // Remap connectors using generatedSourceId so copied endpoints stay valid.
  const originalToCopy = new Map((source.elements || []).map((el, index) => [el.id, copy.elements[index].id]));
  copy.connectors = (source.connectors || []).map((c, index) => ({...c, id: `copy-connector:${id}:${index + 1}`, from: originalToCopy.get(c.from), to: originalToCopy.get(c.to)})).filter(c => c.from && c.to);
  state.userCanvases = [...userCanvases, copy];
  state.activeCanvas = id;
  const saved = await saveHydrationState(client, w, p, actorId, {surface: 'sketch', state, updatedBy: actorId});
  return {duplicated: true, canvas: copy, userState: saved.state, stateRevision: saved.revision};
}

// ---------- durable adoption records ----------
function adoptionRow(row) {
  if (!row) return null;
  return {
    id: row.id, sourceRevision: row.source_revision, projectionDigest: row.projection_digest,
    proposalId: row.proposal_id, proposalDigest: row.proposal_digest,
    sourceItemId: row.source_item_id, sourceItemKey: row.source_item_key,
    managedArtifactId: row.managed_artifact_id, status: row.status,
    observedTextDigest: row.observed_text_digest, adoptedTextDigest: row.adopted_text_digest,
    adoptedText: row.adopted_text, adoptedBy: row.adopted_by, adoptedAt: iso(row.adopted_at),
    managedRef: row.managed_ref || {}, updatedAt: iso(row.updated_at),
  };
}

export async function listHydrationAdoptions(client, w, p) {
  const {rows} = await client.query('SELECT * FROM ops_hydration_adoptions WHERE w=$1 AND p=$2 ORDER BY updated_at DESC, id', [w, p]);
  return rows.map(adoptionRow);
}

export async function recordStagedAdoption(client, w, p, {proposal, preview}) {
  for (const change of preview.changes) {
    const id = `adopt:${change.artifactId}`;
    await client.query(`INSERT INTO ops_hydration_adoptions
        (w,p,id,source_revision,projection_digest,proposal_id,proposal_digest,source_item_id,source_item_key,managed_artifact_id,status,observed_text_digest,adopted_text,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'staged',$11,$12,clock_timestamp())
      ON CONFLICT (w,p,id) DO UPDATE SET source_revision=EXCLUDED.source_revision, projection_digest=EXCLUDED.projection_digest,
        proposal_id=EXCLUDED.proposal_id, proposal_digest=EXCLUDED.proposal_digest, managed_artifact_id=EXCLUDED.managed_artifact_id,
        status=CASE WHEN ops_hydration_adoptions.status='applied' THEN 'applied' ELSE 'staged' END,
        observed_text_digest=EXCLUDED.observed_text_digest, adopted_text=EXCLUDED.adopted_text, updated_at=clock_timestamp()`,
    [w, p, id, preview.sourceRevision, preview.projectionDigest, proposal.id, preview.previewDigest, change.itemId, change.source.itemKey, change.artifactId, change.source.observedDigest, change.text]);
  }
}

export async function markAdoptionsApplied(client, w, p, {proposalId, artifacts, actorId, now = Date.now()}) {
  for (const artifact of artifacts) {
    const source = artifact.content?.observedSource || {};
    const id = `adopt:${artifact.id}`;
    await client.query(`UPDATE ops_hydration_adoptions SET status='applied', adopted_by=$4, adopted_at=$5,
        managed_ref=$6, adopted_text_digest=$7, adopted_text=$8, updated_at=clock_timestamp()
      WHERE w=$1 AND p=$2 AND id=$3`, [w, p, id, actorId, new Date(now).toISOString(), JSON.stringify({artifactId: artifact.id, revision: artifact.revision, title: artifact.title, type: artifact.type}), artifact.content?.observedSource?.adoptedDigest || null, artifact.content?.text || '']);
  }
}

export async function rejectAdoptionsForProposal(client, w, p, proposalId) {
  await client.query("UPDATE ops_hydration_adoptions SET status='rejected', updated_at=clock_timestamp() WHERE w=$1 AND p=$2 AND proposal_id=$3 AND status='staged'", [w, p, proposalId]);
}

export {selectionPreview};
