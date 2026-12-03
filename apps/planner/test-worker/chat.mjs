import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai';
import { exact, fail } from '../domain.mjs';
import { chatInvocation, chatResult, CHAT_OUTPUT_TOKENS } from './chat-protocol.mjs';
import { suggestCanvasRequest } from './chat-canvas.mjs';

const replies = new Map([
  ['atlas-small-v1', 'PI sandbox (Atlas Small): What would a successful result look like? Write one acceptance check the team can verify.'],
  ['atlas-precise-v1', 'PI sandbox (Atlas Precise): Which assumption is still unverified? Record the evidence that would confirm or disprove it.'],
  ['cedar-planner-v1', 'PI sandbox (Cedar Planner): Identify the smallest reviewable next step and ask the team who can verify it.'],
]);

export async function workerChat(value, signal, permit) {
  if (!exact(value, ['type', 'providerId', 'modelId', 'text']) || value.type !== 'chat') fail('invalid_invocation');
  const { providerId, modelId, text } = chatInvocation(value.providerId, value.modelId, value.text);
  const faux = fauxProvider({ api: 'faux', provider: providerId, models: [{ id: modelId, input: ['text'] }] });
  const model = faux.getModel(modelId);
  const canvasRequest = suggestCanvasRequest(text);
  const reply = 'PI sandbox: Review this canvas suggestion before making any shared change.';
  faux.setResponses([(_context, _options, _state, m) => {
    if (m?.provider !== providerId || m.id !== modelId || m.api !== 'faux') fail('provider_error');
    return fauxAssistantMessage(canvasRequest ? JSON.stringify({ text: reply, canvasRequest }) : replies.get(modelId));
  }]);
  await permit();
  signal.throwIfAborted();
  // This chat invocation has no tools, no retrieval, and no agent loop. The
  // only data crossing the socket is the explicit ask and approved pair.
  const stream = await faux.provider.streamSimple(model, {
    systemPrompt: 'Offer a short, text-only suggestion. Do not execute commands.',
    messages: [{ role: 'user', content: text, timestamp: Date.now() }],
  }, { maxTokens: CHAT_OUTPUT_TOKENS, signal });
  const message = await stream.result();
  signal.throwIfAborted();
  if (faux.state.callCount !== 1 || message.role !== 'assistant' || message.stopReason !== 'stop' ||
      message.content.length !== 1 || message.content[0].type !== 'text') fail('invalid_output');
  const output = message.content[0].text;
  let fields = { text: output };
  if (canvasRequest) {
    try { fields = JSON.parse(output); } catch { fail('invalid_output'); }
    if (!exact(fields, ['text', 'canvasRequest'])) fail('invalid_output');
  }
  const result = { ...fields, type: 'chat_result', providerId, modelId, outputTokens: message.usage?.output };
  chatResult(result, providerId, modelId, text);
  return result;
}
