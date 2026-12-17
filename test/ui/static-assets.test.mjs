import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { WEB_ASSETS, WEB_ROOT, serveWebAsset } from './static-assets.mjs';

function localImports(source) {
  const found = [];
  for (const match of source.matchAll(/(?:import[^'"]*from\s*|import\s*\(\s*)['"](\.\/[^'"]+)['"]/g)) found.push(match[1]);
  return found;
}

test('frontend module graph is fully covered by test asset helper and production static allowlist', async () => {
  const httpSource = await readFile(new URL('../../apps/api/http.mjs', import.meta.url), 'utf8');
  const productionPaths = new Set([...httpSource.matchAll(/'(\/[A-Za-z0-9_.-]+\.(?:js|css|html))'\s*:/g)].map(match => match[1]));
  const seen = new Set();
  const queue = ['/app.js'];
  while (queue.length) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    const file = path.slice(1);
    assert.ok(WEB_ASSETS[path], `test helper serves ${path}`);
    assert.ok(productionPaths.has(path), `production staticPage serves ${path}`);
    assert.match(WEB_ASSETS[path][1], /javascript/);
    const source = await readFile(new URL(file, WEB_ROOT), 'utf8');
    for (const relative of localImports(source)) {
      const resolved = relative.replace(/^\.\//, '/');
      assert.ok(WEB_ASSETS[resolved], `${path} imports ${relative} and the browser fixture serves it`);
      assert.ok(productionPaths.has(resolved), `${path} imports ${relative} and production serves it`);
      queue.push(resolved);
    }
  }
  for (const required of ['/operations.js', '/operations-views.js', '/operations-graph.js', '/style.css', '/operations.css']) {
    assert.ok(seen.has(required) || WEB_ASSETS[required], `asset coverage includes ${required}`);
  }
});

test('Operations module is lazy-loaded from app.js rather than a startup dependency', async () => {
  const app = await readFile(new URL('../../apps/web/app.js', import.meta.url), 'utf8');
  assert.equal(/from\s*['"]\.\/operations\.js['"]/.test(app), false, 'app.js must not statically import operations.js');
  assert.match(app, /import\(['"]\.\/operations\.js['"]\)/);
  assert.match(app, /renderOperationsLazy/);
});

test('static asset helper serves correct content types and rejects unknown or traversal paths', async () => {
  const calls = [];
  const res = { writeHead(status, headers) { calls.push({ status, headers }); }, end(body) { this.body = body; } };
  assert.equal(await serveWebAsset('/app.js', res), true);
  assert.equal(calls[0].status, 200);
  assert.match(calls[0].headers['Content-Type'], /^text\/javascript; charset=utf-8$/);
  assert.ok(res.body.length > 100);
  assert.equal(await serveWebAsset('/operations-graph.js', res), true);
  assert.match(calls[1].headers['Content-Type'], /^text\/javascript; charset=utf-8$/);
  assert.equal(await serveWebAsset('/operations.css', res), true);
  assert.match(calls[2].headers['Content-Type'], /^text\/css; charset=utf-8$/);
  assert.equal(await serveWebAsset('/../apps/api/http.mjs', res), false);
  assert.equal(await serveWebAsset('/missing-module.js', res), false);
  assert.equal(await serveWebAsset('/operations.js/../../secret', res), false);
});
