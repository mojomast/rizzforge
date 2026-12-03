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
  const cdp=await context.newCDPSession(page);
  async function foreground() {
    await cdp.send('Page.bringToFront');
    assert.equal(await page.evaluate(()=>document.hidden),false,'Chromium tab is visible');
  }
  const errors=[], foreign=[]; let navigations=0, actions=0, statusReads=0;
  page.on('pageerror',()=>errors.push('page error'));
  page.on('request',request=>{
    if (request.isNavigationRequest() && request.frame()===page.mainFrame()) navigations++;
    const path=new URL(request.url()).pathname;
    if (request.method()==='GET' && path===`${base}/conversation`) statusReads++;
    if (request.method()==='POST' && path===`${base}/conversation/action`) actions++;
  });
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():(foreign.push('foreign request'),r.abort()));
  const response=(suffix,method='POST')=>page.waitForResponse(r=>new URL(r.url()).origin===origin && new URL(r.url()).pathname.endsWith(suffix) && r.request().method()===method);
  async function clickPost(suffix, fn, expected=200) {const wait=response(suffix); await fn(); const r=await wait; assert.equal(r.status(),expected,`${suffix} HTTP status`); return r.json();}
  const calls=()=>JSON.parse(docker(['exec',`${name}-sidecar`,'cat','/test-control/calls.json']));
  const form=page.getByRole('form',{name:'Plan with OpenCode Go (live)'});
  const planStatus=page.locator('#pi-planning-status');
  const readyTimeout=2000;
  const choose=async()=>{
    await form.waitFor();
    await form.getByLabel('Requirement').selectOption('quiet_path');
    await form.getByLabel(/Synthetic dusk visibility/).check();
  };
  async function ready(start=performance.now()) {
    const timeout=Math.ceil(readyTimeout-(performance.now()-start));
    assert.ok(timeout>0,'visible readiness exceeded 2 seconds');
    await page.waitForFunction(()=>document.hidden === false &&
      document.querySelector('#pi-queue-invocation')?.getAttribute('aria-disabled') === 'false',null,{timeout});
  }
  const settled=async()=>assert.doesNotMatch(await planStatus.textContent(),/paused|checking|could not read/i,'status is settled and usable');

  await t.test('visible Studio boot and three reloads become ready without manual status reload', async t=>{
    await foreground();
    const timings=[];
    for(let i=0;i<4;i++) {
      const start=performance.now();
      if(i) await page.reload({waitUntil:'domcontentloaded',timeout:readyTimeout});
      else await page.goto(`${origin}/#studio`,{waitUntil:'domcontentloaded',timeout:readyTimeout});
      await foreground();
      await ready(start);
      timings.push(Math.round(performance.now()-start));
      await settled();
      await choose();
      assert.equal(await form.getByRole('button',{name:'Send to OpenCode Go'}).getAttribute('aria-disabled'),'false');
      assert.deepEqual(calls(),{usage:0,chat:0},`no provider call at boot ${i}`);
      assert.equal(actions,0,'no unsolicited plan action');
    }
    t.diagnostic(`Navigation to visible readiness (ms): ${timings.join(', ')}`);
  });

  await t.test('hidden Studio explains the pause, then refreshes in the foreground without sending', async t=>{
    // Headless Chromium can keep both automated tabs visible even after Page.bringToFront.
    // Control only document.hidden and its event for this case; leave polling, HTTP and UI real.
    await page.addInitScript(()=>{
      if (!sessionStorage.getItem('fixture-hide-next-document')) return;
      sessionStorage.removeItem('fixture-hide-next-document');
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
    });
    await page.evaluate(()=>sessionStorage.setItem('fixture-hide-next-document','1'));
    const readsBeforeBoot=statusReads;
    await page.reload();
    assert.equal(await page.evaluate(()=>document.hidden),true);
    const pause='Live planning status polling is paused. It resumes when this tab is visible.';
    await planStatus.filter({hasText:pause}).waitFor({timeout:readyTimeout});
    assert.equal(await planStatus.textContent(),pause,'unknown status shows the pause instead of checking');
    assert.equal(await form.getByRole('button',{name:'Send to OpenCode Go'}).getAttribute('aria-disabled'),'true');
    assert.equal(statusReads,readsBeforeBoot,'hidden boot does not read conversation status');
    const loaded=navigations;
    const timings=[];
    async function resume() {
      const read=response('/conversation','GET');
      const start=performance.now();
      await page.evaluate(()=>{
        delete document.hidden;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await foreground();
      await ready(start);
      timings.push(Math.round(performance.now()-start));
      assert.equal((await read).status(),200,'foreground refresh reads conversation status');
      await settled();
    }
    await resume();
    await page.evaluate(()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await planStatus.textContent(),`${pause} No live planning request in progress.`,'known status remains readable');
    await resume();
    assert.equal(navigations,loaded,'visibility recovery needs no reload');
    assert.equal(actions,0,'visibility changes do not send a plan');
    assert.deepEqual(calls(),{usage:0,chat:0});
    t.diagnostic(`Visibility recovery to ready (ms): ${timings.join(', ')}`);
  });

  await t.test('one explicit plan reaches completed with exact proposal ID', async()=>{
    await page.goto(`${origin}/#studio`);
    await foreground(); await ready(); await choose();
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
