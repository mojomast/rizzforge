#!/usr/bin/env node
import { writeSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { api, ClientError, id, identity, inputBody, loadToken, originOf, sequence, watermark } from './io.mjs';
import { resync, watch } from './events.mjs';

const usage = `Usage: rizzforge --origin URL --token-file PATH [--json] COMMAND [options]

  whoami | openapi
  projects [--cursor VALUE] [--limit N]
  briefing current --project ID
  cards ready --project ID [--cursor VALUE] [--limit N]
  card show --project ID --card ID
  card claim|heartbeat|comment|checkpoint|park|submit --project ID --card ID --body FILE|- --idempotency-key KEY
  decisions list --project ID [--cursor VALUE] [--limit N]
  decision show --project ID --decision ID
  decision request --project ID --body FILE|- --idempotency-key KEY
  events watch --project ID --cursor-dir DIR [--after WATERMARK] [--limit N]
  events resync --project ID --cursor-dir DIR [--accept DIGEST]

Results are JSON (one JSON object per event when watching). Origin must be
literal loopback HTTP. Mutations are not automatically retried.
After a resync-required error, run events resync to retrieve a snapshot. Apply it
before passing its acceptanceDigest to events resync --accept, then watch again.
`;

const commands = new Map([
  ['whoami', ['getMe']],
  ['openapi', ['getOpenApi']],
  ['projects', ['listProjects', 'cursor', 'limit']],
  ['briefing current', ['getBriefing', 'project']],
  ['cards ready', ['listReadyCards', 'project', 'cursor', 'limit']],
  ['card show', ['getCard', 'project', 'card']],
  ['card claim', ['claimCard', 'project', 'card', 'body', 'idempotency-key']],
  ['card heartbeat', ['heartbeatCard', 'project', 'card', 'body', 'idempotency-key']],
  ['card comment', ['commentOnCard', 'project', 'card', 'body', 'idempotency-key']],
  ['card checkpoint', ['checkpointCard', 'project', 'card', 'body', 'idempotency-key']],
  ['card park', ['parkCard', 'project', 'card', 'body', 'idempotency-key']],
  ['card submit', ['submitCard', 'project', 'card', 'body', 'idempotency-key']],
  ['decision request', ['createDecision', 'project', 'body', 'idempotency-key']],
  ['decision show', ['getDecision', 'project', 'decision']],
  ['decisions list', ['listDecisions', 'project', 'cursor', 'limit']],
  ['events watch', ['streamEvents', 'project', 'cursor-dir', 'after', 'limit']],
  ['events resync', ['getEventSnapshot', 'project', 'cursor-dir', 'accept']],
]);

function argumentsFor(args) {
  const global = ['origin', 'token-file', 'json'];
  const options = Object.fromEntries([...global, 'project', 'card', 'decision', 'body', 'idempotency-key', 'cursor', 'limit', 'cursor-dir', 'after', 'accept'].map(name => [name, { type: name === 'json' ? 'boolean' : 'string' }]));
  const { values: v, positionals, tokens } = parseArgs({ args, options, allowPositionals: true, tokens: true });
  const selected = commands.get(positionals.join(' '));
  if (!selected || positionals.some(word => word.includes(' '))) throw new Error();
  const [op, ...local] = selected;
  const seen = new Set();
  for (const part of tokens) {
    if (part.kind !== 'option') continue;
    if (seen.has(part.name) || (!global.includes(part.name) && !local.includes(part.name))) throw new Error();
    seen.add(part.name);
  }
  for (const name of ['origin', 'token-file', ...local.filter(name => !['cursor', 'limit', 'after', 'accept'].includes(name))]) {
    if (!v[name]) throw new Error();
  }
  for (const name of ['project', 'card', 'decision']) if (v[name] !== undefined && !id.test(v[name])) throw new Error();
  if (v['idempotency-key'] !== undefined && !/^[\x21-\x7e]{16,128}$/.test(v['idempotency-key'])) throw new Error();
  if (v.after !== undefined && (v.after.length > 4095 || !watermark.test(v.after))) throw new Error();
  if (v.accept !== undefined && !/^[a-f0-9]{64}$/.test(v.accept)) throw new Error();
  if (v.cursor !== undefined && (!v.cursor || v.cursor.length > 2048)) throw new Error();
  if (v.limit !== undefined && (!sequence.test(v.limit) || Number(v.limit) > (op === 'streamEvents' ? Number.MAX_SAFE_INTEGER : 100))) throw new Error();
  return { op, v };
}

// An EPIPE must not advance a cursor or let Node print a stack trace.
process.stdout.on('error', () => {});
const writeText = text => new Promise((resolve, reject) => {
  process.stdout.write(text, err => err ? reject(new ClientError(5, 'Could not write to stdout.')) : resolve());
});
const write = value => writeText(`${JSON.stringify(value)}\n`);

async function main(args) {
  if (args.length === 1 && args[0] === '--help') return writeText(usage);
  let op, v;
  try { ({ op, v } = argumentsFor(args)); } catch {
    throw new ClientError(2, 'Invalid command or options. See rizzforge --help.');
  }
  if (process.env.NODE_DEBUG || process.env.NODE_DEBUG_NATIVE) {
    throw new ClientError(2, 'Disable Node debug logging before using a bearer credential.');
  }
  const origin = originOf(v.origin);
  const token = await loadToken(v['token-file']);
  const call = api(origin, token);
  if (op === 'getMe') return write(await identity(call));
  if (op === 'streamEvents') return watch({ call, origin, token, projectId: v.project, dir: v['cursor-dir'], limit: Number(v.limit), after: v.after, write });
  if (op === 'getEventSnapshot') return resync({ call, origin, token, projectId: v.project, dir: v['cursor-dir'], accept: v.accept, write });
  const params = { projectId: v.project, cardId: v.card, decisionId: v.decision };
  const query = {};
  if (op === 'getBriefing') query.kind = 'project';
  if (v.limit) query.limit = v.limit;
  if (v.cursor) query.cursor = v.cursor;
  const body = v.body && await inputBody(v.body, token);
  return write(await call(op, { params, query, body, key: v['idempotency-key'] }));
}

try {
  await main(process.argv.slice(2));
} catch (err) {
  process.exitCode = err instanceof ClientError ? err.exit : 5;
  try { writeSync(2, `rizzforge: ${err instanceof ClientError ? err.message : 'Local client failure.'}\n`); } catch { /* closed stderr */ }
}
