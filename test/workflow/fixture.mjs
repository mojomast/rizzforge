import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { fixtureClients } from '../e2e/device-helper.mjs';

export const enabled = Boolean(process.env.RF_WORKFLOW_TEST_DB);
const root = new URL('../../', import.meta.url);

export async function until(label, probe, timeout = 10000) {
  const end = performance.now() + timeout;
  do {
    const value = await probe();
    if (value) return value;
    await delay(40);
  } while (performance.now() < end);
  throw Error(`${label}: deadline exceeded`);
}

export async function workflow(t) {
  const schema = `workflow_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(process.env.RF_WORKFLOW_TEST_DB);
  const admin = new pg.Pool({ connectionString: url.href, max: 1 });
  let pool, data, child, exited, logs = '';
  const stop = async () => {
    if (!child) return;
    child.kill();
    const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { await exited; } finally { clearTimeout(kill); child = undefined; }
  };
  let clients;
  t.after(async () => {
    try {
      await stop();
      clients?.assertNoSecrets(logs);
    } finally {
      await pool?.end();
      if (data) await rm(data, { recursive: true, force: true });
      try { await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); } finally { await admin.end(); }
    }
  });
  const role = (await admin.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];
  assert.deepEqual(role, { rolsuper: false, rolbypassrls: false }, 'test database role must be subject to FORCE RLS');
  await admin.query(`CREATE SCHEMA ${schema}`);
  url.searchParams.set('options', `-c search_path=${schema}`);
  pool = new pg.Pool({ connectionString: url.href, max: 1 });
  data = await mkdtemp(fileURLToPath(new URL('.fixture-', import.meta.url)));
  const portProbe = createServer().listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const { port } = portProbe.address();
  await new Promise(resolve => portProbe.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  clients = fixtureClients(origin);
  const start = async () => {
    const env = { ...process.env, PORT: String(port), RIZZFORGE_ORIGIN: origin, RIZZFORGE_BIND: '127.0.0.1',
      RIZZFORGE_DATA: data, DATABASE_URL: url.href, PGAPPNAME: schema };
    delete env.MIGRATION_DATABASE_URL;
    child = spawn(process.execPath, ['apps/api/server.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    exited = once(child, 'exit');
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { logs = (logs + bytes).slice(-65536); });
    await until('HTTP server ready', async () => {
      assert.equal(child.exitCode, null, 'server exited before readiness');
      try { return (await fetch(`${origin}/readyz`, { signal: AbortSignal.timeout(750) })).ok; } catch { return false; }
    });
  };
  await start();
  const setupSecret = clients.remember((await readFile(`${data}/setup-token`, 'utf8')).trim());
  const setup = await clients.anonymous.send('bootstrap synthetic workspace', '/internal/setup', {
    setupSecret, displayName: 'Workflow owner', projectName: 'Workflow garden',
  });
  assert.equal(setup.status, 201, 'bootstrap owner');
  const { projectId, workspaceId } = setup.body.actor;
  const owner = clients.human(setup);
  const api = `/api/v1/projects/${projectId}`, internal = `/internal/projects/${projectId}`;
  const view = () => owner.expect('read Studio', 200, `${internal}/view`);
  const seed = () => owner.expect('load sample', 201, `${internal}/sample`, {});
  async function approve() {
    const { specification } = await view();
    await owner.expect('approve snapshot', 201, `${api}/specifications/brief/approve`, {
      expectedRevision: specification.revision, snapshotDigest: specification.digest,
    });
    return specification.digest;
  }
  const compile = () => owner.expect('compile approved snapshot', 201, `${internal}/plan`, {});
  const release = (plan, wave = 1, status = 201, code) => owner.expect('release wave', status,
    `${api}/plans/plan_${plan.planDigest}/batches/wave_${wave}/release`, { expectedRevision: 1, planDigest: plan.planDigest, wave }, { code });
  const missingCsrf = (path, value, key) => fetch(origin + path, { method: 'POST', headers: {
    origin, cookie: setup.headers.getSetCookie()[0].split(';', 1)[0], 'content-type': 'application/json', 'idempotency-key': key,
  }, body: JSON.stringify(value), signal: AbortSignal.timeout(5000) });
  return { clients, owner, pool, schema, origin, missingCsrf, workspaceId, projectId, api, internal, view, seed, approve, compile, release,
    restart: async () => { await stop(); await start(); } };
}

export async function replay(client, path, after, through) {
  const res = await client.request('open SSE replay', path, undefined, { headers: { 'last-event-id': after }, timeout: 5000 });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  const reader = res.body.getReader(), decode = new TextDecoder();
  let buffered = '';
  const events = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      assert.equal(done, false, 'stream closed before the expected watermark');
      buffered += decode.decode(value, { stream: true });
      assert.ok(buffered.length < 128 * 1024);
      let end;
      while ((end = buffered.indexOf('\n\n')) !== -1) {
        const frame = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        if (frame.startsWith(':')) continue;
        const match = /^id: (\d+)\nevent: ([\w.]+)\ndata: (.+)$/.exec(frame);
        assert.ok(match, 'expected an SSE frame');
        const [, sequence, type, data] = match;
        const event = JSON.parse(data);
        assert.equal(event.sequence, sequence);
        assert.equal(event.type, type);
        events.push(event);
        if (sequence === through) return events;
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
}
