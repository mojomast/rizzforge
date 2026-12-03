import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';

const {PI_BROWSER_ORIGIN: origin, PI_BROWSER_CONTAINER: container,
  PI_BROWSER_PLAYWRIGHT: playwright, PI_BROWSER_CHROMIUM: executablePath} = process.env;
const requirementTitle = 'Synthetic lantern requirement';
const acceptanceTitle = 'Synthetic lantern acceptance';
const noteTitle = 'Synthetic lantern note';
const model1 = 'atlas-small-v1', model2 = 'atlas-precise-v1', provider = 'atlas-test';
const graphTitles = [requirementTitle, acceptanceTitle, noteTitle];
const canonical = v => Array.isArray(v) ? `[${v.map(canonical).join(',')}]` :
  v !== null && typeof v === 'object' ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v);

// No request interception, mocks, API writes, or credentials in screenshots.
test('PI-SET-01..05: owner configures local test Pi and reviews its proposals', {timeout: 180000}, async t => {
  assert.ok(origin && container && playwright && executablePath, 'Set all four PI_BROWSER_* variables; see docs/proofs/pi-browser.md');
  const url = new URL(origin);
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash,
    'Use an explicit loopback HTTP origin for an isolated fresh deployment');
  let info, token;
  try {
    info = JSON.parse(execFileSync('docker', ['inspect', '--type', 'container', container], {encoding:'utf8', stdio:['ignore','pipe','ignore']}))[0];
    const binding = info.NetworkSettings.Ports['7410/tcp'];
    assert.ok(binding?.length === 1 && binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === url.port);
    assert.equal(info.Config.Labels['org.rizzforge.pi.installation'], container);
    token = execFileSync('docker', ['exec', info.Id, 'cat', '/data/setup-token'], {encoding:'utf8', stdio:['ignore','pipe','ignore']}).trim();
  } catch { throw new Error('Cannot verify dedicated Pi installation binding or read setup token'); }
  assert.ok(token, 'Fresh setup token must exist');
  const {chromium} = await import(pathToFileURL(playwright));
  let browser = await chromium.launch({executablePath, headless:true, args:['--no-sandbox', '--disable-dev-shm-usage']});
  t.after(() => browser.close());
  let context = await browser.newContext({viewport:{width:1440,height:1000}, acceptDownloads:true});
  let page = await context.newPage();
  let pageErrors = 0;
  const failedRequests = [];
  function observePage() {
    page.setDefaultTimeout(15000);
    page.on('pageerror', () => pageErrors++);
    page.on('requestfailed', r => { if (r.url().includes('/pi/')) failedRequests.push(`${r.method()} ${new URL(r.url()).pathname}: ${r.failure()?.errorText}`); });
  }
  observePage();
  const response = (suffix, method = 'POST') => page.waitForResponse(r => {
    const u = new URL(r.url());
    return u.origin === origin && u.pathname.endsWith(suffix) && r.request().method() === method;
  });
  async function successful(promise, label) {
    const r = await promise;
    assert.ok(r.ok(), `${label}: HTTP ${r.status()}`);
    return r.json();
  }
  async function noStorage() {
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0, 'No browser local/session storage');
    assert.equal(await page.locator('input[type=password]').count(), 0, 'No password field in evidence');
  }
  await page.goto(`${origin}/setup`);
  await page.locator('[name=setupSecret]').fill(token);
  await page.locator('[name=displayName]').fill('Synthetic owner');
  await page.locator('[name=projectName]').fill('Synthetic Pi browser project');
  const setup = response('/internal/setup');
  await page.getByRole('button', {name:'Create workspace'}).click();
  const setupResult = await successful(setup, 'owner setup');
  token = null;
  const project = setupResult.actor.projectId;
  assert.ok(project);
  await page.getByRole('button', {name:'New artifact', exact:true}).waitFor();
  await noStorage();

  async function artifact(type, title, text) {
    await page.getByRole('button', {name:'New artifact', exact:true}).click();
    const dialog = page.getByRole('dialog', {name:'Create artifact'});
    await dialog.getByLabel('Artifact type').selectOption(type);
    await dialog.getByLabel('Title', {exact:true}).fill(title);
    await dialog.getByLabel('Description').fill(text);
    const reply = response('/graph');
    await dialog.getByRole('button', {name:'Create artifact'}).click();
    await successful(reply, `create ${type}`);
    await page.getByText(title, {exact:true}).first().waitFor();
  }
  await artifact('requirement', requirementTitle, 'A synthetic lantern must be visible.');
  await artifact('acceptance', acceptanceTitle, 'A synthetic observer can see the lantern.');
  await artifact('note', noteTitle, 'Synthetic source: dusk visibility matters.');

  async function settings() {
    await page.getByRole('link', {name:'Workspace settings', exact:true}).click();
    await page.getByRole('heading', {name:'Pi planner', exact:true}).waitFor();
    try { await page.locator('label:has(> span:text-is("Provider")) select').waitFor(); }
    catch { throw new Error(`Pi settings did not load: ${(await page.locator('#pi-settings').innerText()).slice(0, 1200)}`); }
  }
  async function saveCheckActivate(model, isNew) {
    if (isNew) await page.locator('label:has(> span:text-is("Provider")) select').selectOption(provider);
    await page.locator('label:has(> span:text-is("Model")) select').selectOption(model);
    const save = response('/profiles');
    await page.getByRole('button', {name:'Save profile'}).click();
    const saved = await successful(save, 'save profile');
    const selected = saved.profiles.find(p => p.providerId === provider && p.modelId === model);
    assert.ok(selected && selected.credentialState === 'none', 'Keyless synthetic profile');
    await page.getByRole('button', {name:'Check profile'}).waitFor();
    const check = response(`/profiles/${selected.id}/check`);
    await page.getByRole('button', {name:'Check profile'}).click();
    const checked = await successful(check, 'local profile check');
    assert.equal(checked.profiles.find(p => p.id === selected.id).checkState, 'test_ok');
    const activate = response('/selection');
    await page.getByRole('button', {name:'Activate profile'}).click();
    const active = await successful(activate, 'activate profile');
    assert.equal(active.mode, 'test');
    assert.equal(active.activeProfileId, selected.id);
    await page.locator('#pi-settings').getByText('Active profile', {exact:true}).waitFor();
    return active;
  }
  await settings();
  const active1 = await saveCheckActivate(model1, true);
  await noStorage();
  if(process.env.PI_CAPTURE_SCREENSHOTS==='1') await page.screenshot({path:'docs/screenshots/pi-settings.png', fullPage:true, animations:'disabled'});
  await page.getByRole('link', {name:'Studio', exact:true}).click();

  async function queue(model) {
    const form = page.getByRole('form', {name:'Queue Pi invocation'});
    await form.waitFor();
    await form.locator('label:has(> span:text-is("Requirement")) select').selectOption({label:`${requirementTitle} · rev ${model === model1 ? 1 : 2}`});
    await form.getByRole('checkbox', {name:new RegExp(acceptanceTitle)}).check();
    await form.getByRole('checkbox', {name:new RegExp(noteTitle)}).check();
    await form.getByLabel('Planner prompt').fill('Review the synthetic lantern requirement using the selected sources.');
    const reqId = await form.locator('label:has(> span:text-is("Requirement")) select').inputValue();
    await page.waitForFunction(() => document.querySelector('#pi-queue-invocation')?.getAttribute('aria-disabled') === 'false');
    const queued = response('/pi/invocations');
    await form.getByRole('button', {name:'Queue invocation'}).click();
    let job;
    try { job = await successful(queued, 'queue invocation'); }
    catch (error) {
      const state = await form.evaluate(el => ({text:el.innerText, valid:el.checkValidity(), values:[...el.querySelectorAll('select,textarea,input')].map(x => ({type:x.type, value:x.value, checked:x.checked}))}));
      const message = await page.locator('#pi-jobs-message').textContent();
      const disabled = await page.locator('#pi-queue-invocation').getAttribute('aria-disabled');
      throw new Error(`Queue failed: ${error.message}; jobs ${message}; aria-disabled ${disabled}; page errors ${pageErrors}; failed requests ${failedRequests.join(', ')}; form ${JSON.stringify(state)}`);
    }
    assert.equal(job.state, 'queued');
    assert.equal(job.modelId, model);
    assert.equal(job.providerId, provider);
    assert.equal(job.selected.length, 3);
    assert.ok(job.selected.some(s => s.id === reqId));
    const row = page.locator('[data-pi-job-id]').filter({has:page.getByRole('heading', {name:`Invocation ${job.id}`})});
    await row.getByRole('status').filter({hasText:/Proposed/i}).waitFor({timeout:40000});
    const status = await row.getByRole('status').innerText();
    assert.match(status, /settled.test/i);
    assert.match(await row.innerText(), new RegExp(`${provider} / ${model}`));
    const card = page.locator('[data-pi-proposal-id]').filter({hasText:job.id});
    await card.waitFor({timeout:20000});
    const text = await card.textContent();
    for (const label of ['Configured Pi test', 'Reviewed base requirement', 'Proposed requirement', 'Proposed acceptance criteria', 'Selected sources and revisions', requirementTitle, acceptanceTitle, noteTitle, `${provider} / ${model}`]) assert.ok(text.includes(label), `proposal review missing ${label}`);
    await card.getByText('Exact proposal operations JSON', {exact:true}).click();
    const operations = JSON.parse(await card.locator('pre').innerText());
    assert.equal(operations.length, 1);
    assert.equal(operations[0].type, 'set_requirement');
    assert.equal(operations[0].id, reqId);
    assert.equal(operations[0].provenance.invocationId, job.id);
    assert.equal(operations[0].provenance.modelId, model);
    assert.equal(operations[0].provenance.providerId, provider);
    assert.equal(operations[0].provenance.configRevision, job.configRevision);
    assert.equal(operations[0].value.acceptanceIds.length, 1);
    assert.ok(job.selected.some(s => s.id === operations[0].value.acceptanceIds[0]));
    return {job, card, operations};
  }
  const first = await queue(model1);
  assert.equal(first.job.configRevision, active1.revision);
  await noStorage();
  await first.card.scrollIntoViewIfNeeded();
  if(process.env.PI_CAPTURE_SCREENSHOTS==='1') await page.screenshot({path:'docs/screenshots/pi-proposal.png', fullPage:true, animations:'disabled'});
  await first.card.getByRole('button', {name:'Apply proposal'}).click();
  const confirm = page.getByRole('dialog', {name:'Apply this Pi proposal?'});
  await confirm.getByText(requirementTitle, {exact:true}).waitFor();
  const apply = response(`/proposals/${await first.card.getAttribute('data-pi-proposal-id')}/apply`);
  await confirm.getByRole('button', {name:'Apply proposal'}).click();
  await successful(apply, 'human apply');
  await page.getByRole('link', {name:'Specification', exact:true}).click();
  await page.getByRole('button', {name:'Approve specification'}).click();
  const approval = page.getByRole('dialog', {name:'Approve this specification baseline?'});
  const approve = response('/specifications/brief/approve');
  await approval.getByRole('button', {name:'Approve revision'}).click();
  const approved = await successful(approve, 'human approve');
  assert.match(approved.digest, /^[a-f0-9]{64}$/);
  const row = page.locator(`[data-snapshot-digest="${approved.digest}"]`);
  await row.waitFor();
  const downloading = page.waitForEvent('download');
  await row.getByRole('button', {name:'Download snapshot JSON'}).click();
  const download = await downloading;
  assert.equal(download.suggestedFilename(), `rizzforge-snapshot-${approved.digest}.json`);
  const snapshot = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(createHash('sha256').update(canonical({revision:snapshot.revision, artifacts:snapshot.artifacts, edges:snapshot.edges})).digest('hex'), approved.digest);
  for (const title of graphTitles) assert.ok(snapshot.artifacts.some(a => a.title === title), `snapshot missing ${title}`);
  const target = snapshot.artifacts.find(a => a.id === first.operations[0].id);
  assert.ok(target);
  assert.equal(target.content.text, first.operations[0].value.statement);
  for (const id of first.operations[0].value.acceptanceIds) assert.ok(snapshot.edges.some(e => e.type === 'verifies' && e.from === id && e.to === target.id));
  await row.getByRole('button', {name:'Inspect snapshot'}).click();
  const snapshotDialog = page.getByRole('dialog', {name:/Approved snapshot/});
  await snapshotDialog.getByText(approved.digest, {exact:true}).waitFor();
  await snapshotDialog.getByText(requirementTitle, {exact:true}).waitFor();
  await snapshotDialog.getByRole('button', {name:'Close'}).click();

  await settings();
  await page.locator('label:has(> span:text-is("Saved profile")) select').selectOption('');
  const active2 = await saveCheckActivate(model2, true);
  assert.notEqual(active1.revision, active2.revision);
  // Keep the human session in memory only, and reopen the browser after restart.
  const browserState = await context.storageState();
  // Restart only the explicitly supplied API container, preserving its volumes and worker.
  try { execFileSync('docker', ['restart', '--time', '60', info.Id], {stdio:'ignore', timeout:80000}); }
  catch { throw new Error('API container restart failed'); }
  let ready = false;
  for (let i = 0; i < 120 && !ready; i++) {
    try { ready = (await fetch(`${origin}/readyz`, {signal:AbortSignal.timeout(1000)})).ok; } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, 'API did not become ready after restart');
  await browser.close();
  browser = await chromium.launch({executablePath, headless:true, args:['--no-sandbox', '--disable-dev-shm-usage']});
  context = await browser.newContext({viewport:{width:1440,height:1000}, acceptDownloads:true, storageState:browserState});
  page = await context.newPage();
  observePage();
  await page.goto(`${origin}/#studio`);
  const second = await queue(model2);
  assert.equal(second.job.configRevision, active2.revision);
  assert.notEqual(second.job.id, first.job.id);
  assert.match(await page.locator(`[data-pi-job-id="${first.job.id}"]`).innerText(), new RegExp(`${provider} / ${model1}`));
  await page.getByRole('link', {name:'Specification', exact:true}).click();
  const persisted = page.locator(`[data-snapshot-digest="${approved.digest}"]`);
  await persisted.getByRole('button', {name:'Inspect snapshot'}).click();
  const reopened = page.getByRole('dialog', {name:/Approved snapshot/});
  await reopened.getByText(approved.digest, {exact:true}).waitFor();
  await reopened.getByText(requirementTitle, {exact:true}).waitFor();
  await reopened.getByText('Snapshot JSON', {exact:true}).click();
  assert.deepEqual(JSON.parse(await reopened.locator('pre').innerText()), snapshot, 'Frozen snapshot survives model switch and restart');
  await reopened.getByRole('button', {name:'Close'}).click();
  await noStorage();
  assert.equal(pageErrors, 0, 'No uncaught browser exceptions');
});
