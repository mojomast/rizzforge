// Exclusively for the disposable offline test container. Production starts
// neither this file nor an injectable transport.
import { writeFile } from 'node:fs/promises';
import { createBroker, listenBroker } from '/app/apps/planner/opencode-go/broker.mjs';
import { syntheticUpstream } from './synthetic-upstream.mjs';

if (process.argv[2] === 'broker') {
  const fixture = syntheticUpstream({ scenario: process.argv[3] });
  const count = async () => writeFile('/test-control/calls.json', JSON.stringify(fixture.calls));
  await count();
  const transport = Object.fromEntries(['usage', 'chat'].map(name => [name, async args => {
    try { return await fixture.upstream[name](args); } finally { await count(); }
  }]));
  const broker = await listenBroker(createBroker({ transport }));
  process.once('SIGTERM', () => { broker.close(); broker.closeAllConnections(); });
} else throw Error('test bootstrap requires broker');
