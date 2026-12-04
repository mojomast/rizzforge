// Exclusively for the disposable offline test container. Production starts
// neither this file nor an injectable transport.
import { access, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createBroker, listenBroker } from '/app/apps/planner/opencode-go/broker.mjs';
import { syntheticUpstream } from './synthetic-upstream.mjs';

if (process.argv[2] === 'broker') {
  const fixture = process.argv[3] === 'graph-authoring'
    ? (await import('/opt/graph-test/shipped-upstream.mjs')).graphUpstream()
    : process.argv[3] === 'plan-scale'
      ? (await import('/opt/scale-test/shipped-upstream.mjs')).scaleUpstream()
      : syntheticUpstream({ scenario: process.argv[3] });
  const count = async () => writeFile('/test-control/calls.json', JSON.stringify(fixture.calls));
  await count();
  const transport = Object.fromEntries(['usage', 'chat'].map(name => [name, async args => {
    if (name === 'chat') {
      // Keep the real turn pending until the browser has seen its queued state.
      while (!(await access('/test-control/release-chat').then(() => true, () => false))) {
        await delay(50, undefined, {signal:args.signal});
      }
    }
    try { return await fixture.upstream[name](args); } finally { await count(); }
  }]));
  const broker = await listenBroker(createBroker({ transport }));
  process.once('SIGTERM', () => { broker.close(); broker.closeAllConnections(); });
} else throw Error('test bootstrap requires broker');
