import { request } from 'node:http';
import { exact, fail } from '../domain.mjs';
import { GO_OUTPUT_TOKENS, getGoModel } from './models.mjs';

export const BROKER_SOCKET_PATH = '/run/rizzforge-go-broker/broker.sock';
const REQUEST_BYTES = 12 * 1024;
const INPUT_TOKENS = 2048;
const FRAMING_RESERVE = 256;
const RESPONSE_BYTES = 256 * 1024;
const HEADER_BYTES = 4096;
const ERROR_BYTES = 1024;
const receiptHeader = key => `x-rizzforge-go-${key}`;
const brokerErrors = new Set(['go_unavailable', 'go_invalid_request', 'go_grant_denied', 'go_grant_binding_stale', 'go_grant_consumed',
  'go_grant_binding_stale',
  'go_entitlement', 'go_allowance', 'go_upstream', 'go_invalid_usage', 'go_timeout',
  'go_credential_missing', 'go_invalid_key', 'go_rate_limited']);
export const isBrokerError = code => brokerErrors.has(code);

function oneHeader(response, name, required = true) {
  const values = response.headersDistinct[name];
  if (!required && !values) return undefined;
  if (values?.length !== 1) fail('go_invalid_usage');
  return values[0];
}

const unsigned = (s, min, max) => typeof s === 'string' && /^(?:0|[1-9]\d{0,8})$/.test(s) &&
  Number(s) >= min && Number(s) <= max;

function readReceipt(response) {
  const input = oneHeader(response, receiptHeader('input-tokens'));
  const output = oneHeader(response, receiptHeader('output-tokens'));
  const billingSource = oneHeader(response, receiptHeader('billing-source'));
  const rawAllowance = oneHeader(response, receiptHeader('allowance'));
  const allowance = Number(rawAllowance);
  if (!unsigned(input, 1, INPUT_TOKENS) || !unsigned(output, 1, GO_OUTPUT_TOKENS) ||
      !['go', 'go-plus'].includes(billingSource) || !/^(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(rawAllowance) ||
      !(allowance > 0 && allowance <= 1)) fail('go_invalid_usage');
  return { inputTokens: Number(input), outputTokens: Number(output), billingSource, allowance };
}

const within = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
function checkFinalUsage(bytes, receipt, modelId) {
  // The broker emits compact canonical SSE; also verify the terminal usage
  // ourselves, not just the headers or the SDK's normalized output count.
  let events;
  try { events = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).split('\n\n'); }
  catch { fail('go_invalid_usage'); }
  if (events.length < 3 || events.length > 4098 || events.pop() !== '' || events.pop() !== 'data: [DONE]') fail('go_invalid_usage');
  let usage, finished = false;
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    if (!event.startsWith('data: ') || /[\r\n]/.test(event)) fail('go_invalid_usage');
    let item;
    try { item = JSON.parse(event.slice(6)); } catch { fail('go_invalid_usage'); }
    if (item?.model !== modelId || Object.hasOwn(item, 'error') || !Array.isArray(item.choices) ||
        JSON.stringify(item) !== event.slice(6)) fail('go_invalid_usage');
    // Usage is terminal: it may ride on its own empty-choices frame or on the
    // same frame as the final choice (the Go relay's inline `include_usage`).
    if (item.usage != null) {
      if (i !== events.length - 1) fail('go_invalid_usage');
      usage = item.usage;
    }
    if (item.choices.length === 0) {
      if (item.usage == null || !finished) fail('go_invalid_usage');
    } else if (item.choices.length === 1) {
      if (finished) fail('go_invalid_usage');
      const choice = item.choices[0];
      if (choice?.index !== 0 || !choice.delta || typeof choice.delta !== 'object' || Array.isArray(choice.delta) ||
          choice.usage != null) fail('go_invalid_usage');
      if (choice.finish_reason != null) {
        if (!['stop', 'tool_calls', 'length', 'content_filter'].includes(choice.finish_reason)) fail('go_invalid_usage');
        finished = true;
      }
    } else fail('go_invalid_usage');
  }
  if (usage === undefined || !finished) fail('go_invalid_usage');
  const op = usage?.opencode;
  const tokens = op?.tokens;
  const badDetails = value => value != null && (typeof value !== 'object' || Array.isArray(value));
  const inputFields = ['input', 'cache_read', 'cache_write_5m', 'cache_write_1h'];
  if (usage?.cost !== 0 || op?.billing_source !== receipt.billingSource || op.allowance !== receipt.allowance ||
      Object.hasOwn(op, 'estimated') || !(typeof op.list_cost === 'number' && op.list_cost > 0 && op.list_cost <= 1) ||
      !exact(tokens, [...inputFields, 'output', 'reasoning']) || !inputFields.every(key => within(tokens[key], 0, INPUT_TOKENS)) ||
      inputFields.reduce((total, key) => total + tokens[key], 0) !== receipt.inputTokens ||
      tokens.output !== receipt.outputTokens || !within(tokens.reasoning, 0, tokens.output) ||
      ![tokens.input, receipt.inputTokens].includes(usage.prompt_tokens) || usage.completion_tokens !== receipt.outputTokens ||
      usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens ||
      badDetails(usage.prompt_tokens_details) || badDetails(usage.completion_tokens_details) ||
      (usage.prompt_tokens_details?.cached_tokens !== undefined && usage.prompt_tokens_details.cached_tokens !== tokens.cache_read) ||
      (usage.completion_tokens_details?.reasoning_tokens !== undefined && usage.completion_tokens_details.reasoning_tokens !== tokens.reasoning)) fail('go_invalid_usage');
}

