// Disposable integration seed. Runs inside the isolated development container
// via stdin; occupies a fresh project/workspace with synthetic relay-mesh data.
import pg from 'pg';
import {saveProjectConfig} from '/app/apps/api/operations/store.mjs';
import {extractModel} from '/app/apps/api/operations/extract.mjs';
import {persistModel} from '/app/apps/api/operations/persist.mjs';

const w = process.env.SEED_WORKSPACE_ID;
const p = process.env.SEED_PROJECT_ID;
if (!w || !p) throw new Error('SEED_WORKSPACE_ID and SEED_PROJECT_ID required');
const now = new Date().toISOString();
const sha = ch => ch.repeat(64);
const rev = ch => ch.repeat(40);
const pool = new pg.Pool({connectionString: 'postgresql://rizzforge@localhost/rizzforge?host=%2Frun%2Frizzforge-pg'});
const client = await pool.connect();
const config = {
  schemaVersion: 1, projectKey: 'relay-mesh-integration', displayName: 'Relay Mesh Integration Project',
  description: 'Disposable synthetic project for v2.5 integration verification.',
  repositories: [{provider: 'github', owner: 'acme-robotics', name: 'relay-mesh', alias: 'relay', defaultBranch: 'trunk'}],
  roles: [
    {key: 'linux-coordinator', name: 'Relay Coordinator', kind: 'persistent', responsibilities: ['Coordination'], productKeys: ['gateway-core', 'mesh-cli'], seesAllWork: true, canVerify: false, workVisibility: {all: true}},
    {key: 'verifier', name: 'Firmware Verifier', kind: 'persistent', responsibilities: ['Verification'], productKeys: ['gateway-core'], canVerify: true, workVisibility: {products: ['gateway-core']}},
    {key: 'release-engineering', name: 'Release Assembly', kind: 'persistent', responsibilities: ['Release assembly'], productKeys: ['gateway-core', 'mesh-cli'], releaseAssemblyAuthority: true, workVisibility: {all: true}},
    {key: 'owner-human', name: 'Owner', kind: 'human', responsibilities: ['Owner review'], seesAllWork: true, seesOwnerDecisions: true, workVisibility: {all: true}},
  ],
  products: [
    {key: 'gateway-core', name: 'Gateway Core', kind: 'firmware', aliases: ['Gateway Core', 'gateway firmware'], matchTerms: ['gateway', 'firmware'], platforms: ['linux', 'windows'], independent: false},
    {key: 'mesh-cli', name: 'Mesh CLI', kind: 'cli', aliases: ['Mesh CLI', 'meshctl'], matchTerms: ['meshctl'], platforms: ['linux'], independent: true},
  ],
  milestones: [{key: 'M1', label: 'M1 Foundation', patterns: ['M1'], productKey: 'gateway-core'}],
  architecture: {components: [], relationships: []}, sharedSurfaces: [], documents: [],
};
const repoId = 'acme-robotics/relay-mesh';
const evidence = {
  meta: {generatedAt: now}, repository: {id: repoId, fullName: repoId, htmlUrl: 'https://example.invalid/acme-robotics/relay-mesh'},
  branches: [], pulls: [], issues: [], commits: [], documents: [], checks: [], reviews: [], reviewComments: [], releases: [], tags: [],
  comments: [{commentKey: 'issue_comment:870001', body: '## Firmware package verification — relay-mesh-2.4.1.tar.gz\n\n- SHA-256: `' + sha('a') + '`\n- Exact Source Identity: commit `' + rev('b') + '`\n- Result: `7 passed, 0 failed, 0 skipped`\n- Passed checks: `boot-selftest`, `signature-envelope`\n- Verifier: firmware-verifier', authorLogin: 'fixture-bot', createdAt: '2026-12-18T13:30:00Z', htmlUrl: 'https://example.invalid/acme-robotics/relay-mesh/issues/1#issuecomment-870001', pullNumber: 7}],
};
try {
  await client.query('BEGIN');
  await client.query("SELECT set_config('rf.workspace',$1,true), set_config('rf.project',$2,true)", [w, p]);
  await saveProjectConfig(client, {workspaceId: w, projectId: p}, config);
  // Production extraction + persistence path exercised on synthetic extracted input.
  const model = extractModel(config, evidence, {now});
  await persistModel(client, w, p, repoId, model, [], []);
  // Normalized persisted entities for explain/ambiguity/eligibility scenarios.
  const subjects = [
    {id: 'actionable:comment:880001', commentId: '880001', action: 'verification_request', actionable: true, whatChanged: 'Verify gateway firmware archive integrity', requestedAction: 'Please verify exact gateway firmware package on Linux for gateway-core.', requestedReceiverRoleKey: 'verifier', responsibleRoleKey: 'verifier', requestedReceiverRoleKeys: ['verifier'], evidenceAuthorRoleKey: 'release-engineering', affectedRoleKeys: ['verifier', 'release-engineering'], productKey: 'gateway-core', targetRevision: rev('b'), targetTree: rev('c'), artifactNames: ['relay-mesh-2.4.1.tar.gz'], artifactSha256: sha('a'), occurredAt: '2026-12-18T13:30:00Z', observedAt: '2026-12-18T13:30:05Z', sourceUrl: 'https://example.invalid/acme-robotics/relay-mesh/issues/1#issuecomment-880001', sourceEvidence: [{type: 'comment', commentId: '880001', url: 'https://example.invalid/acme-robotics/relay-mesh/issues/1#issuecomment-880001', excerpt: 'Please verify exact gateway firmware package on Linux for gateway-core.'}], statementClaims: [{kind: 'requirement_or_expectation', activeFailure: false, text: 'must fail on corrupt input'}], confidence: 'strongly_inferred'},
    {id: 'actionable:comment:880002', commentId: '880002', action: 'verification_assessment', actionable: true, whatChanged: 'Mesh CLI package verification failed meshctl-scope', requestedAction: 'record verification execution/result/compliance separately', evidenceAuthorRoleKey: 'verifier', affectedRoleKeys: ['verifier'], productKey: 'mesh-cli', artifactNames: ['relay-mesh-2.4.1.tar.gz'], artifactSha256: sha('d'), targetRevision: rev('e'), occurredAt: '2026-12-18T13:31:00Z', observedAt: '2026-12-18T13:31:05Z', sourceUrl: 'https://example.invalid/acme-robotics/relay-mesh/issues/2#issuecomment-880002', result: 'failed', verificationRun: {verifierRevision: 'mesh-v1', result: 'failed', failedChecks: ['meshctl-scope'], passedChecks: ['credits'], platform: 'Linux'}, sourceEvidence: [{commentId: '880002', sourceUrl: 'https://example.invalid/acme-robotics/relay-mesh/issues/2#issuecomment-880002', excerpt: 'Mesh CLI package verification failed meshctl-scope'}], confidence: 'strongly_inferred'},
    {id: 'actionable:comment:880003', commentId: '880003', action: 'verification_assessment', actionable: true, whatChanged: 'Gateway firmware package verification failed gateway-boot on Windows', requestedAction: 'record verification execution/result/compliance separately', evidenceAuthorRoleKey: 'verifier', affectedRoleKeys: ['verifier'], productKey: 'gateway-core', artifactNames: ['relay-mesh-2.4.1.tar.gz'], artifactSha256: sha('a'), targetRevision: rev('b'), occurredAt: '2026-12-18T13:32:00Z', observedAt: '2026-12-18T13:32:05Z', sourceUrl: 'https://example.invalid/acme-robotics/relay-mesh/issues/1#issuecomment-880003', result: 'failed', verificationRun: {verifierRevision: 'gw-v1', result: 'failed', failedChecks: ['gateway-boot'], passedChecks: ['signature-envelope'], platform: 'Windows'}, sourceEvidence: [{commentId: '880003', sourceUrl: 'https://example.invalid/acme-robotics/relay-mesh/issues/1#issuecomment-880003', excerpt: 'Gateway firmware package verification failed gateway-boot on Windows'}], confidence: 'strongly_inferred'},
  ];
  const requestEntities = [
    {id: 'verify:880001', commentId: '880001', title: 'Verify gateway firmware archive integrity', action: 'verification_request', status: 'pending_actionable', actionable: true, productKey: 'gateway-core', targetRoleKey: 'verifier', primaryRevision: rev('b'), targetRevision: rev('b'), occurredAt: '2026-12-18T13:30:00Z', sourceUrl: 'https://example.invalid/acme-robotics/relay-mesh/issues/1#issuecomment-880001', source: {url: 'https://example.invalid/acme-robotics/relay-mesh/issues/1#issuecomment-880001'}},
    {id: 'verify:880004', commentId: '880004', title: 'Second gateway verification request', action: 'verification_request', status: 'pending_actionable', actionable: true, productKey: 'gateway-core', targetRoleKey: 'verifier', targetRevision: rev('b'), occurredAt: '2026-12-18T13:33:00Z', sourceUrl: 'https://example.invalid/acme-robotics/relay-mesh/issues/1#issuecomment-880004', source: {url: 'https://example.invalid/acme-robotics/relay-mesh/issues/1#issuecomment-880004'}},
  ];
  for (const entity of subjects) await client.query(`INSERT INTO ops_entities (w,p,repo_id,entity_type,entity_id,data,confidence,source_urls) VALUES ($1,$2,'',$3,$4,$5::jsonb,$6,$7::jsonb)`, [w, p, 'actionable_subject', entity.id, JSON.stringify(entity), entity.confidence || 'strongly_inferred', JSON.stringify([entity.sourceUrl])]);
  for (const entity of requestEntities) await client.query(`INSERT INTO ops_entities (w,p,repo_id,entity_type,entity_id,data,confidence,source_urls) VALUES ($1,$2,'',$3,$4,$5::jsonb,$6,$7::jsonb)`, [w, p, 'verification_request', entity.id, JSON.stringify(entity), 'strongly_inferred', JSON.stringify([entity.sourceUrl])]);
  // Sanitized historical events/records for history comparison, applicability, deletion and pagination scenarios.
  const histSha = sha('9');
  const event = (key, kind, occurredAt, observedAt, revision, payload, title = '', sourceUrl = null, commentId = null) => ({key, kind, occurredAt, observedAt, revision, payload: {...payload, commentId}, title, sourceUrl});
  const events = [
    event('hist-e1', 'verification', '2026-12-18T10:00:00Z', '2026-12-18T10:00:05Z', 'rev1', {artifactName: 'scope-history.tar.gz', artifactSha256: histSha, result: 'failed', failedChecks: ['archive-integrity'], passedChecks: ['credits'], platform: 'Windows', verifierRevision: 'raw-v1', rawCentralDirectoryCheck: true, revision: 'rev1', productKey: 'gateway-core'}, 'Windows verification failed', 'https://example.invalid/acme/issues/1#issuecomment-980001', '980001'),
    event('hist-e2', 'verification', '2026-12-18T10:10:00Z', '2026-12-18T10:10:05Z', 'rev1', {artifactName: 'scope-history.tar.gz', artifactSha256: histSha, result: 'passed', failedChecks: [], passedChecks: ['archive-integrity', 'credits'], platform: 'Linux', verifierRevision: 'linux-v1', revision: 'rev1', productKey: 'gateway-core'}, 'Linux verification passed', 'https://example.invalid/acme/issues/1#issuecomment-980002', '980002'),
    event('hist-e3', 'verification', '2026-12-18T10:20:00Z', '2026-12-18T10:20:05Z', 'rev2', {artifactName: 'scope-history.tar.gz', artifactSha256: histSha, result: 'passed', failedChecks: [], passedChecks: ['archive-integrity', 'credits'], platform: 'Windows', verifierRevision: 'raw-v2', rawCentralDirectoryCheck: true, revision: 'rev2', productKey: 'gateway-core'}, 'Windows re-verification passed', 'https://example.invalid/acme/issues/1#issuecomment-980003', '980003'),
    event('hist-e4', 'defect', '2026-12-18T09:50:00Z', '2026-12-18T09:50:05Z', 'rev1', {key: 'defect-1', title: 'Archive corruption', status: 'open'}, 'Archive corruption defect'),
    event('hist-e5', 'defect_resolved', '2026-12-18T10:05:00Z', '2026-12-18T10:05:05Z', 'rev1', {resolvesDefectKey: 'defect-1'}, 'Archive defect resolved'),
    event('hist-e6', 'ownership', '2026-12-18T10:06:00Z', '2026-12-18T10:06:05Z', 'rev1', {target: 'artifact:scope-history.tar.gz', ownerRoleKey: 'release-engineering'}, 'Ownership changed'),
    event('hist-e7', 'candidate', '2026-12-18T10:07:00Z', '2026-12-18T10:07:05Z', 'rev2', {candidateKey: 'trunk', revision: 'rev2', status: 'superseded'}, 'Candidate superseded'),
    event('hist-future', 'verification', '2026-12-18T09:30:00Z', '2026-12-18T12:00:00Z', 'rev1', {artifactName: 'scope-history.tar.gz', artifactSha256: histSha, result: 'failed', failedChecks: ['future-observation'], passedChecks: [], platform: 'Windows', revision: 'rev1'}, 'Future-observed verification'),
  ];
  for (const e of events) {
    const contentHash = await (async () => { const {createHash} = await import('node:crypto'); return createHash('sha256').update(JSON.stringify(e.payload)).digest('hex'); })();
    await client.query(`INSERT INTO ops_events (w,p,repo_id,event_key,kind,occurred_at,observed_at,source_type,source_id,source_url,revision,title,summary,payload,content_hash)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'fixture',$4,$8,$9,$10,$11,$12::jsonb,$13)`, [w, p, repoId, e.key, e.kind, e.occurredAt, e.observedAt, e.sourceUrl, e.revision, e.title, e.title, JSON.stringify(e.payload), contentHash]);
  }
  const record = (id, sourceTimestamp, observedAt, body, deletedAt = null) => ({id, sourceTimestamp, observedAt, body, deletedAt});
  const records = [
    record('rec-active-pass', '2026-12-18T10:10:00Z', '2026-12-18T10:10:05Z', {artifactName: 'scope-history.tar.gz', artifactSha256: histSha, result: 'passed', failedChecks: [], passedChecks: ['archive-integrity', 'credits'], platform: 'Linux', verifierRevision: 'linux-v1', revision: 'rev1', productKey: 'gateway-core', commentId: '981001'}),
    record('rec-deleted', '2026-12-18T10:02:00Z', '2026-12-18T10:02:05Z', {artifactName: 'deleted-history.zip', artifactSha256: sha('8'), result: 'failed', failedChecks: ['deleted-scope'], passedChecks: [], platform: 'Windows', revision: 'rev1', commentId: '981002'}, '2026-12-18T10:45:00Z'),
    record('rec-superseded', '2026-12-18T10:03:00Z', '2026-12-18T10:03:05Z', {artifactName: 'superseded-history.zip', artifactSha256: sha('7'), result: 'passed', failedChecks: [], passedChecks: ['old-scope'], platform: 'Linux', revision: 'rev1', supersededAt: '2026-12-18T10:40:00Z', commentId: '981003'}),
    record('rec-corrected', '2026-12-18T10:04:00Z', '2026-12-18T10:04:05Z', {artifactName: 'corrected-history.zip', artifactSha256: sha('6'), result: 'failed', failedChecks: ['wrong-scope'], passedChecks: [], platform: 'Linux', revision: 'rev1', correctedAt: '2026-12-18T10:41:00Z', commentId: '981004'}),
  ];
  for (const r of records) {
    const contentHash = await (async () => { const {createHash} = await import('node:crypto'); return createHash('sha256').update(JSON.stringify(r.body)).digest('hex'); })();
    await client.query(`INSERT INTO ops_records (w,p,repo_id,source_type,source_id,source_key,source_url,revision,source_timestamp,first_observed_at,observed_at,deleted_at,confidence,content_hash,body,provenance)
      VALUES ($1,$2,$3,'verification',$4,$5,$6,'rev1',$7,$8,$9,$10,'confirmed',$11,$12::jsonb,$13::jsonb)`, [w, p, repoId, r.id, 'fixture:verification:' + r.id, 'https://example.invalid/acme/' + r.id, r.sourceTimestamp, r.observedAt, r.observedAt, r.deletedAt, contentHash, JSON.stringify(r.body), JSON.stringify({commentId: r.body.commentId, fixture: true})]);
  }
  // Bounded change log entries for whatChangedSincePreviousObservation.
  await client.query(`INSERT INTO ops_change_log (w,p,kind,subject_type,subject_id,role_keys,at,revision,payload) VALUES ($1,$2,'verification','issue_comment',$3,$4::text[],$5,'rev1',$6::jsonb)`, [w, p, 'subject:880001', ['linux-coordinator'], '2026-12-18T13:30:06Z', JSON.stringify({title: 'Verification request observed', sourceUrl: 'https://example.invalid/acme-robotics/relay-mesh/issues/1#issuecomment-880001', commentId: '880001'})]);
  await client.query('COMMIT');
  console.log(JSON.stringify({seeded: true, extractedModelEvents: model.timelineEvents?.length || 0, subjects: subjects.length, events: events.length, records: records.length}));
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  throw error;
} finally {
  client.release(); await pool.end();
}
