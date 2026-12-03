import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { operations } from '../../packages/contracts/operations.mjs';

const cli = fileURLToPath(new URL('../../packages/client/rizzforge.mjs', import.meta.url));
const me = { actorId: 'worker', actorType: 'agent', workspaceId: 'workshop', deviceId: null, scopes: ['workspace:read'], protocolVersion: '1' };
const key = 'synthetic-operation-1';
const post = ['--body', '-', '--idempotency-key', key];
const card = ['--project', 'garden', '--card', 'mark'];

function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
}

async function listener(t, handle) {
  const server = createServer(handle).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  return `http://127.0.0.1:${server.address().port}`;
}

async function fixture(t, handle) {
  const dir = await mkdtemp(join(fileURLToPath(new URL('.', import.meta.url)), '.cli-fixture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const token = `synthetic+${randomUUID()}`;
  const file = join(dir, 'token');
  await writeFile(file, `${token}\r\n`, { mode: 0o600 });
  let requests = 0;
  const origin = await listener(t, async (req, res) => {
    requests++;
    if (req.headers.authorization !== `Bearer ${token}`) return json(res, {}, 401);
    await handle(req, res, token);
  });
  function run(args, { stdin, url = origin, tokenPath = file, env = {}, closeOutput = false } = {}) {
    const child = spawn(process.execPath, [cli, '--origin', url, '--token-file', tokenPath, '--json', ...args], {
      env: { ...process.env, NODE_OPTIONS: '', ...env }, timeout: 5000,
    });
    const out = [], err = [];
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
    if (closeOutput) child.stdout.destroy();
    else child.stdout.on('data', data => out.push(data));
    child.stderr.on('data', data => err.push(data));
    return once(child, 'close').then(([code, signal]) => {
      const stdout = Buffer.concat(out).toString(), stderr = Buffer.concat(err).toString();
      assert.equal(signal, null);
      assert.ok(!stdout.includes(token) && !stderr.includes(token), 'bearer must not appear in output');
      return { code, stdout, stderr };
    });
  }
  return { dir, file, origin, run, requests: () => requests };
}

function success(result) {
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}

function failure(result, code, match) {
  assert.equal(result.code, code, result.stderr);
  assert.equal(result.stdout, '');
  if (match) assert.match(result.stderr, match);
}

test('CLI dispatches frozen operations with explicit project, paging and mutation inputs', async t => {
  const received = [];
  const cases = [
    [['whoami'], 'getMe'],
    [['openapi'], 'getOpenApi'],
    [['projects', '--cursor', 'some/+&=', '--limit', '2'], 'listProjects', '?limit=2&cursor=some%2F%2B%26%3D'],
    [['briefing', 'current', '--project', 'garden'], 'getBriefing', '?kind=project'],
    [['cards', 'ready', '--project', 'garden', '--limit', '1'], 'listReadyCards', '?limit=1'],
    [['card', 'show', ...card], 'getCard'],
    ...Object.entries({ claim: 'claimCard', heartbeat: 'heartbeatCard', comment: 'commentOnCard', park: 'parkCard', submit: 'submitCard' })
      .map(([verb, op]) => [['card', verb, ...card, ...post], op]),
    [['decision', 'request', '--project', 'garden', ...post], 'createDecision'],
  ];
  const fx = await fixture(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ method: req.method, url: req.url, key: req.headers['idempotency-key'], contentType: req.headers['content-type'], body: Buffer.concat(chunks).toString() });
    const op = cases[received.length - 1][1];
    json(res, op === 'getMe' ? me : { operation: op }, operations[op].status);
  });
  for (const [args, op, query = ''] of cases) {
    const { method, path } = operations[op];
    // This is a wire fixture, not a test of server domain validation.
    const body = method === 'POST' ? '{"body":"checkpoint","fence":"9007199254740993"}\n' : '';
    let opts = { stdin: body };
    if (op === 'commentOnCard') {
      const file = join(fx.dir, 'body.json');
      await writeFile(file, body);
      args[args.indexOf('--body') + 1] = file;
      opts = {};
    }
    assert.deepEqual(success(await fx.run(args, opts)), op === 'getMe' ? me : { operation: op });
    assert.deepEqual(received.at(-1), {
      method, url: path.replace('{projectId}', 'garden').replace('{cardId}', 'mark') + query,
      key: method === 'POST' ? key : undefined, contentType: method === 'POST' ? 'application/json' : undefined, body,
    });
  }
});

