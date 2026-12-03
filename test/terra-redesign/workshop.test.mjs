import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual, promisify} from 'node:util';
import test from 'node:test';
import {chromium} from '../a03-workshop/node_modules/playwright-core/index.mjs';
import {check, enrollDevice, expectReply, fixtureClients} from '../e2e/device-helper.mjs';

const {RIZZFORGE_ORIGIN: origin, RIZZFORGE_TEST_CONTAINER: name, CHROMIUM_BIN: executablePath} = process.env;
const draftText = page => page.getByRole('textbox', {name: 'Draft text', exact: true});
const status = page => page.getByRole('status').textContent();
const ready = page => until('draft up to date', async () => (await status(page)) === 'Draft up to date.');
const sourceText = 'Field observation: glossy markers were hard to read at dusk.';
const objectionText = 'Objection: a reflective stripe could disturb nocturnal insects.';

async function until(step, probe, ms = 7000) {
  const deadline = performance.now() + ms;
  do {
    if (await probe()) return;
    await delay(60);
  } while (performance.now() < deadline);
  throw new Error(`${step}: timed out`);
}

// Never attach raw transport errors, response bodies, or command output to TAP.
async function safe(step, run) {
  try { return await run(); } catch { throw new Error(`${step} failed`); }
}
const docker = (step, ...args) => safe(step, () => promisify(execFile)('docker', args, {timeout: 75000}));
async function fixtureContainer() {
  check(/^rizzforge-a03-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(name), 'use the disposable A03 runner');
  const {stdout} = await docker('inspect A03 fixture', 'inspect', '--type', 'container', '--format',
    '{{.Id}}\n{{json .Mounts}}\n{{json .NetworkSettings.Ports}}', name);
  const [id, mounts, ports] = stdout.trim().split('\n');
  const data = JSON.parse(mounts).find(m => m.Destination === '/data');
  const binding = JSON.parse(ports)?.['7410/tcp'];
  check(/^[a-f0-9]{64}$/.test(id) && data?.Type === 'volume' && data.Name === name && binding?.length === 1 &&
    binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === new URL(origin).port, 'expected A03 volume and loopback binding');
  return id;
}

async function installSession(context, reply) {
  const value = /^rizzforge_session=([A-Za-z0-9_-]{43});/.exec(reply.headers.getSetCookie()[0])?.[1];
  check(value, 'expected browser session cookie');
  await safe('install test session', () => context.addCookies([{name: 'rizzforge_session', value, url: origin, httpOnly: true, sameSite: 'Strict'}]));
}

