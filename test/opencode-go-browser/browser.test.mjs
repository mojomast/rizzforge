import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';

// All project content is synthetic. Setup material and browser cookies are kept
// in memory only. Fixed-stage failures avoid dumping URLs, DOM, or credentials.
test('Synthetic demo review, default Go refusal, and local settings after restart', {timeout: 240000}, async t => {
  let stage = 'validate disposable installation';
  try {
    const {GO_BROWSER_ORIGIN: origin, GO_BROWSER_CONTAINER: container,
      CONTRIBUTOR_PLAYWRIGHT: playwright, CONTRIBUTOR_CHROMIUM: executablePath} = process.env;
    assert.ok(origin && container && playwright && executablePath);
    const u = new URL(origin);
    assert.ok(u.protocol === 'http:' && u.hostname === '127.0.0.1' && u.port && u.pathname === '/' && !u.search && !u.hash && !u.username && !u.password);
    const info = JSON.parse(execFileSync('docker', ['inspect', '--type', 'container', container], {encoding:'utf8', stdio:['ignore','pipe','ignore']}))[0];
    const binding = info.NetworkSettings.Ports['7410/tcp'];
    assert.ok(binding?.length === 1 && binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === u.port);
    assert.equal(info.Config.Labels['org.rizzforge.pi.installation'], container);
    // This disposable helper supplies no Go selector, key, worker or broker.
    assert.ok(!(info.Config.Env || []).some(s => /^RIZZFORGE_GO_/.test(s)));
    assert.ok(!info.Mounts.some(m => m.Destination.startsWith('/run/rizzforge-go')));
    const testWorker = JSON.parse(execFileSync('docker', ['inspect', '--type', 'container', `${container}-worker`], {encoding:'utf8', stdio:['ignore','pipe','ignore']}))[0];
    assert.equal(testWorker.Config.Labels['org.rizzforge.pi.installation'], container);
    assert.equal(testWorker.HostConfig.NetworkMode, 'none');
    let token = execFileSync('docker', ['exec', info.Id, 'cat', '/data/setup-token'], {encoding:'utf8', stdio:['ignore','pipe','ignore']}).trim();
    assert.ok(token);
    const {chromium} = await import(pathToFileURL(playwright));
    const browser = await chromium.launch({executablePath, headless:true, args:['--no-sandbox','--disable-dev-shm-usage']});
    t.after(() => browser.close());
    const context = await browser.newContext({viewport:{width:1440,height:1000}, reducedMotion:'reduce'});
    const page = await context.newPage(); page.setDefaultTimeout(20000);
    async function foreground() {
      await page.bringToFront();
      await page.waitForFunction(() => document.visibilityState === 'visible');
    }
    let pageErrors = 0, foreignRequests = 0;
    page.on('pageerror', () => pageErrors++);
    page.on('request', r => { try { if (new URL(r.url()).origin !== origin) foreignRequests++; } catch { foreignRequests++; } });
    const reply = (suffix, method='POST') => page.waitForResponse(r => {
      const v = new URL(r.url()); return v.origin === origin && v.pathname.endsWith(suffix) && r.request().method() === method;
    });
    async function post(suffix, click) {
      const [r] = await Promise.all([reply(suffix), click()]);
      assert.ok(r.ok()); return r.json();
    }
    async function capture(name) {
      if (process.env.GO_BROWSER_CAPTURE !== '1') return;
      assert.equal(await page.locator('input[type=password]:visible').count(), 0);
      assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
      await page.screenshot({path:`docs/screenshots/local-pi-preview-${name}.png`, fullPage:true, animations:'disabled'});
    }
    stage = 'fresh owner setup';
    await page.goto(`${origin}/setup`);
    await foreground();
    await page.locator('[name=setupSecret]').fill(token); token = undefined;
    await page.locator('[name=displayName]').fill('Synthetic owner');
    await page.locator('[name=projectName]').fill('Synthetic night garden preview');
    const initial = await post('/internal/setup', () => page.getByRole('button', {name:'Create workspace'}).click());
    const project = initial.actor.projectId; assert.ok(project);
    const view = () => page.evaluate(async id => {
      const r = await fetch(`/internal/projects/${encodeURIComponent(id)}/view`);
      if (!r.ok) throw Error('view failed'); return r.json();
    }, project);
    let state = await view(); assert.equal(state.artifacts.length, 0);

    stage = 'load synthetic demo';
    await page.getByRole('button', {name:'Load Night garden demo'}).first().click();
    const load = page.getByRole('dialog', {name:'Load Night garden synthetic demo?'});
    await post('/sample', () => load.getByRole('button', {name:'Load synthetic demo'}).click());
    await page.getByText('Synthetic demo', {exact:true}).first().waitFor();
    state = await view(); assert.ok(state.fixture); assert.ok(state.artifacts.length > 0);

    stage = 'add synthetic note';
    await page.getByRole('button', {name:'New artifact', exact:true}).click();
    const create = page.getByRole('dialog', {name:'Create artifact'});
    await create.getByLabel('Artifact type').selectOption('note');
    await create.getByLabel('Title', {exact:true}).fill('Synthetic lantern accessibility note');
    await create.getByLabel('Description').fill('Synthetic visitors need a clearly visible lantern path after dusk.');
    await post('/graph', () => create.getByRole('button', {name:'Create artifact'}).click());
    state = await view();
    const note = state.artifacts.find(a => a.title === 'Synthetic lantern accessibility note');
    assert.ok(note && note.type === 'note');
    await page.locator(`[data-artifact-id="${note.id}"]`).first().click();
    await page.getByRole('button', {name:'Request Pi fixture'}).waitFor();
    const before = await view();

    stage = 'request local fixture suggestion';
    await post('/propose', () => page.getByRole('button', {name:'Request Pi fixture'}).click());
    const proposed = await view();
    assert.deepEqual(proposed.artifacts, before.artifacts);
    assert.deepEqual(proposed.edges, before.edges);
    const proposal = proposed.proposals.find(p => !before.proposals.some(old => old.id === p.id));
    assert.ok(proposal && proposal.state === 'open');
    const card = page.locator(`[data-pi-proposal-id="${proposal.id}"]`);
    await card.waitFor(); await card.getByText('Deterministic Pi fixture').waitFor();
    await capture('demo-proposal');
    await card.getByRole('button', {name:'Apply proposal'}).click();
    const confirm = page.getByRole('dialog', {name:'Apply this Pi proposal?'});
    await confirm.waitFor();
    const unconfirmed = await view();
    assert.deepEqual(unconfirmed.artifacts, before.artifacts);
    assert.deepEqual(unconfirmed.edges, before.edges);
    assert.equal(unconfirmed.proposals.find(p => p.id === proposal.id).state, 'open');
    stage = 'confirm fixture application';
    await post(`/proposals/${proposal.id}/apply`, () => confirm.getByRole('button', {name:'Apply proposal'}).click());
    const applied = await view();
    assert.equal(applied.proposals.find(p => p.id === proposal.id).state, 'accepted');
    assert.equal(applied.artifacts.length, before.artifacts.length + 1);
    assert.ok(applied.edges.some(e => e.type === 'derived_from' && e.to === note.id && !before.edges.some(old => old.from === e.from && old.to === e.to && old.type === e.type)));

    stage = 'demo Ask Pi canvas suggestion';
    await page.getByRole('link', {name:'Chat with Pi', exact:true}).first().click();
    await page.getByRole('heading', {name:'Project chat'}).waitFor();
    const canvas = () => page.evaluate(async id => {
      const r = await fetch(`/internal/projects/${encodeURIComponent(id)}/canvas`);
      if (!r.ok) throw Error('canvas read failed'); return r.json();
    }, project);
    stage = 'read initial canvas';
    const canvasBefore = await canvas();
    const canvasContent = ({revision, elements, positions, history}) => ({revision, elements, positions, history});
    let canvasWrites = 0;
    page.on('request', r => { if (r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/canvas/command')) canvasWrites++; });
    stage = 'submit local demo canvas ask';
    await foreground();
    const ask = page.getByLabel('Ask Pi', {exact:true});
    await ask.waitFor({state:'visible'});
    await ask.check();
    await page.getByText(/deterministic local demo/).waitFor();
    await page.getByLabel('Question for Pi').fill('add note: Synthetic lantern canvas idea');
    await post('/conversation/action', () => page.getByRole('button', {name:'Send to Pi'}).click());
    stage = 'wait local demo canvas suggestion';
    await page.getByRole('button', {name:'Review canvas suggestion'}).waitFor({timeout:40000});
    stage = 'compare canvas after local demo ask';
    assert.deepEqual(canvasContent(await canvas()), canvasContent(canvasBefore)); assert.equal(canvasWrites, 0);
    stage = 'review canvas suggestion';
    await page.getByRole('button', {name:'Review canvas suggestion'}).click();
    const authorize = page.getByRole('button', {name:'Authorize and send via Pi'});
    await authorize.waitFor();
    assert.deepEqual(canvasContent(await canvas()), canvasContent(canvasBefore)); assert.equal(canvasWrites, 0);
    await capture('canvas-review');
    stage = 'authorize canvas suggestion';
    const canvasResult = await post('/canvas/command', () => authorize.click());
    assert.equal(canvasWrites, 1);
    assert.equal(canvasResult.elements.filter(e => e.text === 'Synthetic lantern canvas idea').length, 1);
    const canvasAfter = await canvas();
    assert.equal(canvasAfter.elements.filter(e => e.text === 'Synthetic lantern canvas idea').length, 1);

    stage = 'default settings show only local planners';
    const settings = page.locator('#pi-settings');
    const provider = settings.locator('label:has(> span:text-is("Provider")) select');
    const model = settings.locator('label:has(> span:text-is("Model")) select');
    async function openSettings() {
      const [r] = await Promise.all([reply('/pi/settings', 'GET'),
        page.getByRole('link', {name:'Workspace settings', exact:true}).click()]);
      assert.ok(r.ok());
      const result = await r.json();
      await provider.waitFor({state:'visible'});
      assert.deepEqual(await provider.locator('option').evaluateAll(options => options.map(o => o.value)), ['', 'atlas-test', 'cedar-test']);
      assert.doesNotMatch(await settings.innerText(), /OpenCode Go|broker|grant/i);
      assert.equal(await settings.locator('input[type=password]:visible').count(), 0);
      assert.equal(result.goEnabled, false);
      assert.deepEqual(result.catalog.map(p => [p.providerId, p.endpoint]), [
        ['atlas-test', 'local-deterministic'], ['cedar-test', 'local-deterministic'],
      ]);
      return result;
    }
    const fresh = await openSettings();
    assert.equal(fresh.mode, 'demo');
    assert.equal(fresh.activeProfileId, null);
    assert.deepEqual(fresh.profiles, []);
    await settings.getByText('Deterministic demo', {exact:true}).waitFor({state:'visible'});

    stage = 'default HTTP settings refuses Go without writing a profile';
    const denied = await page.evaluate(async ({id, expectedRevision}) => {
      const s = await fetch('/internal/session', {cache:'no-store'});
      if (!s.ok) throw Error('session read failed');
      const {csrf} = await s.json();
      if (!csrf) throw Error('missing CSRF token');
      const base = `/internal/projects/${encodeURIComponent(id)}/pi`;
      const r = await fetch(`${base}/profiles`, {method:'POST', headers:{
        'Content-Type':'application/json', 'X-CSRF-Token':csrf, 'Idempotency-Key':crypto.randomUUID(),
      }, body:JSON.stringify({expectedRevision, providerId:'opencode-go', modelId:'kimi-k3'})});
      const error = await r.json();
      const settings = await fetch(`${base}/settings`, {cache:'no-store'});
      if (!settings.ok) throw Error('settings read failed');
      return {status:r.status, code:error.code, settings:await settings.json()};
    }, {id:project, expectedRevision:fresh.revision});
    assert.deepEqual(denied, {status:422, code:'pi_go_not_enabled', settings:fresh});

    stage = 'save and activate a keyless deterministic test profile';
    await provider.selectOption('atlas-test'); await model.selectOption('atlas-small-v1');
    const saved = await post('/profiles', () => settings.getByRole('button', {name:'Save profile'}).click());
    const profile = saved.profiles.find(p => p.providerId === 'atlas-test' && p.modelId === 'atlas-small-v1');
    assert.ok(profile); assert.equal(profile.credentialState, 'none');
    assert.equal(saved.mode, 'demo'); assert.notEqual(saved.activeProfileId, profile.id);
    await settings.getByRole('button', {name:'Activate profile'}).waitFor();
    const selected = await post('/selection', () => settings.getByRole('button', {name:'Activate profile'}).click());
    assert.equal(selected.mode, 'test'); assert.equal(selected.activeProfileId, profile.id);
    await settings.getByText('Configured test', {exact:true}).waitFor({state:'visible'});
    await capture('settings');

    stage = 'restart and read back deterministic settings';
    execFileSync('docker', ['restart', '--time', '60', info.Id], {stdio:'ignore', timeout:80000});
    let ready = false;
    for (let i=0; i<120 && !ready; i++) {
      try { ready = (await fetch(`${origin}/readyz`, {signal:AbortSignal.timeout(1000)})).ok; } catch {}
      if (!ready) await delay(250);
    }
    assert.ok(ready);
    await page.goto(`${origin}/`);
    await foreground();
    assert.deepEqual(await openSettings(), selected);
    await settings.getByText('Configured test', {exact:true}).waitFor({state:'visible'});
    const picker = settings.locator('#pi-profile');
    await picker.selectOption(profile.id);
    assert.equal(await provider.inputValue(), 'atlas-test');
    assert.equal(await model.inputValue(), 'atlas-small-v1');
    assert.equal(await settings.getByRole('button', {name:'Activate profile'}).isDisabled(), true);

    stage = 'no Go dispatch path or allowance used';
    execFileSync('docker', ['exec', info.Id, 'sh', '-ec', 'test ! -S /run/rizzforge-go/worker.sock && test ! -S /run/rizzforge-go-broker/broker.sock'], {stdio:'ignore'});
    const goRows = execFileSync('docker', ['exec', '-i', info.Id, 'psql', '-XAtq', '-h', '/run/rizzforge-pg',
      '-U', 'rizzforge', '-d', 'rizzforge', '-v', 'ON_ERROR_STOP=1', '-v', `workspace=${initial.actor.workspaceId}`], {
      encoding:'utf8', input:"BEGIN READ ONLY;\nSET LOCAL rf.workspace TO :'workspace';\nSELECT count(*) FROM rf_pi_go_allowance;\nROLLBACK;\n", stdio:['pipe','pipe','ignore'],
    });
    assert.equal(goRows.trim(), '0');
    assert.equal(pageErrors, 0); assert.equal(foreignRequests, 0);
  } catch { throw new Error(`Synthetic local Pi browser verification failed at: ${stage}`); }
});