test('wrong origin, unsafe credential files and invalid syntax never reach the API', async t => {
  const fx = await fixture(t, (_req, res) => json(res, me));
  for (const url of ['http://localhost:8080', 'https://127.0.0.1', 'http://2130706433', 'http://127.0.0.1@127.0.0.1', `${fx.origin}/setup`, `${fx.origin}?token=synthetic`]) {
    failure(await fx.run(['whoami'], { url }), 2);
  }
  failure(await fx.run(['cards', 'ready', '--project', '../private']), 2);
  failure(await fx.run(['whoami', '--token-file', 'duplicate']), 2);
  failure(await fx.run(['whoami'], { env: { NODE_DEBUG: 'http' } }), 2, /Disable Node debug/);
  failure(await fx.run(['card', 'claim', ...card, ...post], { stdin: '[]' }), 2);
  const link = join(fx.dir, 'link');
  await symlink(fx.file, link);
  failure(await fx.run(['whoami'], { tokenPath: link }), 3);
  failure(await fx.run(['whoami'], { tokenPath: fx.dir }), 3);
  await chmod(fx.file, 0o644);
  failure(await fx.run(['whoami']), 3);
  assert.equal(fx.requests(), 0);
});

test('redirects and configured proxies receive no forwarded credential; remote problem text is not printed', async t => {
  let foreign = 0;
  const destination = await listener(t, (_req, res) => { foreign++; json(res, {}); });
  const fx = await fixture(t, (req, res, token) => {
    if (req.url === '/api/v1/projects') {
      res.writeHead(307, { Location: `${destination}/?ignored=${token}` });
      return res.end();
    }
    json(res, { detail: token, code: token }, 401);
  });
  const env = { HTTP_PROXY: destination, ALL_PROXY: destination, NO_PROXY: '', NODE_USE_ENV_PROXY: '1' };
  failure(await fx.run(['projects'], { env }), 5, /Redirect refused/);
  failure(await fx.run(['whoami'], { env }), 3, /401/);
  assert.equal(foreign, 0);
  assert.equal(fx.requests(), 2);
});

test('stable exits for conflicts, access, transient failures, version, and malformed or credential-bearing success', async t => {
  const statuses = [403, 404, 409, 422, 429, 503, 500];
  let step = 0;
  const fx = await fixture(t, (_req, res, token) => {
    if (step < statuses.length) return json(res, { detail: 'untrusted synthetic diagnostics' }, statuses[step++]);
    switch (step++) {
      case statuses.length: return json(res, { ...me, protocolVersion: '2' });
      case statuses.length + 1:
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(`{"untrusted":"\\u0073${token.slice(1)}"}`);
      default:
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('{invalid json');
    }
  });
  for (const code of [3, 3, 4, 4, 5, 5, 5]) failure(await fx.run(['projects']), code);
  failure(await fx.run(['whoami']), 5, /Unsupported workspace protocol/);
  failure(await fx.run(['projects']), 5, /invalid response/);
  failure(await fx.run(['projects']), 5, /invalid response/);
});

test('deliberate write retry preserves input and key, and a conflict does not retry itself', async t => {
  const seen = new Map();
  let effects = 0;
  const fx = await fixture(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = Buffer.concat(chunks).toString();
    const operation = req.headers['idempotency-key'];
    if (seen.has(operation)) return seen.get(operation) === input ? json(res, { id: 'checkpoint' }, 201) : json(res, {}, 409);
    seen.set(operation, input);
    effects++;
    return json(res, { id: 'checkpoint' }, 201);
  });
  const args = ['card', 'comment', ...card, ...post];
  const stdin = '{"body":"synthetic checkpoint"}\n';
  assert.deepEqual(success(await fx.run(args, { stdin })), success(await fx.run(args, { stdin })));
  failure(await fx.run(args, { stdin: '{"body":"different checkpoint"}' }), 4, /409/);
  assert.equal(fx.requests(), 3);
  assert.equal(effects, 1); // fixture behavior, not a test of the server dedup store
});