async function draftRound(t, a, b, bobContext, draft, owner, peer, container, rememberBody) {
  await Promise.all([ready(a), ready(b)]);
  // Observe native focus and Chromium AX roles/names; this is not a screen reader run.
  await a.bringToFront();
  await a.keyboard.press('Tab');
  check((await a.locator(':focus').textContent()) === 'Back to Studio', 'first draft tab stop is Back to Studio');
  await a.keyboard.press('Tab');
  check(await draftText(a).evaluate(el => el === document.activeElement), 'second draft tab stop is the text editor');
  const cdp = await a.context().newCDPSession(a);
  const {nodes} = await cdp.send('Accessibility.getFullAXTree');
  check(nodes.some(n => n.role?.value === 'textbox' && n.name?.value === 'Draft text') &&
    nodes.some(n => n.role?.value === 'status' && n.properties?.some(p => p.name === 'live' && p.value.value === 'polite')),
  'draft Chromium AX tree exposes the labeled textbox and polite status');
  await cdp.detach();

  const read = actor => actor.expect('read draft sequence', 200, draft);
  check((await read(owner)).sequence === 0, 'fixture draft must start empty');
  const order = [];
  const release = Promise.withResolvers();
  t.after(() => release.resolve());
  let routeError = false, ownerAck, peerAck, peerPost, ownerPosts = 0, peerPosts = 0;
  const routePost = (page, actor, run) => page.route(origin + draft, async route => {
    const req = route.request();
    try {
      if (req.method() !== 'POST') return await route.continue();
      order.push(`${actor} issued`);
      rememberBody(req.postData());
      await run(route, req);
    } catch {
      routeError = true;
      await route.abort().catch(() => {});
    }
  });
  await routePost(a, 'owner', async route => {
    ownerPosts++;
    await release.promise;
    const response = await route.fetch({maxRedirects: 0, timeout: 4000});
    if (!response.ok()) throw Error();
    ownerAck = await response.json();
    order.push('owner committed');
    await route.fulfill({response});
  });
  await routePost(b, 'peer', async (route, req) => {
    peerPosts++;
    peerPost = {key: req.headers()['idempotency-key'], body: req.postDataJSON()};
    if (!peerPost.key || JSON.stringify(peerPost.body) !== req.postData()) throw Error();
    const response = await route.fetch({maxRedirects: 0, timeout: 4000});
    if (!response.ok()) throw Error();
    peerAck = await response.json();
    order.push('peer committed');
    await route.fulfill({response});
  });

  // Hold the earlier browser request before it reaches HTTP. The later peer
  // request is generated offline and committed first after the peer reconnects.
  await bobContext.setOffline(true);
  await a.keyboard.insertText(`${sourceText}\n`);
  await until('hold owner POST', () => ownerPosts === 1);
  try {
    await b.bringToFront();
    await draftText(b).focus();
    await b.keyboard.insertText(`${objectionText}\n`);
    await until('offline edit status', async () => (await status(b)).includes('Connection interrupted'));
    check((await draftText(b).inputValue()) === `${objectionText}\n`, 'offline peer must not have seen the first edit');
    await bobContext.setOffline(false);
    await until('later POST commits ahead of the held POST', () => peerAck || routeError);
    check(peerAck?.sequence === 1 && peerAck.duplicate === false && !routeError, 'peer durable acknowledgement must precede owner');
  } finally { release.resolve(); }

  await until('earlier POST commits second', () => ownerAck || routeError);
  check(ownerAck?.sequence === 2 && ownerAck.duplicate === false && !routeError, 'owner durable acknowledgement must be second');
  check(isDeepStrictEqual(order, ['owner issued', 'peer issued', 'peer committed', 'owner committed']), 'observed reversed browser POST delivery');
  const exactReplay = await peer.expect('duplicate POST with original key', 200, draft, peerPost.body, {key: peerPost.key});
  const freshReplay = await peer.expect('duplicate POST with a fresh key', 200, draft, peerPost.body);
  check(isDeepStrictEqual(exactReplay, peerAck) && freshReplay.sequence === 1 && freshReplay.duplicate === true,
    'receipt replay and content duplicate must not append to the log');
  let merged;
  async function converge() {
    await Promise.all([ready(a), ready(b)]);
    await until('both browsers converge on both edits', async () => {
      const [x, y] = await Promise.all([draftText(a).inputValue(), draftText(b).inputValue()]);
      if (x !== y || !isDeepStrictEqual(x.trimEnd().split('\n').sort(), [sourceText, objectionText].sort())) return false;
      if (merged !== undefined) check(x === merged, 'restarted clients must match the acknowledged document');
      merged = x;
      return true;
    });
  }
  await converge();
  check(ownerPosts === 1 && peerPosts === 1 && (await read(owner)).sequence === 2, 'only two distinct updates can commit');
  await docker('restart after acknowledged writes', 'restart', '--time', '60', container);
  await until('restarted entrypoint readiness', async () => (await fetch(`${origin}/readyz`, {signal: AbortSignal.timeout(2000)}).catch(() => null))?.ok, 20000);
  await Promise.all([a.reload(), b.reload()]);
  await converge();
  const restartReplay = await peer.expect('replay durable receipt after restart', 200, draft, peerPost.body, {key: peerPost.key});
  check(isDeepStrictEqual(restartReplay, peerAck) && (await read(peer)).sequence === 2 && ownerPosts === 1 && peerPosts === 1,
    'both draft updates and the original receipt survived restart without browser resends');
  return peerPost;
}

