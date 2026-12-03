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
    return page;
  }
  const pa = await open(cookies[0], 1440), pb = await open(cookies[1], 390), po = await open(ownerCookie, 1440);
  const chat = p => p.getByRole('heading', {name:'Project chat', exact:true});
  await Promise.all([chat(pa).waitFor(),chat(pb).waitFor(),chat(po).waitFor()]);
  await pa.keyboard.press('Tab');
  assert.ok(await pa.evaluate(() => document.activeElement !== document.body), 'keyboard focus enters UI');
  for (const page of [pa,pb]) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'no horizontal page overflow');
  const expectAction = (page, kind) => page.waitForResponse(r => {
    if (!r.url().endsWith('/conversation/action') || r.request().method() !== 'POST') return false;
    try { return r.request().postDataJSON().kind === kind; } catch { return false; }
  });
  async function perform(page, kind, fn) {
    const pending = expectAction(page,kind);
    await fn();
    const r = await pending;
    assert.ok(r.ok(), `${kind}: HTTP ${r.status()}`);
    return r.json();
  }
  async function capture(page, path) {
    assert.equal(await page.locator('input[type=password]').count(),0,'no password field in screenshot');
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length),0,'no browser storage');
    if (process.env.CONTRIBUTOR_CAPTURE === '1') await page.screenshot({path,animations:'disabled'});
  }
  // Explicitly disable Pi first; a fresh workspace may default to local demo.
  await po.getByRole('link',{name:'Workspace settings',exact:true}).click();
  await po.getByRole('heading',{name:'Pi planner',exact:true}).waitFor();
  let disable = po.waitForResponse(r=>r.url().endsWith('/selection') && r.request().method()==='POST');
  await po.getByRole('button',{name:'Disable planner'}).click();
  let disabledReply=await disable; assert.ok(disabledReply.ok(),`disable planner: HTTP ${disabledReply.status()}`);
  assert.equal((await disabledReply.json()).mode,'disabled');
  await pa.reload(); await chat(pa).waitFor();
  await pa.getByLabel('Ask Pi', {exact:true}).isDisabled().then(v => assert.ok(v, 'Ask Pi disabled by settings'));
  await po.goto(`${origin}/#chat`); await chat(po).waitFor();
  await capture(pa, 'docs/screenshots/contributor-landing.png');
  const before = await read(a.client);
  await Promise.all([
    (async () => { await pa.getByLabel('Team message').fill('Synthetic Ada team hello'); return perform(pa,'post',() => pa.getByRole('button',{name:'Post to team'}).click()); })(),
    (async () => { await pb.getByLabel('Team message').fill('Synthetic Bea team hello'); return perform(pb,'post',() => pb.getByRole('button',{name:'Post to team'}).click()); })(),
  ]);
  let state = await read(a.client);
  const messages = state.messages.filter(m => /Synthetic (Ada|Bea) team hello/.test(m.text));
  assert.equal(messages.length, 2);
  assert.deepEqual(new Set(messages.map(m => m.authorId)), new Set([a.me.actorId,b.me.actorId]));
  assert.ok(messages[0].seq < messages[1].seq);
  assert.deepEqual(state.turn, before.turn, 'team posts do not schedule Pi');
  await pa.getByText('Synthetic Bea team hello',{exact:true}).waitFor();
  await pb.getByText('Synthetic Ada team hello',{exact:true}).waitFor();
  // Configure the deterministic, keyless networkless test worker through the owner UI.
  await po.getByRole('link',{name:'Workspace settings',exact:true}).click();
  await po.getByRole('heading',{name:'Pi planner',exact:true}).waitFor();
  const provider = po.locator('label:has(> span:text-is("Provider")) select');
  await provider.selectOption('atlas-test');
  await po.locator('label:has(> span:text-is("Model")) select').selectOption('atlas-small-v1');
  let pending = po.waitForResponse(r => r.url().endsWith('/profiles') && r.request().method()==='POST');
  await po.getByRole('button',{name:'Save profile'}).click();
  let r = await pending; assert.ok(r.ok(),`save Pi profile: HTTP ${r.status()}`);
  const saved = await r.json(), profile = saved.profiles.find(p => p.providerId==='atlas-test' && p.modelId==='atlas-small-v1');
  assert.ok(profile && profile.credentialState==='none');
  pending = po.waitForResponse(r => r.url().endsWith(`/profiles/${profile.id}/check`) && r.request().method()==='POST');
  await po.getByRole('button',{name:'Check profile'}).click(); r = await pending; assert.ok(r.ok(),`check Pi profile: HTTP ${r.status()}`);
  pending = po.waitForResponse(r => r.url().endsWith('/selection') && r.request().method()==='POST');
  await po.getByRole('button',{name:'Activate profile'}).click(); r = await pending; assert.ok(r.ok(),`activate Pi profile: HTTP ${r.status()}`);
  assert.equal((await r.json()).mode,'test');
  await po.goto(`${origin}/#chat`); await chat(po).waitFor();
  // Refresh the contributor's project model after the settings change.
  await pa.reload(); await chat(pa).waitFor();
  await pa.getByLabel('Ask Pi',{exact:true}).check();
  await pa.getByLabel('Question for Pi').fill('Synthetic question: how can a lantern be accessible?');
  state = await perform(pa,'ask',() => pa.getByRole('button',{name:'Send to Pi'}).click());
  assert.ok(state.turn?.id,'explicit ask created turn');
  const turnId=state.turn.id;
  for (let n=0;n<80;n++) { state=await read(a.client); if (!['queued','running'].includes(state.turn?.state)) break; await delay(500); }
  assert.equal(state.turn.id,turnId);
  assert.ok(['complete','completed','succeeded'].includes(state.turn.state),`Pi turn did not complete: ${state.turn.state}`);
  assert.ok(state.messages.some(m=>m.kind==='pi'), 'test worker response in conversation');
  await pa.getByText('Synthetic question: how can a lantern be accessible?',{exact:true}).waitFor();
  await pa.locator('[data-kind=pi]').first().waitFor({timeout:20000});
  await capture(pa,'docs/screenshots/contributor-chat.png');
  await po.getByLabel('Interview topic').fill('Synthetic lantern accessibility');
  state = await perform(po,'start',()=>po.getByRole('button',{name:'Start interview'}).click());
  assert.equal(state.interview.state,'awaiting_answer');
  const initialTurn=state.turn;
  // Inspect only aggregate synthetic counters, not project data or credentials.
  const workspaceId=a.me.workspaceId;
  assert.match(workspaceId,/^[a-zA-Z0-9_-]+$/); assert.match(projectId,/^[a-zA-Z0-9_-]+$/);
  const counters=()=>execFileSync('docker',['exec','--user','999:999',info.Id,'psql','-h','/run/rizzforge-pg','-U','rizzforge_admin','-d','rizzforge','-qAtc',
    `BEGIN; SET LOCAL rf.workspace='${workspaceId}'; SET LOCAL rf.project='${projectId}'; SELECT (SELECT count(*) FROM rf_pi_chat_turn), (SELECT count(*) FROM rf_pi_test_job), (SELECT coalesce(sum(remaining),0) FROM rf_pi_test_wallet), (SELECT coalesce(sum(pending),0) FROM rf_pi_test_wallet); COMMIT`],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
  const waitingCounters=counters();
  const values=waitingCounters.split("|").map(Number);
  assert.equal(values.length,4); assert.ok(values.every(Number.isFinite));
  assert.ok(values[2]>0,'scoped test wallet must be visible');
  assert.equal(values[3],0,'no pending reservations before interview');
  for (let index=0; index<3; index++) {
    const q=state.interview.question;
    await Promise.all([pa,pb].map(p=>p.locator('.rf-chat-question').filter({hasText:q.text}).waitFor()));
    assert.ok(await pa.getByLabel('Ask Pi',{exact:true}).isDisabled(),'ask disabled while awaiting person');
    const answerA=`Synthetic Ada answer ${index+1}: high contrast`;
    const answerB=`Synthetic Bea answer ${index+1}: tactile marker`;
    await Promise.all([
      (async()=>{await pa.getByLabel('Your answer').fill(answerA);return perform(pa,'answer',()=>pa.getByRole('button',{name:'Submit answer'}).click());})(),
      (async()=>{await pb.getByLabel('Your answer').fill(answerB);return perform(pb,'answer',()=>pb.getByRole('button',{name:'Submit answer'}).click());})(),
    ]);
    await po.locator('.rf-chat-choice').filter({hasText:answerA}).waitFor(); await po.locator('.rf-chat-choice').filter({hasText:answerB}).waitFor();
    state=await read(owner);
    assert.deepEqual(new Set(state.interview.answers.map(x=>x.actorId)),new Set([a.me.actorId,b.me.actorId]));
    assert.deepEqual(state.turn,initialTurn,'no new Pi turn while awaiting person');
    await delay(500); assert.equal(counters(),waitingCounters,'no work or budget change while awaiting answers');
    await po.getByRole('checkbox',{name:new RegExp(answerA)}).check();
    await po.getByRole('checkbox',{name:new RegExp(answerB)}).check();
    state=await perform(po,'advance',()=>po.getByRole('button',{name:'Advance interview'}).click());
  }
  assert.equal(state.interview.state,'review_recap');
  for (const text of ['Synthetic Ada answer 1','Synthetic Bea answer 1','Synthetic Ada answer 3','Synthetic Bea answer 3']) assert.ok(state.interview.recap.includes(text));
  await po.getByRole('button',{name:'Correct recap'}).click();
  await po.getByLabel('Corrected recap').fill('Synthetic corrected recap: high contrast and tactile markers make the lantern accessible.');
  state=await perform(po,'correct',()=>po.getByRole('button',{name:'Save correction'}).click());
  assert.ok(state.interview.sourceIds.length >= 7,'recap preserves source identifiers');
  await po.getByRole('heading',{name:'Project chat',exact:true}).scrollIntoViewIfNeeded();
  await capture(po,'docs/screenshots/contributor-recap.png');
  state=await perform(po,'stage',()=>po.getByRole('button',{name:'Stage proposal for review'}).click());
  const proposalId=state.interview.proposalId; assert.ok(proposalId);
  await po.getByRole('link',{name:'Open Studio proposal queue'}).click();
  const proposal=po.locator(`[data-pi-proposal-id="${proposalId}"]`);
  await proposal.waitFor();
  await proposal.getByRole('button',{name:'Apply proposal'}).click();
  const dialog=po.getByRole('dialog',{name:'Apply this proposal?'});
  await dialog.waitFor();
  pending=po.waitForResponse(r=>r.url().endsWith(`/proposals/${proposalId}/apply`) && r.request().method()==='POST');
  await dialog.getByRole('button',{name:'Apply proposal'}).click();
  r=await pending; assert.ok(r.ok(),`apply proposal: HTTP ${r.status()}`);
  const applied=await r.json(); assert.equal(applied.state,'accepted');
  await pa.reload(); await chat(pa).waitFor();
  await owner.expect('revoke contributor', 200, `/internal/devices/${a.me.deviceId}/revoke`, {});
  await a.client.expect('revoked read', 401, '/api/v1/me');
  await pa.reload();
  assert.equal(await pa.getByText('Synthetic Ada team hello',{exact:true}).count(),0,'revoked reload clears transcript');
  await b.client.expect('other contributor remains authorized', 200, '/api/v1/me');
  execFileSync('docker', ['restart','--time','60',info.Id], {stdio:'ignore',timeout:80000});
  let ready = false;
  for (let n=0;n<120 && !ready;n++) { try { ready = (await fetch(`${origin}/readyz`,{signal:AbortSignal.timeout(1000)})).ok; } catch {} if (!ready) await delay(250); }
  assert.ok(ready, 'API ready after restart');
  await a.client.expect('revocation persists', 401, '/api/v1/me');
  const persisted = await read(b.client);
  assert.equal(persisted.interview.proposalId, proposalId);
  await pb.reload(); await chat(pb).waitFor();
  await pb.getByText('Synthetic corrected recap: high contrast and tactile markers make the lantern accessible.',{exact:true}).first().waitFor();
  assert.deepEqual(external, [], 'no cross-origin browser requests');
  assert.deepEqual(errors, [], 'no uncaught page errors');
});
