import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import path from 'node:path';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require = createRequire(new URL('../../apps/studio-client/package.json', import.meta.url));
const entry = fileURLToPath(new URL('../../apps/studio-client/semantic-tools.jsx', import.meta.url));
const env = process.env;
const harness = `import {mount} from '/semantic-tools.js';
const actor = {actorId:'facilitator', actorType:'human', deviceId:'device', workspaceId:'team', projectId:'project', role:'director', displayName:'Synthetic facilitator', scopes:['workspace:read','plan:edit','proposal:apply']};
const record = (id, type, content = {}, provenanceIds = []) => ({id, type, revision:2, title:id.toUpperCase(), content:{text:'Existing '+id,...content}, provenanceIds});
const meta = {priority:17,verification:'Run checks',handoff:'Share results',ownedPaths:['src/ui/'],resources:['fixtures/ui.json'],capabilities:['browser'],effortMinutes:55,gate:'review',requirements:['req'],acceptance:['check']};
window.model = {project:{id:'project'}, authority:{actorId:'facilitator',canEditGraph:true,canApplyProposal:true}, revision:12,
  artifacts:[record('note','note'),record('req','requirement',{},['note']),record('check','acceptance'),record('work','work_package',{work:meta,traceFromEdges:true})],
  edges:[{type:'derived_from',from:'req',to:'note'},{type:'implements',from:'work',to:'req'},{type:'verifies',from:'check',to:'req'}]};
window.projection = {version:1, projectId:'project', workspaceId:'team', revision:4, graphRevision:12, history:[], capabilities:{edit:true,facilitate:true}};
window.posts = []; window.gets = []; window.notify = () => {};
const bridge = {actor, model:() => window.model, subscribe(fn) { window.notify = fn; return () => {window.notify = () => {};}; },
  async request(suffix, body) {
    if (suffix === 'canvas') return window.delay ? new Promise(resolve => gets.push(resolve)) : structuredClone(projection);
    if (suffix !== 'canvas/command') throw Error('Unexpected suffix');
    posts.push(body);
    if (window.conflict || body.expectedRevision !== projection.revision || body.command.action.expectedRevision !== model.revision)
      throw Object.assign(Error('Conflict'),{status:409});
    projection.history.push({id:'receipt-'+ ++projection.revision,actorId:actor.actorId,via:body.via,kind:'proposeGraph'});
    return structuredClone(projection);
  }};
window.openIsland = via => { window.island?.destroy(); window.island = mount(document.querySelector('#tools'), bridge, via); };
openIsland();`;

