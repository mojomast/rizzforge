import { exact, fail } from '../domain.mjs';
import { inRange, MAX_OUTPUT_TOKENS, modelStatement } from './protocol.mjs';

export const CHAT_OUTPUT_TOKENS = MAX_OUTPUT_TOKENS;
export const CHAT_INPUT_BYTES = 8192;
export const chatText = (text, limit) => typeof text === 'string' && !!text.trim() &&
  text.isWellFormed() && !text.includes('\0') && Buffer.byteLength(text) <= limit;

export function chatInvocation(providerId, modelId, text) {
  modelStatement(providerId, modelId); // Same reviewed catalog allowlist as PR4.
  if (!chatText(text, CHAT_INPUT_BYTES)) fail('invalid_invocation');
  return { type: 'chat', providerId, modelId, text };
}

export function chatResult(value, providerId, modelId) {
  if (!exact(value, ['type', 'providerId', 'modelId', 'text', 'outputTokens']) ||
      value.type !== 'chat_result' || value.providerId !== providerId || value.modelId !== modelId ||
      !chatText(value.text, 2048)) fail('invalid_output');
  if (!inRange(value.outputTokens, 1, CHAT_OUTPUT_TOKENS)) fail('budget_exceeded');
  return { text: value.text, outputTokens: value.outputTokens };
}
