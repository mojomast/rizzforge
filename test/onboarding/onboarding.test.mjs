import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { access, chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

const helper = new URL('../../packages/enroll/agent.mjs', import.meta.url);
const origin = process.env.ONBOARD_TEST_ORIGIN;
const setupPath = process.env.ONBOARD_TEST_SETUP_FILE;
const playwright = process.env.ONBOARD_TEST_PLAYWRIGHT;
const browserPath = process.env.ONBOARD_TEST_CHROMIUM;

function child(script, args, input = '') {
  return new Promise((resolve, reject) => {
    const processChild = spawn(process.execPath, [script, ...args], { env: { PATH: process.env.PATH } });
    let stdout = '', stderr = '';
    processChild.stdout.on('data', (chunk) => { stdout += chunk; });
    processChild.stderr.on('data', (chunk) => { stderr += chunk; });
    processChild.on('error', reject);
    processChild.on('close', (code) => resolve({ code, stdout, stderr }));
    processChild.stdin.on('error', (err) => { if (err.code !== 'EPIPE') reject(err); });
    processChild.stdin.end(input);
  });
}

const run = (args, input) => child(helper.pathname, args, input);
async function privateDir(t) {
  const root = await mkdtemp('/tmp/opencode/rizzforge-onboard-test-').catch((err) => {
    if (err.code !== 'ENOENT') throw err;
    return mkdtemp(join(process.env.TMPDIR || '/tmp', 'rizzforge-onboard-test-'));
  });
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test('helper refuses non-loopback, symlink and shared secret inputs without printing secrets', async (t) => {
  const root = await privateDir(t);
  const proof = randomBytes(32).toString('base64url');
  const path = join(root, 'invite.json');
  const pending = join(root, 'pending.json');
  const link = join(root, 'link');
  const fixture = JSON.stringify({ inviteId: 'invite-fixture', inviteProof: proof });
  await writeFile(path, fixture, { mode: 0o600 });
  await chmod(path, 0o644); // Exercise the rejection even if the test umask is 077.
  await symlink(path, link);
  for (const [where, input, message] of [
    ['http://example.invalid', '-', /127\.0\.0\.1/],
    ['http://127.0.0.1:1', path, /private regular file/],
    ['http://127.0.0.1:1', link, /Enrollment failed/],
  ]) {
    const response = await run(['start', where, 'f'.repeat(64), input, pending], fixture);
    assert.equal(response.code, 1);
    assert.ok(message.test(response.stderr), 'helper refused for expected reason');
    assert.ok(!(response.stderr + response.stdout).includes(proof), 'helper output must omit proof');
    await assert.rejects(access(pending), { code: 'ENOENT' });
  }
});

function api(path, { body, cookie, csrf, bearer } = {}) {
  return fetch(`${origin}${path}`, { method: body ? 'POST' : 'GET', redirect: 'error', headers: {
    ...(body && { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID(), Origin: origin }),
    ...(cookie && { Cookie: cookie }), ...(csrf && { 'X-CSRF-Token': csrf }), ...(bearer && { Authorization: `Bearer ${bearer}` }),
  }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(10000) });
}

async function ready(locator) { await locator.waitFor({ state: 'visible' }); }
async function waitText(page, selector, expected) {
  await page.waitForFunction(({ selector, expected }) => document.querySelector(selector)?.textContent.includes(expected), { selector, expected });
}
async function fillSecret(locator, value) {
  try { await locator.fill(value); } catch { throw new Error('Failed to fill secret field.'); }
}

test('running server: owner UI, browser reentry, agent token and per-device revocation', {
  skip: !(origin && setupPath && playwright && browserPath) && 'Set ONBOARD_TEST_ORIGIN, ONBOARD_TEST_SETUP_FILE, ONBOARD_TEST_PLAYWRIGHT and ONBOARD_TEST_CHROMIUM.',
  timeout: 90000,
}, async (t) => {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw new Error('Use a disposable literal loopback service.');
  const { chromium } = await import(playwright);
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  t.after(() => browser.close());
  const root = await privateDir(t);
  const readyResponse = await api('/readyz');
  assert.equal(readyResponse.status, 200);
  const initial = await api('/internal/session');
  assert.equal(initial.status, 401);
  const setup = await api('/internal/setup', { body: {
    setupSecret: (await readFile(setupPath, 'utf8')).trim(), displayName: 'Fixture Owner', projectName: 'Fixture Project',
  } });
  assert.equal(setup.status, 201);
  const { actor } = await setup.json();
  assert.equal(actor.role, 'owner');
  const [name, value] = setup.headers.get('set-cookie').split(';')[0].split('=');
  const ownerContext = await browser.newContext();
  await ownerContext.addCookies([{ name, value, url: origin, httpOnly: true, sameSite: 'Strict' }]);
  const humanContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  let human = await humanContext.newPage();
  for (const page of [owner, human]) page.setDefaultTimeout(8000);
  await owner.goto(`${origin}/connect.html`);
  await ready(owner.locator('#owner'));
  await owner.locator('summary').click();
  await waitText(owner, '#packet', 'local-dev');
  const packet = JSON.parse(await owner.locator('#packet').textContent());
  assert.equal(packet.tailcat, 'disabled');
  assert.equal(packet.releaseLocation, null);

  async function create(displayName, purpose) {
    await owner.locator('#displayName').fill(displayName);
    await owner.locator('#purpose').selectOption(purpose);
    await owner.getByRole('button', { name: 'Create invitation' }).click();
    await ready(owner.locator('#delivery'));
    const material = /^Invitation ID: ([\w-]+)\nInvitation proof: ([\w-]+)$/.exec(await owner.locator('#deliveryValue').inputValue());
    assert.ok(material, 'separate delivery contains invitation ID and proof');
    const [, inviteId, inviteProof] = material;
    assert.ok(!(await owner.locator('#packet').textContent()).includes(inviteProof), 'welcome packet omits proof');
    await owner.locator('#clear').click();
    assert.ok(!(await owner.locator('#deliveryValue').inputValue()), 'clear drops the one-use material');
    await waitText(owner, '#status', 'Invitation created');
    return { inviteId, inviteProof };
  }

  async function approve(displayName, fingerprint, checkMismatch = false) {
    await owner.locator('#refresh').click();
    const row = owner.locator('#attempts li').filter({ hasText: displayName });
    const field = row.getByLabel('Independently verified fingerprint');
    if (checkMismatch) {
      await field.fill('0'.repeat(64));
      await row.getByRole('button', { name: 'Approve' }).click();
      await waitText(owner, '#status', 'Fingerprint mismatch');
      assert.equal(await owner.locator('#delivery').isVisible(), false);
    }
    await field.fill(fingerprint);
    await row.getByRole('button', { name: 'Approve' }).click();
    await ready(owner.locator('#delivery'));
    const receipt = await owner.locator('#deliveryValue').inputValue();
    assert.ok(/^[\w-]{43}$/.test(receipt), 'separate owner receipt');
    await owner.locator('#clear').click();
    await waitText(owner, '#status', 'Approved.');
    return receipt;
  }

  const browserInvite = await create('Fixture Contributor', 'human_device');
  await human.goto(`${origin}/connect.html`);
  await ready(human.locator('#join'));
  await human.locator('#instance').fill('0'.repeat(64));
  await human.locator('#invite').fill(browserInvite.inviteId);
  await fillSecret(human.locator('#proof'), browserInvite.inviteProof);
  await human.getByRole('button', { name: 'Start browser enrollment' }).click();
  await waitText(human, '#status', 'Instance fingerprint or protocol mismatch');
  await human.locator('#instance').fill(packet.instanceFingerprint);
  await fillSecret(human.locator('#proof'), browserInvite.inviteProof);
  await human.getByRole('button', { name: 'Start browser enrollment' }).click();
  await ready(human.locator('#confirm'));
  assert.ok(!(await human.locator('#proof').inputValue()), 'invite proof cleared');
  const fp = await human.locator('#fingerprint').textContent();
  const receipt = await approve('Fixture Contributor', fp, true);
  await fillSecret(human.locator('#receipt'), receipt);
  await human.getByRole('button', { name: 'Activate and pair' }).click();
  await waitText(human, '#status', 'Signed in as contributor');
  assert.ok(!(await human.locator('#receipt').inputValue()), 'receipt cleared');
  assert.equal(await human.locator('#owner').isVisible(), false);
  const person = await human.evaluate(async () => (await fetch('/api/v1/me')).json());
  assert.equal(person.actorType, 'human');
  assert.equal(person.workspaceId, actor.workspaceId);
  assert.equal(await human.evaluate(async () => {
    const key = await new Promise((resolve, reject) => {
      const request = indexedDB.open('rizzforge-local-connect');
      request.onerror = reject;
      request.onsuccess = () => {
        const read = request.result.transaction('keys').objectStore('keys').get('browser');
        read.onsuccess = () => resolve(read.result.privateKey);
        read.onerror = reject;
      };
    });
    try { await crypto.subtle.exportKey('pkcs8', key); return false; }
    catch (err) { return !key.extractable && err.name === 'InvalidAccessError'; }
  }), true);
  await human.close();
  await humanContext.clearCookies();
  human = await humanContext.newPage();
  human.setDefaultTimeout(8000);
  await human.goto(`${origin}/connect.html`);
  await human.locator('#pair').click();
  await waitText(human, '#status', 'Signed in as contributor');
  const reopened = await human.evaluate(async () => (await fetch('/api/v1/me')).json());
  assert.equal(reopened.deviceId, person.deviceId);

  const agentInvite = await create('Fixture Agent', 'agent_device');
  const pending = join(root, 'pending.json');
  const tokenFile = join(root, 'token');
  const result = await run(['start', origin, packet.instanceFingerprint, '-', pending], JSON.stringify(agentInvite));
  assert.equal(result.code, 0);
  assert.ok(!(result.stdout + result.stderr).includes(agentInvite.inviteProof), 'helper omits invite proof');
  assert.equal((await stat(pending)).mode & 0o777, 0o600);
  const agentFp = /Device fingerprint: ([a-f0-9]{64})/.exec(result.stdout)?.[1];
  assert.ok(agentFp);
  const agentReceipt = await approve('Fixture Agent', agentFp);
  const receiptFile = join(root, 'receipt');
  await writeFile(receiptFile, `${agentReceipt}\n`, { mode: 0o600 });
  const confirmed = await run(['confirm', pending, receiptFile, tokenFile]);
  assert.equal(confirmed.code, 0);
  await assert.rejects(access(pending), { code: 'ENOENT' });
  assert.equal((await stat(tokenFile)).mode & 0o777, 0o600);
  const bearer = (await readFile(tokenFile, 'utf8')).trim();
  assert.ok(![bearer, agentReceipt].some((s) => (confirmed.stdout + confirmed.stderr).includes(s)), 'confirmation omits receipt and token');
  const agentResponse = await api('/api/v1/me', { bearer });
  assert.equal(agentResponse.status, 200);
  const agent = await agentResponse.json();
  assert.equal(agent.actorType, 'agent');
  assert.ok(agent.scopes.includes('card:claim'));
  assert.notEqual(agent.deviceId, person.deviceId);
  const projects = await api('/api/v1/projects', { bearer });
  assert.equal(projects.status, 200);
  assert.equal((await projects.json()).items[0].id, actor.projectId);
  if (process.env.ONBOARD_TEST_CLI) {
    const cli = await child(process.env.ONBOARD_TEST_CLI, ['--origin', origin, '--token-file', tokenFile, 'whoami']);
    assert.equal(cli.code, 0);
    assert.ok(!(cli.stdout + cli.stderr).includes(bearer), 'CLI omits bearer');
  }

  await create('Unused Invitation', 'human_device');
  const unused = owner.locator('#invitations li').filter({ hasText: 'Unused Invitation' });
  await unused.getByRole('checkbox').check();
  await unused.getByRole('button', { name: 'Revoke' }).click();
  await waitText(owner, '#invitations', 'revoked');
  const device = owner.locator('#devices li').filter({ hasText: person.deviceId });
  await device.getByRole('checkbox').check();
  await device.getByRole('button', { name: 'Revoke' }).click();
  await waitText(owner, '#devices', 'revoked');
  assert.equal(await human.evaluate(async () => (await fetch('/api/v1/me')).status), 401);
  await human.locator('#pair').click();
  await waitText(human, '#status', 'Could not pair the saved device');
  assert.equal((await api('/api/v1/me', { bearer })).status, 200);
});
