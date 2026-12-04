import { exact, fail, isId, isRevision } from '../../planner/domain.mjs';
import { chatText } from '../../planner/test-worker/chat-protocol.mjs';
import { suggestCanvasRequest } from '../../planner/test-worker/chat-canvas.mjs';
import { isWorkerError } from '../../planner/test-worker/protocol.mjs';
import { exchangeChat } from './chat-client.mjs';
import { GO_INPUT } from './go-allowance.mjs';
import { GO_OUTPUT_TOKENS, isGoModel } from '../../planner/opencode-go/models.mjs';
import { GRAPH_OUTPUT_TOKENS, INVALID_GRAPH_PLAN, isGraphOpIndex, isGraphResultError, relayIpcCodes, validGraphPlan } from '../../planner/opencode-go/graph-plan-wire.mjs';
import { relaySseCodes } from '../../planner/opencode-go/broker-wire.mjs';

const SOCKET = '/run/rizzforge-go/worker.sock';
const errors = new Set(['go_unavailable', 'go_invalid_request', 'go_grant_denied', 'go_grant_binding_stale', 'go_grant_consumed', 'go_entitlement',
  'go_allowance', 'go_upstream', 'go_invalid_usage', 'go_timeout', 'go_credential_missing', 'go_invalid_key', 'go_rate_limited', ...relaySseCodes, ...relayIpcCodes]);
export const isGoError = code => errors.has(code);

// Reserve half the conservative byte/token envelope for the sealed system
// prompt, optional tool schema and framing. Worker and broker independently
// enforce their full request envelope; no budget claim is accepted from Ask.
export const goText = text => chatText(text, GO_INPUT - 1024);

export function goResult(frame, ask, baseRevision) {
  const keys = ['type', 'outputTokens', 'inputTokens', 'billingSource', 'allowance'];
  const hasCanvas = frame != null && Object.hasOwn(frame, 'canvasRequest');
  let answer;
  if (frame?.type === 'graph_plan') {
    const graphPlan = { baseRevision: frame.baseRevision, summary: frame.summary, operations: frame.operations };
    if (!exact(frame, [...keys, 'baseRevision', 'summary', 'operations']) ||
        graphPlan.baseRevision !== baseRevision || !validGraphPlan(graphPlan)) fail('invalid_output');
    answer = { graphPlan };
  } else if (frame?.type === 'graph_plan_error') {
    const hasIndex = Object.hasOwn(frame, 'opIndex');
    if (!exact(frame, [...keys, 'baseRevision', 'graphError', ...(hasIndex ? ['opIndex'] : [])]) ||
        !isRevision(baseRevision) || frame.baseRevision !== baseRevision || !isGraphResultError(frame.graphError) ||
        (hasIndex && (frame.graphError !== INVALID_GRAPH_PLAN || !isGraphOpIndex(frame.opIndex)))) fail('invalid_output');
    answer = { graphError: frame.graphError, ...(hasIndex ? { opIndex: frame.opIndex } : {}) };
  } else {
    if (!exact(frame, [...keys, 'text', ...(hasCanvas ? ['canvasRequest'] : [])]) || frame.type !== 'go_result' || !chatText(frame.text, 2048) ||
        /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(frame.text) ||
        (hasCanvas && (baseRevision !== undefined || typeof frame.canvasRequest !== 'string' || frame.canvasRequest !== suggestCanvasRequest(ask)))) fail('invalid_output');
    answer = { text: frame.text, ...(hasCanvas ? { canvasRequest: frame.canvasRequest } : {}) };
  }
  if (!['go', 'go-plus'].includes(frame.billingSource) || typeof frame.allowance !== 'number' ||
      !Number.isFinite(frame.allowance) || frame.allowance <= 0 || frame.allowance > 1) fail('invalid_output');
  if (!Number.isSafeInteger(frame.inputTokens) || frame.inputTokens < 1 || frame.inputTokens > GO_INPUT ||
      !Number.isSafeInteger(frame.outputTokens) || frame.outputTokens < 1 || frame.outputTokens > (baseRevision === undefined ? GO_OUTPUT_TOKENS : GRAPH_OUTPUT_TOKENS)) fail('budget_exceeded');
  return { ...answer, inputTokens: frame.inputTokens, outputTokens: frame.outputTokens, billingSource: frame.billingSource, allowance: frame.allowance };
}

// The scheduler always uses the fixed production endpoint. Tests can connect
// the same exchange to an isolated Unix worker/broker pair.
export function runGoChat({ row, text, signal, beforeTurn }, { path = SOCKET } = {}) {
  const [profileId, profileRevision, , providerId, modelId] = row.profile;
  const { w: workspaceId, p: projectId, actor: actorId, id: turnId, go_grant_id: grantId } = row;
  const configRevision = Number(row.config_revision);
  const graph = row.plan_binding?.kind === 'graph_plan';
  const baseRevision = graph ? row.plan_binding.baseRevision : undefined;
  if (![workspaceId, projectId, actorId, turnId, profileId, grantId].every(isId) ||
      ![configRevision, profileRevision].every(isRevision) || (graph && !isRevision(baseRevision)) ||
      !isGoModel(providerId, modelId) || !goText(text)) fail('invalid_invocation');
  return exchangeChat({ path, invocation: { ...(graph ? { type: 'go_graph_plan', baseRevision } : { type: 'go_chat' }),
    providerId, modelId, text, workspaceId, projectId,
    actorId, turnId, configRevision, profileId, profileRevision, grantId }, signal, beforeTurn, graph,
    result: frame => goResult(frame, text, baseRevision), isError: code => isGoError(code) || isWorkerError(code) });
}