const first = '9007199254740993', second = '9007199254740998';
function event(sequence, projectId = 'garden', workspaceId = me.workspaceId) {
  return { schemaVersion: 1, workspaceId, projectId, sequence, type: 'card.changed', eventId: `ev_${sequence}`,
    actorId: 'another', subjectId: 'mark', subjectRevision: 4, correlationId: 'check', occurredAt: '2026-01-01T00:00:00Z' };
}
const frame = e => `id: ${e.sequence}\r\nevent: ${e.type}\r\ndata: ${JSON.stringify(e)}\r\n\r\n`;
const eventArgs = (dir, project = 'garden', ...rest) => ['events', 'watch', '--project', project, '--cursor-dir', dir, ...rest];
const resyncArgs = (dir, project = 'garden', ...rest) => ['events', 'resync', '--project', project, '--cursor-dir', dir, ...rest];
const snapshotPath = '/api/v1/projects/garden/event-snapshot';
const historyHeader = 'rizzforge-event-history';
const history = randomUUID();
const cursorText = (sequence, eventHistory = history) => `${JSON.stringify({ sequence, history: eventHistory })}\n`;
function sse(res, contentType = 'text/event-stream') {
  res.writeHead(200, { 'Content-Type': contentType, [historyHeader]: history });
}
const sampleSnapshot = {
  workspaceId: me.workspaceId, projectId: 'garden', sequence: '8',
  cards: [{ id: 'mark', projectId: 'garden', packageId: 'shed', revision: 4, state: 'active', title: 'Check the marker',
    planDigest: 'a'.repeat(64), activeAttemptId: 'try_1' }],
  decisions: [{ id: 'd1', revision: 1, state: 'open', request: { kind: 'technical', title: 'Marker', context: 'Check marker placement.',
    affected: [{ type: 'card', id: 'mark', revision: 4 }], blockingCardIds: ['mark'], options: [], evidenceIds: [], ownerRole: 'owner' } }],
};

test('events watch delivers the graph plan apply notification and advances its scoped cursor', async t => {
  const applied = {...event('7'), type:'graph.plan.applied', subjectId:'reviewed-proposal'};
  const fx = await fixture(t,(req,res) => {
    if (req.url === '/api/v1/me') return json(res,me);
    sse(res); res.end(frame(applied));
  });
  const dir = join(fx.dir, 'cursors');
  assert.deepEqual(success(await fx.run(eventArgs(dir,'garden','--limit','1'))), applied);
  const [file] = await readdir(dir);
  assert.equal(await readFile(join(dir,file),'utf8'), cursorText('7'));
});