async function graphRound(page, owner, base, baseline, approve, compile, snapshot) {
  const view = () => owner.expect('read graph state', 200, `${base}/view`);
  const initialManifest = await compile();
  check(isDeepStrictEqual(initialManifest.waves.map(wave => [...wave.packages].sort()), [['guide', 'marker'], ['pilot']]),
    'prerequisite marker must precede pilot in the baseline compiler result');
  await page.goto(`${origin}/#studio`);
  await page.getByRole('link', {name: 'Edit graph', exact: true}).click();
  await until('graph editor loads', async () => (await status(page)).startsWith('Loaded graph revision'));
  const relation = page.getByLabel('Relation', {exact: true});
  const from = page.getByLabel('Source artifact', {exact: true});
  const to = page.getByLabel('Target artifact', {exact: true});
  const add = page.getByRole('button', {name: 'Preview link', exact: true});
  const choose = async (select, value) => {
    const index = await select.evaluate((el, v) => [...el.options].findIndex(o => o.value === v), value);
    check(index >= 0 && await select.evaluate(el => el === document.activeElement), `link option ${value} is available in the focused select`);
    await page.keyboard.press('Home');
    for (let i = 0; i < index; i++) await page.keyboard.press('ArrowDown');
    check((await select.inputValue()) === value, 'keyboard selected the intended link value');
    await page.keyboard.press('Tab');
  };
  const submit = async type => {
    await relation.focus();
    await choose(relation, type);
    await choose(from, 'marker');
    await choose(to, 'pilot');
    check(await add.evaluate(el => el === document.activeElement), 'link target tabs to Preview link');
    await page.keyboard.press('Enter');
    await page.getByRole('button', {name:'Submit proposal'}).focus();
    const response = page.waitForResponse(r => r.url() === origin + base + '/graph' && r.request().method() === 'POST');
    await page.keyboard.press('Enter');
    return response;
  };
  const decorated = await submit('decorative');
  check(decorated.status() === 201, 'decorative reverse edge is accepted');
  await until('graph editor reloads after save', async () => (await status(page)).startsWith('Saved at graph revision'));
  const decoration = (await view()).specification;
  check(decoration.digest !== baseline.digest && decoration.state === 'draft', 'decoration changes graph identity, not compiler semantics');
  check(isDeepStrictEqual(await snapshot(baseline.digest), baseline.snapshot), 'decorating draft cannot alter historical approved graph');
  const decoratedSpec = await approve(decoration);
  const decoratedSnapshot = await snapshot(decoratedSpec.digest);
  check(decoratedSnapshot.edges.some(e => e.type === 'decorative' && e.from === 'marker' && e.to === 'pilot'), 'approved snapshot includes decorative edge');
  const decoratedManifest = await compile();
  check(decoratedManifest.planDigest !== initialManifest.planDigest && decoratedManifest.compilerVersion === initialManifest.compilerVersion &&
    isDeepStrictEqual(decoratedManifest.waves, initialManifest.waves), 'decoration does not change wave order, membership or gates');

  const before = await view();
  const rejected = await submit('depends_on');
  check(rejected.status() === 422 && (await safe('read graph rejection', () => rejected.json())).code === 'dependency_cycle',
    'same endpoints as a dependency must fail with dependency_cycle');
  await page.getByRole('alert').filter({hasText:'would create a cycle'}).waitFor();
  check(isDeepStrictEqual(await view(), before), 'rejected dependency leaves project state and watermark unchanged');
  check(isDeepStrictEqual(await snapshot(decoratedSpec.digest), decoratedSnapshot) &&
    isDeepStrictEqual(await snapshot(baseline.digest), baseline.snapshot), 'rejection leaves both approved snapshots intact');
  check(isDeepStrictEqual(await compile(), decoratedManifest), 'compiler still uses the last approved graph');
}

