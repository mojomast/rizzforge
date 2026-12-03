import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {fixtureClients, enrollDevice} from '../e2e/device-helper.mjs';

const {REDESIGN_IMAGE, REDESIGN_PLAYWRIGHT, REDESIGN_CHROMIUM} = process.env;
test('Mission Control: same-head evidence and assignment drift', {skip: !(REDESIGN_IMAGE && REDESIGN_PLAYWRIGHT && REDESIGN_CHROMIUM), timeout: 120000}, async t => {
  const docker = (...a) => execFileSync('docker',a,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const name = `rf-review-drift-${randomUUID()}`;
  const probe=createServer(); await new Promise(r=>probe.listen(0,'127.0.0.1',r)); const {port}=probe.address(); await new Promise(r=>probe.close(r));
  const origin=`http://127.0.0.1:${port}`;
  docker('run','-d','--name',name,'--cap-drop','ALL','--security-opt','no-new-privileges','-e',`RIZZFORGE_ORIGIN=${origin}`,'-p',`127.0.0.1:${port}:7410`,REDESIGN_IMAGE);
  t.after(()=>docker('rm','-fv',name));
  for(let i=0;i<100;i++){if((await fetch(origin+'/readyz').catch(()=>null))?.ok)break; await delay(250);}
  const clients=fixtureClients(origin);
  const setup=await clients.anonymous.send('setup','/internal/setup',{setupSecret:docker('exec',name,'cat','/data/setup-token'),displayName:'Synthetic owner',projectName:'Synthetic review garden'});
  assert.equal(setup.status,201); const owner=clients.human(setup), project=setup.body.actor.projectId;
  const internal=`/internal/projects/${project}`, api=`/api/v1/projects/${project}`;
  await owner.expect('demo',201,internal+'/sample',{});
  const v=await owner.expect('view',200,internal+'/view');
  await owner.expect('approve',201,api+'/specifications/brief/approve',{expectedRevision:v.specification.revision,snapshotDigest:v.specification.digest});
  const manifest=await owner.expect('plan',201,internal+'/plan',{});
  const plan=(await owner.expect('plans',200,api+'/plans')).items[0];
  await owner.expect('release',201,`${api}/plans/${plan.id}/batches/wave_1/release`,{expectedRevision:plan.revision,planDigest:manifest.planDigest,wave:1});
  const packet=await owner.expect('packet',200,'/internal/welcome-packet'); let header;
  const reviewer=await enrollDevice({...clients,human:r=>{header=r.headers.getSetCookie()[0];return clients.human(r);}},owner,packet.instanceFingerprint,{role:'reviewer',purpose:'human_device',displayName:'Synthetic reviewer'});
  const agent=await enrollDevice(clients,owner,packet.instanceFingerprint,{role:'implementer',purpose:'agent_device',displayName:'Synthetic builder'});
  const cards=await agent.client.expect('ready',200,api+'/cards/ready'); const card=cards.items.find(c=>c.packageId==='marker'); assert.ok(card);
  const cp=`${api}/cards/${card.id}`, wp=`${internal}/cards/${card.id}`;
  let claim=await agent.client.expect('claim',201,cp+'/claim',{expectedRevision:card.revision});
  const head='a'.repeat(40), evidence={headSha:head,requirements:['quiet_path'],artifactIds:['field_note'],tests:[{command:'synthetic-check-1',outcome:'passed',artifactId:'field_note'}],risks:[]};
  const submit=async ev=>agent.client.expect('submit',200,cp+'/submit',{attemptId:claim.id,fence:claim.fence,expectedRevision:claim.cardRevision,evidence:ev});
  await submit(evidence); await owner.expect('assign',200,wp+'/assign-review',{reviewerId:reviewer.me.actorId});
  const {chromium}=await import(pathToFileURL(REDESIGN_PLAYWRIGHT).href); const browser=await chromium.launch({executablePath:REDESIGN_CHROMIUM}); t.after(()=>browser.close());
  const context=await browser.newContext(); const value=/^rizzforge_session=([^;]+);/.exec(header)[1]; await context.addCookies([{name:'rizzforge_session',value,url:origin,httpOnly:true,sameSite:'Strict'}]);
  const page=await context.newPage(); page.setDefaultTimeout(6000); await page.goto(origin+'/#mission/reviews');
  const box=page.locator(`[data-review-card-id="${card.id}"]`); await box.getByText(head).waitFor();
  await box.getByLabel('Verdict').selectOption('accept'); await box.getByLabel('Review findings').fill('Synthetic unsent review findings.');
  const tuple=await reviewer.client.expect('tuple',200,wp+'/review');
  // Rework via a second authenticated request, followed by a new submission at identical H with changed evidence.
  await reviewer.client.expect('rework',201,cp+'/reviews',{headSha:tuple.headSha,evidenceDigest:tuple.evidenceDigest,expectedRevision:tuple.expectedRevision,verdict:'rework',findings:['Synthetic rework']});
  claim=await agent.client.expect('reclaim',201,cp+'/claim',{expectedRevision:tuple.expectedRevision+1});
  await submit({...evidence,tests:[{...evidence.tests[0],command:'synthetic-check-2'}]});
  const fresh=await reviewer.client.expect('new tuple',200,wp+'/review'); assert.equal(fresh.headSha,head); assert.notEqual(fresh.evidenceDigest,tuple.evidenceDigest);
  const stale=await reviewer.client.send('stale acceptance',cp+'/reviews',{headSha:tuple.headSha,evidenceDigest:tuple.evidenceDigest,expectedRevision:tuple.expectedRevision,verdict:'accept',findings:['stale']}); assert.equal(stale.status,409);
  const issues=[];
  try { await box.getByText('Submission, evidence, or authorization changed — fresh review required').waitFor(); assert.equal(await box.getByLabel('Review findings').inputValue(),'Synthetic unsent review findings.'); assert.equal(await box.getByRole('button',{name:'Record local review'}).isDisabled(),true); t.diagnostic('same-head evidence drift: fresh review required, draft retained, stale acceptance disabled'); }
  catch(e){issues.push('same-head evidence drift: '+e.message);}
  // Assignment away and back: force an intervening refresh to observe temporary loss of authority.
  await owner.expect('assign owner',200,wp+'/assign-review',{reviewerId:setup.body.actor.id ?? setup.body.actor.actorId});
  await box.waitFor({state:'detached'});
  await reviewer.client.expect('temporarily unassigned',403,wp+'/review',undefined,{code:'forbidden'});
  await owner.expect('assign reviewer again',200,wp+'/assign-review',{reviewerId:reviewer.me.actorId});
  await box.getByText(head).first().waitFor();
  const retained=await box.getByLabel('Review findings').inputValue();
  const banner=await box.getByText('Submission, evidence, or authorization changed — fresh review required').count();
  const disabled=await box.getByRole('button',{name:'Record local review'}).isDisabled();
  t.diagnostic(`assignment away/back: draft retained=${retained === 'Synthetic unsent review findings.'}; fresh banner=${banner}; submit disabled=${disabled}`);
  if(retained !== 'Synthetic unsent review findings.') issues.push('assignment away/back: unsent findings lost');
  if(!banner || !disabled) issues.push('assignment away/back: fresh confirmation not enforced');
  assert.deepEqual(issues,[]);
});
