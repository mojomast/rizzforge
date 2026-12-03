import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareChat, validatedStream } from '../../apps/planner/opencode-go/broker-wire.mjs';
import { sha256 } from '../../apps/planner/opencode-go/broker-security.mjs';
import { GO_MODEL_IDS, GO_SYSTEM_PROMPT } from '../../apps/planner/opencode-go/models.mjs';

const usage = { cost: 0, prompt_tokens: 120, completion_tokens: 24, total_tokens: 144,
  opencode: { billing_source: 'go', list_cost: 0.00093, allowance: 0.00072,
    tokens: { input: 100, output: 24, reasoning: 5, cache_read: 20, cache_write_5m: 0, cache_write_1h: 0 } } };
const receipt = { inputTokens: 120, outputTokens: 24, billingSource: 'go', allowance: 0.00072 };
const policy = modelId => ({ modelId, maxInputTokens: 2048, maxOutputTokens: 512, maxAllowanceUSD: 0.02 });
const end = model => ({ model, choices: [{ index: 0, delta: { content: 'Review the criterion.' }, finish_reason: 'stop' }] });
const attest = model => ({ model, choices: [], usage });
const wire = (...frames) => frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n';

test('broker reconstructs the exact bound model, never another allowed model or an unknown model', () => {
  const text = 'What should we check?';
  for (const modelId of GO_MODEL_IDS) {
    const binding = { modelId, promptSha256: sha256(text) };
    const body = { model: modelId, messages: [{ role: 'system', content: GO_SYSTEM_PROMPT }, { role: 'user', content: text }],
      stream: true, stream_options: { include_usage: true }, max_tokens: 512 };
    assert.deepEqual(JSON.parse(prepareChat(body, binding, { ...policy(modelId), maxOutputTokens: 128 })), { ...body, max_tokens: 128 });
    const other = GO_MODEL_IDS.find(id => id !== modelId);
    assert.throws(() => prepareChat({ ...body, model: other }, binding, policy(modelId)), { message: 'go_invalid_request' });
    assert.throws(() => prepareChat({ ...body, model: 'other' }, { ...binding, modelId: 'other' }, policy('other')),
      { message: 'go_invalid_request' });
  }
});

test('broker gives the same bounded receipt for either supported terminal layout and each exact model', () => {
  for (const modelId of GO_MODEL_IDS) {
    for (const sse of [wire(end(modelId), attest(modelId)), wire({ ...end(modelId), usage })]) {
      assert.deepEqual(validatedStream(sse, policy(modelId), 0.02), { ...receipt, sse });
    }
  }
});

test('broker withholds receipt for duplicate, missing, early, shadowed or wrong-model usage', () => {
  for (const modelId of GO_MODEL_IDS) {
    const other = GO_MODEL_IDS.find(id => id !== modelId);
    const inline = { ...end(modelId), usage };
    const unfinished = { model: modelId, choices: [{ index: 0, delta: {} }] };
    for (const sse of [wire(end(modelId)), wire({ ...end(modelId), usage: null }), wire({ ...unfinished, usage }),
      wire(inline, attest(modelId)), wire(end(modelId), attest(modelId), attest(modelId)),
      wire(attest(modelId), end(modelId)), wire({ ...unfinished, usage }, inline),
      wire({ ...inline, choices: [{ ...inline.choices[0], usage }] }), wire(inline, end(modelId)),
      wire(end(other), attest(other)), wire(end(modelId), attest(other)), wire({ ...end(other), usage }),
      wire(inline).replace('"usage":', '"\\u0075sage":null,"usage":')]) {
      assert.throws(() => validatedStream(sse, policy(modelId), 0.02), { message: 'go_invalid_usage' });
    }
  }
});
