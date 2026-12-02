import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { body, resolve } from '../../apps/api/http.mjs';
import { resolveWindowHttp } from '../../apps/api/windows/http.mjs';
import { agent, fixture, headSha, owner, reviewer } from './fixture.mjs';

const { MISSION_PLAYWRIGHT, MISSION_CHROMIUM } = process.env;

test('browser smoke: owner assigns; reviewer accepts exact local work; owner inspects and pauses window', {
  skip: !(MISSION_PLAYWRIGHT && MISSION_CHROMIUM) && 'set MISSION_PLAYWRIGHT and MISSION_CHROMIUM to local installs', timeout: 30_000,
}, async () => {
  const { chromium } = await import(pathToFileURL(MISSION_PLAYWRIGHT));
  const f = await fixture();
  const web = new URL('../../apps/web/', import.meta.url);
  const staticFiles = { '/review.html': 'text/html', '/review.js': 'text/javascript', '/style.css': 'text/css' };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      if (Object.hasOwn(staticFiles, url.pathname)) {
        res.setHeader('Content-Type', staticFiles[url.pathname]);
        return res.end(await readFile(new URL(url.pathname.slice(1), web)));
      }
      // Synthetic sessions; no production credential/cookie or database in this harness.
      const actor = req.headers['x-smoke-role'] === 'reviewer' ? reviewer : owner;
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/internal/session') return res.end(JSON.stringify({ actor, csrf: 'synthetic-smoke-value' }));
      if (req.method === 'POST') assert.equal(req.headers['x-csrf-token'], 'synthetic-smoke-value');
      const m = /^\/internal\/projects\/(garden)\/mission$/.exec(url.pathname);
      const hit = m ? { op: 'studioMission', params: { projectId: m[1] }, route: { scope: 'workspace:read' } } : resolveWindowHttp(req, url) ?? resolve(req, url);
      assert.ok(hit.op && actor.scopes.includes(hit.route.scope));
      const payload = await body(req);
      if (hit.route.input) assert.equal(hit.route.input(payload), true);
      f.now = Date.now();
      const result = await f.send(hit.op, hit.params, payload, actor);
      if (hit.route.output) assert.equal(hit.route.output(result), true);
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(err.status ?? 500).end(JSON.stringify({ code: err.code }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: MISSION_CHROMIUM });
    const url = `http://127.0.0.1:${server.address().port}/review.html`;
    const ownPage = await browser.newPage();
    const reviewPage = await browser.newPage({ extraHTTPHeaders: { 'x-smoke-role': 'reviewer' } });
    const errors = [];
    for (const page of [ownPage, reviewPage]) {
      page.setDefaultTimeout(4000);
      page.on('pageerror', e => errors.push(e.message));
    }
    await ownPage.goto(url);
    await ownPage.getByText('Prototype <b>marker</b>', { exact: true }).waitFor();
    assert.equal(await ownPage.locator('#awaiting b, #awaiting em').count(), 0);
    assert.equal(await ownPage.getByRole('button', { name: 'Record review', exact: true }).count(), 0);
    await ownPage.getByLabel('Reviewer', { exact: true }).selectOption(reviewer.actorId);
    await ownPage.getByRole('button', { name: 'Assign reviewer' }).click();
    await ownPage.getByText('Reviewer assigned.').waitFor();
    await reviewPage.goto(url);
    await reviewPage.getByText(headSha, { exact: true }).waitFor();
    assert.equal(await reviewPage.locator('#windows').isVisible(), false);
    await reviewPage.getByLabel('Verdict').selectOption('accept');
    await reviewPage.getByLabel('Findings').fill('Measured visibility meets the threshold.');
    await reviewPage.getByRole('button', { name: 'Record review', exact: true }).click();
    await reviewPage.locator('#reviewed').getByText('Measured visibility meets the threshold.').waitFor();
    await ownPage.getByRole('button', { name: 'Refresh from project' }).click();
    await ownPage.getByLabel(/Wave 1/).check();
    await ownPage.getByLabel(/implementer · implementer/).check();
    await ownPage.getByRole('button', { name: 'Create local window' }).click();
    await ownPage.getByRole('button', { name: 'Load runway preview' }).click();
    await ownPage.getByText('Unknown durations: guide').waitFor();
    await f.send('claimCard', { cardId: f.guideId }, { expectedRevision: 1 }, agent);
    await ownPage.getByRole('button', { name: 'Refresh from project' }).click();
    await ownPage.getByRole('button', { name: 'Pause new claims' }).click();
    await ownPage.getByText('Paused new claims. Existing work can still reconcile.').waitFor();
    await ownPage.getByRole('button', { name: 'Load handover' }).click();
    await ownPage.locator('#window-report').getByText('implementer', { exact: true }).waitFor();
    assert.match(await ownPage.locator('#window-report').textContent(), /paused.*1 claims used/);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
