import { stream } from '@earendil-works/pi-ai/api/openai-completions';
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';
import { exact, fail } from '../domain.mjs';
import { suggestCanvasRequest } from '../test-worker/chat-canvas.mjs';
import { chatText, CHAT_INPUT_BYTES } from '../test-worker/chat-protocol.mjs';
import {
  GO_BASE_URL, GO_CANVAS_TOOL, GO_CHAT_URL, GO_MODEL_ID, GO_OUTPUT_TOKENS,
  GO_PROVIDER_ID, GO_SYSTEM_PROMPT, isGoModel,
} from './models.mjs';

const model = Object.freeze({
  id: GO_MODEL_ID,
  name: 'DeepSeek V4.1 Flash',
  provider: GO_PROVIDER_ID,
  api: 'openai-completions',
  baseUrl: GO_BASE_URL,
  reasoning: true,
  input: Object.freeze(['text']),
  // Never use SDK estimates to account for Go billing. Broker attests usage.
  cost: Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
  contextWindow: 1_048_576,
  maxTokens: GO_OUTPUT_TOKENS,
  compat: Object.freeze({
    supportsStore: false,
    supportsDeveloperRole: false,
    supportsReasoningEffort: false, // always-on thinking; do not send an effort override
    supportsUsageInStreaming: true,
    supportsFinishReason: true,
    supportsStrictMode: true,
    maxTokensField: 'max_tokens',
    promptCacheKeyMode: 'disabled',
  }),
});

const previewText = 'Review this canvas suggestion before making any shared change.';
const plainText = text => chatText(text, 2048) &&
  !/[<>\p{Cf}\p{Zl}\p{Zp}]/u.test(text) && !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u.test(text);

// Pi assembles and parses the stream. Check its raw event hook too: Pi consumes
// only the first choice and may coalesce duplicate tool IDs/indices. Do not let
// those SDK conveniences hide extra choices, tools, or conflicting identities.
function checkedEvents(canvasRequest) {
  let toolId, argumentBytes = 0, finished = false;
  return chunk => {
    if (chunk?.model !== GO_MODEL_ID || !Array.isArray(chunk.choices) || chunk.choices.length > 1) fail('invalid_output');
    if (chunk.choices.length === 0) return;
    if (finished) fail('invalid_output');
    const choice = chunk.choices[0];
    if (choice?.index !== 0) fail('invalid_output');
    if (choice.finish_reason != null) finished = true;
    if ((choice.delta?.content != null && typeof choice.delta.content !== 'string') || choice.delta?.refusal) fail('invalid_output');
    if (choice.delta?.function_call != null) fail('blocked_tool');
    const calls = choice.delta?.tool_calls;
    if (calls == null) return;
    if (!canvasRequest || !Array.isArray(calls) || calls.length !== 1) fail('blocked_tool');
    const [call] = calls;
    if (call?.index !== 0 || call.custom != null ||
        (call.type != null && call.type !== 'function') ||
        (call.function?.name != null && call.function.name !== GO_CANVAS_TOOL.name)) fail('blocked_tool');
    if (!toolId) {
      if (call.type !== 'function' || call.function?.name !== GO_CANVAS_TOOL.name ||
          typeof call.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(call.id)) fail('blocked_tool');
      toolId = call.id;
    } else if ((call.id != null && call.id !== toolId) ||
        (call.id != null && call.type === 'function' && call.function?.name != null)) fail('blocked_tool');
    if (call.function?.arguments != null) {
      if (typeof call.function.arguments !== 'string') fail('blocked_tool');
      argumentBytes += Buffer.byteLength(call.function.arguments);
      if (argumentBytes > 8192) fail('blocked_tool');
    }
  };
}

// In the networkless worker. The supplied broker closure is already bound to
// server-validated context; it receives no URL or headers, including auth.
export async function workerGoChat(value, signal, permit, relay) {
  if (!exact(value, ['type', 'providerId', 'modelId', 'text']) || value.type !== 'chat' ||
      !chatText(value.text, CHAT_INPUT_BYTES) || typeof permit !== 'function' || typeof relay !== 'function') fail('invalid_invocation');
  if (!isGoModel(value.providerId, value.modelId)) fail('pi_model_unavailable');
  const { text } = value;
  const canvasRequest = suggestCanvasRequest(text);
  signal.throwIfAborted();
  await permit();
  signal.throwIfAborted();

  let dispatched = false, eventFailure;
  const checkEvent = checkedEvents(canvasRequest);
  let message;
  try {
    const response = await stream(model, normalizeContext({
      systemPrompt: GO_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: text, timestamp: Date.now() }],
      ...(canvasRequest ? { tools: [GO_CANVAS_TOOL] } : {}),
    }), {
      // Non-secret sentinel satisfies the SDK constructor without ambient auth.
      // The custom fetch is mandatory and drops all SDK headers.
      apiKey: 'broker-only', cacheRetention: 'none', maxTokens: GO_OUTPUT_TOKENS, maxRetries: 0, signal,
      ...(canvasRequest ? { toolChoice: 'auto' } : {}),
      fetch: async (url, init) => {
        if (dispatched || String(url) !== GO_CHAT_URL || init?.method !== 'POST' || typeof init.body !== 'string') fail('provider_error');
        signal.throwIfAborted();
        const body = JSON.parse(init.body);
        dispatched = true;
        return relay({ body, signal });
      },
      onProviderStreamEvent: chunk => {
        try { checkEvent(chunk); }
        catch (err) { eventFailure = err.code; throw err; }
      },
    });
    message = await response.result();
  } catch {
    signal.throwIfAborted();
    fail('provider_error');
  }
  signal.throwIfAborted();
  if (eventFailure) fail(eventFailure);
  if (!dispatched || message.stopReason === 'error' || message.stopReason === 'aborted') fail('provider_error');
  if (message.role !== 'assistant' || message.model !== GO_MODEL_ID || message.responseModel) fail('invalid_output');
  const outputTokens = message.usage?.output;
  if (!Number.isSafeInteger(outputTokens) || outputTokens < 1 || outputTokens > GO_OUTPUT_TOKENS) fail('budget_exceeded');
  const visible = message.content.filter(block => block.type !== 'thinking');
  if (visible.length === 1 && visible[0].type === 'text' && message.rawStopReason === 'stop' && plainText(visible[0].text)) {
    return { text: visible[0].text, outputTokens };
  }
  const [tool] = visible;
  if (visible.some(block => block.type === 'toolCall')) {
    if (!canvasRequest || visible.length !== 1 || tool?.type !== 'toolCall' || message.rawStopReason !== 'tool_calls' ||
        tool.name !== GO_CANVAS_TOOL.name || tool.argumentsError ||
        !exact(tool.arguments, ['request']) || tool.arguments.request !== canvasRequest) fail('blocked_tool');
    return { text: previewText, outputTokens, canvasRequest };
  }
  fail('invalid_output');
}
