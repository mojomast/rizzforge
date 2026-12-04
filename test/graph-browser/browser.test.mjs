import {execFile} from 'node:child_process';
import {isDeepStrictEqual, promisify} from 'node:util';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {check, expectReply, fixtureClients} from '../e2e/device-helper.mjs';

const {RIZZFORGE_ORIGIN: origin, RIZZFORGE_TEST_CONTAINER: name, CHROMIUM_BIN: executablePath,
  GRAPH_REVIEW_SCREENSHOT: screenshot} = process.env;
const same = (a, b, description) => check(isDeepStrictEqual(a, b), description);
async function docker(step, ...args) {
  try { return await promisify(execFile)('docker', args, {timeout: 10000}); }
  catch { throw new Error(`${step} failed`); }
}

test('A03 Graph: trusted drag and keyboard preview the same revision-bound proposal', {timeout: 50000}, async t => {
  const clients = fixtureClients(origin);
  check(/^rizzforge-graph-[a-f0-9-]{36}$/.test(name), 'use the disposable Graph runner');
  const {stdout} = await docker('inspect Graph fixture', 'inspect', '--type', 'container', '--format',
    '{{.Id}}\n{{json .Mounts}}\n{{json .NetworkSettings.Ports}}', name);
  const [id, mounts, ports] = stdout.trim().split('\n');
  const data = JSON.parse(mounts).find(m => m.Destination === '/data');
  const binding = JSON.parse(ports)?.['7410/tcp'];
  check(/^[a-f0-9]{64}$/.test(id) && data?.Type === 'volume' && data.Name === name && binding?.length === 1 &&
    binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === new URL(origin).port, 'expected dedicated volume and loopback binding');
  const setup = await docker('read disposable setup material', 'exec', id, 'cat', '/data/setup-token');
  const setupReply = await clients.anonymous.send('set up synthetic garden', '/internal/setup', {
    setupSecret: clients.remember(setup.stdout.trim()), displayName: 'Synthetic owner', projectName: 'Synthetic garden',
  });
  const {actor} = expectReply(setupReply, 201, 'setup');
  const owner = clients.human(setupReply);
  const base = `/internal/projects/${actor.projectId}`;
  const view = () => owner.expect('read durable graph', 200, `${base}/view`);
  const snapshotBytes = async digest => {
    const reply = await owner.request('read immutable snapshot', `${base}/snapshots/${digest}`);
    check(reply.status === 200, 'snapshot remains readable');
    return reply.text();
  };
  const approve = async () => {
    const {specification} = await view();
    return owner.expect('approve a graph revision', 201, `/api/v1/projects/${actor.projectId}/specifications/brief/approve`, {
      expectedRevision: specification.revision, snapshotDigest: specification.digest,
    });
  };
  const compile = () => owner.expect('compile approved graph', 201, `${base}/plan`, {});
  await owner.expect('seed built-in garden', 201, `${base}/sample`, {});
  const baseline = await approve();
  const baselineBytes = await snapshotBytes(baseline.digest);

  let browser;
  const headed = process.env.RIZZFORGE_HEADED === '1';
  try { browser = await chromium.launch({executablePath, headless: !headed, args: ['--no-sandbox', '--disable-dev-shm-usage']}); }
  catch { throw new Error('Chromium launch failed'); }
  t.after(() => browser.close());
  const context = await browser.newContext({viewport: {width: 1220, height: 1040}});
  const value = /^rizzforge_session=([A-Za-z0-9_-]{43});/.exec(setupReply.headers.getSetCookie()[0])?.[1];
  check(value, 'valid fixture session cookie');
  try { await context.addCookies([{name: 'rizzforge_session', value, url: origin, httpOnly: true, sameSite: 'Strict'}]); }
  catch { throw new Error('fixture session install failed'); }
  const page = await context.newPage();
  if (headed) await page.bringToFront();
  page.setDefaultTimeout(7000);
  let pageErrors = 0;
  page.on('pageerror', () => pageErrors++);
  const isGraphWrite = request => request.url() === origin + base + '/graph' && request.method() === 'POST';
  const posts = [];
  page.on('request', request => { if (isGraphWrite(request)) posts.push(request.postDataJSON()); });
  // Observe native input only; don't call app handlers or dispatch synthetic drag events.
  await page.addInitScript(() => {
    window.nativeLinkEvents = [];
    for (const name of ['dragstart', 'drop']) document.addEventListener(name, event => {
      window.nativeLinkEvents.push([name, event.isTrusted]);
    }, true);
  });
  check((await page.goto(`${origin}/graph.html`))?.status() === 200, 'graph page loaded');
  if (headed) check(await page.evaluate(() => !document.hidden && document.hasFocus()), 'foreground Chromium page');
  const status = page.getByRole('status');
  await status.filter({hasText: 'Loaded graph revision'}).waitFor();
  const relation = page.getByLabel('Relation', {exact: true});
  const from = page.getByLabel('Source artifact', {exact: true});
  const to = page.getByLabel('Target artifact', {exact: true});
  const reviewHeading = page.locator('#link-review-heading');
  const reviewEdge = page.locator('#link-review-edge');
  const reviewBase = page.locator('#link-review-base');
  const submit = page.getByRole('button', {name: 'Submit proposal', exact: true});
  const previewButton = page.getByRole('button', {name: 'Preview link', exact: true});
  const focusOn = locator => locator.evaluate(el => el === document.activeElement);
  const card = (column, id) => page.locator(`#drag-${column} .node-card`).filter({hasText: `(${id})`});
  async function drag(target) {
    const source = card('sources', 'marker'), dest = card('targets', target);
    await source.hover();
    const a = await source.boundingBox(), b = await dest.boundingBox();
    check(a && b && b.y >= 0, 'both drag cards are visible');
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, {steps: 16});
    await page.mouse.up();
    await reviewHeading.filter({hasText: 'Link proposal preview'}).waitFor();
  }
  async function submitAndCheck(status, body, activate, code) {
    const next = page.waitForResponse(r => isGraphWrite(r.request()));
    await activate();
    const reply = await next;
    check(reply.status() === status, `expected proposal HTTP ${status}`);
    if (code) check((await reply.json()).code === code, `expected ${code}`);
    same(posts.at(-1), {action: 'addEdge', ...body}, 'submit used the frozen relation, endpoints and revision');
  }
  const dep = (to, expectedRevision) => ({type: 'depends_on', from: 'marker', to, expectedRevision});
  await relation.selectOption('depends_on');
  await drag('guide');
  check(await focusOn(reviewHeading) && (await reviewBase.textContent()).endsWith(` ${baseline.revision}`), 'drag preview focuses its frozen revision');
  check((await reviewEdge.textContent()).includes('(marker) — depends on → Write the field guide (guide)'), 'valid drag preview direction');
  check(posts.length === 0 && (await view()).specification.digest === baseline.digest, 'drop alone does not write');
  await relation.selectOption('decorative');
  await from.selectOption('pilot');
  await to.selectOption('marker');
  check((await reviewEdge.textContent()).includes('(marker) — depends on → Write the field guide (guide)'), 'changes to the controls do not rewrite the preview');
  await submitAndCheck(201, dep('guide', baseline.revision), () => submit.click());
  await reviewHeading.filter({hasText: 'Link saved to draft'}).waitFor();
  const draft = await view();
  check(posts.length === 1 && draft.edges.some(e => e.type === 'depends_on' && e.from === 'marker' && e.to === 'guide'), 'valid link saved exactly once');
  check(draft.specification.state === 'draft' && draft.snapshots.find(s => s.isCurrent).digest === baseline.digest, 'a submitted link does not approve the new graph');
  check((await snapshotBytes(baseline.digest)) === baselineBytes, 'draft save preserves the older approved snapshot bytes');

  const approved = await approve();
  const approvedBytes = await snapshotBytes(approved.digest);
  const manifest = await compile();
  const beforeReject = await view();
  await page.getByRole('button', {name: 'Reload latest graph and reset forms'}).click();
  await status.filter({hasText: 'Loaded graph revision'}).waitFor();
  await relation.selectOption('depends_on');
  await drag('pilot');
  check(posts.length === 1, 'invalid drop also stages without writing');
  const invalidEdge = await reviewEdge.textContent();
  check(invalidEdge.includes('(marker) — depends on → Verify the dusk circuit (pilot)'), 'invalid drag reverses the saved prerequisite');
  await submitAndCheck(422, dep('pilot', approved.revision), () => submit.click(), 'dependency_cycle');
  const rejection = page.getByRole('alert').filter({hasText: 'would create a cycle'});
  await rejection.waitFor();
  check(await submit.isDisabled() && (await page.locator('#link-review-note').textContent()).includes('shown only here'), 'rejection remains local with the reason');
  check((await page.locator('#approved-summary').textContent()).includes(approved.digest), 'UI still identifies the approved snapshot');
  same(await page.evaluate(() => window.nativeLinkEvents), [['dragstart', true], ['drop', true], ['dragstart', true], ['drop', true]], 'Chromium emitted trusted dragstart and drop for both gestures');
  same(await view(), beforeReject, 'dependency rejection leaves the project view, links, revision, watermark and approval unchanged');
  if (screenshot) await page.getByRole('region', {name: 'Links', exact: true}).screenshot({
    path: screenshot, style: '.skip-link { visibility: hidden; }',
  });

  const choose = async (select, value) => {
    const index = await select.evaluate((el, v) => [...el.options].findIndex(o => o.value === v), value);
    check(index >= 0 && await focusOn(select), 'labeled selector has focus and intended option');
    await page.keyboard.press('Home');
    for (let i = 0; i < index; i++) await page.keyboard.press('ArrowDown');
    check((await select.inputValue()) === value, 'keyboard selected option');
    await page.keyboard.press('Tab');
  };
  await page.getByRole('button', {name: 'Dismiss proposal'}).focus();
  await page.keyboard.press('Enter');
  check(await reviewHeading.isHidden(), 'dismiss clears local review');
  await choose(relation, 'depends_on');
  await choose(from, 'marker');
  await choose(to, 'pilot');
  check(await focusOn(previewButton), 'keyboard can reach Preview link');
  await page.keyboard.press('Enter');
  check(await focusOn(reviewHeading) && (await reviewEdge.textContent()) === invalidEdge && posts.length === 2,
    'keyboard creates the same review, with no write');
  const cdp = await context.newCDPSession(page);
  const {nodes} = await cdp.send('Accessibility.getFullAXTree');
  check(['Relation', 'Source artifact', 'Target artifact'].every(name => nodes.some(n => n.role?.value === 'combobox' && n.name?.value === name)) &&
    nodes.some(n => n.role?.value === 'button' && n.name?.value === 'Submit proposal' && n.description?.value.includes(invalidEdge)),
  'Chromium accessibility tree names the keyboard controls and describes the submit action');
  await cdp.detach();
  await page.keyboard.press('Tab');
  check(await focusOn(submit), 'preview heading tabs to Submit proposal');
  await submitAndCheck(422, dep('pilot', approved.revision), () => page.keyboard.press('Enter'), 'dependency_cycle');
  await rejection.waitFor();
  same(await view(), beforeReject, 'keyboard rejection also leaves the project unchanged');
  check((await snapshotBytes(approved.digest)) === approvedBytes && (await snapshotBytes(baseline.digest)) === baselineBytes,
    'both approved snapshots remain byte-for-byte identical after rejection');
  same(await compile(), manifest, 'last approved graph still compiles to the same manifest');

  check((await page.reload())?.status() === 200, 'graph page reloaded');
  await status.filter({hasText: 'Loaded graph revision'}).waitFor();
  check(await reviewHeading.isHidden(), 'browser reload does not restore the rejected preview');
  await relation.selectOption('decorative');
  await from.selectOption('marker');
  await to.selectOption('pilot');
  await previewButton.click();
  check(posts.length === 3, 'stale-case preview did not write');
  await owner.expect('advance graph revision in another client', 201, `${base}/graph`, {
    action: 'addEdge', type: 'decorative', from: 'guide', to: 'pilot', expectedRevision: approved.revision,
  });
  const advanced = await view();
  await submitAndCheck(409, {type: 'decorative', from: 'marker', to: 'pilot', expectedRevision: approved.revision}, () => submit.click(), 'stale_revision');
  await page.getByRole('alert').filter({hasText: 'Someone changed this graph'}).waitFor();
  same(await view(), advanced, 'stale submit could not rebase or change graph');
  check((await snapshotBytes(approved.digest)) === approvedBytes && (await snapshotBytes(baseline.digest)) === baselineBytes,
    'stale submit preserves both approved snapshots byte-for-byte');
  check(posts.length === 4 && pageErrors === 0, 'exactly four explicit submits and no uncaught browser exceptions');
  t.diagnostic('Both cycle rejections and the stale submit preserved the complete project view and approved snapshot bytes. Only four explicit submissions were sent.');
});
