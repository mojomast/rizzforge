import { exact, fail, isId, isRevision } from '../../planner/domain.mjs';
import { chatText } from '../../planner/test-worker/chat-protocol.mjs';
import { suggestCanvasRequest } from '../../planner/test-worker/chat-canvas.mjs';
import { isWorkerError } from '../../planner/test-worker/protocol.mjs';
import { exchangeChat } from './chat-client.mjs';
import { GO_INPUT, GO_OUTPUT } from './go-allowance.mjs';
import { isGoModel } from '../../planner/opencode-go/models.mjs';

const SOCKET = '/run/rizzforge-go/worker.sock';
const errors = new Set(['go_unavailable', 'go_invalid_request', 'go_grant_denied', 'go_grant_binding_stale', 'go_grant_consumed', 'go_entitlement',
  'go_grant_binding_stale',
  'go_allowance', 'go_upstream', 'go_invalid_usage', 'go_timeout', 'go_credential_missing', 'go_invalid_key', 'go_rate_limited']);
export const isGoError = code => errors.has(code);

// Reserve half the conservative byte/token envelope for the sealed system
// prompt, optional tool schema and framing. Worker and broker independently
// enforce their full request envelope; no budget claim is accepted from Ask.
export const goText = text => chatText(text, GO_INPUT - 1024);

export function goResult(frame, ask) {
  const keys = ['type', 'text', 'outputTokens', 'inputTokens', 'billingSource', 'allowance'];
  const hasCanvas = frame != null && Object.hasOwn(frame, 'canvasRequest');
  if (hasCanvas) keys.push('canvasRequest');
  if (!exact(frame, keys) || frame.type !== 'go_result' || !chatText(frame.text, 2048) ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(frame.text) ||
      !['go', 'go-plus'].includes(frame.billingSource) || typeof frame.allowance !== 'number' ||
      !Number.isFinite(frame.allowance) || frame.allowance <= 0 || frame.allowance > 1 ||
      (hasCanvas && (typeof frame.canvasRequest !== 'string' || frame.canvasRequest !== suggestCanvasRequest(ask)))) fail('invalid_output');
  if (!Number.isSafeInteger(frame.inputTokens) || frame.inputTokens < 1 || frame.inputTokens > GO_INPUT ||
      !Number.isSafeInteger(frame.outputTokens) || frame.outputTokens < 1 || frame.outputTokens > GO_OUTPUT) fail('budget_exceeded');
  return { text: frame.text, inputTokens: frame.inputTokens, outputTokens: frame.outputTokens, billingSource: frame.billingSource, allowance: frame.allowance,
    ...(hasCanvas ? { canvasRequest: frame.canvasRequest } : {}) };
}

export function runGoChat({ row, text, signal, beforeTurn }) {
  const [profileId, profileRevision, , providerId, modelId] = row.profile;
  const { w: workspaceId, p: projectId, actor: actorId, id: turnId, go_grant_id: grantId } = row;
  const configRevision = Number(row.config_revision);
  if (![workspaceId, projectId, actorId, turnId, profileId, grantId].every(isId) ||
      ![configRevision, profileRevision].every(isRevision) || !isGoModel(providerId, modelId) || !goText(text)) fail('invalid_invocation');
  return exchangeChat({ path: SOCKET, invocation: { type: 'go_chat', providerId, modelId, text, workspaceId, projectId,
    actorId, turnId, configRevision, profileId, profileRevision, grantId }, signal, beforeTurn,
    result: frame => goResult(frame, text), isError: code => isGoError(code) || isWorkerError(code) });
}
