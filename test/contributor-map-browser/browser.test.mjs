import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {isDeepStrictEqual} from 'node:util';
import {check, expectReply, fixtureClients, enrollDevice} from '../e2e/device-helper.mjs';

const {RIZZFORGE_ORIGIN: origin, RIZZFORGE_TEST_CONTAINER: name} = process.env;
const docker = promisify(execFile);

test('contributor canvas production HTTP: enrolled humans, approved baseline and attribution', {timeout: 600000}, async () => {
  check(/^rizzforge-map-[a-f0-9-]{36}$/.test(name), 'use the disposable map runner');
  const inspected = await docker('docker', ['inspect', '--type', 'container', '--format', '{{.Id}}\n{{json .Mounts}}\n{{json .NetworkSettings.Ports}}', name]);
  const [id, mounts, ports] = inspected.stdout.trim().split('\n');
  const data = JSON.parse(mounts).find(m => m.Destination === '/data');
  const binding = JSON.parse(ports)?.['7410/tcp'];
  check(/^[a-f0-9]{64}$/.test(id) && data?.Type === 'volume' && data.Name === name && binding?.length === 1 && binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === new URL(origin).port, 'dedicated local container');
  const clients = fixtureClients(origin);
  const token = await docker('docker', ['exec', id, 'cat', '/data/setup-token']);
  const setup = await clients.anonymous.send('setup synthetic project', '/internal/setup', {setupSecret: clients.remember(token.stdout.trim()), displayName: 'Synthetic owner', projectName: 'Synthetic map'});
  const {actor} = expectReply(setup, 201, 'setup');
  const owner = clients.human(setup), base = `/internal/projects/${actor.projectId}`;
  const protocol = await clients.anonymous.expect('enrollment protocol', 200, '/enroll/v1/protocol');
  let contributorReply;
  const enrolled = await enrollDevice({...clients, human: reply => {contributorReply = reply; return clients.human(reply);}}, owner, protocol.instanceFingerprint, {role: 'contributor', purpose: 'human_device', displayName: 'Synthetic contributor'});
  const contributor = enrolled.client;
  check(enrolled.me.actorId !== actor.actorId && enrolled.me.deviceId !== actor.deviceId && enrolled.me.workspaceId === actor.workspaceId, 'distinct enrolled human principal and device');
  const agent = (await enrollDevice(clients, owner, protocol.instanceFingerprint, {role: 'implementer', purpose: 'agent_device', displayName: 'Synthetic implementer'})).client;
  const observer = (await enrollDevice(clients, owner, protocol.instanceFingerprint, {role: 'observer', purpose: 'human_device', displayName: 'Synthetic observer'})).client;
  await owner.expect('seed synthetic graph', 201, `${base}/sample`, {});
  const {specification} = await owner.expect('baseline view', 200, `${base}/view`);
  const approved = await owner.expect('approve baseline', 201, `/api/v1/projects/${actor.projectId}/specifications/brief/approve`, {expectedRevision: specification.revision, snapshotDigest: specification.digest});
  const snapshot = await owner.request('approved snapshot', `${base}/snapshots/${approved.digest}`);
  check(snapshot.status === 200, 'approved snapshot readable');
  const bytes = await snapshot.text();
  const plan = await owner.expect('compile baseline', 201, `${base}/plan`, {});
  let canvas = await contributor.expect('contributor canvas projection', 200, `${base}/canvas`);
  check(canvas.version === 1 && canvas.approvedDigest === approved.digest && Array.isArray(canvas.nodes) && Array.isArray(canvas.edges), 'contract canvas projection and digest');
  check(canvas.capabilities.edit === true, 'contributor can edit presentation');
  check(canvas.nodes.some(n => n.type === 'approval' && n.status === 'approved'), 'approved baseline represented in map');
  const readonly = await observer.expect('observer canvas projection', 200, `${base}/canvas`);
  check(readonly.capabilities.edit === false, 'observer cannot edit');
  const command = {kind: 'add', type: 'note', text: 'Synthetic field note', x: 10, y: 20, width: 200, height: 100};
  await observer.expect('observer denied human write', 403, `${base}/canvas/command`, {expectedRevision: readonly.revision, via: 'human', command});
  await observer.expect('observer denied Pi write', 403, `${base}/canvas/command`, {expectedRevision: readonly.revision, via: 'pi', command});
  canvas = await contributor.expect('human sketch', 200, `${base}/canvas/command`, {expectedRevision: canvas.revision, via: 'human', command});
  canvas = await contributor.expect('Pi-attributed sketch', 200, `${base}/canvas/command`, {expectedRevision: canvas.revision, via: 'pi', command: {...command, text: 'Synthetic Pi note', x: 240}});
  check(canvas.approvedDigest === approved.digest && canvas.elements.some(e => e.text === 'Synthetic field note') && canvas.elements.some(e => e.text === 'Synthetic Pi note'), 'sketch is present and does not change approval');
  const after = await owner.request('approved snapshot after sketch', `${base}/snapshots/${approved.digest}`);
  check(after.status === 200 && await after.text() === bytes, 'approved immutable bytes unchanged');
  const rebuilt = await owner.expect('compile after sketch', 201, `${base}/plan`, {});
  check(rebuilt.planDigest === plan.planDigest, 'sketch leaves compiler digest unchanged');
  await browserJourney({owner, contributor, contributorReply, agent, setup, base, actor, plan, containerId: id});
});

