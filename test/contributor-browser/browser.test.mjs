import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {fixtureClients, enrollDevice, check} from '../e2e/device-helper.mjs';

const {CONTRIBUTOR_ORIGIN: origin, CONTRIBUTOR_CONTAINER: container, CONTRIBUTOR_PLAYWRIGHT: playwright, CONTRIBUTOR_CHROMIUM: executablePath} = process.env;

test('V1/V2/V3/Q1: isolated two-contributor production journey', {timeout: 180000}, async t => {
  assert.ok(origin && container && playwright && executablePath, 'Set CONTRIBUTOR_* variables; see docs/proofs/contributor-browser.md');
  const url = new URL(origin);
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password, 'isolated loopback origin required');
  let info, secret;
  try {
    info = JSON.parse(execFileSync('docker', ['inspect', '--type', 'container', container], {encoding:'utf8', stdio:['ignore','pipe','ignore']}))[0];
    const binding = info.NetworkSettings.Ports['7410/tcp'];
    assert.ok(binding?.length === 1 && binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === url.port);
    assert.equal(info.Config.Labels['org.rizzforge.pi.installation'], container);
    secret = execFileSync('docker', ['exec', info.Id, 'cat', '/data/setup-token'], {encoding:'utf8', stdio:['ignore','pipe','ignore']}).trim();
  } catch { throw new Error('Cannot verify isolated installation or obtain fresh setup token'); }
  assert.ok(secret);
  const clients = fixtureClients(origin);
  const setup = await clients.anonymous.send('setup', '/internal/setup', {setupSecret:secret, displayName:'Synthetic facilitator', projectName:'Synthetic lantern studio'});
  secret = null;
  assert.equal(setup.status, 201, 'setup status');
  const owner = clients.human(setup);
  const ownerCookie = setup.headers.getSetCookie()[0].split(';')[0];
  const {instanceFingerprint} = await clients.anonymous.expect('protocol', 200, '/enroll/v1/protocol');
  const [{id:projectId}] = (await owner.expect('projects', 200, '/api/v1/projects')).items;
  // Capture only the resulting cookie in memory; the helper owns key generation,
  // proof, and the complete invitation/approval/activation exchange.
  const nativeFetch = globalThis.fetch;
  const cookies = [];
  globalThis.fetch = async (...args) => {
    const r = await nativeFetch(...args);
    if (String(args[0]).endsWith('/internal/pair') && r.ok) cookies.push(r.headers.getSetCookie()[0].split(';')[0]);
    return r;
  };
  let a, b;
  try {
    a = await enrollDevice(clients, owner, instanceFingerprint, {role:'contributor', purpose:'human_device', displayName:'Synthetic Ada'});
    b = await enrollDevice(clients, owner, instanceFingerprint, {role:'contributor', purpose:'human_device', displayName:'Synthetic Bea'});
  } finally { globalThis.fetch = nativeFetch; }
  assert.equal(cookies.length, 2);
  assert.notEqual(a.me.actorId, b.me.actorId);
  const base = `/internal/projects/${projectId}`;
  const read = client => client.expect('read conversation', 200, `${base}/conversation`);
  const action = (client, kind, fields = {}) => client.send(`conversation ${kind}`, `${base}/conversation/action`, {kind, ...fields});
  async function write(client, kind, fields) {
    const reply = await action(client, kind, fields);
    assert.ok(reply.status >= 200 && reply.status < 300, `${kind}: HTTP ${reply.status}`);
    return reply.body;
  }
  const {chromium} = await import(pathToFileURL(playwright));
  const browser = await chromium.launch({executablePath, headless:true, args:['--no-sandbox','--disable-dev-shm-usage']});
  t.after(() => browser.close());
  const contexts = [];
  const external = [], errors = [];
  async function open(cookie, width) {
    const context = await browser.newContext({viewport:{width,height:900}, reducedMotion:'reduce'});
    contexts.push(context);
    await context.addCookies([{name:cookie.split('=')[0],value:cookie.slice(cookie.indexOf('=')+1),url:origin,httpOnly:true,sameSite:'Strict'}]);
    const page = await context.newPage();
    page.on('request', r => { if (new URL(r.url()).origin !== origin) external.push(new URL(r.url()).origin); });
    page.on('pageerror', () => errors.push('uncaught exception'));
    const response = await page.goto(`${origin}/#chat`);
    assert.ok(response.ok(), 'shipped entry point');
    const csp = response.headers()['content-security-policy'];
    assert.ok(csp && !/unsafe-eval|https?:\/\/\*/i.test(csp), 'restrictive CSP present');
    await page.locator('#chat').waitFor();
    return page;
  }
  const pa = await open(cookies[0], 1440), pb = await open(cookies[1], 390), po = await open(ownerCookie, 1440);
  await pa.keyboard.press('Tab');
  assert.ok(await pa.evaluate(() => document.activeElement !== document.body), 'keyboard focus enters UI');
  for (const page of [pa,pb]) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no horizontal page overflow');
  const before = await read(a.client);
  const posts = await Promise.all([
    write(a.client, 'post', {text:'Synthetic Ada team hello'}),
    write(b.client, 'post', {text:'Synthetic Bea team hello'}),
  ]);
  assert.equal(posts.length, 2);
  let state = await read(a.client);
  const messages = state.messages.filter(m => /Synthetic (Ada|Bea) team hello/.test(m.text));
  assert.equal(messages.length, 2);
  assert.deepEqual(new Set(messages.map(m => m.authorId)), new Set([a.me.actorId,b.me.actorId]));
  assert.ok(messages[0].seq < messages[1].seq);
  assert.equal(state.turn, before.turn, 'team posts must not schedule Pi');
  await write(owner, 'start', {template:'design',topic:'Synthetic lantern accessibility'});
  state = await read(owner);
  assert.equal(state.interview.state, 'awaiting_answer');
  const question = state.interview.question;
  const answers = await Promise.all([
    write(a.client, 'answer', {questionId:question.id,expectedRevision:0,text:'Synthetic answer: high contrast'}),
    write(b.client, 'answer', {questionId:question.id,expectedRevision:0,text:'Synthetic answer: tactile marker'}),
  ]);
  assert.equal(answers.length, 2);
  state = await read(owner);
  assert.equal(state.interview.answers.length, 2);
  assert.deepEqual(new Set(state.interview.answers.map(x => x.actorId)), new Set([a.me.actorId,b.me.actorId]));
  assert.equal(state.turn, null, 'no Pi turn while awaiting a person');
  // Continue selecting both humans explicitly, never an implicit winner.
  for (let n = 0; state.interview.state === 'awaiting_answer' && n < 20; n++) {
    const interview = state.interview;
    if (!interview.answers.length) {
      await write(a.client, 'answer', {questionId:interview.question.id,expectedRevision:0,text:'Skip'});
      state = await read(owner);
    }
    await write(owner, 'advance', {questionId:state.interview.question.id,expectedRevision:state.interview.revision,answerIds:state.interview.answers.map(x => x.id)});
    state = await read(owner);
  }
  assert.equal(state.interview.state, 'review_recap', 'bounded interview reaches recap');
  await write(owner, 'correct', {expectedRevision:state.interview.revision,text:'Synthetic corrected recap: high contrast and tactile marker.'});
  state = await read(owner);
  assert.match(JSON.stringify(state.interview.recap), /high contrast/);
  assert.ok(state.interview.sourceIds.length, 'recap preserves source identifiers');
  await write(owner, 'stage', {expectedRevision:state.interview.revision});
  state = await read(owner);
  assert.ok(state.interview.proposalId, 'stage creates a separate proposal');
  await pa.reload();
  await pa.locator('#chat').waitFor();
  if (process.env.CONTRIBUTOR_CAPTURE === '1') {
    await pa.screenshot({path:'docs/screenshots/contributor-chat.png',animations:'disabled'});
    await po.screenshot({path:'docs/screenshots/contributor-recap.png',animations:'disabled'});
  }
  await owner.expect('revoke contributor', 200, `/internal/devices/${a.me.deviceId}/revoke`, {});
  await a.client.expect('revoked read', 401, '/api/v1/me');
  await pa.reload();
  await b.client.expect('other contributor remains authorized', 200, '/api/v1/me');
  execFileSync('docker', ['restart','--time','60',info.Id], {stdio:'ignore',timeout:80000});
  let ready = false;
  for (let n=0;n<120 && !ready;n++) { try { ready = (await fetch(`${origin}/readyz`,{signal:AbortSignal.timeout(1000)})).ok; } catch {} if (!ready) await delay(250); }
  assert.ok(ready, 'API ready after restart');
  await a.client.expect('revocation persists', 401, '/api/v1/me');
  const persisted = await read(b.client);
  assert.equal(persisted.interview.proposalId, state.interview.proposalId);
  assert.deepEqual(external, [], 'no cross-origin browser requests');
  assert.deepEqual(errors, [], 'no uncaught page errors');
});
