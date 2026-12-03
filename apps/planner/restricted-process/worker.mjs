import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { createPiAdapter } from '../adapters.mjs';
import { exact, fail } from '../domain.mjs';
import { MODEL, INPUT_LIMIT, OUTPUT_LIMIT, encode, frames, invocation, workerErrors } from './protocol.mjs';

// No dynamic provider selection or live transport. The second response is generated
// from the real tool result, not from a host callback or the initial prompt.
function propose(selection) {
  const note = selection.find(({ type }) => type === 'note');
  const requirement = selection.find(({ type }) => type === 'requirement');
  const criterion = selection.find(({ type }) => type === 'acceptance_criterion');
  const changes = requirement && criterion ? [{ kind: 'set_requirement', id: requirement.id,
    value: { statement: 'Review the selected requirement with its acceptance criterion.', acceptanceIds: [criterion.id] } }] :
    note ? [{ kind: 'rename_note', id: note.id, value: 'Review selected note' }] : [];
  if (!changes.length) fail('invalid_link');
  const id = changes[0].id;
  return { changes, sourceIds: [note?.id ?? id], widget: { type: 'selection', label: 'Review synthetic proposal', objectIds: [id] } };
}

const send = (value) => new Promise((resolve, reject) => process.stdout.write(encode(value, OUTPUT_LIMIT),
  (error) => error ? reject(error) : resolve()));
const reader = frames(process.stdin, INPUT_LIMIT);
try {
  const { value } = await reader.next();
  if (!exact(value, ['type', 'selection', 'request', 'maxOutputTokens']) || value.type !== 'invoke') fail('provider_error');
  const { selection, request, maxOutputTokens } = invocation(value.selection, value.request, value.maxOutputTokens);
  const faux = fauxProvider({ api: MODEL.api, provider: MODEL.provider, models: [{ id: MODEL.id }] });
  let unsupported = false;
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('project_context', {})),
    (context) => {
      const result = context.messages.at(-1);
      if (result?.role !== 'toolResult' || result.toolName !== 'project_context' || result.isError ||
          result.content.length !== 1 || result.content[0].type !== 'text' ||
          result.content[0].text !== JSON.stringify({ untrustedSelectedRecords: selection })) fail('provider_error');
      try { return fauxAssistantMessage(JSON.stringify(propose(JSON.parse(result.content[0].text).untrustedSelectedRecords))); }
      catch { unsupported = true; throw Error(); }
    },
  ]);
  const adapter = createPiAdapter({ model: faux.getModel(), streamFn: faux.provider.streamSimple, maxOutputTokens });
  let turn = 0;
  let outcome;
  try {
    outcome = await adapter.run({ selection, request, signal: new AbortController().signal, async beforeTurn() {
      await send({ type: 'before_turn', turn: ++turn });
      const { value: grant } = await reader.next();
      if (!exact(grant, ['type', 'turn']) || grant.type !== 'permit' || grant.turn !== turn) fail('provider_error');
    } });
  } catch (error) {
    if (unsupported) fail('invalid_link');
    throw error;
  }
  if (turn !== 2 || faux.state.callCount !== 2) fail('provider_error');
  await send({ type: 'result', ...outcome });
} catch (error) {
  await send({ type: 'error', code: workerErrors.has(error?.code) ? error.code : 'provider_error' });
}
// Host ends stdin after terminal frame. Return only after clean protocol EOF.
if (!(await reader.next()).done) process.exitCode = 1;
