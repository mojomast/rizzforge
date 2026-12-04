import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createRequire} from 'node:module';
import {mkdtemp} from 'node:fs/promises';
import {join} from 'node:path';
import {isDeepStrictEqual, promisify} from 'node:util';
import test from 'node:test';
import {check, expectReply, fixtureClients, enrollDevice} from '../e2e/device-helper.mjs';

const docker = promisify(execFile);
const {RIZZFORGE_ORIGIN: origin, RIZZFORGE_TEST_CONTAINER: name, SEMANTIC_PLAYWRIGHT, SEMANTIC_CHROMIUM} = process.env;
const responseTo = (page, path) => page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === 'POST');

test('shipped semantic parity: chat and map stage; Studio reviews and applies; permissions and CAS', {timeout: 180000}, async t => {
  check(/^rizzforge-semantic-[a-f0-9-]{36}$/.test(name), 'use the disposable shipped runner');
  const {stdout} = await docker('docker', ['inspect', '--type', 'container', '--format', '{{.Id}}\n{{json .Mounts}}\n{{json .NetworkSettings.Ports}}', name]);
  const [id, mounts, ports] = stdout.trim().split('\n');
  const data = JSON.parse(mounts).find(m => m.Destination === '/data');
  const binding = JSON.parse(ports)['7410/tcp'];
  check(/^[a-f0-9]{64}$/.test(id) && data?.Type === 'volume' && data.Name === name && binding?.length === 1 &&
    binding[0].HostIp === '127.0.0.1' && binding[0].HostPort === new URL(origin).port, 'dedicated local container');
  const clients = fixtureClients(origin);
  const token = await docker('docker', ['exec', id, 'cat', '/data/setup-token']).catch(() => { throw Error('Unable to read local setup material'); });
  const setup = await clients.anonymous.send('setup', '/internal/setup', {setupSecret: clients.remember(token.stdout.trim()),
    displayName:'Synthetic facilitator', projectName:'Synthetic semantic proof'});
  const {actor} = expectReply(setup, 201, 'setup');
  const owner = clients.human(setup);
  const base = `/internal/projects/${actor.projectId}`;
  const api = `/api/v1/projects/${actor.projectId}`;
  const view = () => owner.expect('view', 200, `${base}/view`);
  const canvas = () => owner.expect('canvas', 200, `${base}/canvas`);
  const protocol = await clients.anonymous.expect('enrollment protocol', 200, '/enroll/v1/protocol');
  const {client: contributor} = await enrollDevice(clients, owner, protocol.instanceFingerprint,
    {role:'contributor', purpose:'human_device', displayName:'Synthetic contributor'});
  const {client: observer} = await enrollDevice(clients, owner, protocol.instanceFingerprint,
    {role:'observer', purpose:'human_device', displayName:'Synthetic observer'});

  await owner.expect('seed synthetic graph', 201, `${base}/sample`, {});
  const {specification} = await view();
  const approved = await owner.expect('approve baseline', 201, `${api}/specifications/brief/approve`,
    {expectedRevision:specification.revision, snapshotDigest:specification.digest});
  const readApproved = async () => {
    const response = await owner.request('approved snapshot', `${base}/snapshots/${approved.digest}`);
    assert.equal(response.status, 200);
    return response.text();
  };
  const baseline = await readApproved();
  const verifyApproved = async () => {
    check((await canvas()).approvedDigest === approved.digest, 'approved digest unchanged');
    check((await readApproved()) === baseline, 'approved snapshot bytes unchanged');
  };

  const {chromium} = createRequire(import.meta.url)(SEMANTIC_PLAYWRIGHT);
  const headed = process.env.RIZZFORGE_HEADED === '1';
  const browser = await chromium.launch({executablePath:SEMANTIC_CHROMIUM, headless:!headed, args:['--no-sandbox','--disable-dev-shm-usage']});
  t.after(() => browser.close());
  const cookie = /^rizzforge_session=([A-Za-z0-9_-]{43});/.exec(setup.headers.getSetCookie()[0])?.[1];
  check(cookie, 'local facilitator session cookie');
  const context = await browser.newContext({viewport:{width:1440,height:1000}});
  await context.addCookies([{name:'rizzforge_session',value:cookie,url:origin,httpOnly:true,sameSite:'Strict'}]);
  const page = await context.newPage();
  if (headed) await page.bringToFront();
  page.setDefaultTimeout(12000);
  const captures = process.env.SEMANTIC_CAPTURE === '1' ? await mkdtemp(join(process.env.TMPDIR, 'semantic-proof-')) : null;
  const capture = async (name, locator) => {
    if (captures) await locator.screenshot({path:join(captures, `${name}.png`), animations:'disabled'});
  };
  const problems = [];
  const posts = [];
  page.on('pageerror', () => problems.push('page error'));
  page.on('request', r => {
    if (!r.url().startsWith(`${origin}/`)) problems.push('off-origin request');
    if (r.method() === 'POST') posts.push(new URL(r.url()).pathname);
  });
  const tool = page.getByRole('region', {name:'Deterministic single graph edit proposal'});
  const preview = tool.getByRole('button', {name:'Preview semantic proposal'});
  const confirm = tool.getByRole('button', {name:'Confirm and stage proposal'});
  const pick = tool.getByLabel('Semantic action');
  const act = title => tool.getByLabel(title, {exact:true});
  const body = () => tool.getByLabel('Exact semantic request body').textContent().then(JSON.parse);
  const changes = () => tool.getByLabel('Before and after graph changes').textContent().then(JSON.parse);
  async function open(via) {
    await page.goto(`${origin}/#${via === 'pi' ? 'chat' : 'map'}`);
    if (headed) assert.ok(await page.evaluate(() => !document.hidden && document.hasFocus()), 'foreground Chromium page');
    const summary = page.locator('summary').getByText('Single graph edit proposal (no model)', {exact:true});
    await summary.waitFor();
    if (!(await summary.evaluate(node => node.closest('details').open))) await summary.click();
    await tool.getByRole('heading', {name:'Propose one graph edit'}).waitFor();
    await tool.getByLabel('Semantic action').waitFor();
  }

  async function stage(via, action, before, expectedSources = []) {
    const p = await canvas();
    const exact = await body();
    assert.deepEqual(exact, {expectedRevision:p.revision, via, command:{kind:'proposeGraph', action:{expectedRevision:before.revision,...action}}});
    check((await view()).proposals.length === before.proposals.length, 'preview writes no proposal');
    if (expectedSources.length) await tool.getByRole('heading', {name:'Source references'}).waitFor();
    const sent = responseTo(page, `${base}/canvas/command`);
    const writeCount = posts.length;
    await confirm.click();
    const reply = await sent;
    assert.equal(reply.status(), 200, 'shipped canvas command succeeds');
    assert.deepEqual(reply.request().postDataJSON(), exact, 'HTTP action equals the reviewed request');
    await tool.getByText('Proposal staged. No graph changes were applied;', {exact:false}).waitFor();
    assert.deepEqual(posts.slice(writeCount), [`${base}/canvas/command`]);
    const after = await view();
    check(after.revision === before.revision && isDeepStrictEqual(after.artifacts, before.artifacts) &&
      isDeepStrictEqual(after.edges, before.edges), 'staging leaves draft graph untouched');
    const proposal = after.proposals.find(row => !before.proposals.some(old => old.id === row.id));
    check(after.proposals.length === before.proposals.length + 1 && proposal?.state === 'open', 'single new open proposal');
    assert.deepEqual(proposal.baseRevisions, [{id:'brief',revision:before.revision}]);
    assert.deepEqual(proposal.sourceIds.slice().sort(), expectedSources.slice().sort());
    assert.deepEqual(proposal.changes[0].action, exact.command.action);
    const newCanvas = await reply.json();
    check(newCanvas.history.some(row => row.kind === 'proposeGraph' && row.actorId === actor.actorId && row.via === via && !row.undoable &&
      !p.history.some(old => old.id === row.id)), 'new history records actual human and chosen attribution');
    await verifyApproved();
    return proposal;
  }

  async function apply(proposal) {
    await page.goto(`${origin}/#studio`);
    const card = page.locator(`[data-pi-proposal-id="${proposal.id}"]`);
    await card.getByRole('heading', {name:'Review graph operation'}).waitFor();
    await card.getByText('Exact proposed change', {exact:true}).click();
    const reviewed = JSON.parse(await card.locator('pre').textContent());
    check(isDeepStrictEqual(reviewed, proposal.changes[0]), 'Studio shows exact persisted server operation and diff');
    if (reviewed.action.action === 'updateArtifact' && reviewed.action.title === 'Synthetic chat package revised')
      await capture('studio-review', card);
    const path = `${api}/proposals/${proposal.id}/apply`;
    const before = posts.length;
    await card.getByRole('button', {name:'Apply proposal'}).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Approval remains a separate action.', {exact:false}).waitFor();
    assert.equal(posts.length, before, 'opening apply confirmation sends nothing');
    const pending = responseTo(page, path);
    await dialog.getByRole('button', {name:'Apply proposal'}).click();
    const response = await pending;
    assert.equal(response.status(), 201, 'Studio apply status');
    assert.deepEqual(response.request().postDataJSON(), {expectedRevision:proposal.revision,baseRevisions:proposal.baseRevisions});
    check((await response.json()).state === 'accepted', 'apply accepts proposal');
    await verifyApproved();
    return view();
  }

  const work = {priority:31,verification:'Check synthetic form',handoff:'Summarize fixture',ownedPaths:['src/panel/'],
    resources:['fixtures/panel.json'],capabilities:['browser'],effortMinutes:48,gate:'review'};
  const fill = async (title, text, meta) => {
    for (const [key,value] of Object.entries({'Title':title, 'Text':text, 'Priority (0–9999)':String(meta.priority),
      Verification:meta.verification, Handoff:meta.handoff, 'Owned paths (one per line)':meta.ownedPaths.join('\n'),
      'Resources (one per line)':meta.resources.join('\n'), 'Capabilities (one per line)':meta.capabilities.join('\n'),
      'Effort in minutes (optional)':String(meta.effortMinutes ?? ''), 'Gate ID (optional)':meta.gate ?? ''})) await act(key).fill(value);
  };
  async function workPackage(via, title) {
    const text = 'Synthetic work body';
    await open(via);
    await act('Artifact type').selectOption('work_package');
    await fill(title, text, work);
    const before = await view();
    await preview.click();
    const proposedDiff = await changes();
    assert.deepEqual(proposedDiff.after.work, {...work,requirements:[],acceptance:[]});
    if (via === 'pi') {
      const count = posts.length;
      await tool.getByRole('button', {name:'Cancel preview'}).click();
      assert.equal(posts.length, count, 'cancel does not send');
      await preview.click();
    }
    const created = await stage(via, {action:'createArtifact',type:'work_package',title,text,work}, before);
    const next = await apply(created);
    const artifact = next.artifacts.find(a => a.title === title);
    check(artifact?.type === 'work_package' && artifact.revision === 1, 'new work package applied');
    assert.deepEqual(artifact.content.work, proposedDiff.after.work);
    const updated = {...work, priority:3, verification:'Recheck the fixture', handoff:'Pass back the synthetic report',
      ownedPaths:['src/revised/'], resources:['fixtures/revised.json'], capabilities:['local'], effortMinutes:null, gate:null};
    await open(via);
    await pick.selectOption('updateArtifact');
    await act('Artifact to update').selectOption(artifact.id);
    assert.equal(await act('Verification').inputValue(), work.verification, 'existing metadata restored to form');
    await fill(`${title} revised`, `${text} revised`, updated);
    await preview.click();
    const diff = await changes();
    assert.deepEqual(diff.before.work, artifact.content.work);
    assert.deepEqual(diff.after.work, {...updated,requirements:[],acceptance:[]});
    if (via === 'pi') await capture('chat-work-preview', tool.locator('.semantic-result'));
    const change = await stage(via, {action:'updateArtifact',artifactId:artifact.id,title:`${title} revised`,text:`${text} revised`,work:updated}, next, [artifact.id]);
    const applied = await apply(change);
    const result = applied.artifacts.find(a => a.id === artifact.id);
    assert.equal(result.revision, 2);
    assert.deepEqual(result.content.work, diff.after.work);
    return result;
  }

  const first = await workPackage('pi', 'Synthetic chat package');
  const second = await workPackage('human', 'Synthetic map package');
  t.diagnostic('Chat and map each staged and separately applied create/update with all work metadata.');
  const edge = {type:'depends_on',from:first.id,to:second.id};
  const hasEdge = model => model.edges.some(e => isDeepStrictEqual(e, edge));
  async function selectAdd(from, to) {
    await pick.selectOption('addEdge');
    await act('Relationship type').selectOption('depends_on');
    await act('Source artifact (dependent for depends_on)').selectOption(from);
    await act('Target artifact (prerequisite for depends_on)').selectOption(to);
  }
  for (const via of ['pi','human']) {
    await open(via);
    await selectAdd(first.id, second.id);
    await preview.click();
    assert.deepEqual((await changes()).after.edge, edge);
    if (via === 'human') await capture('map-dependency-preview', tool.locator('.semantic-result'));
    const added = await stage(via, {action:'addEdge',...edge}, await view(), [first.id,second.id]);
    check(hasEdge(await apply(added)), 'Studio applied dependency add');
    if (via === 'pi') {
      await open(via);
      await selectAdd(second.id, first.id);
      const previous = posts.length;
      await preview.click();
      await tool.getByText('That relationship would create a dependency cycle.').waitFor();
      assert.equal(posts.length, previous, 'cyclic preview sends nothing');
      const current = await canvas();
      const cycle = {expectedRevision:current.revision, via, command:{kind:'proposeGraph',action:{action:'addEdge',
        expectedRevision:current.graphRevision,type:'depends_on',from:second.id,to:first.id}}};
      await owner.expect('server rejects cycle', 422, `${base}/canvas/command`, cycle, {code:'dependency_cycle'});
      for (const role of [contributor, observer]) {
        for (const attribution of ['pi', 'human']) {
          const permittedShape = {...cycle,via:attribution,command:{...cycle.command,action:{...cycle.command.action,type:'decorative'}}};
          await role.expect('nonfacilitator cannot stage', 403, `${base}/canvas/command`, permittedShape);
        }
      }
    }
    await open(via);
    await pick.selectOption('removeEdge');
    const relation = act('Relationship to remove');
    const option = relation.locator('option').filter({hasText:`${first.id} — depends_on → ${second.title}`});
    check(await option.count() === 1, 'exact existing dependency offered for removal');
    await relation.selectOption(await option.getAttribute('value'));
    await preview.click();
    assert.deepEqual((await changes()).before.edge, edge);
    const removed = await stage(via, {action:'removeEdge',...edge}, await view(), [first.id,second.id]);
    await contributor.expect('contributor cannot apply', 403, `${api}/proposals/${removed.id}/apply`,
      {expectedRevision:removed.revision,baseRevisions:removed.baseRevisions});
    check(!hasEdge(await apply(removed)), 'Studio applied dependency removal');
  }
  t.diagnostic('Both surfaces staged dependency add/removal; reverse dependency rejected locally and by server; nonfacilitators denied.');

  await open('pi');
  await selectAdd(first.id, second.id);
  await preview.click();
  const buffered = await body();
  let afterConcurrentEdit;
  // Gate only timing; the route forwards the original request untouched to the
  // production server after an independent, legitimate canvas write.
  await page.route(`**${base}/canvas/command`, async route => {
    try {
      await owner.expect('concurrent canvas edit', 200, `${base}/canvas/command`, {expectedRevision:buffered.expectedRevision,
        via:'human',command:{kind:'add',type:'note',text:'Synthetic race',x:3,y:5,width:160,height:96}});
      afterConcurrentEdit = {view:await view(), canvas:await canvas()};
      await route.continue();
    } catch { problems.push('race setup failed'); await route.abort(); }
  }, {times:1});
  const wait = responseTo(page, `${base}/canvas/command`);
  const beforePosts = posts.length;
  await confirm.click();
  const staleReply = await wait;
  assert.equal(staleReply.status(), 409, 'shipped stale stage rejected');
  assert.equal((await staleReply.json()).code, 'stale_revision');
  await tool.getByText('Proposal conflicted with a newer revision. Nothing was retried.', {exact:false}).waitFor();
  assert.deepEqual(posts.slice(beforePosts), [`${base}/canvas/command`]);
  assert.deepEqual(await view(), afterConcurrentEdit.view, 'rejected browser stage preserves the complete project view after the independent edit');
  assert.deepEqual(await canvas(), afterConcurrentEdit.canvas, 'rejected browser stage preserves the complete canvas view after the independent edit');
  await verifyApproved();

  await open('human');
  await selectAdd(first.id, second.id);
  await preview.click();
  const staleProposal = await stage('human', {action:'addEdge',...edge}, await view(), [first.id,second.id]);
  const graphRevision = (await view()).revision;
  await owner.expect('independent draft edit', 201, `${base}/graph`, {action:'createArtifact',expectedRevision:graphRevision,
    type:'note',title:'Synthetic intervening note',text:'Advance only the graph revision.'});
  const freshCanvas = await canvas();
  const beforeStale = await view();
  await owner.expect('stale graph fence with current canvas revision', 409, `${base}/canvas/command`,
    {expectedRevision:freshCanvas.revision,via:'human',command:{kind:'proposeGraph',action:{action:'addEdge',expectedRevision:graphRevision,...edge}}},
    {code:'stale_revision'});
  assert.deepEqual(await view(), beforeStale, 'stale stage leaves the complete project view unchanged');
  const beforeReviewPosts = posts.length;
  await page.goto(`${origin}/#studio`);
  const staleCard = page.locator(`[data-pi-proposal-id="${staleProposal.id}"]`);
  await staleCard.getByRole('heading', {name:'Review graph operation'}).waitFor({state:'visible'});
  await staleCard.getByText('A base revision changed. Reload the proposal queue and review the current draft.', {exact:true}).waitFor({state:'visible'});
  await staleCard.getByText('Exact proposed change', {exact:true}).click();
  assert.deepEqual(JSON.parse(await staleCard.locator('pre').innerText()), staleProposal.changes[0]);
  assert.equal(await staleCard.getByRole('button', {name:'Apply proposal'}).count(), 0, 'Studio offers no apply action once it knows the base is stale');
  assert.deepEqual(posts.slice(beforeReviewPosts), [], 'inspecting the stale proposal in Studio sent no POST');
  assert.deepEqual(await view(), beforeStale, 'opening the stale card preserves the complete project view');
  // A stale client can still send the exact reviewed body. Verify the server
  // fence separately instead of waiting for a control Studio intentionally omits.
  await owner.expect('apply stale proposal', 409, `${api}/proposals/${staleProposal.id}/apply`,
    {expectedRevision:staleProposal.revision,baseRevisions:staleProposal.baseRevisions}, {code:'stale_revision'});
  const afterStale = await view();
  assert.deepEqual(afterStale, beforeStale, 'stale apply leaves complete project view unchanged');
  assert.deepEqual(await canvas(), freshCanvas, 'stale stage and apply leave the complete canvas view unchanged');
  check(afterStale.proposals.find(p => p.id === staleProposal.id)?.state === 'open' && !hasEdge(afterStale), 'stale apply neither accepts nor changes draft');
  await verifyApproved();
  t.diagnostic('Stale stage and apply returned 409 stale_revision; Studio showed the stale base and made no POST. Project and canvas views, approved digest and snapshot bytes were unchanged.');
  if (captures) t.diagnostic(`Synthetic-only captures: ${captures}`);
  assert.deepEqual(problems, []);
});
