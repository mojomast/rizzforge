import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {promisify} from 'node:util';
import test from 'node:test';
import {check, expectReply, fixtureClients} from '../e2e/device-helper.mjs';

const {RIZZFORGE_ORIGIN: origin, RIZZFORGE_TEST_CONTAINER: container,
  PLAYWRIGHT_CORE, CHROMIUM_BIN: executablePath} = process.env;
const docker = async (...args) => {
  try { return (await promisify(execFile)('docker', args, {timeout: 10000})).stdout.trim(); }
  catch { throw new Error('Disposable Docker fixture unavailable'); }
};

test('Manual graph authoring proof regressions in shipped Chromium UI', {timeout: 90000}, async t => {
  check(/^rizzforge-manual-[a-f0-9-]{36}$/.test(container), 'use the disposable manual runner');
  const [id, mounts, ports] = (await docker('inspect', '--type', 'container', '--format',
    '{{.Id}}\n{{json .Mounts}}\n{{json .NetworkSettings.Ports}}', container)).split('\n');
  const data = JSON.parse(mounts).find(m => m.Destination === '/data');
  const binding = JSON.parse(ports)?.['7410/tcp'];
  check(/^[a-f0-9]{64}$/.test(id) && data?.Type === 'volume' && data.Name === container && binding?.length === 1 &&
    binding[0].HostIp === '127.0.0.1' && origin === `http://127.0.0.1:${binding[0].HostPort}`, 'expected disposable loopback fixture');
  const clients = fixtureClients(origin);
  const setup = await clients.anonymous.send('setup', '/internal/setup', {
    setupSecret: clients.remember(await docker('exec', id, 'cat', '/data/setup-token')),
    displayName: 'Synthetic owner', projectName: 'Synthetic manual graph proof',
  });
  const {actor} = expectReply(setup, 201, 'setup');
  const owner = clients.human(setup);
  const base = `/internal/projects/${actor.projectId}`;
  const view = () => owner.expect('view', 200, `${base}/view`);
  await owner.expect('seed synthetic graph', 201, `${base}/sample`, {});
  const {chromium} = createRequire(import.meta.url)(PLAYWRIGHT_CORE);
  const browser = await chromium.launch({executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage']});
  t.after(() => browser.close());
  const value = /^rizzforge_session=([A-Za-z0-9_-]{43});/.exec(setup.headers.getSetCookie()[0])?.[1];
  check(value, 'fixture session cookie present');

  async function open(sub, path) {
    const context = await browser.newContext({viewport: {width: 1200, height: 780}});
    sub.after(() => context.close());
    await context.addCookies([{name: 'rizzforge_session', value, url: origin, httpOnly: true, sameSite: 'Strict'}]);
    const page = await context.newPage();
    page.setDefaultTimeout(4500);
    const posts = [];
    page.on('request', request => { if (request.method() === 'POST') posts.push(new URL(request.url()).pathname); });
    await page.goto(`${origin}${path}`);
    return {page, posts};
  }
  const focusOn = locator => locator.evaluate(control => document.activeElement === control);
  const button = (within, name) => within.getByRole('button', {name, exact: true});
  const input = (within, name) => within.getByLabel(new RegExp(`^${name}`));

  for (const standalone of [false, true]) {
    await t.test(`defect 2: ${standalone ? 'standalone graph' : 'Studio'} names and focuses missing work fields`, async sub => {
      const {page, posts} = await open(sub, standalone ? '/graph.html' : '/#studio');
      let form;
      if (standalone) {
        await page.getByRole('status').filter({hasText: 'Loaded graph revision'}).waitFor();
        form = page.getByRole('form', {name: 'Artifact editor'});
      } else {
        await button(page, 'New artifact').click();
        form = page.getByRole('dialog', {name: 'Create artifact'});
      }
      await input(form, 'Artifact type').selectOption('work_package');
      await input(form, 'Title').fill('Incomplete synthetic package');
      await input(form, 'Description').fill('A task with intentionally missing details.');
      const submit = button(form, standalone ? 'Save artifact' : 'Create artifact');
      const verify = input(form, 'Verification instructions');
      const handoff = input(form, 'Handoff instructions');
      const before = await view();
      await submit.click();
      await form.getByText('Enter verification instructions.', {exact: true}).waitFor();
      assert.equal(await verify.getAttribute('aria-invalid'), 'true');
      assert.ok(await focusOn(verify));
      await verify.fill('Run synthetic checks.');
      await handoff.fill('   ');
      await submit.click();
      await form.getByText('Enter handoff instructions.', {exact: true}).waitFor();
      assert.ok(await focusOn(handoff));
      assert.equal(await verify.getAttribute('aria-invalid'), null);
      assert.equal(await handoff.getAttribute('aria-invalid'), 'true');
      assert.deepEqual(posts, []);
      assert.equal((await view()).revision, before.revision);
    });
  }

  await t.test('defect 3: acknowledged create closes, then Add relationship opens the typed form', async sub => {
    const {page, posts} = await open(sub, '/#studio');
    const before = await view();
    const requirement = before.artifacts.find(a => a.type === 'requirement');
    await button(page, 'New artifact').click();
    const create = page.getByRole('dialog', {name: 'Create artifact'});
    await input(create, 'Artifact type').selectOption('work_package');
    await input(create, 'Title').fill('Synthetic package to link');
    await input(create, 'Description').fill('Exercise manual graph authoring.');
    await input(create, 'Verification instructions').fill('Run synthetic checks.');
    await input(create, 'Handoff instructions').fill('Share synthetic results.');
    assert.deepEqual(posts, []);
    // Hold the real request before it reaches the server. The dialog must not
    // disappear until acknowledgement, nor can the background open a second modal.
    let release, intercepted;
    const hold = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { intercepted = resolve; });
    await page.route(`${origin}${base}/graph`, async route => {
      intercepted();
      await hold;
      await route.continue();
    }, {times: 1});
    const response = () => page.waitForResponse(r => new URL(r.url()).pathname === `${base}/graph` && r.request().method() === 'POST');
    try {
      await button(create, 'Create artifact').click();
      await started;
      assert.ok(await create.isVisible(), 'create remains open while save is pending');
      assert.equal(await page.locator('dialog[open]').count(), 1);
    } finally { release(); }
    await create.waitFor({state: 'hidden'});
    assert.equal(await page.locator('dialog[open]').count(), 0);
    const saved = await view();
    const work = saved.artifacts.find(a => a.title === 'Synthetic package to link');
    assert.ok(work, 'package was saved');
    assert.equal(work.content.work.handoff, 'Share synthetic results.');
    await button(page, 'Add relationship').first().click();
    const link = page.getByRole('dialog', {name: 'Add typed relationship'});
    await link.waitFor();
    assert.equal(await page.locator('dialog[open]').count(), 1);
    await input(link, 'Relation type').selectOption('implements');
    await input(link, 'Source artifact').selectOption(work.id);
    await input(link, 'Target artifact').selectOption(requirement.id);
    assert.deepEqual(posts, [`${base}/graph`]);
    const reply = response();
    await button(link, 'Add relationship').click();
    assert.equal((await reply).status(), 201);
    await link.waitFor({state: 'hidden'});
    const after = await view();
    assert.ok(after.edges.some(e => e.type === 'implements' && e.from === work.id && e.to === requirement.id));
    assert.deepEqual(posts, [`${base}/graph`, `${base}/graph`]);
  });

  await t.test('defect 4: deterministic sheets are distinguished before opening and never call a model', async sub => {
    const {page, posts} = await open(sub, '/#chat');
    // Wait for the initial event-sync/workspace render to settle so the chat island
    // is not replaced between opening the deterministic sheet and its lazy import.
    await page.locator('#connection-status').getByText(/^Live/).waitFor({timeout: 10000});
    await page.locator('summary').getByText('Canvas commands (no model)', {exact: true}).click();
    await page.getByText('Nothing here is sent to a model.', {exact: false}).waitFor({timeout: 10000});
    await page.locator('summary').getByText('Single graph edit proposal (no model)', {exact: true}).click();
    const tool = page.getByRole('region', {name: 'Deterministic single graph edit proposal'});
    await tool.getByText('This form does not call a model.', {exact: false}).waitFor();
    await tool.getByText('does not edit the working graph', {exact: false}).waitFor();
    assert.deepEqual(posts, []);
  });
});