test('410 requires explicit snapshot application and acknowledgement before watch resumes', async t => {
  let current = me, watermark = '8', deny = false;
  const calls = [];
  const fx = await fixture(t, (req, res) => {
    calls.push([req.method, req.url, req.headers['last-event-id'], req.headers[historyHeader]]);
    if (req.url === '/api/v1/me') return json(res, current);
    if (req.url === snapshotPath) {
      if (deny) return json(res, {}, 403);
      res.setHeader(historyHeader, history);
      return json(res, { ...sampleSnapshot, sequence: watermark });
    }
    const after = req.headers['last-event-id'];
    if (after === '1') return json(res, { code: 'resync_required' }, 410);
    sse(res);
    return res.end(after === '8' ? frame(event('8')) + frame(event('9')) : frame(event('1')));
  });
  const dir = join(fx.dir, 'cursors');
  const watch = eventArgs(dir, 'garden', '--limit', '1');
  const resync = resyncArgs(dir);
  assert.equal(success(await fx.run(watch)).sequence, '1');
  const [file] = await readdir(dir);
  const stored = () => readFile(join(dir, file), 'utf8');
  failure(await fx.run(watch), 4, /410.*events resync.*Cursor unchanged/);
  assert.equal(await stored(), cursorText('1'));
  assert.equal(calls.filter(([, url]) => url === snapshotPath).length, 0);

  failure(await fx.run(resync, { closeOutput: true }), 5, /Could not write to stdout/);
  assert.deepEqual(await readdir(dir), [file]);
  const { snapshot, acceptanceDigest } = success(await fx.run(resync));
  assert.deepEqual(snapshot, sampleSnapshot);
  assert.match(acceptanceDigest, /^[a-f0-9]{64}$/);
  const accept = [...resync, '--accept', acceptanceDigest];
  assert.equal((await lstat(join(dir, `${file}.resync`))).mode & 0o777, 0o600);
  assert.equal(await stored(), cursorText('1')); // Caller applies the snapshot before accepting.
  failure(await fx.run(watch), 4, /410/);

  current = { ...me, actorId: 'other' };
  failure(await fx.run(accept), 4, /No matching snapshot/);
  current = me;
  failure(await fx.run(resyncArgs(dir, 'other', '--accept', acceptanceDigest)), 4, /No matching snapshot/);
  deny = true;
  failure(await fx.run(accept), 3, /HTTP 403/);
  deny = false;
  watermark = '7';
  failure(await fx.run(accept), 4, /No matching snapshot/);
  watermark = '10'; // decimal comparison, not lexicographic
  failure(await fx.run(accept, { closeOutput: true }), 5, /Could not write to stdout/);
  assert.equal(await stored(), cursorText('1'));
  const otherHistory = randomUUID();
  await writeFile(join(dir, file), cursorText('1', otherHistory));
  failure(await fx.run(accept), 4, /No matching snapshot/);
  assert.equal(await stored(), cursorText('1', otherHistory));
  await writeFile(join(dir, file), cursorText('1'));
  assert.deepEqual(success(await fx.run(accept)), { workspaceId: me.workspaceId, projectId: 'garden', sequence: '8' });
  assert.equal(await stored(), cursorText('8'));
  assert.deepEqual(await readdir(dir), [file]);
  failure(await fx.run(accept), 4, /No matching snapshot/);
  assert.equal(success(await fx.run(watch)).sequence, '9');
  assert.deepEqual(calls.at(-1), ['GET', '/api/v1/projects/garden/events', '8', history]);
  assert.equal(await stored(), cursorText('9'));
  const snapshots = calls.filter(([, url]) => url === snapshotPath);
  assert.ok(snapshots.every(([method, , after]) => method === 'GET' && after === undefined));
  assert.deepEqual(snapshots.map(([, , , expected]) => expected), [undefined, undefined, history, history, history, history]);
});

test('bad snapshot responses leave no acknowledgement; zero watermark resumes exactly', async t => {
  let i = 0;
  const replies = [null, { workspaceId: 'other' }, { projectId: 'other' }, { sequence: '-1' }, { sequence: 8 },
    { sequence: '01' }, { sequence: '9223372036854775808' }, { cards: null }, { cards: [{ ...sampleSnapshot.cards[0], projectId: 'other' }] },
    { decisions: [{ id: 'incomplete' }] }, { cards: [...sampleSnapshot.cards, ...sampleSnapshot.cards] },
    { cards: [{ ...sampleSnapshot.cards[0], requirementIds: [{}] }] }, { unexpected: true }];
  const fx = await fixture(t, (req, res, token) => {
    if (req.url === '/api/v1/me') return json(res, me);
    if (req.url !== snapshotPath) {
      if (req.headers['last-event-id'] !== '0') return json(res, {}, 400);
      sse(res);
      return res.end(frame(event('1')));
    }
    const at = i++;
    res.setHeader(historyHeader, history);
    if (at === 0) return json(res, { detail: token }, 404);
    if (at < replies.length) return json(res, { ...sampleSnapshot, ...replies[at] });
    if (at === replies.length) return json(res, { ...sampleSnapshot, cards: [{ ...sampleSnapshot.cards[0], title: token }] });
    if (at === replies.length + 1) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"sequence":');
    }
    json(res, { ...sampleSnapshot, sequence: '0', cards: [{...sampleSnapshot.cards[0], state:'local_submitted', requirementIds:['garden-visibility']}], decisions: [] });
  });
  const dir = join(fx.dir, 'cursors');
  const resync = resyncArgs(dir);
  failure(await fx.run(resync), 3, /HTTP 404/);
  for (let j = 1; j < replies.length; j++) failure(await fx.run(resync), 5, /Invalid event snapshot/);
  for (let j = 0; j < 2; j++) failure(await fx.run(resync), 5, /invalid response/);
  assert.deepEqual(await readdir(dir), []);
  const { acceptanceDigest } = success(await fx.run(resync));
  assert.equal(success(await fx.run([...resync, '--accept', acceptanceDigest])).sequence, '0');
  const [file] = await readdir(dir);
  assert.equal(await readFile(join(dir, file), 'utf8'), cursorText('0'));
  assert.equal(success(await fx.run(eventArgs(dir, 'garden', '--limit', '1'))).sequence, '1');
});

