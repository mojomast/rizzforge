import { exact, fail, makeProposal } from '../domain.mjs';
import { inRange, invocation } from '../restricted-process/protocol.mjs';

export { encode, frames, INPUT_LIMIT, OUTPUT_LIMIT, inRange, TURNS } from '../restricted-process/protocol.mjs';

export const SOCKET_PATH = '/run/rizzforge-pi/worker.sock';
export const MAX_OUTPUT_TOKENS = 512;
export const DEADLINE_MS = 12_000;
export const MAX_CONNECTIONS = 8;
const errors = new Set(['invalid_invocation', 'invalid_selection', 'invalid_link', 'invalid_output',
  'pi_model_unavailable', 'blocked_tool', 'budget_exceeded', 'provider_error', 'timeout']);
export const isWorkerError = (code) => errors.has(code);
export const isNonce = (x) => typeof x === 'string' && /^[a-f0-9]{32}$/.test(x);

// Reviewed synthetic pairs only. Keep this list aligned with the settings catalog contract.
export const modelStatement = (providerId, modelId) => {
  if (providerId === 'atlas-test' && modelId === 'atlas-small-v1') return 'Review the selected requirement against its acceptance criteria.';
  if (providerId === 'atlas-test' && modelId === 'atlas-precise-v1') return 'Verify the selected requirement against every selected acceptance criterion.';
  if (providerId === 'cedar-test' && modelId === 'cedar-planner-v1') return 'Plan a review of the selected requirement using its acceptance criteria.';
  fail('pi_model_unavailable');
};

export function testInvocation(providerId, modelId, selection, request, maxOutputTokens) {
  modelStatement(providerId, modelId);
  if (!inRange(maxOutputTokens, 1, MAX_OUTPUT_TOKENS) || request?.locale !== 'en') fail('invalid_invocation');
  const input = invocation(selection, request, maxOutputTokens);
  const types = splitSelection(input.selection);
  if (types.requirements.length !== 1 || !inRange(types.criteria.length, 1, 8) ||
      types.requirements.length + types.criteria.length + types.notes.length !== input.selection.length) fail('invalid_selection');
  return { ...input, providerId, modelId };
}

export function splitSelection(selection) {
  return {
    requirements: selection.filter(({ type }) => type === 'requirement').map(({ id }) => id),
    criteria: selection.filter(({ type }) => type === 'acceptance_criterion').map(({ id }) => id),
    notes: selection.filter(({ type }) => type === 'note').map(({ id }) => id),
  };
}

export function validateTestCandidate(candidate, selection) {
  const { proposal, widget } = makeProposal('test-worker', selection, candidate);
  if (proposal.changes.length !== 1 || proposal.changes[0].kind !== 'set_requirement') fail('invalid_output');
  return { changes: proposal.changes, sourceIds: proposal.sourceIds, widget };
}

export const turnFrame = (frame, type, turn) => exact(frame, ['type', 'turn', 'nonce']) &&
  frame.type === type && frame.turn === turn && isNonce(frame.nonce);
