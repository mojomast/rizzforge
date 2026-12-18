// Persistence of derived shadow entities, timeline events, findings lifecycle
// and human annotations. Derived entity rows are separated from raw evidence.

import { randomUUID } from 'node:crypto';
import { sha256 } from './evidence.mjs';
import { transitionFinding } from './drift.mjs';
import { getSnapshot, appendChangeLog } from './store.mjs';

export async function loadFindings(client, w, p) {
  const { rows } = await client.query('SELECT * FROM ops_findings WHERE w=$1 AND p=$2 ORDER BY last_reconciled_at DESC, id', [w, p]);
  return rows.map(findingFromRow);
}

export function findingFromRow(row) {
  return {
    id: row.id, category: row.category, severity: row.severity, productKey: row.product_key,
    title: row.title, summary: row.summary, responsibleRoleKey: row.responsible_role_key,
    evidence: row.evidence || [], revisions: row.revisions || [], firstObservedAt: row.first_observed_at,
    lastReconciledAt: row.last_reconciled_at, confidence: row.confidence, confidenceRationale: row.confidence_rationale,
    suggestedResolution: row.suggested_resolution, humanIntervention: row.human_intervention,
    closureCondition: row.closure_condition, state: row.state, stateReason: row.state_reason,
    stateActorId: row.state_actor_id, stateAt: row.state_at, resolvedAt: row.resolved_at,
    reopenedAt: row.reopened_at, reopenedCount: row.reopened_count, evidenceHash: row.evidence_hash,
    subjectKey: row.subject_key, occurrenceCount: row.occurrence_count, raw: row.raw || {},
  };
}

