import { isDeepStrictEqual } from 'node:util';
import { suggestCanvasRequest } from '../test-worker/chat-canvas.mjs';
import { exact, fail, finite, int, object, sha256 } from './broker-security.mjs';
import { getGoModel, GO_GRAPH_OUTPUT_TOKENS, GO_GRAPH_PROMPT_PREFIX, GO_OUTPUT_TOKENS, graphPromptHeader } from './models.mjs';

// Independent mirror of the reviewed P1 template. A Pi payload never becomes
// the provider payload, even if the inbound SDK changes or is compromised.
const SYSTEM = 'Give a short, plain-text collaboration suggestion. Do not take any actions. If the canvas preview tool is available, you may use it once with the exact user request (trim surrounding spaces) and no accompanying text.';
const GRAPH_SYSTEM = 'Draft a proposal only; take no actions. Follow the graph output format in the user prompt, or reply briefly in plain text if you cannot propose a plan.';
const canvas = () => ({ type: 'function', function: {
  name: 'suggest_canvas_request',
  description: 'Suggest a preview of the exact canvas request. Does not execute any action.',
  parameters: { type: 'object', properties: { request: { type: 'string' } }, required: ['request'], additionalProperties: false },
  strict: true,
} });

export function prepareChat(body, binding, policy) {
  const text = body?.messages?.[1]?.content;
  const exactPrompt = policy.promptScope !== 'any';
  const graph = Object.hasOwn(binding, 'baseRevision');
  if (!getGoModel(binding.modelId) || typeof text !== 'string' || !text.trim() || /\p{Cs}|\x00/u.test(text) ||
      (exactPrompt && sha256(text) !== binding.promptSha256)) fail('go_invalid_request');
  // An exact grant already signs the user bytes. Tie the choice of sealed
  // template and the graph revision to those bytes, not just to IPC fields.
  if (graph ? !int(binding.baseRevision, 1) || !text.startsWith(graphPromptHeader(binding.baseRevision)) :
    text.startsWith(GO_GRAPH_PROMPT_PREFIX)) fail('go_invalid_request');
  const fixed = {
    model: binding.modelId,
    messages: [{ role: 'system', content: graph ? GRAPH_SYSTEM : SYSTEM }, { role: 'user', content: text }],
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: graph ? GO_GRAPH_OUTPUT_TOKENS : GO_OUTPUT_TOKENS,
    ...(!graph && suggestCanvasRequest(text) ? { tools: [canvas()], tool_choice: 'auto' } : {}),
  };
  if (!isDeepStrictEqual(body, fixed)) fail('go_invalid_request');
  fixed.max_tokens = Math.min(fixed.max_tokens, policy.maxOutputTokens);
  const wire = JSON.stringify(fixed);
  // Bound byte-fallback tokens using *all* wire bytes (including schemas, JSON
  // escapes, keys), plus a reserve for hidden special tokens/chat framing.
  if (Buffer.byteLength(wire) + 256 > policy.maxInputTokens) fail('go_invalid_request');
  return wire;
}

// Native JSON parsing plus duplicate-key and nesting rejection. Inspect keys
// semantically (e.g. "cost" and "\u0063ost" collide) before forwarding anything.
export function strictJSON(text) {
  const value = JSON.parse(text);
  const tokens = /"(?:[^"\\]|\\.)*"|[{}\[\]:,]|[^\s{}\[\]:," ]+/gs;
  const stack = [];
  let previous;
  for (const [token] of text.matchAll(tokens)) {
    const top = stack.at(-1);
    if (top && token[0] === '"' && (previous === '{' || previous === ',')) {
      const key = JSON.parse(token);
      if (top.has(key)) throw new SyntaxError('duplicate JSON key');
      top.add(key);
    }
    if (token === '{' || token === '[') {
      stack.push(token === '{' ? new Set() : null);
      if (stack.length > 24) throw new SyntaxError('nested JSON');
    } else if (token === '}' || token === ']') stack.pop();
    previous = token;
  }
  return value;
}

