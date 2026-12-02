// Read-only probes. Never supply credentials to this harness.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

function target(value) {
  const u = new URL(value);
  if (u.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(u.hostname) || u.username || u.password || u.pathname !== '/' || u.search || u.hash)
    throw new Error('REVIEW_BASE_URL must be an explicit loopback HTTP origin');
  return u;
}
async function anonymousProbe(base, path) {
  const response = await fetch(new URL(path, base), { redirect: 'manual', signal: AbortSignal.timeout(3000) });
  // Never print response bodies, cookies, URLs or headers.
  await response.body?.cancel();
  return response.status;
}

test('fixture: only explicit loopback origins accepted', () => {
  assert.equal(target('http://127.0.0.1:8080').hostname, '127.0.0.1');
  for (const url of ['https://127.0.0.1', 'http://localhost:8080', 'http://example.com', 'http://user:pass@127.0.0.1', 'http://127.0.0.1/path'])
    assert.throws(() => target(url));
});
test('fixture: probe does not follow redirects', async () => {
  let requests = 0;
  const server = createServer((req, res) => { requests++; res.writeHead(302, { location: '/other' }); res.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    assert.equal(await anonymousProbe(target(`http://127.0.0.1:${server.address().port}`), '/api/v1/me'), 302);
    assert.equal(requests, 1);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

const configured = process.env.REVIEW_BASE_URL;
for (const path of ['/api/v1/me', '/api/v1/projects', '/api/v1/openapi.json', '/api/v1/projects/synthetic-review-project/events']) {
  test(`live anonymous denial: ${path}`, { skip: !configured && 'set REVIEW_BASE_URL to disposable shipped process' }, async () => {
    const status = await anonymousProbe(target(configured), path);
    assert.ok([401, 403, 404].includes(status), `expected 401/403/404, got ${status}`);
  });
}
