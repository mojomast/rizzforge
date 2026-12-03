// Standalone smoke against the built Studio asset manifest (no DB or secrets).
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve, extname} from 'node:path';
import {pathToFileURL} from 'node:url';

const studio = resolve(process.env.STUDIO_DIST ?? 'apps/studio-client/dist');
const {chromium} = await import(process.env.PLAYWRIGHT_ENTRY ? pathToFileURL(resolve(process.env.PLAYWRIGHT_ENTRY)).href : 'playwright');
const files = new Set(JSON.parse(await readFile(resolve(studio, 'files.json'), 'utf8')));
const fixture = `
import {mount} from '/studio-ui/sketch.js';
let item, removed, revision=1, history=[];
window.kinds=[];
const get=()=>({version:1,revision,elements:item?[item]:[],history,capabilities:{edit:true,facilitate:true}});
mount(document.querySelector('main'),{subscribe(){return ()=>{};},async request(suffix,body){
  if(suffix==='canvas') return get();
  if(suffix!=='canvas/command'||body.via!=='human'||body.expectedRevision!==revision) throw Error('Invalid command envelope');
  const c=body.command;
  window.kinds.push(c.kind);
  revision++;
  if(c.kind==='add') item={...c,id:'one',revision};
  else if(c.kind==='update') item={...item,...c.patch,revision};
  else if(c.kind==='remove') {removed=item;item=null;}
  else if(c.kind==='undo') item={...removed,revision};
  history=[{id:'event',kind:c.kind,actorId:'operator',undoable:true}];
  return get();
}});
`;
const mime = {'.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.svg':'image/svg+xml'};
const csp = "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const server = createServer(async (req, res) => {
  try {
    res.setHeader('Content-Security-Policy', csp);
    if (req.url === '/') return res.writeHead(200, {'Content-Type':'text/html'}).end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/studio-ui/sketch.css"><main></main><script type="module" src="/fixture.js"></script>');
    if (req.url === '/fixture.js') return res.writeHead(200, {'Content-Type':'text/javascript'}).end(fixture);
    const name = req.url.startsWith('/studio-ui/') ? req.url.slice('/studio-ui/'.length) : '';
    if (!files.has(name)) return res.writeHead(404).end();
    const content = await readFile(resolve(studio, name));
    res.writeHead(200, {'Content-Type':mime[extname(name)] ?? 'application/octet-stream'}).end(content);
  } catch {
    res.writeHead(500).end();
  }
});
await once(server.listen(0, '127.0.0.1'), 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({executablePath: process.env.CHROMIUM_EXECUTABLE});
  console.log(`Chromium ${browser.version()}`);
  const page = await browser.newPage();
  const foreign = [], badResponses = [], pageErrors = [], fonts = new Set(), icons = new Set();
  await page.addInitScript(() => {
    window.policy = [];
    document.addEventListener('securitypolicyviolation', event => window.policy.push(event.violatedDirective));
  });
  await page.route('**/*', route => {
    const url = route.request().url();
    if (new URL(url).origin === base) return route.continue();
    foreign.push(url); return route.abort();
  });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (response.status() >= 400) badResponses.push(path);
    else if (path.includes('/fonts/')) fonts.add(path);
    else if (path.includes('/excalidraw-icons/')) icons.add(path);
  });
  await page.goto(base);
  const canvas = page.locator('.cs-excalidraw canvas');
  const button = name => page.getByRole('button', {name, exact:true});
  const add = async value => {
    await page.getByLabel('New item label').fill(value);
    await button('Add text note').click();
  };
  await add('Synthetic note é漢');
  await canvas.waitFor();
  const painted = await canvas.evaluate(c => {
    const {data} = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    return data.some((channel, i) => i % 4 === 0 && channel < 75);
  });
  assert.equal(painted, true, 'expected actual rendered pixels');
  await page.getByLabel('Inspect item').selectOption('one');
  await page.getByLabel('Selected item label').fill('Revised');
  await button('Save label').click();
  await page.getByLabel('X', {exact:true}).fill('48');
  await button('Move item').click();
  await button('Propose as a requirement').click();
  await button('Stage proposal').click();
  await button('Remove item').click();
  await button('Confirm removal').click();
  await button('Undo last Sketch edit').click();
  await canvas.waitFor();
  assert.deepEqual(await page.evaluate(() => ({kinds, policy})), {
    kinds:['add','update','update','promote','remove','undo'], policy:[],
  });
  assert.deepEqual([...foreign, ...badResponses, ...pageErrors], []);
  assert.equal(icons.size, 4);
  assert.ok([...fonts].some(path => path.includes('/Excalifont/')));
  assert.ok([...fonts].some(path => path.includes('/Xiaolai/')));
  console.log('Exact manifest: Excalidraw pixels, typed actions, 4 local icons, local Latin/CJK fonts, no external requests or CSP events.');

  const fallback = await browser.newPage();
  // Leave shared React chunks available; fail only the package’s lazy entry.
  await fallback.route(/\/studio-ui\/(?:chunks\/)?prod-[\w-]+\.js$/, route => route.abort());
  await fallback.goto(base);
  await fallback.getByLabel('New item label').fill('Basic preview');
  await fallback.getByRole('button', {name:'Add text note'}).click();
  await fallback.getByText('Excalidraw preview could not load. Showing the basic preview.').waitFor();
  await fallback.locator('svg.cs-preview').waitFor();
  console.log('Explicit lazy load failure: basic preview stayed usable.');
} finally {
  await browser?.close();
  server.close();
}
