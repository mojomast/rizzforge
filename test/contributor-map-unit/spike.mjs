import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

// Probe tool dependencies are deliberately not part of the app's runtime manifest.
const require = createRequire(resolve(process.env.MAP_SPIKE_DEPS || '.', 'package.json'));
const { build } = require('esbuild');
const { chromium } = require('playwright-core');
const entry = process.argv.includes('--island') ? 'island' : 'spike';
const { outputFiles } = await build({
  entryPoints: [new URL(`./${entry}.jsx`, import.meta.url).pathname],
  nodePaths: require.resolve.paths('react'), bundle: true, minify: true, write: false, outdir: '.',
});
const assets = Object.fromEntries(outputFiles.map(file => ['/' + file.path.split('/').pop(), file.contents]));
const app = await readFile(new URL('../../apps/api/server.mjs', import.meta.url), 'utf8');
const csp = app.match(/'Content-Security-Policy',"([^"]+)"/)?.[1];
assert.ok(csp, 'Use the exact application CSP');
const server = createServer((req, res) => {
  res.setHeader('Content-Security-Policy', csp);
  if (req.url === '/') return res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Map fit fixture</title><link rel="stylesheet" href="/${entry}.css"><main id="root"></main><script type="module" src="/${entry}.js"></script></html>`);
  if (!assets[req.url]) { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', req.url.endsWith('.css') ? 'text/css' : 'text/javascript');
  return res.end(assets[req.url]);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
  console.log('Chromium', browser.version());
  for (let i = 0; i < 2; i++) {
    const page = await browser.newPage({viewport: {width: i === 0 ? 1280 : 375, height: 900}});
    const issues = [];
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) return route.continue();
      issues.push('external URL: ' + route.request().url());
      return route.abort();
    });
    await page.addInitScript(() => {
      window.violations = [];
      document.addEventListener('securitypolicyviolation', e => window.violations.push(e.violatedDirective));
    });
    page.on('pageerror', e => issues.push(e.message));
    await page.goto(origin);
    await page.locator('.react-flow__edge-path').waitFor({ state: 'attached' });
    assert.equal(await page.locator('.react-flow__node').count(), 2);
    assert.equal(await page.getByRole('link', { name: 'React Flow attribution' }).count(), 1);
    const source = page.locator('.react-flow__node[data-id=source]');
    const work = page.locator('.react-flow__node[data-id=work]');
    assert.ok((await source.boundingBox()).x < (await work.boundingBox()).x);
    const before = await source.boundingBox();
    await page.getByRole('button', { name: 'Zoom In' }).click();
    await page.waitForFunction(width => document.querySelector('.react-flow__node').getBoundingClientRect().width > width, before.width);
    if (entry === 'island') {
      const button = name => page.getByRole('button', {name, exact: true});
      const search = page.getByRole('searchbox', {name: 'Search by title'});
      await search.fill('soil');
      await button('Inspect soil Work package · ready').press('Enter');
      assert.equal(await button('Inspect soil Work package · ready').getAttribute('aria-current'), 'true');
      await page.getByRole('link', {name: 'Open artifact in Studio'}).click();
      assert.equal(await page.evaluate(() => fixture.navigation()), '#studio/source');
      await search.fill('');
      await button('Lay stone path Work package · blocked').press('Enter');
      await button('Show why this is blocked').click();
      const viewport = page.locator('.react-flow__viewport');
      await button('Zoom Out').click();
      const transform = await viewport.evaluate(el => el.style.transform);
      const positions = () => page.locator('.react-flow__node').evaluateAll(els => els.map(el => [el.dataset.id, el.style.transform, el.style.width, el.style.height]));
      const before = await positions();
      await page.evaluate(() => {fixture.changeStatus('parked', true); fixture.changeStatus('active'); fixture.release();});
      await button('Lay stone path Work package · active').waitFor();
      assert.equal(await viewport.evaluate(el => el.style.transform), transform);
      assert.deepEqual(await positions(), before);
      await button('Arrange automatically').click();
      await button('Apply arrangement').waitFor();
      assert.deepEqual(await page.evaluate(() => fixture.writes), []);
      await button('Apply arrangement').click();
      await button('Apply arrangement').waitFor({state: 'detached'});
      const [write] = await page.evaluate(() => fixture.writes);
      assert.equal(write.expectedRevision, 1);
      assert.equal(write.via, 'human');
      assert.equal(write.command.kind, 'arrange');
      assert.deepEqual(write.command.positions.map(p => p.id), ['work']);
      assert.deepEqual((await positions()).find(p => p[0] === 'source'), before.find(p => p[0] === 'source'));
      await page.getByText('Propose a relationship', {exact: true}).click();
      await page.getByLabel('Source', {exact: true}).selectOption('work');
      await page.getByLabel('Target', {exact: true}).selectOption('source');
      await button('Stage relationship proposal').click();
      await page.getByText('Relationship proposal staged for review in Studio.').waitFor();
      assert.deepEqual(await page.evaluate(() => fixture.writes.at(-1)), {
        expectedRevision: 2, via: 'human', command: {kind: 'proposeEdge', type: 'depends_on', from: 'work', to: 'source', graphRevision: 3},
      });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await page.evaluate(() => fixture.makeReadOnly());
      await button('Arrange automatically').waitFor({state: 'detached'});
      assert.equal(await page.getByText('Propose a relationship').count(), 0);
      await page.evaluate(() => fixture.deny());
      await page.getByText('You no longer have access to this map.').waitFor();
      assert.equal(await page.locator('.react-flow__node').count(), 0);
      await page.evaluate(() => fixture.destroy());
      assert.equal(await page.evaluate(() => fixture.subscribed()), false);
    }
    assert.deepEqual(await page.evaluate(() => window.violations), []);
    assert.deepEqual(issues, []);
    await page.close();
  }
  for (const [name, data] of Object.entries(assets)) console.log(`${name}: ${data.length} raw, ${gzipSync(data).length} gzip`);
  console.log(`PASS ${entry}: two isolated fixture contexts, exact CSP, no external requests, nodes/edge, zoom, attribution${entry === 'island' ? ', narrow layout, keyboard outline, local viewport, stale-read recovery, preview/commit, pins and permission loss' : ''}`);
} finally {
  await browser?.close();
  server.close();
}
