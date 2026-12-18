// Synthetic disposable fixture for hydration acceptance tests. Runs inside the
// disposable container via stdin so no host database port is required.
import pg from 'pg';
import {saveProjectConfig} from '/app/apps/api/operations/store.mjs';

const w = process.env.SEED_WORKSPACE_ID;
const p = process.env.SEED_PROJECT_ID;
if (!w || !p) throw new Error('SEED_WORKSPACE_ID and SEED_PROJECT_ID are required');
const now = new Date().toISOString();
const sha = ch => ch.repeat(40);
const pool = new pg.Pool({connectionString: 'postgresql://rizzforge@localhost/rizzforge?host=%2Frun%2Frizzforge-pg'});
const client = await pool.connect();
const config = {
  schemaVersion: 1, projectKey: 'hydration-acceptance', displayName: 'Hydration Acceptance Project',
  description: 'Synthetic project used only by disposable hydration acceptance tests.',
  repositories: [{provider: 'github', owner: 'example', name: 'atlas', alias: 'atlas', defaultBranch: 'main'}],
  roles: [
    {key: 'lead', name: 'Lead Engineer', kind: 'persistent', responsibilities: ['Architecture'], productKeys: ['atlas-app'], components: [{key: 'core', name: 'Core runtime', paths: ['src/core/']}]},
    {key: 'verifier', name: 'Verifier', kind: 'persistent', responsibilities: ['Verification'], productKeys: ['atlas-app']},
    {key: 'operator', name: 'Operator', kind: 'human', responsibilities: ['Owner review']},
  ],
  products: [{key: 'atlas-app', name: 'Atlas Application', kind: 'desktop-application', aliases: ['Atlas'], productionPaths: ['src/'], platforms: ['linux']}],
  milestones: [{key: 'M1', label: 'M1 · Foundation', patterns: ['M1'], productKey: 'atlas-app'}],
  architecture: {
    components: [
      {key: 'core', name: 'Core runtime', kind: 'runtime', layer: 1, productKeys: ['atlas-app'], paths: ['src/core/'], summary: 'Core services'},
      {key: 'shared', name: 'Shared runtime', kind: 'shared_technology', layer: 2, productKeys: ['atlas-app'], paths: ['src/shared/'], summary: 'Shared services'},
    ],
    relationships: [{from: 'atlas-app', to: 'core', type: 'uses', label: 'uses core runtime'}, {from: 'atlas-app', to: 'shared', type: 'uses', label: 'uses shared runtime'}],
  },
};
const product = {key: 'atlas-app', name: 'Atlas Application', kind: 'desktop-application', summary: 'Atlas product', version: '1.2.0', platforms: ['linux'], sourceUrl: 'https://github.com/example/atlas/blob/main/README.md', confidence: 'confirmed', observedAt: now};
const roles = [
  {id: 'role:lead', key: 'lead', name: 'Lead Engineer', kind: 'persistent', responsibilities: ['Architecture'], productKeys: ['atlas-app'], confidence: 'confirmed', observedAt: now},
  {id: 'role:verifier', key: 'verifier', name: 'Verifier', kind: 'persistent', responsibilities: ['Verification'], productKeys: ['atlas-app'], confidence: 'confirmed', observedAt: now},
];
const workItem = (cardId, title, state, extra = {}) => ({
  id: `card:${cardId}`, cardId, kind: 'work_package', title, summary: title, state, status: state,
  productKey: 'atlas-app', milestone: 'M1', ownerRoleKey: 'lead', requires: [], sourceRef: sha('b'),
  sourceUrl: `https://github.com/example/atlas/issues/${cardId}`, confidence: 'confirmed', lastObservedAt: now, ...extra,
});
const work = [
  workItem('T1', 'Foundation task', 'active'),
  workItem('T2', 'Dependent task', 'planned', {requires: ['T1'], ownerRoleKey: 'verifier'}),
  workItem('T3', 'Ready task', 'planned'),
  workItem('T4', 'Review task', 'review'),
  workItem('T5', 'Verify task', 'review', {windowsVerification: true}),
  workItem('T6', 'Integrate verified task', 'review', {windowsVerification: true}),
  workItem('T7', 'Accepted task', 'accepted', {acceptanceEvidence: {sourcePath: 'docs/ledger.md', sourceRefSha: sha('a'), sourceUrl: 'https://github.com/example/atlas/blob/main/docs/ledger.md', note: 'Review evidence link and checks passed.', links: [{label: 'Review', path: 'docs/evidence/T7-review.md', url: 'https://github.com/example/atlas/blob/main/docs/evidence/T7-review.md'}], reviewEvidencePaths: ['docs/evidence/T7-review.md'], commitRefs: [sha('b').slice(0, 7)], reportedChecks: ['12 tests passed'], hasReviewOrApprovalWording: true, hasCheckWording: true, residualOpenChecks: []}}),
  workItem('T8', 'Deferred task', 'deferred'),
  workItem('T9', 'Superseded task', 'superseded'),
  workItem('T10', 'Mystery task', 'unrecognized-state'),
];
const entities = [
  ['role', 'role:lead', roles[0]], ['role', 'role:verifier', roles[1]], ['product', 'atlas-app', product],
  ['milestone', 'milestone:M1', {id: 'milestone:M1', key: 'M1', title: 'M1 · Foundation', productKey: 'atlas-app', total: 10, active: 1, review: 3, blocked: 1, planned: 2, accepted: 1, deferred: 1, remaining: 9, progressPct: 10, confidence: 'confirmed'}],
  ['ownership', 'ownership:lead:core', {id: 'ownership:lead:core', roleKey: 'lead', componentKey: 'core', component: 'Core runtime', productKey: 'atlas-app', paths: ['src/core/'], extractionMethod: 'config', confidence: 'strongly_inferred'}],
  ['assignment', 'assignment:lead', {id: 'assignment:lead', roleKey: 'lead', title: 'PR #4: Foundation', branch: 'task/foundation', state: 'open pull request', revision: sha('c'), confidence: 'strongly_inferred', observedAt: now, sourceUrl: 'https://github.com/example/atlas/pull/4'}],
  ...work.map(item => ['work_item', item.id, item]),
  ['verification', 'verification:T6', {id: 'verification:T6', title: 'Full gate for T6', result: 'passed', platform: 'linux', productKey: 'atlas-app', primaryRevision: sha('d'), treeSha: sha('e'), occurredAt: now, confidence: 'confirmed', source: {url: 'https://github.com/example/atlas/issues/6'}}],
  ['verification_request', 'verify:T6', {id: 'verify:T6', title: 'Verify T6 foundation on Linux', requirementId: 'T6', status: 'passed', primaryMatchId: 'verification:T6', primaryRevision: sha('d'), productKey: 'atlas-app', targetRoleKey: 'verifier', evidence: [], source: {url: 'https://github.com/example/atlas/issues/6'}}],
  ['verification_request', 'verify:T1', {id: 'verify:T1', title: 'Verify T1 foundation on Linux', requirementId: 'T1', status: 'pending', productKey: 'atlas-app', targetRoleKey: 'verifier', evidence: [], source: {url: 'https://github.com/example/atlas/issues/1'}}],
  ['release_blocker', 'blocker:docs', {id: 'blocker:docs', key: 'blocker:docs', title: 'Docs incomplete', impact: 'Release needs docs', status: 'open', productKey: 'atlas-app', ownerRoleKey: 'lead', confidence: 'confirmed'}],
  ['decision', 'decision:1', {id: 'decision:1', title: 'Use deterministic hydration', text: 'Adopt deterministic projection.', status: 'accepted', kind: 'accepted_directive', roleKey: 'operator', decidedAt: now, sourceUrl: 'https://github.com/example/atlas/issues/9'}],
  ['candidate_declaration', 'candidate:1', {id: 'candidate:1', revision: sha('d'), tree: sha('e'), branch: 'main', version: '1.2.0', declaredAt: now, sourceUrl: 'https://github.com/example/atlas/issues/10', confidence: 'confirmed', formal: true}],
];
try {
  await client.query('BEGIN');
  await client.query("SELECT set_config('rf.workspace',$1,true), set_config('rf.project',$2,true)", [w, p]);
  await saveProjectConfig(client, {workspaceId: w, projectId: p}, config);
  const repoId = 'example/atlas';
  await client.query("DELETE FROM ops_entities WHERE w=$1 AND p=$2 AND repo_id IN ('',$3)", [w, p, repoId]);
  for (const [type, id, data] of entities) {
    await client.query(`INSERT INTO ops_entities (w,p,repo_id,entity_type,entity_id,data,confidence,source_urls)
      VALUES ($1,$2,'',$3,$4,$5::jsonb,$6,$7::jsonb)`, [w, p, type, id, JSON.stringify(data), data.confidence || 'strongly_inferred', JSON.stringify(data.sourceUrl ? [data.sourceUrl] : [])]);
  }
  await client.query("DELETE FROM ops_branches WHERE w=$1 AND p=$2 AND repo_id=$3", [w, p, repoId]);
  await client.query("DELETE FROM ops_pull_requests WHERE w=$1 AND p=$2 AND repo_id=$3", [w, p, repoId]);
  await client.query(`INSERT INTO ops_branches (w,p,repo_id,name,head_sha,protected,observed_at) VALUES ($1,$2,$3,'task/foundation',$4,false,$5)`, [w, p, repoId, sha('c'), now]);
  await client.query(`INSERT INTO ops_pull_requests (w,p,repo_id,number,title,state,draft,merged,base_ref,head_ref,head_sha,author_login,created_at,updated_at,body,html_url,observed_at)
    VALUES ($1,$2,$3,4,'PR #4: Foundation for T1','open',false,false,'main','task/foundation',$4,'owner',$5,$5,'Foundation work','https://github.com/example/atlas/pull/4',$5)`, [w, p, repoId, sha('c'), now]);
  await client.query(`INSERT INTO ops_snapshots (w,p,repo_id,revision,last_reconciled_at,summary,updated_at)
    VALUES ($1,$2,$3,'acceptance-rev-1',$4,$5::jsonb,$4)
    ON CONFLICT (w,p,repo_id) DO UPDATE SET revision=EXCLUDED.revision, last_reconciled_at=EXCLUDED.last_reconciled_at, summary=EXCLUDED.summary, updated_at=EXCLUDED.updated_at`,
    [w, p, repoId, now, JSON.stringify({generatedAt: now, revision: 'acceptance-rev-1'})]);
  await client.query("DELETE FROM ops_hydration_projections WHERE w=$1 AND p=$2", [w, p]);
  await client.query("DELETE FROM ops_hydration_state WHERE w=$1 AND p=$2", [w, p]);
  await client.query("DELETE FROM ops_hydration_snapshots WHERE w=$1 AND p=$2", [w, p]);
  await client.query("DELETE FROM ops_hydration_adoptions WHERE w=$1 AND p=$2", [w, p]);
  await client.query('COMMIT');
  console.log(JSON.stringify({seeded: true, workItems: work.length}));
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  throw error;
} finally {
  client.release();
  await pool.end();
}
