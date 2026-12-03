import { buildGoProposal, prepareGoPlan } from '../../apps/api/pi/go-plan.mjs';
import { studio } from '../../apps/api/studio.mjs';

export const actor = { workspaceId: 'garden', projectId: 'circuit', actorId: 'gardener', actorType: 'human', role: 'owner',
  displayName: 'Synthetic gardener', scopes: ['workspace:read', 'plan:edit', 'proposal:apply'] };
export const pi = { mode: 'go', revision: 2, providerId: 'opencode-go', modelId: 'kimi-k3' };
export const verifies = (from, to = 'path') => ({ from, to, type: 'verifies' });
export function fixture(selected = ['already', 'new_check']) {
  const record = (id, type, title) => ({ id, type, title, revision: 1, content: { text: title } });
  const state = { revision: 5, snapshots: {}, edges: [verifies('already'), verifies('human'), verifies('new_check', 'other')], artifacts: {
    path: record('path', 'requirement', 'Mark the garden path'),
    other: record('other', 'requirement', 'Describe the other path'),
    already: record('already', 'acceptance', 'Walk the route'),
    human: record('human', 'acceptance', 'Read the field guide'),
    new_check: record('new_check', 'acceptance', 'Find every marker'),
  } };
  state.artifacts.path.content.acceptanceIds = ['not_an_edge'];
  const { binding, sourceIds } = prepareGoPlan(state, actor, { requirement: { id: 'path', revision: 1 },
    acceptance: selected.map(id => ({ id, revision: 1 })) });
  const proposal = buildGoProposal(state, { id: 'turn', plan_binding: binding, source_ids: sourceIds,
    config_revision: pi.revision, profile: ['profile', 1, null, pi.providerId, pi.modelId] }, { text: 'Mark every turn.' });
  state.proposals = { [proposal.id]: proposal };
  const client = { query: async sql => {
    if (sql.startsWith('SELECT 1 FROM rf_pi_settings')) return { rowCount: 1 };
    if (sql.includes('JOIN rf_pi_profile')) return { rows: [{ config_revision: pi.revision, id: 'profile', revision: 1,
      provider_id: pi.providerId, model_id: pi.modelId }] };
    throw new Error(`Unexpected fixture query: ${sql}`);
  } };
  const body = { expectedRevision: proposal.revision, baseRevisions: proposal.baseRevisions };
  const apply = async payload => studio({ state, actor, client, op: 'applyProposal',
    params: { projectId: actor.projectId, proposalId: proposal.id }, body: payload, emit() {} });
  return { state, proposal, body, apply };
}
