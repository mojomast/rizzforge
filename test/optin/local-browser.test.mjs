import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {fixtureClients, check} from '../e2e/device-helper.mjs';

const {RF_LOCAL_TEST_NAME:name,RF_LOCAL_TEST_ORIGIN:origin,CONTRIBUTOR_PLAYWRIGHT,CONTRIBUTOR_CHROMIUM}=process.env;
test('fresh local workspace: owner can use demo and Atlas from the shipped browser without provisioning', {timeout:90000}, async t=>{
  check(/^rf-keyless-[0-9a-f-]{36}$/.test(name??''),'use the disposable local-browser launcher');
  const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',timeout:12000}).trim();
  const container=JSON.parse(docker('inspect',name))[0];
  assert.equal(container.Config.Labels['org.rizzforge.go.installation'],name);
  const [binding]=container.NetworkSettings.Ports['7410/tcp'];
  assert.equal(origin,`http://127.0.0.1:${binding.HostPort}`); assert.equal(binding.HostIp,'127.0.0.1');
  const clients=fixtureClients(origin);
  const setup=await clients.anonymous.send('local setup','/internal/setup',{
    setupSecret:clients.remember(docker('exec',container.Id,'cat','/data/setup-token')),
    displayName:'Local synthetic owner',projectName:'Synthetic contribution workflow'});
  assert.equal(setup.status,201);
  const owner=clients.human(setup), base=`/internal/projects/${setup.body.actor.projectId}`;
  const initial=await owner.expect('settings',200,`${base}/pi/settings`);
  assert.deepEqual([initial.mode,initial.goEnabled,initial.catalog.map(p=>p.providerId)],['demo',false,['atlas-test','cedar-test']]);
  await owner.expect('unavailable provider',422,`${base}/pi/profiles`,{expectedRevision:initial.revision,providerId:'opencode-go',modelId:'deepseek-v4.1-flash'},{code:'pi_go_not_enabled'});
  const {chromium}=await import(pathToFileURL(CONTRIBUTOR_PLAYWRIGHT));
  const browser=await chromium.launch({executablePath:CONTRIBUTOR_CHROMIUM,args:['--no-sandbox','--disable-dev-shm-usage']});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  const session=/^rizzforge_session=([A-Za-z0-9_-]+);/.exec(setup.headers.getSetCookie()[0]); check(session,'owner fixture session');
  await context.addCookies([{name:'rizzforge_session',value:session[1],url:origin,httpOnly:true,sameSite:'Strict'}]);
  const page=await context.newPage(); const cdp=await context.newCDPSession(page);
  page.setDefaultTimeout(14000);
  let errors=0, foreign=0, turns=0;
  page.on('pageerror',()=>errors++);
  page.on('request',r=>{if(r.method()==='POST' && new URL(r.url()).pathname===`${base}/conversation/action`)turns++;});
  await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():(foreign++,route.abort()));
  const foreground=async()=>{await cdp.send('Page.bringToFront');assert.equal(await page.evaluate(()=>document.hidden),false);};
  const settings=async()=>{await page.goto(`${origin}/#settings`);await foreground();await page.locator('#pi-profile').waitFor();};
  async function ask(prompt,model){
    await page.goto(`${origin}/#chat`);await foreground();
    await page.getByRole('radio',{name:'Ask Pi'}).check();
    await page.locator('#rf-chat-compose').fill(prompt);
    await page.getByRole('button',{name:'Send to Pi'}).click();
    await page.locator('.rf-chat-turn').filter({hasText:'Completed'}).filter({hasText:model}).waitFor();
    const thread=await owner.expect('read completed reply',200,`${base}/conversation`);
    assert.equal(thread.turn.modelId,model); assert.equal(thread.messages.at(-1).kind,'pi');
    assert.ok(thread.messages.at(-1).text.trim());
  }
  await settings();
  assert.doesNotMatch(await page.locator('#pi-settings').innerText(),/OpenCode Go|preflight|provision.*broker/i);
  assert.equal(turns,0);
  await ask('What should we check before handing off the change?','local-demo');
  await settings();
  await page.getByLabel('Provider',{exact:true}).selectOption('atlas-test');
  await page.getByLabel('Model',{exact:true}).selectOption('atlas-small-v1');
  await page.getByRole('button',{name:'Save profile',exact:true}).click();
  await page.locator('#pi-check').click();
  await page.locator('#pi-activate').click();
  await page.getByText('Test profile activated.',{exact:true}).waitFor();
  assert.equal(turns,1,'settings never send a turn');
  await ask('Suggest a verification step for the next contributor.','atlas-small-v1');
  assert.deepEqual({turns,errors,foreign},{turns:2,errors:0,foreign:0});
});
