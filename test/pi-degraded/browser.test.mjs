import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const { PI_DEGRADED_NAME: name, PI_DEGRADED_ORIGIN: origin,
  PI_BROWSER_PLAYWRIGHT: playwright, PI_BROWSER_CHROMIUM: executablePath } = process.env;
const installLabel = '{{index .Config.Labels "org.rizzforge.pi.installation"}}';
const docker = (...args) => {
  try { return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 }).trim(); }
  catch { throw Error(`Docker ${args[0]} failed on the disposable fixture`); }
};
const path = message => new URL(message.url()).pathname;
const button = (page, label) => page.getByRole('button', { name: label, exact: true });
const text = (page, matcher) => page.getByText(matcher).first().waitFor();
const alert = (page, pattern) => page.getByRole('alert').and(page.locator('#error')).filter({ hasText: pattern }).waitFor();
const status = (page, pattern) => page.getByRole('status').and(page.locator('#status')).filter({ hasText: pattern }).waitFor();
async function submit(page, suffix, action, expected, code) {
  const [response] = await Promise.all([page.waitForResponse(r => r.request().method() === 'POST' && path(r).endsWith(suffix)), action()]);
  assert.equal(response.status(), expected, `${suffix}: HTTP status`);
  const body = await response.json();
  if (code) assert.equal(body.code, code, `${suffix}: error code`);
  return body;
}
async function read(page, suffix) {
  const response = await page.request.get(suffix);
  assert.equal(response.status(), 200, 'authenticated browser read');
  return response.json();
}
async function secretInput(page, selector, value) {
  // Do not pass private values to locator.fill, whose diagnostics can include them.
  try { await page.locator(selector).evaluate((input, secret) => { input.value = secret; }, value); }
  catch { throw Error('Could not fill private fixture input'); }
}
async function race(context, pages, suffix, label, revision) {
  let reached = 0;
  const revisions = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const matcher = url => url.pathname.endsWith(suffix);
  const intercept = async route => {
    if (route.request().method() === 'POST') {
      revisions.push(route.request().postDataJSON().expectedRevision);
      if (++reached === 2) release();
      await gate;
    }
    await route.fallback();
  };
  await context.route(matcher, intercept);
  try {
    const responses = await Promise.all(pages.map(async page => {
      const [response] = await Promise.all([page.waitForResponse(r => path(r).endsWith(suffix) && r.request().method() === 'POST'), button(page, label).click()]);
      return { page, http: response.status(), body: await response.json() };
    }));
    assert.deepEqual(revisions, [revision, revision]);
    return responses;
  } finally { release(); await context.unroute(matcher, intercept); }
}

