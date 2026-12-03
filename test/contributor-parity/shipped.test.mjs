import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';
import test from 'node:test';
import {check, enrollDevice, expectReply, fixtureClients} from '../e2e/device-helper.mjs';

const {PARITY_ORIGIN: origin, PARITY_CONTAINER: container, PI_BROWSER_PLAYWRIGHT: playwright,
  PI_BROWSER_CHROMIUM: executablePath} = process.env;
const image = 'sha256:52cd2f88583973b728f7076d07a3c009355e0156e74006adb678a51252168555';
const screenshotPath = fileURLToPath(new URL('../../docs/screenshots/contributor-pi-canvas.png', import.meta.url));
const docker = (...cmd) => execFileSync('docker', cmd, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();

test('G3 shipped image: human-authorized Pi commands converge with Map and Sketch', {
  skip: !origin && 'Set PARITY_ORIGIN and PARITY_CONTAINER for a fresh contrib-r1 installation', timeout: 180_000,
}, async t => {
  check(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin) && /^rf-g3-parity-[a-z0-9-]+$/.test(container) && playwright && executablePath,
    'expected isolated loopback installation and Chromium environment');
  const info = JSON.parse(docker('inspect', '--type', 'container', container))[0];
  const binding = info.NetworkSettings.Ports['7410/tcp'];
  check(info.Image === image && info.Config.Labels['org.rizzforge.pi.installation'] === container && binding?.length === 1 &&
    binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === new URL(origin).port &&
    info.Mounts.some(m => m.Destination === '/data' && m.Type === 'volume' && m.Name === `${container}-data`),
  'expected pinned image and dedicated loopback installation');
  const clients = fixtureClients(origin);
  const setup = await clients.anonymous.send('set up synthetic project', '/internal/setup', {
    setupSecret: clients.remember(docker('exec', info.Id, 'cat', '/data/setup-token')),
    displayName: 'Studio facilitator', projectName: 'Lantern accessibility workshop',
  });
  const {actor} = expectReply(setup, 201, 'fresh setup');
  const owner = clients.human(setup);
  const {instanceFingerprint} = await clients.anonymous.expect('enrollment protocol', 200, '/enroll/v1/protocol');
  const contributor = await enrollDevice(clients, owner, instanceFingerprint, {role: 'contributor', purpose: 'human_device', displayName: 'Workshop contributor'});
  const observer = await enrollDevice(clients, owner, instanceFingerprint, {role: 'observer', purpose: 'human_device', displayName: 'Workshop observer'});
  const base = `/internal/projects/${actor.projectId}`;
  const endpoint = `${base}/canvas/command`;
  const read = (client = owner) => client.expect('read canvas', 200, `${base}/canvas`);
  const withoutPrivateUndo = ({undoPreview, ...canvas}) => canvas;
  await owner.expect('seed sample graph', 201, `${base}/sample`, {});
  const {specification} = await owner.expect('baseline view', 200, `${base}/view`);
  const approved = await owner.expect('approve baseline', 201, `/api/v1/projects/${actor.projectId}/specifications/brief/approve`, {
    expectedRevision: specification.revision, snapshotDigest: specification.digest,
  });
  const plan = await owner.expect('compile baseline', 201, `${base}/plan`, {});
  const thread = await owner.expect('read initial chat', 200, `${base}/conversation`);
  const {chromium} = await import(pathToFileURL(playwright));
  const browser = await chromium.launch({executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu']});
  t.after(() => browser.close());
  const ctx = await browser.newContext({viewport: {width: 1440, height: 1280}, reducedMotion: 'reduce', acceptDownloads: true});
  const cookie = /^rizzforge_session=([A-Za-z0-9_-]{43});/.exec(setup.headers.getSetCookie()[0])?.[1];
  check(cookie, 'setup session established');
  await ctx.addCookies([{name: 'rizzforge_session', value: cookie, url: origin, httpOnly: true, sameSite: 'Strict'}]);
  const external = [], errors = [];
  async function open(hash) {
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    page.on('request', req => { if (!req.url().startsWith(`${origin}/`) && !req.url().startsWith(`blob:${origin}/`)) external.push('outside loopback'); });
    page.on('pageerror', () => errors.push('page exception'));
    const response = await page.goto(`${origin}/#${hash}`);
    check(response?.ok() && response.headers()['content-security-policy'], 'shipped page served with CSP');
    return page;
  }
  const sketch = await open('sketch');
  await sketch.getByRole('heading', {name: 'Sketch', exact: true}).waitFor();
  const chat = sketch;
  const tools = chat.getByRole('region', {name: 'Deterministic canvas command assistant'});
  const input = tools.getByRole('textbox', {name: 'Canvas request (not sent to a model)'});
  const submit = tools.getByRole('button', {name: 'Authorize and send via Pi'});
  const payload = tools.getByLabel('Exact request body');
  const allWrites = [];
  chat.on('request', req => { if (req.url() === origin + endpoint && req.method() === 'POST' && req.postDataJSON()?.via === 'pi') allWrites.push(req); });
  const refresh = tools.getByRole('button', {name: 'Refresh canvas tools'});
  const prompt = async text => {
    await chat.bringToFront();
    await refresh.click();
    await input.fill(text);
    await tools.getByRole('button', {name: 'Interpret request'}).click();
  };
  async function stage(text) {
    await prompt(text);
    await payload.waitFor();
    return JSON.parse(await payload.textContent());
  }
  async function authorize(expected, status = 200) {
    let response;
    try {
      [response] = await Promise.all([chat.waitForResponse(r => r.url() === origin + endpoint && r.request().method() === 'POST'), submit.click()]);
    } catch {
      throw new Error(`${expected.command.kind}: did not observe authorized POST (preview present: ${await submit.count() === 1}; ${await tools.getByRole('status').textContent()})`);
    }
    assert.deepEqual(response.request().postDataJSON(), expected, 'sent body equals exact review');
    assert.equal(response.status(), status, `${expected.command.kind}: HTTP status`);
    const result = await response.json();
    if (status === 200) {
      assert.equal(result.revision, expected.expectedRevision + 1);
      const {kind, actorId, via} = result.history.at(-1);
      assert.deepEqual({kind, actorId, via}, {kind: expected.command.kind, actorId: actor.actorId, via: 'pi'});
      await tools.getByRole('heading', {name: 'Recorded by canvas service'}).waitFor();
    }
    return {result, key: await response.request().headerValue('idempotency-key')};
  }
  async function run(text) { const body = await stage(text); return (await authorize(body)).result; }
  const named = (p, text) => p.elements.find(e => e.text === text);
  const selection = sketch.getByLabel('Inspect item');
  await sketch.getByLabel('New item label').fill('Tactile marker concept');
  const [human] = await Promise.all([sketch.waitForResponse(r => r.url() === origin + endpoint && r.request().method() === 'POST'),
    sketch.getByRole('button', {name: 'Add text note'}).click()]);
  assert.equal(human.status(), 200);
  const humanBody = human.request().postDataJSON();
  const humanProjection = await human.json();
  assert.equal(humanBody.via, 'human');
  assert.equal(humanProjection.history.at(-1).actorId, actor.actorId);
  const humanNote = named(humanProjection, 'Tactile marker concept');
  assert.ok(humanNote);

  // Enter the exact same service shape using the Pi action picker and all human geometry values.
  await chat.goto(`${origin}/#chat`);
  await chat.getByText('Canvas commands with Pi', {exact: true}).click();
  await tools.getByRole('button', {name: 'Refresh canvas tools'}).click();
  await tools.getByLabel('Action picker').selectOption('add');
  await tools.getByLabel('Label (optional)').fill(humanNote.text);
  for (const dim of ['x', 'y', 'width', 'height']) await tools.getByLabel(new RegExp(`^${dim} \\(optional\\)$`, 'i')).fill(String(humanNote[dim]));
  await tools.getByRole('button', {name: 'Preview canvas command'}).click();
  const reviewed = JSON.parse(await payload.textContent());
  assert.deepEqual(reviewed, {...humanBody, expectedRevision: humanProjection.revision, via: 'pi'});
  assert.equal(allWrites.length, 0, 'preview does not send a command');
  const {result: equalResult, key} = await authorize(reviewed);
  const piNote = equalResult.elements.find(e => e.id !== humanNote.id);
  assert.deepEqual({...piNote, id: humanNote.id}, humanNote, 'human and Pi normalize the same sketch data');
  assert.deepEqual(Object.keys(equalResult).sort(), Object.keys(humanProjection).sort(), 'identical projection schema');
  check(/^[A-Za-z0-9-]{16,128}$/.test(key), 'browser sends idempotency key');
  const repeated = await owner.expect('replay accepted command with original browser key', 200, endpoint, reviewed, {key});
  assert.deepEqual(repeated, equalResult, 'accepted receipt replays the same result');
  assert.deepEqual(withoutPrivateUndo(await read()), equalResult, 'same-key replay does not duplicate the note');

  const rect = named(await run('add rectangle: Keyboard path'), 'Keyboard path');
  const oval = named(await run('add ellipse: Contrast check'), 'Contrast check');
  const arrow = named(await run(`arrow ${rect.id} to ${oval.id}: Then check contrast`), 'Then check contrast');
  assert.deepEqual([arrow.from, arrow.to], [rect.id, oval.id]);
  const grouped = await run(`group ${rect.id} as accessibility`);
  assert.equal(named(grouped, 'Keyboard path').group, 'accessibility');
  const moved = await run(`move sketch ${rect.id} to 376, 112`);
  assert.deepEqual([named(moved, 'Keyboard path').x, named(moved, 'Keyboard path').y], [376, 112]);
  await sketch.goto(`${origin}/#sketch`);
  await selection.locator(`option[value="${rect.id}"]`).waitFor({state: 'attached'});
  await selection.selectOption(rect.id);
  await sketch.getByText('Rectangle · X 376, Y 112 · 160 × 96').waitFor();
  const rendered = sketch.locator('.cs-preview g').filter({has: sketch.locator('title', {hasText: 'Keyboard path'})});
  assert.equal(await rendered.locator('rect').getAttribute('x'), '376');
  assert.equal(await rendered.locator('rect').getAttribute('y'), '112');
  await selection.selectOption(arrow.id);
  await sketch.getByText(/From Keyboard path to Contrast check/).waitFor();
  assert.ok(await sketch.locator('.cs-preview path').getAttribute('d'));
  await chat.goto(`${origin}/#chat`);
  await chat.getByText('Canvas commands with Pi', {exact: true}).click();

  const removing = await stage(`remove ${rect.id}`);
  await tools.getByText('Connected arrows listed below will also be removed.').waitFor();
  const removed = (await authorize(removing)).result;
  assert.ok(!removed.elements.some(e => [rect.id, arrow.id].includes(e.id)));
  await tools.getByRole('button', {name: 'Preview undo'}).click();
  const undoBody = JSON.parse(await payload.textContent());
  assert.equal(undoBody.command.historyId, removed.history.at(-1).id);
  const restored = (await authorize(undoBody)).result;
  assert.ok(restored.elements.some(e => e.id === rect.id && e.group === 'accessibility' && e.x === 376));
  assert.ok(restored.elements.some(e => e.id === arrow.id && e.from === rect.id));

  const req = restored.nodes.find(n => n.type === 'requirement');
  assert.ok(req);
  await run(`move node ${req.id} to 460, 212`);
  await run(`pin ${req.id}`);
  const arranged = await run('arrange map');
  const point = arranged.positions.find(p => p.id === req.id);
  assert.deepEqual(point, {id: req.id, x: 460, y: 212, pinned: true});
  const map = chat;
  await map.goto(`${origin}/#map`);
  await map.getByRole('button', {name: 'Show all artifacts'}).click();
  await map.locator(`.react-flow__node[data-id="${req.id}"]`).waitFor();
  await map.waitForFunction(id => document.querySelector(`.react-flow__node[data-id="${id}"]`)?.style.transform === 'translate(460px, 212px)', req.id);
  const renderedMap = await map.locator('.react-flow__node').evaluateAll(nodes => Object.fromEntries(nodes.map(n => [n.dataset.id, n.style.transform])));
  assert.equal(Object.keys(renderedMap).length, arranged.nodes.length);
  for (const {id, x, y} of arranged.positions) assert.equal(renderedMap[id], `translate(${x}px, ${y}px)`);
  await chat.goto(`${origin}/#chat`);
  await chat.getByText('Canvas commands with Pi', {exact: true}).click();

  const promoted = await run(`promote ${rect.id}`);
  const from = promoted.nodes.find(n => n.id === 'marker' && n.type === 'work_package');
  const to = promoted.nodes.find(n => n.id === 'guide' && n.type === 'work_package');
  assert.ok(from && to, 'sample has editable graph endpoints');
  const proposed = await run(`propose ${from.id} depends_on ${to.id}`);
  const view = await owner.expect('read staged proposals', 200, `${base}/view`);
  assert.ok(view.proposals.some(p => p.state === 'open' && p.changes.some(c => c.sourceId === rect.id && c.text === 'Keyboard path')));
  assert.ok(view.proposals.some(p => p.state === 'open' && p.changes.some(c => c.type === 'propose_edge' && c.from === from.id && c.to === to.id && c.relation === 'depends_on')));
  assert.deepEqual(proposed.edges, arranged.edges, 'staged edge does not edit approved graph');
  assert.equal(proposed.graphRevision, arranged.graphRevision);

  await prompt(`inspect ${rect.id}`);
  await tools.getByRole('heading', {name: 'Inspection · Keyboard path'}).waitFor();
  assert.equal(JSON.parse(await tools.getByLabel('Authorized source projection').textContent()).group, 'accessibility');
  await prompt(`focus ${rect.id}`);
  await tools.getByRole('heading', {name: 'Focused here · Keyboard path'}).waitFor();
  const [download] = await Promise.all([chat.waitForEvent('download'), prompt('export canvas')]);
  assert.equal(download.suggestedFilename(), 'rizzforge-canvas.json');
  const capture = await stage(`label ${rect.id}: Verify keyboard navigation`);
  if (process.env.PARITY_CAPTURE === '1') {
    await tools.evaluate(node => node.scrollIntoView({block: 'center'}));
    await tools.screenshot({path: screenshotPath, animations: 'disabled'});
  }
  await tools.getByRole('button', {name: 'Cancel preview'}).click();
  assert.deepEqual(withoutPrivateUndo(await read()), proposed, 'inspect, focus, export and canceled preview are non-mutating');

  const conflicting = await stage(`label ${rect.id}: Owner draft should not win`);
  const handle = async route => {
    if (route.request().method() !== 'POST') return route.continue();
    await contributor.client.expect('concurrent human update', 200, endpoint, {
      expectedRevision: conflicting.expectedRevision, via: 'human', command: {kind: 'update', id: rect.id, patch: {text: 'Concurrent contributor revision'}},
    });
    await route.continue();
  };
  await chat.route(origin + endpoint, handle);
  const {result: conflict} = await authorize(conflicting, 409);
  await chat.unroute(origin + endpoint, handle);
  assert.equal(conflict.code, 'stale_revision');
  await tools.getByText('Nothing was retried; preview again.', {exact: false}).waitFor();
  const current = await read();
  assert.ok(named(current, 'Concurrent contributor revision'));
  assert.equal(current.revision, capture.expectedRevision + 1);
  await observer.client.expect('observer denied Pi edit', 403, endpoint, {...reviewed, expectedRevision: current.revision});
  await observer.client.expect('observer denied human edit', 403, endpoint, {...reviewed, expectedRevision: current.revision, via: 'human'});
  await contributor.client.expect('contributor denied semantic staging', 403, endpoint, {
    expectedRevision: current.revision, via: 'pi', command: {kind: 'promote', id: rect.id},
  });
  const rekey = randomUUID();
  const contributorNote = {...reviewed, expectedRevision: current.revision, command: {...reviewed.command, text: 'Contributor receipt'}};
  const beforeRevoke = await contributor.client.expect('create contributor receipt', 200, endpoint, contributorNote, {key: rekey});
  assert.equal(beforeRevoke.history.at(-1).actorId, contributor.me.actorId);
  await owner.expect('revoke contributor', 200, `/internal/devices/${contributor.me.deviceId}/revoke`, {});
  await contributor.client.expect('revoked actor cannot replay own existing receipt', 401, endpoint, contributorNote, {key: rekey});
  const settled = await read();
  assert.deepEqual(settled.elements, beforeRevoke.elements, 'denials and rejected receipt leave the scene unchanged');
  assert.equal(settled.revision, beforeRevoke.revision);
  assert.equal(settled.approvedDigest, approved.digest);
  const rebuilt = await owner.expect('compile after canvas commands', 201, `${base}/plan`, {});
  assert.equal(rebuilt.planDigest, plan.planDigest);
  const afterChat = await owner.expect('read chat after canvas commands', 200, `${base}/conversation`);
  assert.deepEqual(afterChat, thread, 'canvas tools did not send chat messages or schedule Pi');
  assert.equal(allWrites.filter(r => r.postDataJSON()?.command.patch?.text === 'Owner draft should not win').length, 1);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
});
