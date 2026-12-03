import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {fixtureClients, check} from '../e2e/device-helper.mjs';

const {RF_GO_NAME:name, RF_GO_ORIGIN:origin, CONTRIBUTOR_PLAYWRIGHT:playwright, CONTRIBUTOR_CHROMIUM:executablePath} = process.env;
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
function docker(args, input) {
  const r = spawnSync('docker', args, {input,encoding:'utf8',timeout:30000});
  check(r.status === 0, 'disposable fixture operation failed'); return r.stdout;
}

test('shipped browser: live synthetic plan, apply, approve and release without reload', {timeout:180000}, async t => {
  check(/^rizzforge-go-test-[a-f0-9-]{36}$/.test(name || '') && origin && playwright && executablePath, 'disposable fixture and Chromium required');
  for (const suffix of ['-sidecar','-worker']) assert.equal(JSON.parse(docker(['inspect',`${name}${suffix}`]))[0].HostConfig.NetworkMode,'none');
  assert.equal(JSON.parse(docker(['network','inspect',`${name}-net`]))[0].Internal,true);
  const clients = fixtureClients(origin);
  const token = clients.remember(execFileSync('docker',['exec',name,'cat','/data/setup-token'],{encoding:'utf8'}).trim());
  const setup = await clients.anonymous.send('setup','/internal/setup',{setupSecret:token,displayName:'Synthetic owner',projectName:'Synthetic night garden'});
  assert.equal(setup.status,201);
  const owner = clients.human(setup), {workspaceId,projectId,actorId} = setup.body.actor;
  const base=`/internal/projects/${projectId}`, pi=`${base}/pi`;
  const call=(label,status,path,body)=>owner.expect(label,status,path,body);
  const view=()=>call('view',200,`${base}/view`);
  await call('seed synthetic workspace',201,`${base}/sample`,{});
  let before = await view();
  const added = await call('create selected synthetic criterion',201,`${base}/graph`,{action:'createArtifact',expectedRevision:before.revision,
    type:'acceptance',title:'Synthetic dusk visibility',text:'A synthetic visitor sees the path after dusk.'});
  const criterion=added.artifact;
  let settings=await call('settings',200,`${pi}/settings`);
  settings=await call('save Go',200,`${pi}/profiles`,{expectedRevision:settings.revision,providerId:'opencode-go',modelId:'deepseek-v4.1-flash'});
  const profile=settings.profiles.find(p=>p.providerId==='opencode-go'); assert.ok(profile);
  settings=await call('check Go',200,`${pi}/profiles/${profile.id}/check`,{expectedRevision:settings.revision,profileRevision:profile.revision});
  settings=await call('select Go',200,`${pi}/selection`,{expectedRevision:settings.revision,mode:'go',profileId:profile.id,profileRevision:profile.revision});
  docker(['exec','-i',`${name}-sidecar`,'node','/opt/go-test/grant.mjs'],JSON.stringify({workspaceId,projectId,actorId,profileId:profile.id,profileRevision:profile.revision,configRevision:settings.revision}));
  before=await view();
  const cookie=setup.headers.getSetCookie()[0].split(';')[0].split('=')[1];
  const {chromium}=await import(pathToFileURL(playwright));
  const browser=await chromium.launch({executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']}); t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
  await context.addCookies([{name:'rizzforge_session',value:cookie,url:origin,httpOnly:true,sameSite:'Strict'}]);
  const page=await context.newPage(); page.setDefaultTimeout(20000);
  const errors=[], foreign=[]; let navigations=0;
  page.on('pageerror',()=>errors.push('page error'));
  page.on('request',request=>{if(request.isNavigationRequest() && request.frame()===page.mainFrame())navigations++;});
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():(foreign.push('foreign request'),r.abort()));
  const viewRequested=deferred(), releaseView=deferred(), releaseLegacy=deferred();
  let firstView=true, planReads=0, sends=0;
  await page.route(`${origin}${base}/view`,async r=>{
    if (firstView) {firstView=false;viewRequested.resolve();await releaseView.promise;}
    await r.continue();
  });
  await page.route(`${origin}${pi}/invocations`,async r=>{await releaseLegacy.promise;await r.continue();});
  page.on('request',r=>{
    if (r.url()===`${origin}${base}/conversation` && r.method()==='GET') planReads++;
    if (r.url()===`${origin}${base}/conversation/action` && r.method()==='POST') sends++;
  });
  t.after(()=>{releaseView.resolve();releaseLegacy.resolve();});
  const response=(suffix,method='POST')=>page.waitForResponse(r=>new URL(r.url()).origin===origin && new URL(r.url()).pathname.endsWith(suffix) && r.request().method()===method);
  async function clickPost(suffix, fn, expected=200) {const wait=response(suffix); await fn(); const r=await wait; assert.equal(r.status(),expected,`${suffix} HTTP status`); return r.json();}
  async function noDialogs() {assert.equal(await page.locator('dialog[open], [role=dialog]:visible').count(),0,'no stacked dialogs');}
  await page.goto(`${origin}/#studio`);
  await viewRequested.promise;
  assert.equal(planReads,0,'no status read before the initial projection');
  releaseView.resolve();
  const form=page.getByRole('form',{name:'Plan with OpenCode Go (live)'});
  await form.getByText(/sends a fixed planning instruction and short excerpts/).waitFor();
  const planning=page.locator('#pi-planning-status');
  await form.getByRole('button',{name:'Send to OpenCode Go'}).click({trial:true});
  assert.equal(sends,0,'status initialization is read-only');
  await form.getByLabel('Requirement').selectOption('quiet_path');
  await form.getByLabel(/Synthetic dusk visibility/).check();
  const preview=await clickPost('/conversation/plan-preview',()=>form.getByRole('button',{name:'Preview provider input locally'}).click());
  await form.getByText(new RegExp(preview.promptSha256)).waitFor();
  assert.deepEqual(JSON.parse(docker(['exec',`${name}-sidecar`,'cat','/test-control/calls.json'])),{usage:0,chat:0});
  const started=await clickPost('/conversation/action',()=>form.getByRole('button',{name:'Send to OpenCode Go'}).click());
  assert.equal(started.turn.kind,'plan');
  assert.equal(started.turn.state,'queued');
  await planning.getByText(/Live planning: queued/).waitFor();
  docker(['exec',`${name}-sidecar`,'touch','/test-control/release-chat']);
  await planning.getByText(/Live planning: completed/).waitFor();
  const card=page.locator('[data-pi-proposal-id]').filter({hasText:'The synthetic path must remain visible after dusk.'});
  await card.waitFor({timeout:40000});
  assert.equal(await form.getByRole('button',{name:'Send to OpenCode Go'}).isEnabled(),true);
  assert.equal(sends,1,'only the explicitly authorized send');
  releaseLegacy.resolve();
  const staged=await view();
  assert.deepEqual(staged.artifacts,before.artifacts); assert.deepEqual(staged.edges,before.edges);
  assert.equal(staged.specification.digest,before.specification.digest);
  await card.getByText('OpenCode Go · live').waitFor();
  await card.getByText('Synthetic dusk visibility').first().waitFor();
  assert.deepEqual(JSON.parse(docker(['exec',`${name}-sidecar`,'cat','/test-control/calls.json'])),{usage:1,chat:1});
  await card.getByRole('button',{name:'Apply proposal'}).click();
  const dialog=page.getByRole('dialog'); await dialog.getByText('The synthetic path must remain visible after dusk.').waitFor();
  for(const label of ['Retained verifies links','New verifies links','Resulting verifies links','Removed verifies links']) {
    await dialog.getByText(label,{exact:true}).waitFor();
  }
  assert.match(await dialog.innerText(), /Walk the route without a torch \(field_check\)/);
  assert.equal(await page.getByRole('dialog').count(),1);
  if (process.env.LOOP_BROWSER_SCREENSHOT) {
    assert.equal(await page.locator('input[type=password]:visible').count(),0);
    await page.screenshot({path:process.env.LOOP_BROWSER_SCREENSHOT,fullPage:false,animations:'disabled'});
  }
  await clickPost('/apply',()=>dialog.getByRole('button',{name:'Apply proposal'}).click(),201);
  await page.locator('#app[aria-busy=true]').waitFor({state:'hidden'});
  await dialog.waitFor({state:'hidden'}); await noDialogs();
  const applied=await view();
  assert.equal(applied.artifacts.find(a=>a.id==='quiet_path').content.text,'The synthetic path must remain visible after dusk.');
  assert.ok(applied.edges.some(e=>e.type==='verifies' && e.from===criterion.id && e.to==='quiet_path'));
  assert.ok(applied.edges.some(e=>e.type==='verifies' && e.from==='field_check' && e.to==='quiet_path'), 'existing criterion remains linked');
  await page.goto(`${origin}/#specification`); // hash navigation does not reload the document
  await page.getByRole('button',{name:'Approve specification'}).click();
  const approval=page.getByRole('dialog'); assert.equal(await page.getByRole('dialog').count(),1);
  await clickPost('/approve',()=>approval.getByRole('button',{name:'Approve revision'}).click(),201);
  await approval.waitFor({state:'hidden'}); await noDialogs();
  await page.goto(`${origin}/#plan`);
  await clickPost('/plan',()=>page.getByRole('button',{name:'Preview plan'}).click(),201);
  await noDialogs();
  await page.getByRole('button',{name:'Release wave 1'}).click();
  const release=page.getByRole('dialog'); assert.equal(await page.getByRole('dialog').count(),1);
  await clickPost('/release',()=>release.getByRole('button',{name:'Release wave'}).click(),201);
  await release.waitFor({state:'hidden'}); await noDialogs();
  const final=await view(); assert.equal(final.specification.state,'approved'); assert.ok(final.plans.length && final.cards.length);
  assert.equal(navigations,1,'no document reload'); assert.deepEqual(errors,[]); assert.deepEqual(foreign,[]);
});