test('shipped Chromium Pi settings: concurrent saves, check limit, worker loss and missing key', { timeout: 90000 }, async t => {
  assert.match(name || '', /^pi-d-[0-9a-f-]{36}$/);
  assert.match(origin || '', /^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/);
  const worker = `${name}-worker`, keyVolume = `${name}-key`;
  for (const container of [name, worker]) assert.equal(docker('container', 'inspect', '-f', installLabel, container), name);
  assert.equal(docker('volume', 'inspect', '-f', '{{index .Labels "org.rizzforge.pi.installation"}}', keyVolume), name);
  const token = docker('exec', name, 'cat', '/data/setup-token');
  const credential = `synthetic-only-${randomUUID()}`;
  const { chromium } = await import(pathToFileURL(playwright));
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ baseURL: origin, serviceWorkers: 'block' });
  context.setDefaultTimeout(8000);
  let foreign = 0, demoPosts = 0, pageErrors = 0;
  await context.route('**/*', route => {
    const request = route.request();
    if (new URL(request.url()).origin !== origin) { foreign++; return route.abort(); }
    if (request.method() === 'POST' && path(request).endsWith('/propose')) demoPosts++;
    return route.continue();
  });
  const a = await context.newPage(), b = await context.newPage();
  for (const page of [a, b]) page.on('pageerror', () => pageErrors++);
  t.diagnostic(`Chromium ${browser.version()}`);

  await a.goto(`${origin}/setup`);
  await a.getByRole('heading', { name: 'Create your workspace' }).waitFor();
  await secretInput(a, '[name=setupSecret]', token);
  await a.getByLabel(/Your display name/).fill('Synthetic owner');
  await a.getByLabel(/First project name/).fill('Synthetic settings degradation');
  const setup = await submit(a, '/internal/setup', () => button(a, 'Create workspace').click(), 201);
  const base = `/internal/projects/${encodeURIComponent(setup.actor.projectId)}`;
  await button(a, 'Load Night garden demo').first().click();
  await submit(a, '/sample', () => button(a, 'Load synthetic demo').click(), 201);
  const before = await read(a, `${base}/view`);

  const openSettings = async page => {
    await page.goto(`${origin}/#settings/pi`);
    await text(page, 'Pi settings reloaded.');
  };
  await Promise.all([openSettings(a), openSettings(b)]);
  const initial = await read(a, `${base}/pi/settings`);
  assert.equal(initial.mode, 'demo');
  assert.equal(initial.profiles.length, 0);
  await Promise.all([[a, 'atlas-test', 'atlas-small-v1'], [b, 'cedar-test', 'cedar-planner-v1']].map(async ([page, provider, model]) => {
    await page.getByLabel(/^Provider/).selectOption(provider);
    await page.getByLabel(/^Model/).selectOption(model);
  }));
  const saves = await race(context, [a, b], '/pi/profiles', 'Save profile', initial.revision);
  assert.deepEqual(saves.map(r => r.http).sort(), [200, 409]);
  const winner = saves.find(r => r.http === 200), loser = saves.find(r => r.http === 409);
  assert.equal(loser.body.code, 'pi_config_changed');
  assert.equal(winner.body.mode, 'demo');
  assert.equal(winner.body.profiles.length, 1);
  assert.equal(winner.body.revision, initial.revision + 1);
  const savedId = winner.body.profiles[0].id;
  await status(winner.page, /Profile saved/);
  await alert(loser.page, /configuration changed.*Reload and review/);
  assert.ok(await button(loser.page, 'Save profile').isDisabled());
  await loser.page.locator('#pi-reload-settings:focus').waitFor();
  await loser.page.keyboard.press('Enter');
  await text(loser.page, 'Pi settings reloaded.');
  await loser.page.getByLabel('Saved profile').selectOption(savedId);
  assert.equal(await loser.page.getByLabel(/^Model/).inputValue(), winner.body.profiles[0].modelId);
  assert.deepEqual(await read(a, `${base}/pi/settings`), winner.body);
  t.diagnostic('Concurrent saves: 200/409; recovery focused reload and preserved only the winner.');

  const checkPath = `/profiles/${savedId}/check`;
  const checks = await race(context, [a, b], checkPath, 'Check profile', winner.body.revision);
  assert.deepEqual(checks.map(r => r.http).sort(), [200, 429]);
  const checked = checks.find(r => r.http === 200), limited = checks.find(r => r.http === 429);
  assert.equal(checked.body.profiles[0].checkState, 'test_ok');
  assert.equal(checked.body.revision, winner.body.revision);
  assert.equal(checked.body.mode, 'demo');
  assert.equal(limited.body.code, 'rate_limited');
  await status(checked.page, /Profile check completed locally/);
  await alert(limited.page, /Too many requests/);
  assert.deepEqual((await read(a, `${base}/pi/invocations`)).items, []);
  t.diagnostic('Explicit checks: 200/429; announced success and rate limit; no activation or jobs.');

  await a.locator('[aria-label="Credential action"]').selectOption('replace');
  await secretInput(a, '#pi-replacement', credential);
  const stored = await submit(a, '/pi/profiles', () => button(a, 'Save profile').click(), 200);
  assert.equal(stored.profiles[0].credentialState, 'stored');
  assert.ok(!JSON.stringify(stored).includes(credential), 'saved projection does not expose the fixture credential');
  await status(a, /Profile saved/);
  assert.equal(await a.locator('#pi-replacement').count(), 0);
  const active = await submit(a, '/pi/selection', () => button(a, 'Activate profile').click(), 200);
  assert.equal(active.mode, 'test');
  assert.equal(active.activeProfileId, savedId);

  const openStudio = async () => {
    await a.goto(`${origin}/#studio/field_note`);
    await a.getByRole('heading', { name: 'Pi invocation status' }).waitFor();
    await text(a, 'Collaborative draft');
    await button(a, 'Queue invocation').and(a.locator('[aria-disabled=false]')).waitFor();
    assert.equal(await button(a, 'Request Pi fixture').count(), 0);
  };
  const queue = async () => {
    const form = a.getByRole('form', { name: 'Queue Pi invocation' });
    await form.getByLabel(/^Requirement/).selectOption({ index: 1 });
    await form.getByRole('checkbox').first().check();
    await form.getByLabel('Planner prompt', { exact: true }).fill('Synthetic check: review only these selected revisions.');
    await button(a, 'Queue invocation').click();
  };
  docker('stop', '-t', '2', worker);
  assert.equal(docker('container', 'inspect', '-f', '{{.State.Running}}', worker), 'false');
  await openStudio();
  const job = await submit(a, '/pi/invocations', queue, 202);
  const row = a.locator('#pi-job-list article');
  await row.getByRole('status').filter({ hasText: /failed · uncertain test/i }).waitFor();
  await text(row, 'pi worker unavailable');
  const [failed] = (await read(a, `${base}/pi/invocations`)).items;
  assert.equal(failed.id, job.id);
  assert.equal(failed.reason, 'pi_worker_unavailable');
  assert.equal(failed.modelId, stored.profiles[0].modelId);
  assert.equal(failed.configRevision, active.revision);
  assert.equal(failed.proposalId, null);
  t.diagnostic('Stopped worker: accepted job displayed accessible failed status; no proposal or model substitution.');

  docker('start', worker);
  // Confirm this is a key-only failure, not a second stopped-worker test.
  for (let i = 0; ; i++) {
    try {
      docker('exec', worker, 'node', '-e', 'const s=require("node:net").connect("/run/rizzforge-pi/worker.sock",()=>s.destroy());s.setTimeout(500,()=>process.exit(1));');
      break;
    } catch (err) { if (i === 20) throw err; }
    await delay(100);
  }
  const workerImage = docker('container', 'inspect', '-f', '{{.Image}}', worker);
  docker('run', '--rm', '--pull', 'never', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--user', '0:0', '--entrypoint', 'sh',
    '-v', `${keyVolume}:/key`, workerImage, '-ceu', 'test -f /key/rizzforge-pi-key; rm /key/rizzforge-pi-key');
  await openSettings(a);
  await a.getByLabel('Saved profile').selectOption(savedId);
  await text(a, /^Missing · version 1$/);
  await text(a, 'Credential missing');
  await text(a, 'Configured test');
  const missing = await read(a, `${base}/pi/settings`);
  assert.equal(missing.mode, 'test');
  assert.equal(missing.activeProfileId, savedId);
  assert.equal(missing.revision, active.revision);
  assert.equal(missing.profiles[0].credentialState, 'missing');
  const missingCheck = await submit(a, checkPath, () => button(a, 'Check profile').click(), 200);
  assert.equal(missingCheck.profiles[0].checkState, 'missing');
  await text(a, 'Credential missing');
  // Announce the actionable result and focus a control usable for recovery.
  await status(a, /^Credential missing\. Restore the installation key or replace the credential for this profile\.$/);
  await a.locator('#pi-credential-action:focus').waitFor();
  await openStudio();
  await submit(a, '/pi/invocations', queue, 503, 'pi_credential_unavailable');
  await alert(a, /credential is unavailable.*Review Pi settings/);
  assert.deepEqual((await read(a, `${base}/pi/invocations`)).items, [failed]);
  const after = await read(a, `${base}/view`);
  assert.deepEqual(after.proposals, before.proposals, 'neither fault staged a proposal');
  assert.deepEqual(after.specification, before.specification, 'neither fault edited the specification');
  assert.equal(after.pi.mode, 'test');
  assert.equal(demoPosts, 0);
  assert.equal(foreign, 0);
  assert.equal(pageErrors, 0);
  for (const container of [name, worker]) {
    const logs = spawnSync('docker', ['logs', container], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    assert.equal(logs.status, 0, 'fixture log read');
    assert.ok(![token, setup.csrf, credential].filter(Boolean).some(value => (logs.stdout + logs.stderr).includes(value)), 'no inspected fixture credentials in logs');
  }
  t.diagnostic('Removed master key: missing state; 503 announced; no new job, demo request, proposal, specification edit, or foreign browser request.');
});