test('watch reconnects on next invocation with exact cursor, filters duplicates, and isolates identity and project', async t => {
  let current = me;
  const after = [];
  const fx = await fixture(t, async (req, res) => {
    if (req.url === '/api/v1/me') return json(res, current);
    after.push([req.headers['last-event-id'], req.headers[historyHeader]]);
    sse(res, 'text/event-stream; charset=utf-8');
    const project = req.url.includes('/other/') ? 'other' : 'garden';
    if (after.length === 1) {
      res.write('\uFEFF: hello\r');
      await delay(20);
      res.write(`\n${frame(event(first)).replace('"workspaceId"', '\r\ndata: "workspaceId"')}`);
      return res.end(frame(event(second)).slice(0, -3)); // incomplete event must not advance cursor
    }
    res.end(frame(event(first, project)) + frame(event(second, project)));
  });
  const dir = join(fx.dir, 'cursors');
  const closed = await fx.run(eventArgs(dir));
  assert.equal(closed.code, 5);
  assert.equal(JSON.parse(closed.stdout).sequence, first);
  assert.equal(success(await fx.run(eventArgs(dir, 'garden', '--limit', '1'))).sequence, second);
  assert.equal(success(await fx.run(eventArgs(dir, 'other', '--limit', '1'))).projectId, 'other');
  current = { ...me, actorId: 'other_actor' };
  assert.equal(success(await fx.run(eventArgs(dir, 'garden', '--limit', '1'))).sequence, first);
  assert.deepEqual(after, [[undefined, undefined], [first, history], [undefined, undefined], [undefined, undefined]]);
  assert.equal((await readdir(dir)).length, 3);
});

test('expired and out-of-scope cursors fail without advancement; verified watermark may override', async t => {
  const headers = [];
  const fx = await fixture(t, (req, res) => {
    if (req.url === '/api/v1/me') return json(res, me);
    headers.push([req.headers['last-event-id'], req.headers[historyHeader]]);
    if (headers.length === 2) return json(res, { code: 'resync_required' }, 410);
    sse(res);
    return res.end(frame(headers.length === 3 ? event(second, 'other') : event(headers.length === 1 ? first : second)));
  });
  const dir = join(fx.dir, 'cursors');
  const args = eventArgs(dir, 'garden', '--limit', '1');
  success(await fx.run(args));
  failure(await fx.run(args), 4, /410.*Cursor unchanged/);
  failure(await fx.run(args), 5, /invalid data/);
  const [file] = await readdir(dir);
  assert.equal(await readFile(join(dir, file), 'utf8'), cursorText(first));
  const watermark = '9007199254740997';
  assert.equal(success(await fx.run([...args, '--after', watermark])).sequence, second);
  assert.deepEqual(headers, [[undefined, undefined], [first, history], [first, history], [watermark, history]]);
});

test('unsafe cursor storage or a closed output pipe cannot advance the cursor', async t => {
  let streams = 0;
  const fx = await fixture(t, (req, res) => {
    if (req.url === '/api/v1/me') return json(res, me);
    streams++;
    sse(res);
    return res.end(frame(event(first)));
  });
  const dir = join(fx.dir, 'cursors');
  const args = eventArgs(dir, 'garden', '--limit', '1');
  await mkdir(dir, { mode: 0o700 });
  await chmod(dir, 0o755);
  failure(await fx.run(args), 5, /private cursor directory/);
  assert.equal(streams, 0);
  await chmod(dir, 0o700);
  failure(await fx.run(args, { closeOutput: true }), 5, /Could not write to stdout/);
  assert.equal(streams, 1);
  assert.deepEqual(await readdir(dir), []);
});

