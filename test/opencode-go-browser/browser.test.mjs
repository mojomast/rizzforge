import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';

// All project content is synthetic. Setup material and browser cookies are kept
// in memory only. Fixed-stage failures avoid dumping URLs, DOM, or credentials.
test('V1: synthetic demo review, keyless Go selection, restart and closed failure', {timeout: 240000}, async t => {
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
    // This disposable helper supplies neither an operator Go grant nor a Go key.
    assert.ok(!(info.Config.Env || []).some(s => /^RIZZFORGE_GO_(?:GRANT_ID|API_KEY|KEY)=/.test(s)));
    let token = execFileSync('docker', ['exec', info.Id, 'cat', '/data/setup-token'], {encoding:'utf8', stdio:['ignore','pipe','ignore']}).trim();
    assert.ok(token);
    const {chromium} = await import(pathToFileURL(playwright));
    const browser = await chromium.launch({executablePath, headless:true, args:['--no-sandbox','--disable-dev-shm-usage']});
    t.after(() => browser.close());
    const context = await browser.newContext({viewport:{width:1440,height:1000}, reducedMotion:'reduce'});
    const page = await context.newPage(); page.setDefaultTimeout(20000);
    let pageErrors = 0, foreignRequests = 0;
    page.on('pageerror', () => pageErrors++);
    page.on('request', r => { try { if (new URL(r.url()).origin !== origin) foreignRequests++; } catch { foreignRequests++; } });
    const reply = (suffix, method='POST') => page.waitForResponse(r => {
      const v = new URL(r.url()); return v.origin === origin && v.pathname.endsWith(suffix) && r.request().method() === method;
    });
    async function post(suffix, click) {
      const wait = reply(suffix); await click(); const r = await wait; assert.ok(r.ok()); return r.json();
    }
    async function capture(name) {
      if (process.env.GO_BROWSER_CAPTURE !== '1') return;
      assert.equal(await page.locator('input[type=password]:visible').count(), 0);
      assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
      await page.screenshot({path:`docs/screenshots/go-preview-${name}.png`, fullPage:true, animations:'disabled'});
    }
    stage = 'fresh owner setup';
    await page.goto(`${origin}/setup`);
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
    await page.getByLabel('Ask Pi', {exact:true}).check();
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

    stage = 'configure keyless Go profile';
    await page.getByRole('link', {name:'Workspace settings', exact:true}).click();
    await page.getByRole('heading', {name:'Pi planner', exact:true}).waitFor();
    const settings = page.locator('#pi-settings');
    const provider = settings.locator('label:has(> span:text-is("Provider")) select');
    const model = settings.locator('label:has(> span:text-is("Model")) select');
    await provider.selectOption('opencode-go'); await model.selectOption('kimi-k3');
    await settings.getByText('No key can be entered here.', {exact:false}).waitFor();
    assert.equal(await settings.locator('input[type=password]:visible').count(), 0);
    const saved = await post('/profiles', () => settings.getByRole('button', {name:'Save profile'}).click());
    const profile = saved.profiles.find(p => p.providerId === 'opencode-go' && p.modelId === 'kimi-k3');
    assert.ok(profile); assert.notEqual(saved.activeProfileId, profile.id);
    await settings.getByRole('button', {name:'Activate profile'}).waitFor();
    const selected = await post('/selection', () => settings.getByRole('button', {name:'Activate profile'}).click());
    assert.equal(selected.mode, 'go'); assert.equal(selected.activeProfileId, profile.id);
    await settings.getByText('OpenCode Go selected for Studio Chat.', {exact:false}).waitFor();
    await capture('settings');

    stage = 'restart and read back Go selection';
    execFileSync('docker', ['restart', '--time', '60', info.Id], {stdio:'ignore', timeout:80000});
    let ready = false;
    for (let i=0; i<120 && !ready; i++) {
      try { ready = (await fetch(`${origin}/readyz`, {signal:AbortSignal.timeout(1000)})).ok; } catch {}
      if (!ready) await delay(250);
    }
    assert.ok(ready);
    await page.goto(`${origin}/#studio`);
    await page.getByRole('link', {name:'Workspace settings', exact:true}).click();
    await page.getByRole('heading', {name:'Pi planner', exact:true}).waitFor();
    await settings.getByText('OpenCode Go', {exact:true}).first().waitFor();
    await settings.getByText(/opencode-go \/ kimi-k3/).first().waitFor();
    const picker = settings.locator('#pi-profile');
    await picker.selectOption(profile.id);
    assert.equal(await provider.inputValue(), 'opencode-go');
    assert.equal(await model.inputValue(), 'kimi-k3');
    assert.equal(await settings.getByRole('button', {name:'Activate profile'}).isDisabled(), true);

    stage = 'explicit Ask fails closed without grant';
    await page.getByRole('link', {name:'Chat with Pi', exact:true}).first().click();
    await page.getByRole('heading', {name:'Project chat'}).waitFor();
    await page.getByLabel('Ask Pi', {exact:true}).check();
    await page.getByLabel('Question for Pi').fill('Synthetic question: where should the garden lantern go?');
    const conversation = () => page.evaluate(async id => {
      const r = await fetch(`/internal/projects/${encodeURIComponent(id)}/conversation`);
      if (!r.ok) throw Error('conversation read failed'); return r.json();
    }, project);
    const beforeFailure = await conversation();
    const piCount = await page.locator('[data-kind=pi]').count();
    const failure = reply('/conversation/action');
    await page.getByRole('button', {name:'Send to Pi'}).click();
    const response = await failure;
    assert.equal(response.status(), 503);
    const error = await response.json(); assert.equal(error.code ?? error.error, 'pi_go_grant_unavailable');
    await page.getByRole('alert').filter({hasText:'OpenCode Go is not enabled for this turn. Ask your server operator to provision access.'}).waitFor();
    const afterFailure = await conversation();
    assert.deepEqual(afterFailure.messages, beforeFailure.messages);
    assert.deepEqual(afterFailure.turn, beforeFailure.turn);
    assert.equal(await page.locator('[data-kind=pi]').count(), piCount);
    await capture('missing-grant');
    assert.equal(pageErrors, 0); assert.equal(foreignRequests, 0);
  } catch { throw new Error(`Synthetic Go browser verification failed at: ${stage}`); }
});
