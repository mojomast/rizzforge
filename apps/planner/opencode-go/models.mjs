// Reviewed OpenCode Console Go chat-only allowlist. No dynamic discovery.
export const GO_PROVIDER_ID = 'opencode-go';
export const GO_MODEL_ID = 'deepseek-v4.1-flash';
export const GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';
export const GO_CHAT_URL = `${GO_BASE_URL}/chat/completions`;
export const GO_OUTPUT_TOKENS = 512;
export const isGoModel = (providerId, modelId) => providerId === GO_PROVIDER_ID && modelId === GO_MODEL_ID;

export const GO_SYSTEM_PROMPT = 'Give a short, plain-text collaboration suggestion. Do not take any actions. If the canvas preview tool is available, you may use it once with the exact user request (trim surrounding spaces) and no accompanying text.';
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
