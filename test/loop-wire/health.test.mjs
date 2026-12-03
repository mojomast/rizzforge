import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const probe = promisify(execFile);
const script = fileURLToPath(new URL('../../infra/container/health.mjs', import.meta.url));

test('container probe dials the internal port and sends the distinct published authority to /readyz', async t => {
  const seen = [];
  let ready = true;
  let authority;
  const server = createServer((req, res) => {
    seen.push({ method: req.method, path: req.url, host: req.headers.host });
    const correct = req.method === 'GET' && req.url === '/readyz' && req.headers.host === authority;
    res.writeHead(correct ? (ready ? 200 : 503) : 421).end();
  });
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const { port } = server.address();
  authority = `127.0.0.1:${port === 17411 ? 17412 : 17411}`;
  const env = { PORT: String(port), RIZZFORGE_ORIGIN: `http://${authority}` };
  await probe(process.execPath, [script], { env, timeout: 4000 });
  ready = false;
  await assert.rejects(probe(process.execPath, [script], { env, timeout: 4000 }), { code: 1 });
  assert.deepEqual(seen, Array(2).fill({ method: 'GET', path: '/readyz', host: authority }));
});