async function isolateDraft(container, owner, peer, originalDraft, post) {
  // The shipped API cannot create a second project. Provision only its identity
  // row and re-scope the existing owner in the disposable DB. The app creates
  // its own normal artifact through /sample; no draft state is seeded by SQL.
  const foreign = 'a03_foreign';
  await docker('provision second project', 'exec', container, 'psql', '-Xq', '-v', 'ON_ERROR_STOP=1',
    '-h', '/run/rizzforge-pg', '-U', 'rizzforge_admin', '-d', 'rizzforge', '-c', `
      INSERT INTO identity_projects (id, workspace_id, name)
      SELECT '${foreign}', a.workspace_id, 'Synthetic alternate garden' FROM identity_actors a JOIN identity_installation i ON a.id=i.owner_id;
      UPDATE identity_actors SET project_id='${foreign}' WHERE id=(SELECT owner_id FROM identity_installation);
    `);
  const base = `/internal/projects/${foreign}`;
  const draft = `${base}/artifacts/field_note/draft`;
  await owner.expect('seed genuine second project with same artifact ID', 201, `${base}/sample`, {});
  check((await owner.expect('read foreign draft under its owner', 200, draft)).sequence === 0, 'second project draft starts empty');
  await peer.expect('deny cross-project draft read', 404, draft, undefined, {code: 'project_not_found'});
  await peer.expect('deny cross-project replay of otherwise valid update', 404, draft, post.body, {key: post.key, code: 'project_not_found'});
  await owner.expect('deny moved owner access to previous project', 404, originalDraft, undefined, {code: 'project_not_found'});
  check((await owner.expect('confirm denied write did not append', 200, draft)).sequence === 0 &&
    (await peer.expect('confirm original draft stayed intact', 200, originalDraft)).sequence === 2, 'neither draft changed after cross-project denial');
}

