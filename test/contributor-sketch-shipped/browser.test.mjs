import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {check, enrollDevice, fixtureClients} from '../e2e/device-helper.mjs';

const {RIZZFORGE_ORIGIN: origin, SKETCH_CONTAINER: container, CONTRIBUTOR_PLAYWRIGHT, CONTRIBUTOR_CHROMIUM} = process.env;
const onlyLocal = "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const gap = 24;
const separated = (a, b) => a.x + a.width + gap <= b.x || b.x + b.width + gap <= a.x ||
  a.y + a.height + gap <= b.y || b.y + b.height + gap <= a.y;
const button = (page, name) => page.getByRole('button', {name, exact: true});
const paint = page => page.locator('.cs-excalidraw canvas');
const option = (page, text) => page.getByLabel('Inspect item').locator('option').filter({hasText: text});
const setupName = /^rizzforge-sketch-[a-f0-9-]{36}$/;
function docker(...args) {
  try {
    return execFileSync('docker', args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: {...process.env, TMPDIR: '/tmp'}}).trim();
  } catch { throw new Error('Isolated Sketch fixture Docker operation failed'); }
}

async function credentials() {
  check(setupName.test(container), 'use the disposable Sketch runner');
  const [id, mounts, ports, label, image] = docker('inspect', '--type', 'container', '--format',
    '{{.Id}}\n{{json .Mounts}}\n{{json .NetworkSettings.Ports}}\n{{index .Config.Labels "org.rizzforge.sketch.fixture"}}\n{{.Image}}', container).split('\n');
  const data = JSON.parse(mounts).find(m => m.Destination === '/data');
  const binding = JSON.parse(ports)?.['7410/tcp'];
  check(/^[a-f0-9]{64}$/.test(id) && label === container && data?.Type === 'volume' && data.Name === container &&
    binding?.length === 1 && `http://${binding[0].HostIp}:${binding[0].HostPort}` === origin && binding[0].HostIp === '127.0.0.1', 'dedicated loopback installation');
  console.log(`Production image ${image}`);
  const clients = fixtureClients(origin);
  const setup = await clients.anonymous.send('setup', '/internal/setup', {
    setupSecret: clients.remember(docker('exec', id, 'cat', '/data/setup-token')),
    displayName: 'Synthetic owner', projectName: 'Trail marker workshop',
  });
  assert.equal(setup.status, 201);
  const owner = clients.human(setup);
  const {instanceFingerprint} = await clients.anonymous.expect('protocol', 200, '/enroll/v1/protocol');
  const nativeFetch = globalThis.fetch;
  const cookies = [];
  globalThis.fetch = async (...args) => {
    const result = await nativeFetch(...args);
    if (args[0] === `${origin}/internal/pair` && result.ok) {
      const match = /^rizzforge_session=([A-Za-z0-9_-]{43});/.exec(result.headers.getSetCookie()[0]);
      check(Boolean(match), 'expected authenticated browser cookie');
      cookies.push(clients.remember(match[1]));
    }
    return result;
  };
  try {
    const users = [];
    for (const displayName of ['Synthetic Ada', 'Synthetic Bea']) {
      users.push(await enrollDevice(clients, owner, instanceFingerprint, {role: 'contributor', purpose: 'human_device', displayName}));
    }
    check(cookies.length === 2 && users[0].me.actorId !== users[1].me.actorId, 'two separately authenticated principals');
    return {owner, users, cookies, base: `/internal/projects/${setup.body.actor.projectId}`};
  } finally { globalThis.fetch = nativeFetch; }
}

