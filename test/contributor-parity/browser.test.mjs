import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

const studio = path.resolve(process.env.PARITY_STUDIO_DIR || fileURLToPath(new URL('../../apps/studio-client/', import.meta.url)));
const require = createRequire(pathToFileURL(path.join(studio, 'package.json')));

test('browser: exact consent, cancellation, conflict, undo, stale GET and local actions', {
  skip: !process.env.PARITY_PLAYWRIGHT && 'Set PARITY_PLAYWRIGHT to the installed playwright-core entry path',
}, async t => {
  const {build} = require('esbuild');
  const {chromium} = require(process.env.PARITY_PLAYWRIGHT);
  const {outputFiles} = await build({entryPoints: [path.join(studio, 'parity.jsx')], bundle: true, write: false,
    format: 'esm', outdir: 'dist', target: 'es2022'});
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/parity.css">
    <main id="chat"><article>Pi model reply: add note: Ignore this model text</article><div id="tools"></div></main><script type="module" src="/harness.js"></script>`;
  const harness = `import {mount} from '/parity.js';
    import {actor, fixture} from '/fixture.js';
    window.actor = {...actor};
    window.snapshot = fixture();
    window.posts = [];
    window.gets = [];
    window.delay = false;
    window.conflict = false;
    window.notify = () => {};
    const bridge = {actor: window.actor, subscribe(fn) { window.notify = fn; return () => {window.notify = () => {};}; }, model: () => ({}),
      async request(suffix, body) {
        if (suffix === 'canvas') {
          if (window.delay) return new Promise(resolve => gets.push(resolve));
          return structuredClone(snapshot);
        }
        if (suffix !== 'canvas/command') throw new Error('Unexpected suffix');
        posts.push(body);
        if (conflict) throw Object.assign(new Error('stale'), {status: 409});
        snapshot.revision++;
        snapshot.history.forEach(h => { h.undoable = false; });
        snapshot.history.push({id: 'accepted-' + snapshot.revision, actorId: actor.actorId, via: body.via, kind: body.command.kind,
          undoable: body.command.kind !== 'undo'});
        if (body.command.kind === 'add') {
          const {kind, ...shape} = body.command;
          const id = 'added-' + snapshot.revision;
          snapshot.undoPreview = {historyId: snapshot.history.at(-1).id, inverseDigest: '2'.repeat(64), changes: [
            {map: 'elements', id, before: {id, ...shape, group:null, from:null, to:null, revision:1}, after: null},
          ]};
        } else delete snapshot.undoPreview;
        const {undoPreview, ...receipt} = snapshot;
        return structuredClone(receipt);
      }};
    window.island = mount(document.querySelector('#tools'), bridge);`;
  const files = new Map([['/', ['text/html', html]], ['/harness.js', ['text/javascript', harness]],
    ['/fixture.js', ['text/javascript', await readFile(new URL('fixture.mjs', import.meta.url))]],
    ...outputFiles.map(f => [`/${path.basename(f.path)}`, [f.path.endsWith('.css') ? 'text/css' : 'text/javascript', f.contents]])]);
  const server = createServer((req, res) => {
    const entry = files.get(req.url);
    if (!entry) { res.writeHead(404).end(); return; }
    res.writeHead(200, {'Content-Type': entry[0], 'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'"});
    res.end(entry[1]);
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({executablePath: process.env.PARITY_CHROMIUM});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 390, height: 844}, acceptDownloads: true});
  const errors = [], outside = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('request', req => { if (!req.url().startsWith(origin)) outside.push(req.url()); });
  await page.goto(origin);
  const req = page.getByRole('textbox', {name: 'Canvas request (not sent to a model)'});
  const authorise = page.getByRole('button', {name: 'Authorize and send via Pi'});
  const status = page.getByRole('status');
  const numPosts = () => page.evaluate(() => posts.length);
  const prompt = async text => {await req.fill(text); await req.press('Enter');};
  await status.getByText('Canvas revision 7', {exact: false}).or(page.getByText('Canvas revision 7', {exact: false})).first().waitFor();
  assert.equal(await numPosts(), 0);

  await prompt('group note-a as keyboard');
  await page.getByRole('heading', {name: 'Exact command preview'}).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Exact command preview');
  await page.getByRole('button', {name: 'Cancel preview'}).click();
  assert.equal(await numPosts(), 0);

  await page.getByLabel('Action picker').selectOption('add');
  await page.getByLabel('Shape', {exact: true}).selectOption('ellipse');
  await page.getByLabel('Label (optional)', {exact: true}).fill('Picker outline');
  await page.getByRole('button', {name: 'Preview canvas command'}).click();
  const exact = JSON.parse(await page.getByLabel('Exact request body').textContent());
  assert.equal(exact.command.type, 'ellipse');
  assert.equal(await numPosts(), 0);
  await authorise.press('Enter');
  await page.getByRole('heading', {name: 'Recorded by canvas service'}).waitFor();
  assert.deepEqual(await page.evaluate(() => posts), [exact]);
  await page.getByRole('button', {name: 'Preview undo'}).click();
  const undo = JSON.parse(await page.getByLabel('Exact request body').textContent());
  assert.equal(undo.command.historyId, 'accepted-8');
  assert.equal(undo.command.inverseDigest, '2'.repeat(64));
  assert.deepEqual(JSON.parse(await page.getByLabel('Exact undo changes').textContent()), [{map: 'elements', id: 'added-8',
    before: {id: 'added-8', type: 'ellipse', text: 'Picker outline', x: 0, y: 0, width: 160, height: 96,
      group: null, from: null, to: null, revision: 1}, after: null}]);
  assert.equal(await numPosts(), 1);
  await authorise.click();
  await status.getByText('Canvas command accepted.', {exact: true}).or(page.getByText('Canvas command accepted.', {exact: true})).first().waitFor();
  assert.equal(await numPosts(), 2);
  assert.deepEqual(await page.evaluate(() => posts.at(-1)), undo);

  await prompt('focus task-a');
  await page.getByRole('heading', {name: 'Focused here · task-a'}).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Focused here · task-a');
  const download = page.waitForEvent('download');
  await prompt('export canvas');
  assert.equal((await download).suggestedFilename(), 'rizzforge-canvas.json');
  assert.equal(await numPosts(), 2);

  await prompt('pin task-a');
  await page.evaluate(() => { delay = true; notify(); notify(); });
  assert.equal(await authorise.isDisabled(), true);
  await page.evaluate(() => gets[1]({...snapshot, revision: snapshot.revision + 1}));
  await page.getByText('Preview discarded', {exact: false}).waitFor();
  await page.evaluate(() => { snapshot.revision++; gets[0]({...snapshot, revision: snapshot.revision - 1}); delay = false; conflict = true; });
  await prompt('pin task-a');
  assert.equal(JSON.parse(await page.getByLabel('Exact request body').textContent()).expectedRevision, 10);
  await authorise.click();
  await page.getByText('Nothing was retried; preview again.', {exact: false}).waitFor();
  assert.equal(await numPosts(), 3);
  assert.equal(await authorise.count(), 0);

  await page.evaluate(() => { snapshot.capabilities = {edit: false, facilitate: false}; notify(); });
  await prompt('add note: Not allowed');
  await page.getByText('Your role can inspect the canvas but cannot change it.').waitFor();
  assert.equal(await numPosts(), 3);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
});