test('A03 workshop: reverse and duplicate authenticated edits; preserve dissent, source and approved graph', {timeout: 120000}, async t => {
  const clients = fixtureClients(origin);
  const {anonymous} = clients;
  const container = await fixtureContainer();
  const bodies = new Set();
  t.after(async () => {
    const {stdout, stderr} = await docker('inspect private server logs', 'logs', container);
    const logs = stdout + stderr;
    clients.assertNoSecrets(logs);
    check(![sourceText, objectionText, ...bodies].some(body => body && logs.includes(body)), 'draft/workshop body leaked to server logs');
  });
  const setup = await docker('read fixture setup token', 'exec', container, 'cat', '/data/setup-token');
  const setupReply = await anonymous.send('setup local garden', '/internal/setup', {
    setupSecret: clients.remember(setup.stdout.trim()), displayName: 'Synthetic owner', projectName: 'Synthetic garden',
  });
  const {actor: me} = expectReply(setupReply, 201, 'setup local garden');
  const owner = clients.human(setupReply);
  const {instanceFingerprint} = await anonymous.expect('read local enrollment protocol', 200, '/enroll/v1/protocol');
  let peerReply;
  const {client: peer, me: contributor} = await enrollDevice({...clients, human: reply => {
    peerReply = reply;
    return clients.human(reply);
  }}, owner, instanceFingerprint, {role: 'contributor', purpose: 'human_device', displayName: 'Synthetic contributor'});
  check(me.actorId !== contributor.actorId && me.deviceId !== contributor.deviceId && me.workspaceId === contributor.workspaceId,
    'two distinct authenticated human principals in the same workspace');

  const base = `/internal/projects/${me.projectId}`, api = `/api/v1/projects/${me.projectId}`;
  const view = () => owner.expect('read Studio view', 200, `${base}/view`);
  const snapshot = digest => owner.expect('read immutable snapshot', 200, `${base}/snapshots/${digest}`);
  const approve = spec => owner.expect('approve visible graph revision', 201, `${api}/specifications/brief/approve`, {
    expectedRevision: spec.revision, snapshotDigest: spec.digest,
  });
  const compile = () => owner.expect('compile approved graph', 201, `${base}/plan`, {});
  await owner.expect('seed garden workshop', 201, `${base}/sample`, {});
  const source = await peer.expect('record attributed workshop source', 201, `${base}/notes`, {
    expectedRevision: (await view()).revision, title: 'Dusk glare field observation', text: sourceText,
  });
  const objection = await peer.expect('file objection with evidence', 201, `${api}/decisions`, {
    kind: 'product', title: 'Workshop objection to glossy finish', context: objectionText, ownerRole: 'owner',
    affected: [{id: 'marker', type: 'artifact', revision: 1}], blockingCardIds: [], evidenceIds: [source.id],
    options: [{id: 'matte', label: 'Prefer matte', consequence: 'Shorter sightline.'},
      {id: 'trial', label: 'Compare finishes', consequence: 'Requires a wildlife observation at dusk.'}],
  });
  const proposal = await peer.expect('propose a source-linked requirement', 201, `${base}/propose`, {
    artifactId: source.id, expectedRevision: (await view()).revision,
  });
  await owner.expect('review and apply the proposal', 201, `${api}/proposals/${proposal.id}/apply`, {
    expectedRevision: proposal.revision, baseRevisions: proposal.baseRevisions,
  });
  const baseline = await approve((await view()).specification);
  baseline.snapshot = await snapshot(baseline.digest);
  const beforeDraft = await view();

  const browser = await safe('launch Chromium', () => chromium.launch({executablePath, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage']}));
  t.after(() => browser.close());
  const [alice, bob] = await Promise.all([browser.newContext(), browser.newContext()]);
  await Promise.all([installSession(alice, setupReply), installSession(bob, peerReply)]);
  const [a, b] = await Promise.all([alice.newPage(), bob.newPage()]);
  let pageErrors = 0;
  for (const page of [a, b]) page.on('pageerror', () => pageErrors++);
  await Promise.all([a, b].map(async page => {
    await page.goto(`${origin}/#studio/field_note`);
    await page.getByRole('link', {name: 'Collaborative draft', exact: true}).click();
  }));
  const draft = `${base}/artifacts/field_note/draft`;
  const post = await draftRound(t, a, b, bob, draft, owner, peer, container, body => bodies.add(body));

  const resumed = await view();
  check(isDeepStrictEqual(resumed.specification, beforeDraft.specification) && isDeepStrictEqual(resumed.artifacts, beforeDraft.artifacts) &&
    isDeepStrictEqual(resumed.edges, beforeDraft.edges) && isDeepStrictEqual(await snapshot(baseline.digest), baseline.snapshot),
    'draft collaboration did not change semantic artifacts, edges or approval');
  const accepted = resumed.proposals.find(p => p.id === proposal.id);
  const derived = resumed.artifacts.find(a => a.type === 'requirement' && a.provenanceIds.includes(source.id));
  const persisted = resumed.artifacts.find(a => a.id === source.id);
  check(accepted?.state === 'accepted' && accepted.sourceIds.includes(source.id) && derived &&
    resumed.edges.some(e => e.type === 'derived_from' && e.from === derived.id && e.to === source.id) &&
    persisted?.content.author === contributor.actorId && persisted.content.text === sourceText, 'reviewed requirement retains its authored source and provenance');
  const inbox = await owner.expect('recover decision inbox', 200, `${base}/decision-inbox`);
  const dissent = inbox.groups.flatMap(g => g.items).find(item => item.decision.id === objection.id);
  check(dissent?.decision.state === 'open' && dissent.sourceActorId === contributor.actorId && dissent.decision.request.context === objectionText &&
    isDeepStrictEqual(dissent.decision.request.evidenceIds, [source.id]), 'unresolved dissent retains its actor, text and source evidence');
  const briefing = await peer.expect('read post-restart project briefing', 200, `${api}/briefing?kind=project`);
  check(briefing.artifactIds.includes(source.id) && briefing.markdown.includes(derived.title), 'briefing references the surviving work and source');

  await b.close();
  await graphRound(a, owner, base, baseline, approve, compile, snapshot);
  await a.close();
  check(pageErrors === 0, 'no uncaught browser exceptions');
  await isolateDraft(container, owner, peer, draft, post);
});
