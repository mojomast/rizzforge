// Docker-only preload; never shipped or sourced from a request. Record only
// fixed labels, synchronously, on the same volume across API restarts.
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';

if (process.argv[1] && resolve(process.argv[1]) === '/app/apps/api/server.mjs') {
  try {
    const planner = new URL('file:///app/apps/planner/');
    // These are the locked packages resolved by apps/planner/adapters.mjs.
    const sdk = name => import(new URL(`node_modules/@earendil-works/${name}/dist/index.js`, planner));
    const { Agent } = await sdk('pi-agent-core');
    const record = label => appendFileSync('/data/.a06-pi-observations', `${label}\n`, { mode: 0o600 });
    record('api boot');
    for (const method of ['prompt', 'continue']) {
      const invoke = Agent.prototype[method];
      if (typeof invoke !== 'function') throw new Error('missing SDK entry');
      Agent.prototype[method] = function (...args) {
        record(`pi ${method}`);
        return Reflect.apply(invoke, this, args);
      };
    }

    // Same real adapter and Agent in the actual API process on each boot.
    // Only this positive control supplies a transport, an in-memory SDK faux
    // provider. Nothing is configured in or exposed to the running product.
    const { createPiAdapter } = await import(new URL('adapters.mjs', planner));
    const { fauxAssistantMessage, fauxProvider } = await sdk('pi-ai');
    const faux = fauxProvider({ api: 'a06-control', provider: 'a06-control', models: [{ id: 'a06-control' }] });
    const candidate = { changes: [{ kind: 'rename_note', id: 'note-a06', value: 'Synthetic observer control' }],
      sourceIds: ['note-a06'], widget: null };
    faux.setResponses([fauxAssistantMessage(JSON.stringify(candidate))]);
    const adapter = createPiAdapter({ model: faux.getModel(), streamFn: faux.provider.streamSimple });
    const result = await adapter.run({ selection: [{ id: 'note-a06', type: 'note', text: 'Synthetic note' }],
      request: 'Suggest a note rename.', signal: new AbortController().signal });
    if (result.candidate.changes[0]?.id !== 'note-a06' || faux.state.callCount !== 1) throw new Error('control did not reach SDK transport');
    record('control transport completed');
  } catch {
    throw new Error('A06 Pi observation preload failed');
  }
}