function toIso(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export async function upsertFinding(client, w, p, finding) {
  await client.query(`INSERT INTO ops_findings (w,p,id,category,severity,product_key,title,summary,responsible_role_key,
      evidence,revisions,first_observed_at,last_reconciled_at,confidence,confidence_rationale,suggested_resolution,
      human_intervention,closure_condition,state,state_reason,state_actor_id,state_at,resolved_at,reopened_at,
      reopened_count,evidence_hash,subject_key,occurrence_count,raw)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29)
    ON CONFLICT (w,p,id) DO UPDATE SET category=EXCLUDED.category, severity=EXCLUDED.severity,
      product_key=EXCLUDED.product_key, title=EXCLUDED.title, summary=EXCLUDED.summary,
      responsible_role_key=EXCLUDED.responsible_role_key, evidence=EXCLUDED.evidence, revisions=EXCLUDED.revisions,
      first_observed_at=LEAST(ops_findings.first_observed_at, EXCLUDED.first_observed_at),
      last_reconciled_at=EXCLUDED.last_reconciled_at, confidence=EXCLUDED.confidence,
      confidence_rationale=EXCLUDED.confidence_rationale, suggested_resolution=EXCLUDED.suggested_resolution,
      human_intervention=EXCLUDED.human_intervention, closure_condition=EXCLUDED.closure_condition,
      state=EXCLUDED.state, state_reason=EXCLUDED.state_reason, state_actor_id=EXCLUDED.state_actor_id,
      state_at=EXCLUDED.state_at, resolved_at=EXCLUDED.resolved_at, reopened_at=EXCLUDED.reopened_at,
      reopened_count=EXCLUDED.reopened_count, evidence_hash=EXCLUDED.evidence_hash,
      subject_key=EXCLUDED.subject_key, occurrence_count=EXCLUDED.occurrence_count, raw=EXCLUDED.raw`,
  [w, p, finding.id, finding.category, finding.severity, finding.productKey || null, finding.title, finding.summary,
    finding.responsibleRoleKey || null, JSON.stringify(finding.evidence || []), JSON.stringify(finding.revisions || []),
    finding.firstObservedAt, finding.lastReconciledAt, finding.confidence, finding.confidenceRationale || null,
    finding.suggestedResolution, finding.humanIntervention === true, finding.closureCondition,
    finding.state || 'open', finding.stateReason || null, finding.stateActorId || null, finding.stateAt || null,
    finding.resolvedAt || null, finding.reopenedAt || null, finding.reopenedCount || 0,
    finding.evidenceHash, finding.subjectKey || finding.id, finding.occurrenceCount || 1, JSON.stringify(finding.raw || {})]);
}

export async function insertFindingEvent(client, w, p, event) {
  await client.query(`INSERT INTO ops_finding_events (w,p,finding_id,at,kind,actor_id,note,evidence_hash,evidence)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [w, p, event.findingId, event.at || new Date().toISOString(), event.kind, event.actorId || null,
    event.note || null, event.evidenceHash || null, JSON.stringify(event.evidence || [])]);
}

export async function persistFindings(client, w, p, findings, events) {
  for (const finding of findings) await upsertFinding(client, w, p, finding);
  for (const event of events) await insertFindingEvent(client, w, p, event);
}

export async function loadFindingEvents(client, w, p, findingId = null) {
  const params = [w, p];
  let sql = 'SELECT * FROM ops_finding_events WHERE w=$1 AND p=$2';
  if (findingId) { params.push(findingId); sql += ' AND finding_id=$3'; }
  sql += ' ORDER BY at DESC, id DESC LIMIT 2000';
  const { rows } = await client.query(sql, params);
  return rows.map((row) => ({
    id: String(row.id), findingId: row.finding_id, at: row.at, kind: row.kind, actorId: row.actor_id,
    note: row.note, evidenceHash: row.evidence_hash, evidence: row.evidence || [],
  }));
}

export async function applyFindingAction(client, w, p, { findingId, action, reason, actorId, now = Date.now() }) {
  const { rows } = await client.query('SELECT * FROM ops_findings WHERE w=$1 AND p=$2 AND id=$3 FOR UPDATE', [w, p, findingId]);
  if (!rows[0]) return null;
  const previous = findingFromRow(rows[0]);
  const next = transitionFinding(previous, action, { actorId, reason, now });
  if (!next) return { finding: previous, changed: false };
  await upsertFinding(client, w, p, next);
  const eventKind = action === 'acknowledge' ? 'acknowledged' : action === 'dismiss' ? 'dismissed' : action === 'reopen' ? 'reopened' : 'resolved';
  await insertFindingEvent(client, w, p, {
    findingId, at: new Date(now).toISOString(), kind: eventKind, actorId: actorId || null,
    note: reason || null, evidenceHash: next.evidenceHash, evidence: next.evidence || [],
  });
  await appendChangeLog(client, w, p, [{
    kind: 'finding', subjectType: 'finding', subjectId: findingId,
    roleKeys: next.humanIntervention ? [] : [next.responsibleRoleKey].filter(Boolean),
    at: new Date(now).toISOString(),
    payload: { eventKind, note: reason || null, title: next.title, category: next.category, severity: next.severity, state: next.state, actorId: actorId || null, lifecycleAction: action },
  }], null);
  return { finding: next, changed: true };
}

export async function listIdentityCorrections(client, w, p) {
  const { rows } = await client.query('SELECT * FROM ops_identity_corrections WHERE w=$1 AND p=$2 ORDER BY created_at DESC', [w, p]);
  return rows.map((row) => ({
    id: row.id, subjectType: row.subject_type, subjectKey: row.subject_key, roleKey: row.role_key,
    confidence: row.confidence, reason: row.reason, actorId: row.actor_id, createdAt: row.created_at,
  }));
}

export async function addIdentityCorrection(client, w, p, { subjectType, subjectKey, roleKey, confidence = 'confirmed', reason, actorId }) {
  const id = `corr_${randomUUID()}`;
  await client.query(`INSERT INTO ops_identity_corrections (w,p,id,subject_type,subject_key,role_key,confidence,reason,actor_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
  [w, p, id, subjectType, subjectKey, roleKey, confidence, reason, actorId]);
  return { id, subjectType, subjectKey, roleKey, confidence, reason, actorId };
}

export async function removeIdentityCorrection(client, w, p, id) {
  const result = await client.query('DELETE FROM ops_identity_corrections WHERE w=$1 AND p=$2 AND id=$3', [w, p, id]);
  return result.rowCount > 0;
}

// ---------- derived entities & events ----------

function entityList(repoId, model) {
  const list = [];
  const push = (type, id, data, { confidence = null, sourceUrls = [], repo = repoId } = {}) => {
    list.push({ repoId: repo, type, id: String(id), data, confidence, sourceUrls });
  };
  for (const role of model.roles || []) push('role', role.id, role, { confidence: role.attribution?.latestActivityConfidence || null, sourceUrls: role.lastObservedActivity?.sourceUrl ? [role.lastObservedActivity.sourceUrl] : [] });
  for (const link of model.identityLinks || []) push('identity_link', link.id, link, { confidence: link.confidence, sourceUrls: link.evidenceUrls || [] });
  for (const worker of model.tempWorkers || []) push('temp_worker', worker.id, worker, { confidence: worker.confidence, sourceUrls: worker.sourceUrl ? [worker.sourceUrl] : [] });
  for (const item of model.ambiguousRecords || []) push('ambiguity', item.id, item, { confidence: item.confidence, sourceUrls: item.url ? [item.url] : [] });
  for (const item of model.assignments || []) push('assignment', item.id, item, { confidence: item.confidence, sourceUrls: item.sourceUrl ? [item.sourceUrl] : [] });
  for (const item of model.ownership || []) push('ownership', item.id, item, { confidence: item.confidence, sourceUrls: item.sourceUrl ? [item.sourceUrl] : [] });
  for (const item of model.products || []) push('product', item.key, item, { confidence: 'strongly_inferred', sourceUrls: item.docUrl ? [item.docUrl] : [] });
  for (const item of model.milestones || []) push('milestone', item.id, item, { confidence: 'strongly_inferred' });
  for (const item of model.workItems || []) push('work_item', item.id, item, { confidence: item.confidence, sourceUrls: item.sourceUrl ? [item.sourceUrl] : [] });
  for (const item of model.verifications || []) {
    const data = { ...item };
    delete data.searchText;
    push('verification', item.id, data, { confidence: item.confidence, sourceUrls: item.source?.url ? [item.source.url] : [] });
  }
  for (const item of model.verificationRequests || []) {
    const data = { ...item };
    delete data.searchText;
    push('verification_request', item.id, data, { confidence: item.confidence, sourceUrls: [item.source?.url, item.matchedVerification?.sourceUrl].filter(Boolean) });
  }
  for (const item of model.releaseBlockers || []) {
    const data = { ...item };
    delete data.searchText;
    push('release_blocker', item.id, data, { confidence: 'confirmed', sourceUrls: [item.docUrl, ...(item.evidence || []).map((e) => e.url)].filter(Boolean) });
  }
  for (const item of model.decisions || []) push('decision', item.id, item, { confidence: item.confidence, sourceUrls: item.sourceUrl ? [item.sourceUrl] : [] });
  for (const item of model.handoffs || []) push('handoff', item.id, item, { confidence: item.confidence, sourceUrls: [item.sourceUrl, item.acknowledgement?.sourceUrl, item.completion?.sourceUrl].filter(Boolean) });
  for (const item of model.acknowledgements || []) push('acknowledgement', item.id, item, { confidence: 'strongly_inferred', sourceUrls: item.sourceUrl ? [item.sourceUrl] : [] });
  for (const item of model.statusReports || []) push('status_report', item.id, item, { confidence: 'strongly_inferred', sourceUrls: item.sourceUrl ? [item.sourceUrl] : [] });
  for (const item of model.claims || []) push('claim', item.id, item, { confidence: item.confidence, sourceUrls: item.source?.url ? [item.source.url] : [] });
  if (model.release) push('release', `release:${model.release.version || 'current'}`, model.release, { confidence: 'confirmed', sourceUrls: [model.release.docUrl].filter(Boolean), repo: '' });
  for (const item of model.pins || []) push('pin', `${item.docPath}:${item.label}:${item.branch}:${item.revision}`, item, { confidence: 'strongly_inferred', sourceUrls: [item.docUrl].filter(Boolean) });
  for (const item of model.documents || []) {
    const { content, ...meta } = item;
    push('document', item.id, meta, { confidence: 'confirmed', sourceUrls: [item.sourceUrl].filter(Boolean) });
  }
  for (const item of model.reportingDefects || []) push('reporting_defect', item.id, item, { confidence: 'strongly_inferred', sourceUrls: [item.sourceUrl].filter(Boolean) });
  for (const item of model.reportingResolutions || []) push('reporting_resolution', item.id, item, { confidence: 'strongly_inferred', sourceUrls: [item.sourceUrl].filter(Boolean) });
  for (const item of model.candidateDeclarations || []) {
    const data = { ...item };
    delete data.rawText;
    push('candidate_declaration', item.id, data, { confidence: item.confidence, sourceUrls: [item.sourceUrl].filter(Boolean), repo: '' });
  }
  for (const item of model.candidateGateFindings || []) {
    const data = { ...item };
    delete data.rawText;
    push('candidate_gate_finding', item.id, data, { confidence: 'confirmed', sourceUrls: [item.sourceUrl, ...(item.evidenceUrls || [])].filter(Boolean), repo: '' });
  }
  for (const item of model.integrationGaps || []) {
    const data = { ...item };
    push('integration_gap', item.id, data, { confidence: 'confirmed', sourceUrls: [item.sourceUrl, ...(item.evidenceUrls || [])].filter(Boolean), repo: '' });
  }
  for (const item of model.packagingReviews || []) {
    const data = { ...item };
    push('packaging_review', item.id, data, { confidence: 'strongly_inferred', sourceUrls: [item.sourceUrl, ...(item.validation?.evidence || []).map((ev) => ev.url)].filter(Boolean), repo: '' });
  }
  for (const item of model.candidateSequence || []) {
    push('candidate_sequence', `candidate-sequence:${item.revision}`, item, { confidence: item.confidence || null, sourceUrls: item.sourceUrl ? [item.sourceUrl] : [], repo: '' });
  }
  for (const item of model.actionableSubjects || []) push('actionable_subject', item.id, item, { confidence: item.confidence || 'strongly_inferred', sourceUrls: (item.sourceEvidence || []).map(ev => ev.url).filter(Boolean), repo: '' });
  for (const item of model.documentAcceptanceClaims || []) push('document_acceptance_claim', item.id, item, { confidence: item.confidence || 'strongly_inferred', sourceUrls: [item.sourceUrl].filter(Boolean), repo: '' });
  for (const item of model.releaseArtifacts || []) push('release_artifact', item.id, item, { confidence: 'strongly_inferred', sourceUrls: item.sourceUrl ? [item.sourceUrl] : [], repo: '' });
  for (const item of model.productDefects || []) push('product_defect', item.id, item, { confidence: item.confirmed ? 'confirmed' : 'strongly_inferred', sourceUrls: item.sourceUrl ? [item.sourceUrl] : [], repo: '' });
  for (const item of model.versionDiscrepancies || []) push('version_discrepancy', item.id, item, { confidence: 'confirmed', sourceUrls: item.sourceUrl ? [item.sourceUrl] : [], repo: '' });
  for (const item of model.forgeCombinations || []) push('forge_verification_combination', item.id, item, { confidence: 'strongly_inferred', sourceUrls: item.sourceUrl ? [item.sourceUrl] : [], repo: '' });
  for (const item of model.respinUpdates || []) {
    const data = { ...item };
    delete data.rawText;
    push('respin_update', item.id, data, { confidence: 'strongly_inferred', sourceUrls: [item.sourceUrl].filter(Boolean), repo: '' });
  }
  push('gate_meta', `gates:${repoId}`, { ...(model.gates || {}), parseErrors: model.parseErrors || [], generatedAt: model.generatedAt }, { confidence: 'strongly_inferred', repo: '' });
  push('snapshot_meta', `snapshot:${repoId}`, {
    generatedAt: model.generatedAt, repository: model.repository,
    counts: {
      roles: (model.roles || []).length, verifications: (model.verifications || []).length,
      verificationRequests: (model.verificationRequests || []).length, releaseBlockers: (model.releaseBlockers || []).length,
      workItems: (model.workItems || []).length, decisions: (model.decisions || []).length,
      handoffs: (model.handoffs || []).length, timelineEvents: (model.timelineEvents || []).length,
      candidateDeclarations: (model.candidateDeclarations || []).length, candidateGateFindings: (model.candidateGateFindings || []).length,
      integrationGaps: (model.integrationGaps || []).length, packagingReviews: (model.packagingReviews || []).length, releaseArtifacts: (model.releaseArtifacts || []).length, productDefects: (model.productDefects || []).length, forgeCombinations: (model.forgeCombinations || []).length,
      actionableSubjects: (model.actionableSubjects || []).length,
      respinUpdates: (model.respinUpdates || []).length,
    },
  }, { confidence: 'strongly_inferred', repo: '' });
  return list;
}

export async function persistModel(client, w, p, repoId, model, findings, findingEvents) {
  const entities = entityList(repoId, model);
  const revision = sha256({
    entities: entities.map((entity) => [entity.type, entity.id, entity.data]),
    findings: findings.map((finding) => [finding.id, finding.category, finding.state, finding.evidenceHash, finding.title, finding.summary, finding.evidence]),
    events: (model.timelineEvents || []).map((event) => [event.eventKey, event.occurredAt, event.roleKey, event.revision, event.contentHash]),
  });
  const existingSnapshot = await getSnapshot(client, w, p, repoId);
  const summary = {
    generatedAt: model.generatedAt, entities: entities.length, events: (model.timelineEvents || []).length,
    findings: findings.length, openFindings: findings.filter((finding) => finding.state !== 'resolved').length,
    revision,
  };
  if (existingSnapshot?.revision === revision && findingEvents.length === 0) {
    await client.query(`INSERT INTO ops_snapshots (w,p,repo_id,revision,last_reconciled_at,summary,updated_at)
      VALUES ($1,$2,$3,$4,clock_timestamp(),$5,clock_timestamp())
      ON CONFLICT (w,p,repo_id) DO UPDATE SET last_reconciled_at=clock_timestamp(), updated_at=clock_timestamp()`,
    [w, p, repoId, revision, JSON.stringify(summary)]);
    return { entities: entities.length, events: (model.timelineEvents || []).length, findings: findings.length, findingEvents: 0, revision, unchanged: true };
  }
  const types = [...new Set(entities.map((entity) => entity.type))];
  const trackedEntityTypes = ['candidate_declaration', 'candidate_sequence', 'release_artifact', 'product_defect', 'version_discrepancy', 'forge_verification_combination', 'integration_gap', 'respin_update', 'packaging_review', 'verification', 'verification_request', 'handoff', 'decision', 'work_item', 'release_blocker', 'product'];
  const existingTrackedRows = (await client.query('SELECT entity_type, entity_id, data FROM ops_entities WHERE w=$1 AND p=$2 AND entity_type = ANY($3::text[])', [w, p, trackedEntityTypes])).rows;
  const existingTracked = new Map(existingTrackedRows.map((row) => [`${row.entity_type}|${row.entity_id}`, {hash: sha256(row.data), data: row.data}]));
  const existingEvents = new Map((await client.query('SELECT event_key, content_hash FROM ops_events WHERE w=$1 AND p=$2 AND repo_id=$3', [w, p, repoId])).rows.map((row) => [row.event_key, row.content_hash]));
  const existingEventKeys = new Set(existingEvents.keys());
  const existingTypesRows = (await client.query('SELECT DISTINCT entity_type FROM ops_entities WHERE w=$1 AND p=$2 AND (repo_id=$3 OR repo_id=\'\')', [w, p, repoId])).rows;
  const deleteTypes = [...new Set([...types, ...existingTypesRows.map((row) => row.entity_type)])];
  await client.query('DELETE FROM ops_entities WHERE w=$1 AND p=$2 AND entity_type = ANY($3::text[]) AND (repo_id=$4 OR repo_id=\'\')', [w, p, deleteTypes, repoId]);
  for (const entity of entities) {
    await client.query(`INSERT INTO ops_entities (w,p,repo_id,entity_type,entity_id,data,confidence,source_urls,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp())
      ON CONFLICT (w,p,entity_type,entity_id) DO UPDATE SET repo_id=EXCLUDED.repo_id, data=EXCLUDED.data,
        confidence=EXCLUDED.confidence, source_urls=EXCLUDED.source_urls, updated_at=clock_timestamp()`,
    [w, p, entity.repoId, entity.type, entity.id, JSON.stringify(entity.data), entity.confidence, JSON.stringify(entity.sourceUrls || [])]);
  }
  for (const event of model.timelineEvents || []) {
    await client.query(`INSERT INTO ops_events (w,p,repo_id,event_key,kind,occurred_at,observed_at,actor_login,actor_id,role_key,source_type,source_id,source_url,revision,title,summary,payload,content_hash)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
      ON CONFLICT (w,p,repo_id,event_key) DO UPDATE SET kind=EXCLUDED.kind, occurred_at=EXCLUDED.occurred_at,
        observed_at=EXCLUDED.observed_at, actor_login=EXCLUDED.actor_login, actor_id=EXCLUDED.actor_id,
        role_key=EXCLUDED.role_key, source_type=EXCLUDED.source_type, source_id=EXCLUDED.source_id,
        source_url=EXCLUDED.source_url, revision=EXCLUDED.revision, title=EXCLUDED.title, summary=EXCLUDED.summary,
        payload=EXCLUDED.payload, content_hash=EXCLUDED.content_hash`,
    [w, p, repoId, event.eventKey, event.kind, event.occurredAt, event.observedAt || model.generatedAt,
      event.actorLogin, event.actorId, event.roleKey, event.sourceType, event.sourceId, event.sourceUrl,
      event.revision, event.title, event.summary, JSON.stringify(event.payload || {}), event.contentHash]);
  }
  const eventKeys = (model.timelineEvents || []).map((event) => event.eventKey);
  if (eventKeys.length) {
    await client.query('DELETE FROM ops_events WHERE w=$1 AND p=$2 AND repo_id=$3 AND NOT (event_key = ANY($4::text[]))', [w, p, repoId, eventKeys]);
  } else {
    await client.query('DELETE FROM ops_events WHERE w=$1 AND p=$2 AND repo_id=$3', [w, p, repoId]);
  }
  await persistFindings(client, w, p, findings, findingEvents);
  await client.query(`INSERT INTO ops_snapshots (w,p,repo_id,revision,last_reconciled_at,summary,updated_at)
    VALUES ($1,$2,$3,$4,clock_timestamp(),$5,clock_timestamp())
    ON CONFLICT (w,p,repo_id) DO UPDATE SET revision=EXCLUDED.revision, last_reconciled_at=clock_timestamp(),
      summary=EXCLUDED.summary, updated_at=clock_timestamp()`,
  [w, p, repoId, revision, JSON.stringify(summary)]);
  // Durable change log for resumable agent cursors. Only real changes are
  // appended; unchanged reconciliations return before this point.
  const changeEntries = [];
  const roles = model.roles || [];
  const humanRoles = roles.filter((role) => role.kind === 'human').map((role) => role.key);
  const withHuman = (keys) => [...new Set([...(keys || []).filter(Boolean), ...humanRoles])];
  const primaryProduct = (model.products || []).find((product) => product.independent !== true) || (model.products || [])[0] || null;
  const rolesForProduct = (productKey) => {
    const matching = roles.filter((role) => Array.isArray(role.productKeys) ? role.productKeys.includes(productKey) : false).map((role) => role.key);
    if (matching.length) return matching;
    return roles.filter((role) => role.kind === 'persistent' || role.kind === 'human').map((role) => role.key);
  };
  const findingById = new Map(findings.map((finding) => [finding.id, finding]));
  for (const event of findingEvents) {
    const finding = findingById.get(event.findingId) || null;
    const roleKeys = withHuman([
      finding?.responsibleRoleKey,
      ...(finding?.productKey ? rolesForProduct(finding.productKey) : []),
    ]);
    changeEntries.push({
      kind: 'finding', subjectType: 'finding', subjectId: event.findingId,
      roleKeys,
      at: event.at, payload: {
        eventKind: event.kind, note: event.note || null, title: finding?.title || null,
        category: finding?.category || null, severity: finding?.severity || null, state: finding?.state || null,
        productKey: finding?.productKey || null, evidence: (finding?.evidence || []).slice(0, 3),
      },
    });
  }
  for (const event of model.timelineEvents || []) {
    const isNew = !existingEventKeys.has(event.eventKey);
    const changed = !isNew && existingEvents.get(event.eventKey) !== event.contentHash;
    if (!isNew && !changed) continue;
    const subject = event.payload?.subject || null;
    const audience = [...new Set([...(event.roleKeys || []), ...(event.payload?.roleKeys || []), ...(subject?.affectedRoleKeys || []), ...(event.roleKey ? [event.roleKey] : [])])];
    const roleKeys = withHuman(audience);
    changeEntries.push({
      kind: 'timeline', subjectType: event.sourceType || 'event', subjectId: event.sourceId || event.eventKey,
      roleKeys, at: event.occurredAt,
      payload: {
        eventKey: event.eventKey, eventKind: event.kind, title: event.title, summary: event.summary,
        sourceUrl: event.sourceUrl, revision: event.revision, roleKeys,
        ...(subject || {}),
      },
    });
  }
  // Compact field-level change summary for meaningful entity types. This
  // emits actionable subjects for verification/request/handoff/decision/work
  // changes rather than generic "entity updated" metadata.
  const changedFieldsBetween = (before, after) => {
    if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return [];
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].filter(key => JSON.stringify(before[key]) !== JSON.stringify(after[key])).sort().slice(0, 16);
  };
  const entityActionable = (entity, data, previous, changedFields) => {
    const base = { entityType: entity.type, entityId: entity.id, title: data.title || data.name || data.key || entity.id, action: previous ? 'updated' : 'created', changedFields };
    if (entity.type === 'verification' || entity.type === 'verification_request') return {...base, whatChanged: `${entity.type.replaceAll('_', ' ')} ${previous ? 'changed' : 'observed'}`, result: data.result || data.status || null, requestedAction: data.summary || data.title || null, targetRevision: data.primaryRevision || data.revision || null, sourceUrl: data.sourceUrl || data.source?.url || null};
    if (entity.type === 'handoff') return {...base, whatChanged: `handoff ${data.status || 'observed'}`, requestedAction: data.title || null, fromRoleKey: data.fromRoleKey || null, toRoleKey: data.toRoleKey || null, sourceUrl: data.sourceUrl || null};
    if (entity.type === 'decision') return {...base, whatChanged: `decision ${data.status || 'observed'}`, requestedAction: data.title || null, roleKey: data.roleKey || null, sourceUrl: data.sourceUrl || null};
    if (entity.type === 'release_blocker' || entity.type === 'product_defect') return {...base, whatChanged: `${entity.type.replaceAll('_', ' ')} ${data.status || 'observed'}`, productKey: data.productKey || null, ownerRoleKey: data.ownerRoleKey || null, sourceUrl: data.sourceUrl || data.docUrl || null};
    if (entity.type === 'work_item') return {...base, whatChanged: `work package ${data.state || 'observed'}`, productKey: data.productKey || null, ownerRoleKey: data.ownerRoleKey || null, milestone: data.milestone || null, targetRevision: data.sourceRef || null, sourceUrl: data.sourceUrl || null};
    if (entity.type === 'release_artifact') return {...base, whatChanged: 'artifact identity/transfer observed', sha256: data.sha256 || null, sourceRevision: data.revision || null, distribution: data.distribution || null, sourceUrl: data.sourceUrl || null};
    return {...base, productKey: data.productKey || null, sourceUrl: data.sourceUrl || data.docUrl || null};
  };
  for (const entity of entities) {
    if (!trackedEntityTypes.includes(entity.type)) continue;
    const hash = sha256(entity.data);
    const previous = existingTracked.get(`${entity.type}|${entity.id}`);
    if (previous !== undefined && previous.hash === hash) continue;
    const changedFields = changedFieldsBetween(previous?.data, entity.data);
    const productKey = entity.data?.productKey || (entity.type === 'forge_verification_combination' ? entity.data?.productKey : null) || primaryProduct?.key || null;
    const explicitRoles = [entity.data?.ownerRoleKey, entity.data?.responsibleRoleKey, entity.data?.targetRoleKey, entity.data?.fromRoleKey, entity.data?.toRoleKey, entity.data?.roleKey].filter(Boolean);
    const roleKeys = withHuman([...explicitRoles, ...(productKey ? rolesForProduct(productKey) : [])]);
    const actionable = entityActionable(entity, entity.data, previous?.data, changedFields);
    changeEntries.push({
      kind: 'entity', subjectType: entity.type, subjectId: entity.id, roleKeys, at: model.generatedAt,
      payload: { ...actionable, changedFields, roleKeys, entityType: entity.type, entityId: entity.id, data: entity.data, sourceEvidence: entity.sourceUrls || [] },
    });
  }
  await appendChangeLog(client, w, p, changeEntries, revision);
  return { entities: entities.length, events: (model.timelineEvents || []).length, findings: findings.length, findingEvents: findingEvents.length, revision, unchanged: false };
}

export async function loadEntities(client, w, p, { types = null } = {}) {
  const params = [w, p];
  let sql = 'SELECT entity_type, entity_id, repo_id, data, confidence, source_urls, updated_at FROM ops_entities WHERE w=$1 AND p=$2';
  if (Array.isArray(types) && types.length) { params.push(types); sql += ' AND entity_type = ANY($3::text[])'; }
  sql += ' ORDER BY entity_type, entity_id';
  const { rows } = await client.query(sql, params);
  const byType = {};
  for (const row of rows) {
    if (!byType[row.entity_type]) byType[row.entity_type] = [];
    byType[row.entity_type].push({ ...row.data, _entityId: row.entity_id, _repoId: row.repo_id, _confidence: row.confidence, _sourceUrls: row.source_urls, _updatedAt: row.updated_at });
  }
  return byType;
}

export async function loadTimeline(client, w, p, limit = 1200) {
  const { rows } = await client.query(`SELECT * FROM ops_events WHERE w=$1 AND p=$2 ORDER BY occurred_at DESC, event_key DESC LIMIT $3`, [w, p, limit]);
  return rows.map((row) => ({
    eventKey: row.event_key, kind: row.kind, occurredAt: row.occurred_at, observedAt: row.observed_at,
    actorLogin: row.actor_login, actorId: row.actor_id, roleKey: row.role_key, sourceType: row.source_type,
    sourceId: row.source_id, sourceUrl: row.source_url, revision: row.revision, title: row.title,
    summary: row.summary, payload: row.payload || {},
  }));
}

export async function enqueueSyncRequest(client, w, p, { repoId = null, actorId, sourceKeys = [], reason = null, targets = [], budget = {}, mode = null } = {}) {
  const keys = [...new Set((Array.isArray(sourceKeys) ? sourceKeys : []).filter(key => typeof key === 'string' && /^[a-z][a-z0-9_:-]{1,60}$/i.test(key)))].slice(0, 4);
  const safeTargets = (Array.isArray(targets) ? targets : []).slice(0, 8).map(target => ({
    kind: String(target?.kind || 'source').slice(0, 40), sourceKey: target?.sourceKey || null,
    commentId: target?.commentId || null, pullNumber: Number.isInteger(target?.pullNumber) ? target.pullNumber : null,
    reason: String(target?.reason || '').slice(0, 240),
  }));
  const safeBudget = {
    maxTargets: Math.min(8, Math.max(1, Number(budget?.maxTargets) || 4)),
    maxSeconds: Math.min(60, Math.max(1, Number(budget?.maxSeconds) || 15)),
    maxRequests: Math.min(20, Math.max(1, Number(budget?.maxRequests) || 8)),
  };
  const { rows } = await client.query(`INSERT INTO ops_sync_requests (w,p,repo_id,requested_by,source_keys,reason,targets,budget,mode)
    VALUES ($1,$2,$3,$4,$5::text[],$6,$7::jsonb,$8::jsonb,$9) RETURNING id`, [w, p, repoId, actorId, keys, reason ? String(reason).slice(0, 240) : null, JSON.stringify(safeTargets), JSON.stringify(safeBudget), mode === 'full' ? 'full' : null]);
  return String(rows[0].id);
}