// HTTP is used solely as framing over the private Unix endpoint. No agent,
// redirects, reused connections, environment proxy or SDK headers.
export function postBroker({ binding, body, signal, socketPath = BROKER_SOCKET_PATH }) {
  signal.throwIfAborted();
  const { modelId } = binding;
  if (!getGoModel(modelId) || body?.model !== modelId ||
      Buffer.byteLength(JSON.stringify(body)) + FRAMING_RESERVE > INPUT_TOKENS) fail('go_invalid_request');
  const payload = Buffer.from(JSON.stringify({ binding, body }));
  if (payload.length > REQUEST_BYTES) fail('go_invalid_request');
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path: '/chat', method: 'POST', agent: false, signal,
      maxHeaderSize: HEADER_BYTES, headers: { host: 'localhost', connection: 'close',
        'content-type': 'application/json', 'content-length': payload.length } });
    req.once('error', () => {
      try { signal.throwIfAborted(); fail('go_unavailable'); } catch (error) { reject(error); }
    });
    req.on('information', () => req.destroy());
    req.on('upgrade', (_res, socket) => { socket.destroy(); req.destroy(); });
    req.once('response', response => {
      void (async () => {
        const ok = response.statusCode === 200;
        const limit = ok ? RESPONSE_BYTES : ERROR_BYTES;
        const length = oneHeader(response, 'content-length', false);
        if (length !== undefined && !unsigned(length, 1, limit)) fail('go_invalid_usage');
        if (oneHeader(response, 'content-encoding', false) !== undefined) fail('go_invalid_usage');
        const media = oneHeader(response, 'content-type');
        if (!ok && (response.statusCode < 400 || response.statusCode > 599)) fail('go_unavailable');
        if (!(ok ? /^text\/event-stream(?:;\s*charset=utf-8)?$/i : /^application\/json(?:;\s*charset=utf-8)?$/i).test(media)) fail('go_invalid_usage');
        const receipt = ok ? readReceipt(response) : undefined;
        let size = 0;
        const chunks = [];
        for await (const chunk of response) {
          signal.throwIfAborted();
          size += chunk.length;
          if (size > limit) fail('go_invalid_usage');
          chunks.push(chunk);
        }
        signal.throwIfAborted();
        if (!response.complete || !size || (length !== undefined && Number(length) !== size) ||
            Object.keys(response.trailers).length) fail('go_invalid_usage');
        const bytes = Buffer.concat(chunks, size);
        if (!ok) {
          let error;
          try { error = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
          catch { fail('go_unavailable'); }
          fail(exact(error, ['code']) && isBrokerError(error.code) ? error.code : 'go_unavailable');
        }
        checkFinalUsage(bytes, receipt, modelId);
        signal.throwIfAborted();
        return { response: new Response(bytes, { headers: { 'content-type': 'text/event-stream' } }), receipt };
      })().then(resolve, error => { reject(error); response.destroy(); req.destroy(); });
    });
    req.end(payload);
  });
}