// Actual shipped UI and real HTTP backend. A peer response-order perturbation
// and replay of captured real events are separate, explicitly scoped fixtures.
async function browserJourney({owner, contributor, contributorReply, agent, setup, base, actor, plan, containerId}) {
  check(Boolean(process.env.CHROMIUM_BIN), 'set CHROMIUM_BIN for the Chromium journey');
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_BIN, args: ['--no-sandbox', '--disable-dev-shm-usage']});
  try {
    const cookie = /^rizzforge_session=([A-Za-z0-9_-]{43});/.exec(setup.headers.getSetCookie()[0])?.[1];
    check(Boolean(cookie), 'setup session cookie');
    const contexts = await Promise.all([0, 1].map(() => browser.newContext({viewport: {width: 1440, height: 1000}})));
    const peerCookie = /^rizzforge_session=([A-Za-z0-9_-]{43});/.exec(contributorReply.headers.getSetCookie()[0])?.[1];
    check(Boolean(peerCookie) && peerCookie !== cookie, 'separate owner and contributor browser sessions');
    for (const [i, context] of contexts.entries()) await context.addCookies([{name: 'rizzforge_session', value: i ? peerCookie : cookie, url: origin, httpOnly: true, sameSite: 'Strict'}]);
    const [first, reordered] = await Promise.all(contexts.map(context => context.newPage()));
    const errors = [], observed = new Map();
    for (const page of [first, reordered]) {
      page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message.replace(/[A-Za-z0-9_-]{40,}/g, '[redacted]')));
      page.on('response', async response => {
        if (response.request().method() === 'GET' && response.url() === origin + base + '/canvas' && response.status() === 200) {
          try { observed.set(page, await response.json()); } catch {}
        }
      });
    }
    await reordered.route(`**${base}/canvas`, async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      if (response.status() !== 200) return route.fulfill({response});
      const value = await response.json();
      for (const key of ['nodes', 'edges', 'positions', 'elements']) if (Array.isArray(value[key])) value[key].reverse();
      await route.fulfill({response, json: value});
    });
    await Promise.all([first, reordered].map(page => page.goto(`${origin}/#map`)));
    const mapReady = async page => {
      await page.getByRole('heading', {name: 'Project map'}).waitFor();
      await page.locator('.react-flow__node').first().waitFor();
      await page.getByRole('button', {name: 'Show all artifacts'}).click();
    };
    await Promise.all([first, reordered].map(mapReady));
    const geometry = page => page.locator('.react-flow__node').evaluateAll(nodes => nodes.map(n => ({id: n.dataset.id, transform: n.style.transform})).sort((a,b) => a.id.localeCompare(b.id)));
    check(isDeepStrictEqual(await geometry(first), await geometry(reordered)), 'two independent contexts render identical React Flow positions despite reordered projection arrays');
    // Pin one real semantic node using the accessible inspector controls.
    const outline = first.getByRole('region', {name: 'Artifact outline'});
    await outline.getByRole('button').first().click();
    const inspector = first.getByRole('region', {name: 'Artifact inspector'});
    await inspector.getByText('Artifact details and position').click();
    await inspector.getByLabel('X', {exact: true}).fill('120');
    await inspector.getByLabel('Y', {exact: true}).fill('180');
    await inspector.getByLabel('Pin in place').check();
    await inspector.getByRole('button', {name: 'Save position'}).click();
    await first.getByText('Map presentation saved.').waitFor();
    const pinnedProjection = await owner.expect('pinned canvas', 200, `${base}/canvas`);
    const pinned = pinnedProjection.positions.find(p => p.x === 120 && p.y === 180 && p.pinned);
    check(Boolean(pinned), 'position and pin persisted');
    await first.getByRole('button', {name: 'Arrange automatically'}).click();
    const preview = first.getByRole('region', {name: 'Arrangement preview'});
    await preview.getByRole('heading', {name: 'Arrangement preview'}).waitFor();
    check((await preview.textContent()).includes('Pinned artifacts stay in place'), 'Dagre preview protects pins');
    const apply = preview.getByRole('button', {name: 'Apply arrangement'});
    if (await apply.count()) {await apply.click(); await first.getByText('Map presentation saved.').waitFor();}
    const arranged = await owner.expect('arranged canvas', 200, `${base}/canvas`);
    check(arranged.positions.some(p => p.id === pinned.id && p.x === 120 && p.y === 180 && p.pinned), 'arrangement preserves pinned coordinates');
    await first.reload(); await reordered.reload();
    await Promise.all([first, reordered].map(mapReady));
    check(isDeepStrictEqual(await geometry(first), await geometry(reordered)), 'both contexts agree after arrangement');
    // Real release/claim/park/decision writes; projections must follow the
    // authoritative board rather than inventing semantic graph state.
    const api = `/api/v1/projects/${actor.projectId}`;
    const projection = () => owner.expect('semantic canvas projection', 200, `${base}/canvas`);
    const node = (p, id) => p.nodes.find(n => n.id === id);
    const canonical = p => ({version: p.version, projectId: p.projectId, workspaceId: p.workspaceId,
      revision: p.revision, graphRevision: p.graphRevision, approvedDigest: p.approvedDigest, watermark: p.watermark,
      nodes: [...p.nodes].sort((a,b) => a.id.localeCompare(b.id)), edges: [...p.edges].sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      positions: [...p.positions].sort((a,b) => a.id.localeCompare(b.id)), elements: [...p.elements].sort((a,b) => a.id.localeCompare(b.id))});
    const stable = new Map(arranged.positions.map(p => [p.id, p]));
    const converge = async (stage, expected) => {
      const a = await projection(), b = await contributor.expect('contributor projection', 200, `${base}/canvas`);
      check(isDeepStrictEqual(canonical(a), canonical(b)), `${stage}: distinct principals share canonical projection`);
      for (const [id, position] of stable) check(isDeepStrictEqual(a.positions.find(p => p.id === id), position), `${stage}: existing positions and pin unchanged`);
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const aa = await geometry(first), bb = await geometry(reordered);
        const pa = observed.get(first), pb = observed.get(reordered);
        if (aa.length === a.nodes.length && isDeepStrictEqual(aa, bb) && pa && pb &&
            isDeepStrictEqual(canonical(pa), canonical(a)) && isDeepStrictEqual(canonical(pb), canonical(a)) && (!expected || await expected())) {
          for (const p of a.positions) if (!stable.has(p.id)) stable.set(p.id, p);
          return a;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw Error(`${stage}: browsers did not converge`);
    };
    await converge('baseline');
    const batch = await owner.expect('release synthetic wave', 201, `${api}/plans/plan_${plan.planDigest}/batches/wave_1/release`, {expectedRevision: 1, planDigest: plan.planDigest, wave: 1});
    let state = await projection();
    check(batch.cardIds.length > 0 && batch.cardIds.every(id => node(state, id)?.type === 'card'), 'release materializes cards in projection');
    check(batch.cardIds.every(id => node(state,id)?.status === 'ready'), 'released cards ready');
    await converge('release');
    const cardId = batch.cardIds[0];
    const card = await owner.expect('read released card', 200, `${api}/cards/${cardId}`);
    const attempt = await agent.expect('agent claims card', 201, `${api}/cards/${cardId}/claim`, {expectedRevision: card.revision});
    state = await projection();
    check(node(state, cardId)?.revision > card.revision && node(state, cardId)?.status === 'active', 'claim updates map card revision and status');
    await converge('claim');
    const checkpoint = await agent.expect('agent checkpoint', 200, `${base}/cards/${cardId}/checkpoint`, {attemptId: attempt.id, fence: attempt.fence, expectedRevision: attempt.cardRevision, text: 'Synthetic checkpoint for map proof.'});
    const decision = await agent.expect('agent decision', 201, `${api}/decisions`, {kind: 'clarification', title: 'Synthetic map blocker', context: 'Synthetic decision for projection verification.', affected: [{type: 'card', id: cardId, revision: attempt.cardRevision}], blockingCardIds: [cardId], evidenceIds: [checkpoint.checkpointId], ownerRole: 'owner', options: [{id: 'proceed', label: 'Proceed', consequence: 'Continue synthetic work.'}]});
    const currentCard = await owner.expect('read card after decision', 200, `${api}/cards/${cardId}`);
    await agent.expect('agent parks card', 200, `${api}/cards/${cardId}/park`, {attemptId: attempt.id, fence: attempt.fence, expectedRevision: currentCard.revision, checkpointId: checkpoint.checkpointId, decisionId: decision.id});
    state = await projection();
    check(node(state, cardId)?.status === 'parked' && node(state, decision.id)?.status === 'open' && state.edges.some(e => e.from === decision.id && e.to === cardId && e.type === 'blocks'), 'park and decision appear as blocked semantic graph');
    await first.getByRole('region', {name: 'Artifact outline'}).getByText('Synthetic map blocker').waitFor({timeout: 20000});
    await converge('park');
    await owner.expect('owner answers decision', 201, `${api}/decisions/${decision.id}/answer`, {expectedRevision: decision.revision, choiceId: 'proceed', scope: 'attempt'});
    state = await projection();
    check(node(state, decision.id)?.status === 'answered' && !state.edges.some(e => e.from === decision.id && e.to === cardId && e.type === 'blocks'), 'answered decision clears blocking graph edge');
    await first.getByRole('region', {name: 'Artifact outline'}).getByRole('button').filter({hasText: 'Synthetic map blocker'}).getByText(/answered/).waitFor({timeout: 20000});
    await converge('answer');
    const beforeRestartGeometry = await geometry(first);
    if (process.env.MAP_SCREENSHOTS === '1') await first.screenshot({path: 'docs/screenshots/contributor-map.png'});
    await first.goto(`${origin}/#sketch`);
    await first.getByRole('heading', {name: 'Sketch', exact: true}).waitFor();
    await first.getByLabel('New item label').fill('Synthetic garden sketch');
    await first.getByRole('button', {name: 'Add text note'}).click();
    await first.getByLabel('Inspect item').locator('option').filter({hasText: 'Synthetic garden sketch'}).waitFor({state: 'attached'});
    if (process.env.MAP_SCREENSHOTS === '1') await first.screenshot({path: 'docs/screenshots/contributor-sketch.png'});
    await reordered.goto(`${origin}/#sketch`);
    await reordered.getByLabel('Inspect item').locator('option').filter({hasText: 'Synthetic garden sketch'}).waitFor({state: 'attached'});
    const snapshotResponse = await owner.request('event snapshot before invalidations', `${api}/event-snapshot`);
    const eventHistory = snapshotResponse.headers.get('rizzforge-event-history');
    const snapshotCursor = (await snapshotResponse.json()).sequence;
    const stream = await owner.request('capture actual canvas invalidations', `${api}/events`, undefined, {headers: {'rizzforge-event-history': eventHistory, 'last-event-id': snapshotCursor}, timeout: 30000});
    check(stream.status === 200 && eventHistory, 'authenticated invalidation stream');
    const reader = stream.body.getReader();
    await contexts[1].setOffline(true);
    let beforeRemove = await projection();
    const removed = beforeRemove.elements.find(e => e.text === 'Synthetic garden sketch');
    check(Boolean(removed), 'shared sketch item exists before delete');
    let afterRemove = await owner.expect('remove shared sketch while peer offline', 200, `${base}/canvas/command`, {expectedRevision: beforeRemove.revision, via: 'human', command: {kind: 'remove', id: removed.id}});
    await owner.expect('add another sketch invalidation', 200, `${base}/canvas/command`, {expectedRevision: afterRemove.revision, via: 'human', command: {kind: 'add', type: 'note', text: 'Synthetic replacement', x: 700, y: 300, width: 180, height: 90}});
    let received = '';
    const decoder = new TextDecoder();
    while ((received.match(/event: artifact.updated/g) || []).length < 2) {
      const chunk = await reader.read();
      check(!chunk.done, 'actual invalidation stream stayed open');
      received += decoder.decode(chunk.value, {stream: true});
    }
    await reader.cancel();
    const frames = received.split('\n\n').filter(frame => frame.includes('event: artifact.updated') && frame.includes('"subjectId":"canvas"'));
    check(frames.length >= 2, 'captured two actual canvas invalidation events');
    let injected = false;
    await reordered.route(`**${api}/events`, async route => {
      if (injected) return route.continue();
      injected = true;
      // Real captured events, deliberately delivered newest, oldest, newest.
      await route.fulfill({status: 200, headers: {'content-type': 'text/event-stream', 'cache-control': 'no-store', 'rizzforge-event-history': eventHistory}, body: `${frames[1]}\n\n${frames[0]}\n\n${frames[1]}\n\n`});
    });
    await contexts[1].setOffline(false);
    await first.getByLabel('Inspect item').locator('option').filter({hasText: 'Synthetic replacement'}).waitFor({state: 'attached', timeout: 20000});
    check(await first.getByLabel('Inspect item').locator('option').filter({hasText: 'Synthetic garden sketch'}).count() === 0, 'connected owner sees sketch deletion');
    await reordered.getByLabel('Inspect item').locator('option').filter({hasText: 'Synthetic replacement'}).waitFor({state: 'attached', timeout: 20000});
    check(injected && await reordered.getByLabel('Inspect item').locator('option').filter({hasText: 'Synthetic garden sketch'}).count() === 0, 'reordered and duplicate actual invalidations converge without resurrection');
    await reordered.unroute(`**${api}/events`);
    // Retention rollover while the contributor is disconnected. Card comments
    // produce real events without adding 1001 semantic canvas nodes.
    await reordered.locator('#connection-status').getByText(/Live · seq/).waitFor({timeout: 20000});
    const cursor = (await reordered.locator('#connection-status').textContent()).match(/Live · seq (\d+)/)?.[1];
    check(Boolean(cursor), 'peer live cursor before retention');
    await contexts[1].setOffline(true);
    await reordered.locator('#connection-status').getByText('Offline').waitFor({timeout: 10000});
    for (let i = 0; i < 1001; i++) await owner.expect('synthetic retention comment', 201, `${api}/cards/${cardId}/comments`, {body: `Synthetic retention event ${i}`});
    const expired = reordered.waitForResponse(r => r.url().endsWith('/events') && r.status() === 410, {timeout: 30000});
    await contexts[1].setOffline(false);
    const expiredResponse = await expired;
    check((await expiredResponse.json()).code === 'resync_required' && await expiredResponse.request().headerValue('last-event-id') === cursor, 'actual expired peer cursor produces retention 410');
    await reordered.locator('#connection-status').getByText(/Live · seq/).waitFor({timeout: 30000});
    await reordered.getByLabel('Inspect item').locator('option').filter({hasText: 'Synthetic replacement'}).waitFor({state: 'attached', timeout: 20000});
    check(await reordered.getByLabel('Inspect item').locator('option').filter({hasText: 'Synthetic garden sketch'}).count() === 0, 'retention recovery does not resurrect deleted sketch');
    const peerCanvas = await contributor.expect('peer sketch after retention', 200, `${base}/canvas`);
    const ownerCanvas = await projection();
    check(isDeepStrictEqual(canonical(peerCanvas), canonical(ownerCanvas)) && !peerCanvas.elements.some(e => e.id === removed.id), 'principals converge after retention rollover');

    await docker('docker', ['restart', containerId], {timeout: 240000});
    let ready = false;
    for (let i = 0; i < 100; i++) {
      try {if ((await fetch(origin + '/readyz', {signal: AbortSignal.timeout(1000)})).ok) {ready = true; break;}} catch {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    check(ready, 'production entrypoint ready after restart');
    const restarted = await owner.expect('canvas after restart', 200, `${base}/canvas`);
    check(restarted.positions.some(p => p.id === pinned.id && p.x === 120 && p.y === 180 && p.pinned), 'pin survives restart');
    check(restarted.elements.some(e => e.text === 'Synthetic replacement') && !restarted.elements.some(e => e.id === removed.id), 'replacement survives restart and deleted element stays deleted');
    await Promise.all([first, reordered].map(page => page.goto(`${origin}/#map`)));
    await Promise.all([first, reordered].map(mapReady));
    check(isDeepStrictEqual(await geometry(first), await geometry(reordered)) && isDeepStrictEqual(await geometry(first), beforeRestartGeometry), 'rendered geometry stable across restart and response ordering');
    await converge('restart');
    check(node(restarted, decision.id)?.status === 'answered' && node(restarted, cardId)?.status === node(state, cardId)?.status, 'decision and card status survive restart');
    check(errors.length === 0, `no browser runtime errors: ${errors.join('; ')}`);
  } finally {await browser.close();}
}
