import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {fixtureClients, check} from '../e2e/device-helper.mjs';

const {RF_GO_NAME:name, RF_GO_ORIGIN:origin, CONTRIBUTOR_PLAYWRIGHT:playwright, CONTRIBUTOR_CHROMIUM:executablePath} = process.env;
function docker(args, input) {
  const r = spawnSync('docker', args, {input,encoding:'utf8',timeout:30000});
  check(r.status === 0, 'disposable fixture operation failed'); return r.stdout;
}

test('shipped browser: Studio readiness, exact plan completion and decision consequence', {timeout:180000}, async t => {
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
  const api=`/api/v1/projects/${projectId}`;
  const decision=await call('seed synthetic human decision',201,`${api}/decisions`,{
    kind:'clarification', title:'Synthetic marker choice', context:'Choose a synthetic marker.',
    affected:[{type:'artifact',id:'quiet_path',revision:1}], blockingCardIds:[], evidenceIds:[], ownerRole:'owner',
    options:[{id:'matte',label:'Use matte marker',consequence:'The synthetic route uses matte markers.'},
      {id:'gloss',label:'Use glossy marker',consequence:'The synthetic route uses glossy markers.'}]
  });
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
  const response=(suffix,method='POST')=>page.waitForResponse(r=>new URL(r.url()).origin===origin && new URL(r.url()).pathname.endsWith(suffix) && r.request().method()===method);
  async function clickPost(suffix, fn, expected=200) {const wait=response(suffix); await fn(); const r=await wait; assert.equal(r.status(),expected,`${suffix} HTTP status`); return r.json();}
  const calls=()=>JSON.parse(docker(['exec',`${name}-sidecar`,'cat','/test-control/calls.json']));
  let actions=0;
  page.on('request',r=>{if (r.method()==='POST' && new URL(r.url()).pathname.endsWith('/conversation/action')) actions++;});
  const form=page.getByRole('form',{name:'Plan with OpenCode Go (live)'});
  const choose=async()=>{
    await form.waitFor();
    await form.getByLabel('Requirement').selectOption('quiet_path');
    await form.getByLabel(/Synthetic dusk visibility/).check();
  };
  const ready=async()=>page.waitForFunction(()=>document.querySelector('#pi-queue-invocation')?.getAttribute('aria-disabled') === 'false',null,{timeout:12000});

  await t.test('direct Studio boot and three reloads become ready without manual status reload', async()=>{
    await page.goto(`${origin}/#studio`);
    for(let i=0;i<4;i++) {
      if(i) await page.reload();
      await choose();
      await ready();
      assert.equal(await form.getByRole('button',{name:'Send to OpenCode Go'}).getAttribute('aria-disabled'),'false');
      assert.doesNotMatch(await page.locator('#pi-planning-status').textContent(),/checking|could not read/i,'status is settled and usable');
      assert.deepEqual(calls(),{usage:0,chat:0},`no provider call at boot ${i}`);
      assert.equal(actions,0,'no unsolicited plan action');
    }
  });

  await t.test('one explicit plan reaches completed with exact proposal ID', async()=>{
    await page.goto(`${origin}/#studio`);
    await choose(); await ready();
    const preview=await clickPost('/conversation/plan-preview',()=>form.getByRole('button',{name:'Preview provider input locally'}).click());
    await form.getByText(new RegExp(preview.promptSha256)).waitFor();
    assert.deepEqual(calls(),{usage:0,chat:0});
    const started=await clickPost('/conversation/action',()=>form.getByRole('button',{name:'Send to OpenCode Go'}).click());
    assert.equal(started.turn.kind,'plan');
    assert.equal(started.turn.state,'queued');
    assert.ok(started.turn.id);
    await page.waitForFunction(()=>/Live planning:\s*queued/i.test(document.querySelector('#pi-planning-status')?.textContent || ''));
    docker(['exec',`${name}-sidecar`,'touch','/test-control/release-chat']);
    await page.waitForFunction(()=>/Live planning:\s*completed/i.test(document.querySelector('#pi-planning-status')?.textContent || ''),null,{timeout:40000});
    const snapshot=await call('read terminal conversation',200,`${base}/conversation`);
    assert.equal(snapshot.turn.id,started.turn.id);
    assert.equal(snapshot.turn.state,'completed');
    assert.equal(snapshot.turn.kind,'plan');
    assert.ok(typeof snapshot.turn.proposalId==='string' && snapshot.turn.proposalId.length>0);
    const card=page.locator('[data-pi-proposal-id]').filter({hasText:'The synthetic path must remain visible after dusk.'});
    await card.waitFor({timeout:20000});
    assert.equal(await card.getAttribute('data-pi-proposal-id'),snapshot.turn.proposalId,'displayed exact proposal belongs to completed turn');
    await card.getByText('Synthetic dusk visibility').first().waitFor();
    const staged=await view();
    assert.deepEqual(staged.artifacts,before.artifacts); assert.deepEqual(staged.edges,before.edges);
    assert.equal(staged.specification.digest,before.specification.digest);
    assert.deepEqual(calls(),{usage:1,chat:1});
    assert.equal(actions,1,'one action and no duplicate or unsolicited sends');
  });

  await t.test('trusted decision click previews matching consequence and persists that choice',async()=>{
    await page.goto(`${origin}/#mission/inbox`);
    const card=page.locator(`[data-decision-id="${decision.id}"]`);
    await card.waitFor();
    const radio=card.locator('input[type=radio][value="gloss"]');
    await page.evaluate(()=>{window.__decisionClickTrusted=null; document.addEventListener('click',event=>{if(event.target.matches('input[type=radio][value=gloss]')) window.__decisionClickTrusted=event.isTrusted;},true);});
    await radio.click();
    assert.equal(await page.evaluate(()=>window.__decisionClickTrusted),true,'real browser click');
    assert.equal(await radio.isChecked(),true);
    const preview=card.locator('.check-answers-box');
    assert.match(await preview.innerText(),/Use glossy marker/);
    assert.match(await preview.innerText(),/The synthetic route uses glossy markers\./);
    assert.doesNotMatch(await preview.innerText(),/The synthetic route uses matte markers\./);
    const untouched=await call('read decision before confirmation',200,`${api}/decisions/${decision.id}`);
    assert.equal(untouched.state,'open','no answer before confirmation');
    await card.getByRole('button',{name:'Record decision'}).click();
    const dialog=page.getByRole('dialog',{name:'Confirm decision answer'});
    assert.match(await dialog.innerText(),/The synthetic route uses glossy markers\./);
    await clickPost('/answer',()=>dialog.getByRole('button',{name:'Confirm answer'}).click(),200);
    const persisted=await call('read persisted decision',200,`${api}/decisions/${decision.id}`);
    assert.equal(persisted.state,'answered');
    assert.equal(persisted.answer.choiceId,'gloss');
  });
  assert.deepEqual(errors,[]); assert.deepEqual(foreign,[]);
});