test('production Sketch: enrolled participants, same-origin Excalidraw, persisted typed scene', {timeout: 150000}, async t => {
  check(CONTRIBUTOR_PLAYWRIGHT && CONTRIBUTOR_CHROMIUM, 'set browser executable and Playwright module');
  const {owner, users, cookies, base} = await credentials();
  const read = client => client.expect('read Sketch', 200, `${base}/canvas`);
  await owner.expect('seed sample', 201, `${base}/sample`, {});
  const {specification} = await owner.expect('view sample', 200, `${base}/view`);
  const approved = await owner.expect('approve sample', 201, `${base.replace('/internal/', '/api/v1/')}/specifications/brief/approve`, {
    expectedRevision: specification.revision, snapshotDigest: specification.digest,
  });
  const plan = await owner.expect('compile sample', 201, `${base}/plan`, {});
  const {chromium} = await import(pathToFileURL(CONTRIBUTOR_PLAYWRIGHT).href);
  const browser = await chromium.launch({executablePath: CONTRIBUTOR_CHROMIUM, args: ['--disable-dev-shm-usage']});
  t.after(() => browser.close());
  console.log(`Chromium ${browser.version()}`);
  const bad = [];
  const watched = [];
  async function open(cookie) {
    const context = await browser.newContext({viewport: {width: 1440, height: 980}, reducedMotion: 'reduce'});
    await context.addCookies([{name: 'rizzforge_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Strict'}]);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    await page.addInitScript(() => {
      window.violations = [];
      document.addEventListener('securitypolicyviolation', e => window.violations.push(e.violatedDirective));
    });
    page.on('request', r => { if (new URL(r.url()).origin !== origin) bad.push('cross-origin request'); });
    page.on('pageerror', () => bad.push('uncaught error'));
    const icons = new Set(), fonts = new Set();
    page.on('response', r => {
      const path = new URL(r.url()).pathname;
      if (path.startsWith('/studio-ui/') && r.status() >= 400) bad.push('studio asset HTTP error');
      if (r.ok() && path.startsWith('/studio-ui/excalidraw-icons/')) icons.add(path);
      if (r.ok() && path.startsWith('/studio-ui/fonts/')) fonts.add(path);
    });
    const response = await page.goto(`${origin}/#sketch`);
    assert.equal(response.headers()['content-security-policy'], onlyLocal);
    await page.getByRole('heading', {name: 'Sketch', exact: true}).waitFor();
    watched.push({page, icons, fonts});
    return page;
  }
  const a = await open(cookies[0]), b = await open(cookies[1]);
  async function add(page, label, type = 'note') {
    await page.getByRole('combobox').filter({has: page.locator('option[value=note]')}).selectOption(type);
    await page.getByLabel('New item label').fill(label);
    await button(page, type === 'note' ? 'Add text note' : `Add ${type}`).click();
    await option(page, label).waitFor({state: 'attached'});
  }
  async function move(page, id, x, y) {
    await page.getByLabel('Inspect item').selectOption(id);
    await page.getByLabel('X', {exact: true}).fill(String(x));
    await page.getByLabel('Y', {exact: true}).fill(String(y));
    await button(page, 'Move item').click();
    await page.getByText(new RegExp(`X ${x}, Y ${y} ·`)).waitFor();
  }
  const note = 'Field labels: é漢';
  const second = 'Tactile waypoint';
  await add(a, note);
  await option(b, note).waitFor({state: 'attached'});
  const first = (await read(users[0].client)).elements.find(e => e.text === note);
  await move(a, first.id, 44, 46);
  await b.getByLabel('Inspect item').selectOption(first.id);
  await b.getByText(/X 44, Y 46 ·/).waitFor();
  await add(b, second, 'rectangle');
  await option(a, second).waitFor({state: 'attached'});
  let projection = await read(users[0].client);
  const placed = projection.elements.find(e => e.text === second);
  if (process.env.SKETCH_EXPECT_R2_OVERLAP === '1') {
    check(!separated(projection.elements.find(e => e.id === first.id), placed), 'original r2 reproduces near-origin overlap');
    await move(b, placed.id, 300, 46);
    await a.getByLabel('Inspect item').selectOption(placed.id);
    await a.getByText(/X 300, Y 46 ·/).waitFor();
  } else {
    check(separated(projection.elements.find(e => e.id === first.id), placed), 'new rectangle clears moved note by 24 units');
    assert.deepEqual([placed.x, placed.y], [496, 32]);
  }
  await add(a, 'Reflective marker', 'ellipse');
  await option(b, 'Reflective marker').waitFor({state: 'attached'});
  if (process.env.SKETCH_EXPECT_R2_OVERLAP === '1') {
    const latest = await read(users[0].client);
    await move(a, latest.elements.find(e => e.text === 'Reflective marker').id, 535, 46);
  }
  projection = await read(users[0].client);
  check(projection.elements.every((e, i) => projection.elements.slice(i + 1).every(other => separated(e, other))), 'final scene has no overlaps');
  assert.equal(projection.approvedDigest, approved.digest);
  const compiled = await owner.expect('compile after Sketch', 201, `${base}/plan`, {});
  assert.equal(compiled.planDigest, plan.planDigest);
  assert.deepEqual(new Set(projection.history.map(entry => entry.actorId)), new Set(users.map(x => x.me.actorId)));
  const before = await read(users[1].client);
  assert.deepEqual(before.elements, projection.elements);
  for (const page of [a,b]) {
    await page.getByLabel('Inspect item').selectOption('');
    await paint(page).waitFor();
    assert.deepEqual(await page.evaluate(() => window.violations), []);
  }
  await Promise.all([a.reload(), b.reload()]);
  for (const {page, icons, fonts} of watched) {
    await option(page, 'Reflective marker').waitFor({state: 'attached'});
    await paint(page).waitFor();
    const visible = await paint(page).evaluate(canvas => {
      const {data} = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
      return [canvas.width, canvas.height, data.filter((v, i) => i % 4 === 0 && v < 75).length];
    });
    check(visible[0] > 500 && visible[1] > 90 && visible[2] > 300, 'real Excalidraw canvas has painted content');
    check(icons.size === 4 && [...fonts].some(path => path.includes('/Excalifont/')) &&
      [...fonts].some(path => path.includes('/Xiaolai/')), 'four local icons and the Latin/CJK fonts loaded');
    assert.deepEqual(await page.evaluate(() => window.violations), []);
  }
  for (const {client} of users) {
    const current = await read(client);
    assert.deepEqual(current.elements, before.elements, 'same normalized scene after reload');
    assert.equal(current.revision, before.revision);
  }
  if (process.env.SKETCH_CAPTURE === '1') {
    await a.getByLabel('Inspect item').selectOption(first.id);
    await a.getByText(/X 44, Y 46 ·/).waitFor();
    await a.screenshot({path: 'docs/screenshots/contributor-excalidraw.png', animations: 'disabled'});
  }
  assert.deepEqual(bad, []);
  console.log('Two authenticated editors; real typed writes and server invalidations; stable reloaded scene; approved spec/compiler unchanged; local fonts/icons; no foreign requests or CSP violations.');
});