function validateUsage(usage, policy, worstAllowance) {
  if (!object(usage) || usage.cost !== 0 || !object(usage.opencode)) fail('go_invalid_usage');
  const op = usage.opencode;
  const tokens = op.tokens;
  const fields = ['input', 'output', 'reasoning', 'cache_read', 'cache_write_5m', 'cache_write_1h'];
  if (!['go', 'go-plus'].includes(op.billing_source) ||
      !finite(op.allowance, Number.MIN_VALUE, Math.min(worstAllowance, policy.maxAllowanceUSD)) ||
      !finite(op.list_cost, Number.MIN_VALUE, worstAllowance) || Object.hasOwn(op, 'estimated') ||
      !exact(tokens, fields) || fields.some(key => !int(tokens[key], 0, key === 'output' || key === 'reasoning' ?
        policy.maxOutputTokens : policy.maxInputTokens))) fail('go_invalid_usage');
  const input = tokens.input + tokens.cache_read + tokens.cache_write_5m + tokens.cache_write_1h;
  const output = tokens.output;
  if (!int(input, 1, policy.maxInputTokens) || !int(output, 1, policy.maxOutputTokens) || tokens.reasoning > output ||
      ![tokens.input, input].includes(usage.prompt_tokens) || usage.completion_tokens !== output ||
      usage.total_tokens !== usage.prompt_tokens + output) fail('go_invalid_usage');
  const pd = usage.prompt_tokens_details;
  const cd = usage.completion_tokens_details;
  if ((pd != null && (!object(pd) || (Object.hasOwn(pd, 'cached_tokens') && pd.cached_tokens !== tokens.cache_read))) ||
      (cd != null && (!object(cd) || (Object.hasOwn(cd, 'reasoning_tokens') && cd.reasoning_tokens !== tokens.reasoning)))) {
    fail('go_invalid_usage');
  }
  return { inputTokens: input, outputTokens: output, billingSource: op.billing_source, allowance: op.allowance };
}

export const SSE_BYTES = 256 * 1024;
const SSE_EVENTS = 4096;
const DONE = 'data: [DONE]';
const FINISH_REASONS = new Set(['stop', 'tool_calls', 'length', 'content_filter']);
export const relaySseCodes = Object.freeze(['relay_sse_too_large', 'relay_frame_after_finish',
  'relay_double_terminal', 'relay_eof_before_usage']);

// Both hops check framing and sequence. The broker verifies cost against its
// authorization before settlement; the worker separately verifies the receipt
// against the terminal usage and the SDK's assembled verdict.
export function inspectRelayStream(stream, modelId, { graph = false, canonical = false, stats } = {}) {
  const bytes = Buffer.byteLength(stream);
  if (stats) stats.sseBytes = bytes;
  const invalid = (code = 'go_invalid_usage') => fail(graph ? code : 'go_invalid_usage');
  if (bytes > SSE_BYTES) invalid('relay_sse_too_large');
  const frames = (canonical ? stream : stream.replaceAll('\r\n', '\n')).split('\n\n');
  const tail = frames.pop();
  if (frames.length > SSE_EVENTS + 1) invalid('relay_sse_too_large');
  let usage, finishReason, done = false;
  const items = [];
  for (const frame of frames) {
    if (done) invalid(frame === DONE ? 'relay_double_terminal' : 'relay_frame_after_finish');
    if (frame === DONE) {
      done = true;
      continue;
    }
    if (!frame.startsWith('data: ') || /[\r\n]/.test(frame)) invalid();
    let item;
    try { item = strictJSON(frame.slice(6)); } catch { invalid(); }
    if (!object(item) || item.model !== modelId || Object.hasOwn(item, 'error') || !Array.isArray(item.choices) ||
        (canonical && JSON.stringify(item) !== frame.slice(6))) invalid();
    const hasUsage = item.usage != null;
    const choice = item.choices[0];
    const ending = choice?.finish_reason != null;
    if (stats) {
      const shape = ending ? (hasUsage ? 'finish_usage' : 'finish') : hasUsage ? 'usage' : 'delta';
      if (!stats.events) stats.first = shape;
      stats.events++;
      stats.last = shape;
    }
    if ((hasUsage && usage !== undefined) || (ending && finishReason)) invalid('relay_double_terminal');
    if (item.choices.length === 0) {
      if (!hasUsage || !finishReason) invalid();
    } else if (item.choices.length === 1) {
      if (finishReason || usage !== undefined) invalid('relay_frame_after_finish');
      if (!object(choice) || choice.index !== 0 || !object(choice.delta) || choice.usage != null) invalid();
      if (ending) {
        if (!FINISH_REASONS.has(choice.finish_reason)) invalid();
        finishReason = choice.finish_reason;
        if (stats) stats.stopReason = finishReason;
      }
      if (graph && hasUsage && !ending) invalid();
    } else invalid();
    if (hasUsage) usage = item.usage;
    items.push(item);
  }
  if (usage === undefined) invalid('relay_eof_before_usage');
  if (!finishReason || !done || tail !== '') invalid();
  return { items, usage, finishReason };
}

export function validatedStream(stream, policy, worstAllowance, { graph = false } = {}) {
  if (!getGoModel(policy.modelId)) fail('go_invalid_usage');
  const { items, usage } = inspectRelayStream(stream, policy.modelId, { graph });
  const receipt = validateUsage(usage, policy, worstAllowance);
  const sse = items.map(item => `data: ${JSON.stringify(item)}\n\n`).join('') + DONE + '\n\n';
  if (Buffer.byteLength(sse) > SSE_BYTES) fail(graph ? 'relay_sse_too_large' : 'go_invalid_usage');
  return { ...receipt, sse };
}