test('semantic composer: all typed actions, exact previews, facilitator consent and revision fences', {
  skip: !env.SEMANTIC_PLAYWRIGHT && 'Set SEMANTIC_PLAYWRIGHT to installed playwright-core entry path',
}, async t => {
  const {build} = require(env.SEMANTIC_ESBUILD || 'esbuild');
  const {outputFiles} = await build({entryPoints:[entry],bundle:true,format:'esm',write:false,outdir:'dist',target:'es2022'});
  const files = new Map([['/', ['text/html', '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/semantic-tools.css"><article>Pi reply: create a requirement</article><main id="tools"></main><script type="module" src="/harness.js"></script>']],
    ['/harness.js', ['text/javascript', harness]],
    ...outputFiles.map(f => [`/${path.basename(f.path)}`, [f.path.endsWith('.css') ? 'text/css' : 'text/javascript', f.contents]])]);
  const server = createServer((req, res) => {
    const file = files.get(req.url);
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, {'Content-Type':file[0],'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'"}).end(file[1]);
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const {chromium} = require(env.SEMANTIC_PLAYWRIGHT);
  const browser = await chromium.launch({executablePath:env.SEMANTIC_CHROMIUM});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(5000);
  const errors = [], outside = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (!req.url().startsWith(origin)) outside.push(req.url()); });
  await page.goto(origin);
  const status = page.getByRole('status');
  const pick = page.getByLabel('Semantic action');
  const confirm = page.getByRole('button', {name:'Confirm and stage proposal'});
  const preview = page.getByRole('button', {name:'Preview semantic proposal'});
  const cancel = page.getByRole('button', {name:'Cancel preview'});
  const text = (label, value) => page.getByLabel(label, {exact:true}).fill(value);
  const exact = () => page.getByLabel('Exact semantic request body').textContent().then(JSON.parse);
  const changes = () => page.getByLabel('Before and after graph changes').textContent().then(JSON.parse);
  const count = () => page.evaluate(() => posts.length);
  const initialGraph = await page.evaluate(() => model);
  assert.equal(await count(), 0);

  const work = {priority:2,verification:'Check the form',handoff:'Write a summary',ownedPaths:['src/form/','docs/form.md'],
    resources:['fixture/form.json'],capabilities:['browser','filesystem'],effortMinutes:35,gate:'review'};
  const workFields = async () => {
    for (const [label, value] of Object.entries({'Priority (0–9999)':'2',Verification:work.verification,Handoff:work.handoff,
      'Owned paths (one per line)':work.ownedPaths.join('\n'),'Resources (one per line)':work.resources.join('\n'),
      'Capabilities (one per line)':work.capabilities.join('\n'),'Effort in minutes (optional)':'35','Gate ID (optional)':'review'})) await text(label, value);
  };
  let canvasRevision = 4;
  async function submit(expected, via = 'pi') {
    assert.deepEqual(await exact(), {expectedRevision:canvasRevision++,via,command:{kind:'proposeGraph',action:{expectedRevision:12,...expected}}});
    const snapshot = await exact();
    await confirm.press('Enter');
    await status.getByText('Proposal staged.', {exact:false}).waitFor();
    assert.deepEqual(await page.evaluate(() => posts.at(-1)), snapshot);
    assert.deepEqual(await page.evaluate(() => model), initialGraph);
  }
  for (const type of ['note','requirement','acceptance','work_package']) {
    await page.getByLabel('Artifact type', {exact:true}).selectOption(type);
    await text('Title', ` ${type} title `);
    await text('Text', ' Draft text <example> ');
    if (type === 'work_package') await workFields();
    await preview.click();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Review exact graph changes');
    const {before, after} = await changes();
    assert.equal(before, null);
    assert.equal(after.id, null);
    assert.equal(after.text, 'Draft text <example>');
    assert.equal(await count(), canvasRevision - 4);
    await submit({action:'createArtifact',type,title:`${type} title`,text:'Draft text <example>',...(type === 'work_package' ? {work} : {})});
  }
  await pick.selectOption('updateArtifact');
  for (const artifactId of ['note','req','check','work']) {
    await page.getByLabel('Artifact to update').selectOption(artifactId);
    assert.equal(await page.getByLabel('Title', {exact:true}).inputValue(), artifactId.toUpperCase());
    await text('Title', `Updated ${artifactId}`);
    if (artifactId === 'work') {
      assert.equal(await page.getByLabel('Effort in minutes (optional)').inputValue(), '55');
      await workFields();
    }
    await preview.click();
    const diff = await changes();
    assert.equal(diff.before.id, artifactId);
    assert.equal(diff.after.revision, 3);
    if (artifactId === 'work') assert.deepEqual(diff.after.work, {...work, requirements:['req'], acceptance:['check']});
    await submit({action:'updateArtifact',artifactId,title:`Updated ${artifactId}`,text:`Existing ${artifactId}`,
      ...(artifactId === 'work' ? {work} : {})});
  }

  await page.evaluate(() => openIsland('human'));
  await pick.selectOption('addEdge');
  await page.getByLabel('Relationship type').selectOption('decorative');
  await page.getByLabel('Source artifact', {exact:false}).selectOption('note');
  await page.getByLabel('Target artifact', {exact:false}).selectOption('work');
  await preview.click();
  await cancel.click();
  assert.equal(await count(), 8);
  await preview.click();
  await submit({action:'addEdge',type:'decorative',from:'note',to:'work'}, 'human');

  await pick.selectOption('removeEdge');
  await page.getByLabel('Relationship to remove').selectOption('2');
  await preview.click();
  const diff = await changes();
  assert.deepEqual(diff.before.edge, {type:'verifies',from:'check',to:'req'});
  assert.deepEqual(diff.after.artifacts, [{id:'work',revision:3,requirements:['req'],acceptance:[]}]);
  await page.getByText('WORK · Work package · work · revision 2').waitFor();
  await submit({action:'removeEdge',type:'verifies',from:'check',to:'req'}, 'human');

  await preview.click();
  await page.evaluate(() => { window.delay = true; notify(); notify(); });
  assert.equal(await confirm.isDisabled(), true);
  await page.evaluate(() => {
    projection.revision++;
    gets[1](structuredClone(projection));
    gets[0]({...projection, revision: projection.revision - 1});
    window.delay = false;
  });
  await status.getByText('Preview discarded', {exact:false}).waitFor();
  assert.equal(await count(), 10);
  await preview.click();
  assert.equal((await exact()).expectedRevision, canvasRevision + 1);
  await page.evaluate(() => { model.revision++; projection.graphRevision++; });
  await confirm.click();
  assert.equal(await count(), 10);
  await status.getByText('Preview discarded', {exact:false}).waitFor();
  await page.getByRole('button', {name:'Refresh proposal tools'}).click();
  await page.getByLabel('Relationship to remove').selectOption('0');
  await preview.click();
  assert.deepEqual((await changes()).after.artifacts, [{id:'req',revision:3,provenanceIds:[]}]);
  await page.evaluate(() => { window.conflict = true; });
  await confirm.click();
  await status.getByText('Nothing was retried.', {exact:false}).waitFor();
  assert.equal(await count(), 11);
  assert.equal(await preview.isDisabled(), true);
  await page.evaluate(() => { projection.capabilities.facilitate = false; notify(); });
  assert.equal(await preview.isDisabled(), true);
  assert.equal(await confirm.count(), 0);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
});
