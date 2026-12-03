import { exact, fail } from '../domain.mjs';
import { inRange, MAX_OUTPUT_TOKENS, modelStatement } from './protocol.mjs';
import { suggestCanvasRequest } from './chat-canvas.mjs';

export const CHAT_OUTPUT_TOKENS = MAX_OUTPUT_TOKENS;
export const CHAT_INPUT_BYTES = 8192;
export const chatText = (text, limit) => typeof text === 'string' && !!text.trim() &&
  text.isWellFormed() && !text.includes('\0') && Buffer.byteLength(text) <= limit;

export function chatInvocation(providerId, modelId, text) {
  modelStatement(providerId, modelId); // Same reviewed catalog allowlist as PR4.
  if (!chatText(text, CHAT_INPUT_BYTES)) fail('invalid_invocation');
  return { type: 'chat', providerId, modelId, text };
}

export function chatResult(value, providerId, modelId, ask) {
  const keys = ['type', 'providerId', 'modelId', 'text', 'outputTokens'];
  const hasRequest = value != null && Object.hasOwn(value, 'canvasRequest');
  if (hasRequest) keys.push('canvasRequest');
  if (!exact(value, keys) ||
      value.type !== 'chat_result' || value.providerId !== providerId || value.modelId !== modelId ||
      !chatText(value.text, 2048)) fail('invalid_output');
  if (!inRange(value.outputTokens, 1, CHAT_OUTPUT_TOKENS)) fail('budget_exceeded');
  if (hasRequest && (typeof value.canvasRequest !== 'string' || value.canvasRequest !== suggestCanvasRequest(ask))) fail('invalid_output');
  return { text: value.text, outputTokens: value.outputTokens, ...(hasRequest ? { canvasRequest: value.canvasRequest } : {}) };
}
