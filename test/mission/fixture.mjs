import assert from 'node:assert/strict';
import { mission } from '../../apps/api/mission.mjs';
import { board } from '../../apps/api/board/index.mjs';
import { work } from '../../apps/api/work.mjs';
import { windowHttp } from '../../apps/api/windows/http.mjs';

const project = { projectId: 'garden', workspaceId: 'garden-workspace' };
const human = (actorId, role, scopes) => ({ ...project, actorId, role, actorType: 'human', displayName: actorId, scopes: ['workspace:read', ...scopes] });
export const owner = human('owner', 'owner', ['batch:release', 'window:authorize', 'card:review']);
export const reviewer = human('reviewer', 'reviewer', ['card:review']);
export const stranger = human('unassigned', 'reviewer', ['card:review']);
export const agent = { ...project, actorId: 'implementer', role: 'implementer', actorType: 'agent', scopes: ['workspace:read', 'card:claim', 'card:submit'] };
export const headSha = 'a'.repeat(40);

export async function fixture({ provider = false, failed = false, now = Date.now() } = {}) {
  const state = { approvedDigest: 'b'.repeat(64), fixture: true, artifacts: { field_report: { id: 'field_report', content: { text: 'not-part-of-mission-projection' } } },
    board: { plans: {}, approvedPlans: {}, batches: {}, cards: {}, attempts: {}, decisions: {} } };
  const planDigest = 'c'.repeat(64), planId = 'plan_one', batchId = 'batch_one';
  const wave = { index: 1, packages: ['marker', 'guide'], gates: [] };
  state.board.plans[planDigest] = { view: { id: planId, revision: 1, specificationDigest: state.approvedDigest, manifest: { waves: [wave] } },
    input: { projectId: project.projectId, maxParallel: 2, packages: [
      { id: 'marker', title: 'Prototype <b>marker</b>', requirements: ['contrast'], dependsOn: [], capabilities: [], effortMinutes: 5 },
      { id: 'guide', title: 'Write guide', requirements: ['contrast'], dependsOn: [], capabilities: [], effortMinutes: null },
    ] }, batches: {} };
  const live = new Map([[owner.actorId, owner], [reviewer.actorId, reviewer], [stranger.actorId, stranger], [agent.actorId, agent]]);
  const client = { async query(sql, args) {
    assert.deepEqual(args.slice(0, 2), [project.workspaceId, project.projectId]);
    if (sql.startsWith('SELECT a.id, a.display_name')) {
      assert.match(sql, /a\.revoked_at IS NULL/);
      assert.match(sql, /d\.activated_at IS NOT NULL AND d\.revoked_at IS NULL/);
      return { rows: [...live.values()].map(a => ({ id: a.actorId, name: a.displayName ?? a.actorId, type: a.actorType, role: a.role })) };
    }
    if (sql.startsWith('SELECT 1 FROM identity_actors')) return { rowCount: live.has(args[2]) ? 1 : 0 };
    if (sql.startsWith('SELECT a.id FROM identity_actors')) return { rows: args[2].filter(id => live.get(id)?.actorType === 'agent').map(id => ({ id })) };
    throw Error('Unexpected test query');
  } };
  const events = [];
  const f = { state, live, events, now, batchId, planId, planDigest };
  f.send = async (op, params = {}, body, actor = owner) => {
    const ctx = { method: body === undefined ? 'GET' : 'POST', op, state, params: { projectId: project.projectId, ...params }, body, actor, client,
      now: f.now, emit: (...args) => events.push(args), watermark: String(events.length) };
    return await mission(ctx) ?? await windowHttp(ctx) ?? await work(ctx) ?? board(ctx);
  };
  const { cardIds: [cardId, guideId] } = await f.send('releaseBatch', { planId, batchId }, { planDigest, wave: 1, expectedRevision: 1 });
  const lease = await f.send('claimCard', { cardId }, { expectedRevision: 1 }, agent);
  await f.send('submitCard', { cardId }, { attemptId: lease.id, fence: lease.fence, expectedRevision: lease.cardRevision,
    evidence: { headSha, artifactIds: ['field_report'], requirements: ['contrast'], risks: ['Nighttime visibility is estimated.'],
      tests: [{ command: '<em>visibility test</em>', outcome: failed ? 'failed' : 'passed', artifactId: 'field_report' }],
      ...(provider && { repositoryId: '123', baseRef: 'main', pullNumber: 42 }) } }, agent);
  Object.assign(f, { cardId, guideId, lease, view: a => f.send('studioMission', {}, undefined, a),
    assign: (a = reviewer) => f.send('assignReview', { cardId }, { reviewerId: a.actorId }),
    open: () => f.send('createAuthorizationWindow', {}, { startsAt: new Date(f.now).toISOString(), endsAt: new Date(f.now + 300_000).toISOString(),
      agentIds: [agent.actorId], batchIds: [batchId], repositoryIds: [], mergeMode: 'none', maxClaims: 1, policyVersion: 1 }) });
  return f;
}
