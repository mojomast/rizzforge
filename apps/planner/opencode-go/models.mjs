// Reviewed OpenCode Console Go chat-only allowlist. No dynamic discovery.
export const GO_PROVIDER_ID = 'opencode-go';
// Legacy single-model export; selection and authorization use the catalog.
export const GO_MODEL_ID = 'deepseek-v4.1-flash';
export const GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
export const GO_CHAT_URL = `${GO_BASE_URL}/chat/completions`;
export const GO_OUTPUT_TOKENS = 512;
export const GO_GRAPH_OUTPUT_TOKENS = 8192;
export const GO_GRAPH_PROMPT_PREFIX = 'rizzforge graph-plan ';
export const graphPromptHeader = baseRevision => `${GO_GRAPH_PROMPT_PREFIX}v1 @ ${baseRevision}\n`;

const chat = Object.freeze({
  provider: GO_PROVIDER_ID,
  api: 'openai-completions',
  baseUrl: GO_BASE_URL,
  reasoning: true,
  input: Object.freeze(['text']),
  // Accounting uses the broker receipt, never SDK estimates.
  cost: Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }),
  maxTokens: GO_OUTPUT_TOKENS,
  compat: Object.freeze({
    supportsStore: false,
    supportsDeveloperRole: false,
    supportsReasoningEffort: false, // do not send an effort override
    supportsUsageInStreaming: true,
    supportsFinishReason: true,
    supportsStrictMode: true,
    maxTokensField: 'max_tokens',
    promptCacheKeyMode: 'disabled',
  }),
});
const models = new Map([
  ['kimi-k3', Object.freeze({ ...chat, id: 'kimi-k3', name: 'Kimi K3', contextWindow: 1_048_576 })],
  [GO_MODEL_ID, Object.freeze({ ...chat, id: GO_MODEL_ID, name: 'DeepSeek V4.1 Flash', contextWindow: 1_048_576 })],
]);
export const GO_MODEL_IDS = Object.freeze([...models.keys()]);
export const getGoModel = modelId => models.get(modelId);
export const isGoModel = (providerId, modelId) => providerId === GO_PROVIDER_ID && models.has(modelId);

export const GO_SYSTEM_PROMPT = 'Give a short, plain-text collaboration suggestion. Do not take any actions. If the canvas preview tool is available, you may use it once with the exact user request (trim surrounding spaces) and no accompanying text.';
export const GO_GRAPH_SYSTEM_PROMPT = 'Draft a proposal only; take no actions. Follow the graph output format in the user prompt, or reply briefly in plain text if you cannot propose a plan.';
export const GO_CANVAS_TOOL = Object.freeze({
  name: 'suggest_canvas_request',
  description: 'Suggest a preview of the exact canvas request. Does not execute any action.',
  parameters: Object.freeze({
    type: 'object',
    properties: Object.freeze({ request: Object.freeze({ type: 'string' }) }),
    required: Object.freeze(['request']),
    additionalProperties: false,
  }),
  constrainedSampling: Object.freeze({ type: 'json_schema', strict: 'require' }),
});
