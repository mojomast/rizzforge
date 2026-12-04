import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import test from 'node:test';
import {fixtureClients, enrollDevice, check} from '../e2e/device-helper.mjs';

const {RF_GO_NAME:name, RF_GO_ORIGIN:origin, CONTRIBUTOR_PLAYWRIGHT:playwright, CONTRIBUTOR_CHROMIUM:executablePath} = process.env;
function docker(args,input) {
  const r=spawnSync('docker',args,{input,encoding:'utf8',timeout:30000});
  check(r.status===0,'disposable fixture operation failed'); return r.stdout;
}

test('PR13 case 9: empty project to graph with one plan turn and inline apply', {timeout:180000}, async t=>{
  check(/^rizzforge-go-test-[a-f0-9-]{36}$/.test(name||'') && origin && playwright && executablePath,'disposable fixture and Chromium required');
  for (const suffix of ['-sidecar','-worker']) {
    const container=JSON.parse(docker(['inspect',`${name}${suffix}`]))[0];
    assert.equal(container.HostConfig.NetworkMode,'none'); assert.equal(container.Config.User,'999:999');
  }
  assert.equal(JSON.parse(docker(['inspect',name]))[0].Config.User,'999:999');
  assert.equal(JSON.parse(docker(['network','inspect',`${name}-net`]))[0].Internal,true);
  const clients=fixtureClients(origin);
  const token=clients.remember(execFileSync('docker',['exec',name,'cat','/data/setup-token'],{encoding:'utf8'}).trim());
  const setup=await clients.anonymous.send('setup','/internal/setup',{setupSecret:token,displayName:'Synthetic owner',projectName:'Synthetic review project'});
  assert.equal(setup.status,201);
  const owner=clients.human(setup), {workspaceId,projectId,actorId}=setup.body.actor;
  const base=`/internal/projects/${projectId}`, pi=`${base}/pi`, api=`/api/v1/projects/${projectId}`;
  const call=(label,status,path,body)=>owner.expect(label,status,path,body);
  const view=()=>call('view',200,`${base}/view`);
  let settings=await call('settings',200,`${pi}/settings`);
  settings=await call('save Go',200,`${pi}/profiles`,{expectedRevision:settings.revision,providerId:'opencode-go',modelId:'deepseek-v4.1-flash'});
  const profile=settings.profiles.find(p=>p.providerId==='opencode-go'); assert.ok(profile);
  settings=await call('check Go',200,`${pi}/profiles/${profile.id}/check`,{expectedRevision:settings.revision,profileRevision:profile.revision});
  settings=await call('select Go',200,`${pi}/selection`,{expectedRevision:settings.revision,mode:'go',profileId:profile.id,profileRevision:profile.revision});
  docker(['exec','-i',`${name}-sidecar`,'node','/opt/go-test/grant.mjs'],JSON.stringify({workspaceId,projectId,actorId,profileId:profile.id,profileRevision:profile.revision,configRevision:settings.revision}));
  const before=await view(); assert.equal(before.artifacts.length,0); assert.equal(before.edges.length,0);
  const protocol=await clients.anonymous.expect('enrollment protocol',200,'/enroll/v1/protocol');
  const agent=(await enrollDevice(clients,owner,protocol.instanceFingerprint,{role:'implementer',purpose:'agent_device',displayName:'Synthetic implementer'})).client;
  const cookie=setup.headers.getSetCookie()[0].split(';')[0].split('=')[1];
  const {chromium}=await import(pathToFileURL(playwright));
  const browser=await chromium.launch({executablePath,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']}); t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'});
  await context.addCookies([{name:'rizzforge_session',value:cookie,url:origin,httpOnly:true,sameSite:'Strict'}]);
  const page=await context.newPage(); page.setDefaultTimeout(12000);
  const cdp=await context.newCDPSession(page);
  const errors=[],foreign=[]; let sends=0, dialogs=0, firstTurnBody;
  page.on('pageerror',()=>errors.push('page error'));
  page.on('dialog',d=>{dialogs++; void d.dismiss();});
  page.on('request',r=>{if(r.method()==='POST' && new URL(r.url()).pathname===`${base}/conversation/action`) {sends++; firstTurnBody ??= r.postDataJSON();}});
  await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():(foreign.push('foreign request'),r.abort()));
  await page.goto(`${origin}/#chat`); await cdp.send('Page.bringToFront');
  assert.equal(await page.evaluate(()=>document.hidden),false,'foreground visible tab');
  // Observe transient DOM dialogs too, not just dialogs left open at checkpoints.
  await page.evaluate(()=>{window.__rfDialogs=0; new MutationObserver(()=>{if(document.querySelector('dialog[open],[role=dialog]:not([hidden])')) window.__rfDialogs++;}).observe(document.body,{subtree:true,childList:true,attributes:true});});
  await page.locator('#rf-chat-compose').fill('We need a synthetic code review workflow from submission through completion.');
  await page.getByRole('button',{name:'Plan with Pi',exact:true}).click();
  docker(['exec',`${name}-sidecar`,'touch','/test-control/release-chat']);
  const apply=page.getByRole('button',{name:'Apply plan'}); await apply.waitFor({timeout:40000});
  const staged=await view(); assert.deepEqual(staged.artifacts,before.artifacts); assert.deepEqual(staged.edges,before.edges);
  assert.equal(staged.specification.digest,before.specification.digest);
  assert.equal(sends,1,'one explicit turn');
  assert.deepEqual(JSON.parse(docker(['exec',`${name}-sidecar`,'cat','/test-control/calls.json'])),{usage:1,chat:1});
  const cursor=await owner.expect('snapshot before apply',200,`${api}/event-snapshot`);
  let captured, resumeApply;
  const held=new Promise(resolve=>{captured=resolve;}), release=new Promise(resolve=>{resumeApply=resolve;});
  await page.route('**/proposals/*/apply',async route=>{captured(route.request()); await release; await route.continue();},{times:1});
  const response=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname.endsWith('/apply'));
  await apply.click();
  const heldRequest=await held, heldPath=new URL(heldRequest.url()).pathname, heldBody=heldRequest.postDataJSON();
  try {
    await agent.expect('agent cannot apply open human proposal',403,heldPath,heldBody);
    const denied=await view(); assert.deepEqual(denied.artifacts,staged.artifacts); assert.deepEqual(denied.edges,staged.edges);
  } finally {resumeApply();}
  const appliedResponse=await response; assert.equal(appliedResponse.status(),201);
  const applied=await appliedResponse.json(), request=appliedResponse.request();
  const applyPath=new URL(request.url()).pathname, applyBody=request.postDataJSON(), key=await request.headerValue('idempotency-key');
  assert.ok(key && applyPath.startsWith(`${api}/proposals/`),'capture real browser apply receipt');
  assert.deepEqual(await owner.expect('same-key replay of browser apply',201,applyPath,applyBody,{key}),applied);
  await owner.expect('fresh-key repeat is stale',409,applyPath,applyBody,{code:'stale_proposal'});
  const after=await view(); assert.equal(after.artifacts.length,9); assert.equal(after.edges.length,11);
  const proposalId=applyPath.split('/').at(-2);
  const firstProposal=staged.proposals.find(p=>p.id===proposalId); assert.ok(firstProposal,'staged proposal matches applied id');
  assert.equal(firstProposal.baseRevision,before.revision,'proposal is bound to graph revision');
  assert.deepEqual(['requirement','acceptance','work_package'].map(type=>after.artifacts.filter(a=>a.type===type).length),[1,4,4]);
  assert.deepEqual(['verifies','implements','depends_on'].map(type=>after.edges.filter(e=>e.type===type).length),[4,4,3]);
  const afterCursor=await owner.expect('snapshot after apply and replay',200,`${api}/event-snapshot`);
  const stream=await owner.request('read applied events',`${api}/events`,undefined,{headers:{'last-event-id':cursor.sequence}});
  assert.equal(stream.status,200);
  const reader=stream.body.getReader(), decoder=new TextDecoder(); let eventText='';
  try {
    while (!eventText.includes(`id: ${afterCursor.sequence}\n`)) {
      const {value,done}=await reader.read(); if(done) break; eventText+=decoder.decode(value,{stream:true});
      assert.ok(eventText.length<100000,'bounded event history');
    }
  } finally {await reader.cancel();}
  const events=eventText.split('\n\n').filter(x=>x.includes('\ndata: ')).map(x=>JSON.parse(x.split('\n').find(l=>l.startsWith('data: ')).slice(6)));
  const planEvents=events.filter(e=>e.type==='graph.plan.applied');
  assert.equal(planEvents.length,1,'one plan event despite receipt replay');
  assert.equal(planEvents[0].actorId,actorId);
  assert.equal(planEvents[0].subjectId,proposalId,'plan event is attributable to the applied proposal');
  const updates=events.filter(e=>e.type==='artifact.updated' && after.artifacts.some(a=>a.id===e.subjectId));
  assert.equal(new Set(updates.map(e=>e.subjectId)).size,9);
  assert.ok(updates.every(e=>BigInt(e.sequence)<BigInt(planEvents[0].sequence)),'artifact updates precede plan event');
  assert.equal(dialogs,0); assert.equal(await page.evaluate(()=>window.__rfDialogs),0,'no DOM dialog opened during graph authoring');
  await page.goto(`${origin}/#studio`);
  for (const artifact of after.artifacts) await page.locator(`[data-artifact-id="${artifact.id}"]`).first().waitFor();
  const positions=await page.locator('.node-card').evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect(); return [r.x,r.y,r.width,r.height];}));
  assert.equal(positions.length,9); assert.ok(positions.every(p=>p.every(Number.isFinite) && p[2]>0 && p[3]>0));
  assert.equal(new Set(positions.map(p=>`${p[0]},${p[1]}`)).size,9,'nodes have distinct positions');
  await page.goto(`${origin}/#map`);
  const map=page.getByRole('region',{name:'Project map',exact:true}); await map.waitFor();
  await map.getByRole('button',{name:'Show all artifacts'}).click();
  for (const artifact of after.artifacts) await map.getByText(artifact.title,{exact:true}).first().waitFor();
  // Specification approval and release are deliberately separate human decisions.
  await page.goto(`${origin}/#specification`);
  await page.getByRole('button',{name:'Approve specification'}).click();
  let dialog=page.getByRole('dialog');
  let reply=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname.endsWith('/approve'));
  await dialog.getByRole('button',{name:'Approve revision'}).click(); assert.equal((await reply).status(),201);
  await page.goto(`${origin}/#plan`);
  reply=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname.endsWith('/plan'));
  await page.getByRole('button',{name:'Preview plan'}).click(); assert.equal((await reply).status(),201);
  const compiled=await view(); assert.equal(compiled.specification.state,'approved');
  assert.deepEqual(compiled.plans.at(-1).manifest.waves.map(w=>w.packages.length),[1,1,1,1]);
  await page.getByRole('button',{name:'Release wave 1'}).click(); dialog=page.getByRole('dialog');
  reply=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname.endsWith('/release'));
  await dialog.getByRole('button',{name:'Release wave'}).click(); assert.equal((await reply).status(),201);
  assert.equal((await view()).cards.length,1);
  // This is a second explicit turn, not a repair dispatch. Rejecting it and
  // previewing repair must not contact the provider or change the graph.
  const selected=after.artifacts.find(a=>a.type==='requirement'); assert.ok(selected);
  const prior=await view(); assert.equal(firstTurnBody.kind,'plan');
  const refs=[{id:selected.id,revision:selected.revision}];
  const secondBody={...firstTurnBody,text:'Propose a revised synthetic review workflow.',artifactIds:refs,expectedGraphRevision:prior.revision};
  const submitted=await owner.expect('stage second explicit plan turn',200,`${base}/conversation/action`,secondBody);
  assert.ok(submitted.turn?.id);
  let settled;
  for(let i=0;i<150;i++) {
    settled=await owner.expect('poll second turn',200,`${base}/conversation`);
    if(settled.turn?.id===submitted.turn.id && !['queued','running'].includes(settled.turn.state)) break;
    await sleep(100);
  }
  assert.equal(settled.turn?.id,submitted.turn.id); assert.equal(settled.turn.state,'completed');
  assert.ok(settled.turn.proposalId && settled.turn.proposalId!==proposalId);
  const second=await view(); assert.deepEqual(second.artifacts,prior.artifacts); assert.deepEqual(second.edges,prior.edges);
  const secondProposal=second.proposals.find(p=>p.id===settled.turn.proposalId); assert.ok(secondProposal);
  const counts=()=>JSON.parse(docker(['exec',`${name}-sidecar`,'cat','/test-control/calls.json']));
  assert.equal(counts().chat,2,'exactly two explicit provider calls');
  const beforeReject=counts();
  // A real graph edit, rather than a forged revision, invalidates the bundle.
  await owner.expect('intervening graph mutation',201,`${base}/graph`,{action:'createArtifact',expectedRevision:second.revision,type:'note',title:'Synthetic intervening note',text:'An independent synthetic graph edit.'});
  const changed=await view();
  const staleBody={...applyBody,expectedRevision:secondProposal.revision};
  if ('baseRevisions' in staleBody) staleBody.baseRevisions=secondProposal.baseRevisions;
  if ('expectedGraphRevision' in staleBody) staleBody.expectedGraphRevision=second.revision;
  const secondPath=`${api}/proposals/${secondProposal.id}/apply`;
  await owner.expect('intervening edit makes second proposal stale',409,secondPath,staleBody,{code:'stale_proposal'});
  const stale=await view(); assert.deepEqual(stale.artifacts,changed.artifacts); assert.deepEqual(stale.edges,changed.edges);
  await page.goto(`${origin}/#chat`);
  const proposalCard=page.locator(`[data-proposal-id="${secondProposal.id}"]`);
  await proposalCard.getByRole('button',{name:'Reject with reason'}).click();
  const reason='Synthetic review needs an explicit accessibility check.';
  await proposalCard.getByLabel(/reason/i).fill(reason);
  // A live refresh can remount the chat island. Force a remount before
  // submission and verify the unsent reason still belongs to this proposal.
  await page.goto(`${origin}/#studio`);
  await page.locator('[data-artifact-id]').first().waitFor();
  await page.goto(`${origin}/#chat`);
  assert.equal(await proposalCard.getByLabel(/reason/i).inputValue(),reason);
  const rejection=page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname===`${base}/conversation/action` && r.request().postDataJSON()?.kind==='rejectGraphPlan');
  await proposalCard.getByRole('button',{name:/reject plan/i}).click();
  assert.ok((await rejection).ok(),'human rejection accepted');
  const rejected=await view(); assert.deepEqual(rejected.artifacts,changed.artifacts); assert.deepEqual(rejected.edges,changed.edges);
  assert.equal(rejected.proposals.find(p=>p.id===secondProposal.id)?.state,'rejected');
  assert.deepEqual(counts(),beforeReject,'rejection never dispatches a provider or usage call');
  const repairInput={
    text:'Repair the synthetic review workflow.',artifactIds:refs,expectedGraphRevision:changed.revision,repairProposalId:secondProposal.id,
  };
  const preview=await owner.expect('explicit repair preview',200,`${base}/conversation/plan-preview`,repairInput);
  assert.ok(preview.text.includes(reason),'preview contains the human rejection reason');
  assert.deepEqual(preview.sourceIds,[selected.id],'preview binds only the selected artifact');
  assert.ok(preview.text.includes(selected.title),'preview includes selected source');
  const contextData=JSON.parse(preview.text.split('\n').at(-1));
  assert.deepEqual(contextData.sources.map(([id,revision])=>({id,revision})),refs,'no unselected source in provider input');
  assert.deepEqual(counts(),beforeReject,'repair preview does not dispatch a provider or usage call');
  const previewed=await view(); assert.deepEqual(previewed.artifacts,changed.artifacts); assert.deepEqual(previewed.edges,changed.edges);
  const repairTurn=await owner.expect('explicit repair turn',200,`${base}/conversation/action`,{...repairInput,kind:'plan',expectedConfigRevision:settings.revision});
  for(let i=0;i<150;i++) {
    settled=await owner.expect('read repair outcome',200,`${base}/conversation`);
    if(settled.turn?.id===repairTurn.turn.id && !['queued','running'].includes(settled.turn.state)) break;
    await sleep(100);
  }
  assert.equal(settled.turn?.state,'completed',settled.turn?.reason);
  const repaired=await view(), correction=repaired.proposals.find(p=>p.id===settled.turn.proposalId);
  assert.equal(correction.provenance.repairProposalId,secondProposal.id);
  assert.equal(correction.operations[0].id,selected.id);
  assert.equal(repaired.proposals.find(p=>p.id===secondProposal.id).state,'rejected');
  assert.deepEqual(repaired.artifacts,changed.artifacts); assert.deepEqual(repaired.edges,changed.edges);
  assert.deepEqual(counts(),{usage:3,chat:3});
  assert.deepEqual(errors,[]); assert.deepEqual(foreign,[]);
});