test('changed history invalidates the staged snapshot and saved cursor even at equal or higher watermarks', async t => {
  let liveHistory = history, currentSequence = '8', enforce = true;
  const calls = [];
  const fx = await fixture(t, (req, res) => {
    if (req.url === '/api/v1/me') return json(res, me);
    const expected = req.headers[historyHeader];
    calls.push([req.url, expected]);
    if (enforce && expected && expected !== liveHistory) return json(res, { code: 'resync_required' }, 410);
    if (liveHistory !== undefined) res.setHeader(historyHeader, liveHistory);
    if (req.url === snapshotPath) return json(res, { ...sampleSnapshot, sequence: currentSequence });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(frame(event('8')) + frame(event('9')) + frame(event('10')));
  });
  const dir = join(fx.dir, 'cursors');
  const watch = eventArgs(dir, 'garden', '--limit', '1');
  const resync = resyncArgs(dir);
  assert.equal(success(await fx.run(watch)).sequence, '8');
  const [file] = await readdir(dir);
  const stored = () => readFile(join(dir, file), 'utf8');
  const receipt = () => readFile(join(dir, `${file}.resync`), 'utf8');
  const accept = [...resync, '--accept', success(await fx.run(resync)).acceptanceDigest];
  const staged = await receipt();
  const restarted = liveHistory = randomUUID();
  for (const sequence of ['8', '9']) {
    currentSequence = sequence;
    failure(await fx.run(accept), 4, /410.*events resync/);
    failure(await fx.run(watch), 4, /410.*events resync/);
    assert.deepEqual(calls.slice(-2), [[snapshotPath, history], ['/api/v1/projects/garden/events', history]]);
  }
  // Do not trust a successful response if the server ignored the precondition.
  enforce = false;
  failure(await fx.run(accept), 4, /Event history changed/);
  failure(await fx.run([...watch, '--after', '7']), 4, /Event history changed/);
  for (const malformed of [undefined, 'not-a-uuid', [history, history]]) {
    liveHistory = malformed;
    failure(await fx.run(accept), 5, /Missing or invalid event history/);
    failure(await fx.run(watch), 5, /Missing or invalid event history/);
    failure(await fx.run(resync), 5, /Missing or invalid event history/);
  }
  assert.equal(await receipt(), staged);
  assert.equal(await stored(), cursorText('8'));
  liveHistory = restarted;
  enforce = true;
  const fresh = success(await fx.run(resync));
  assert.equal(success(await fx.run([...resync, '--accept', fresh.acceptanceDigest])).sequence, '9');
  assert.equal(await stored(), cursorText('9', restarted));
  assert.equal(success(await fx.run(watch)).sequence, '10');
});

test('legacy plain cursor and receipt require fresh snapshot application without a blind resume', async t => {
  let events = 0;
  const fx = await fixture(t, (req, res) => {
    if (req.url === '/api/v1/me') return json(res, me);
    if (req.url === snapshotPath) {
      res.setHeader(historyHeader, history);
      return json(res, sampleSnapshot);
    }
    events++;
    sse(res);
    res.end(frame(event('9')));
  });
  const dir = join(fx.dir, 'cursors');
  const watch = eventArgs(dir, 'garden', '--limit', '1');
  const resync = resyncArgs(dir);
  success(await fx.run(watch));
  const [file] = await readdir(dir);
  const cursorPath = join(dir, file), pendingPath = `${cursorPath}.resync`;
  await writeFile(cursorPath, '7\n');
  for (const args of [watch, [...watch, '--after', '0']]) {
    failure(await fx.run(args), 4, /no history binding.*events resync.*Cursor unchanged/);
  }
  assert.equal(events, 1);
  const staged = success(await fx.run(resync));
  assert.equal(await readFile(cursorPath, 'utf8'), '7\n');
  const pending = JSON.parse(await readFile(pendingPath, 'utf8'));
  delete pending.history;
  await writeFile(pendingPath, JSON.stringify(pending));
  failure(await fx.run([...resync, '--accept', staged.acceptanceDigest]), 4, /No matching snapshot/);
  assert.equal(await readFile(cursorPath, 'utf8'), '7\n');
  const fresh = success(await fx.run(resync));
  assert.equal(success(await fx.run([...resync, '--accept', fresh.acceptanceDigest])).sequence, '8');
  assert.equal(await readFile(cursorPath, 'utf8'), cursorText('8'));
  assert.equal(success(await fx.run(watch)).sequence, '9');
});
