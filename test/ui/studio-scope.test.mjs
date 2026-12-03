import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {fixtureClients, enrollDevice} from '../e2e/device-helper.mjs';

const {REDESIGN_IMAGE, REDESIGN_PLAYWRIGHT, REDESIGN_CHROMIUM} = process.env;
test('Studio drag proposal preserves approved graph; revoking a live reviewer clears private surfaces', {
  skip: !(REDESIGN_IMAGE && REDESIGN_PLAYWRIGHT && REDESIGN_CHROMIUM), timeout: 90000,
}, async t => {
  const docker = (...args) => execFileSync('docker', args, {encoding:'utf8', stdio:['ignore','pipe','pipe']}).trim();
  const name = `rf-studio-scope-${randomUUID()}`;
  const probe = createServer(); await new Promise(resolve => probe.listen(0,'127.0.0.1',resolve));
  const {port} = probe.address(); await new Promise(resolve => probe.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  docker('run','-d','--name',name,'--cap-drop','ALL','--security-opt','no-new-privileges','-e',`RIZZFORGE_ORIGIN=${origin}`,'-p',`127.0.0.1:${port}:7410`,REDESIGN_IMAGE);
  t.after(() => docker('rm','-fv',name));
  for(let i=0;i<100;i++){ if((await fetch(origin+'/readyz').catch(()=>null))?.ok)break; await delay(250); }
  const clients = fixtureClients(origin), reply = await clients.anonymous.send('setup','/internal/setup',{
    setupSecret:docker('exec',name,'cat','/data/setup-token'),displayName:'Studio owner',projectName:'Lantern research',
  });
  const owner = clients.human(reply), projectId = reply.body.actor.projectId;
  const internal = `/internal/projects/${projectId}`, api = `/api/v1/projects/${projectId}`;
  await owner.expect('sample',201,internal+'/sample',{});
  const before = await owner.expect('view',200,internal+'/view');
  const approved = await owner.expect('approve',201,api+'/specifications/brief/approve',{expectedRevision:before.revision,snapshotDigest:before.specification.digest});
  const snapshot = () => owner.expect('read snapshot',200,internal+'/snapshots/'+approved.digest);
  const frozen = await snapshot();
  const {chromium} = await import(pathToFileURL(REDESIGN_PLAYWRIGHT).href);
  const browser = await chromium.launch({executablePath:REDESIGN_CHROMIUM}); t.after(()=>browser.close());
  async function actorPage(header) {
    const context = await browser.newContext();
    const value = /^rizzforge_session=([^;]+);/.exec(header)?.[1];
    assert.ok(value,'expected a synthetic session');
    try { await context.addCookies([{name:'rizzforge_session',value,url:origin,httpOnly:true,sameSite:'Strict'}]); }
    catch { throw Error('Could not install test session'); }
    const page = await context.newPage(); await page.goto(origin+'/#studio');
    await page.locator('#connection-status').getByText(/Live · seq/).waitFor(); return page;
  }
  const page = await actorPage(reply.headers.getSetCookie()[0]);
  const source = page.locator('[data-artifact-id="marker"]'), target = page.locator('[data-artifact-id="pilot"]');
  await source.dragTo(target);
  await page.getByRole('dialog',{name:'Review proposed dependency'}).waitFor();
  assert.equal(await page.getByLabel('Source artifact').inputValue(),'marker');
  assert.equal(await page.getByLabel('Target artifact').inputValue(),'pilot');
  const post = page.waitForResponse(r => r.request().method()==='POST' && r.url().endsWith('/graph'));
  await page.getByRole('dialog').getByRole('button',{name:'Add relationship'}).click();
  const rejected = await post; assert.equal(rejected.status(),422); assert.equal((await rejected.json()).code,'dependency_cycle');
  await page.locator('#error').getByText(/create a cycle/).waitFor();
  assert.deepEqual(await snapshot(), frozen);
  const after = await owner.expect('working graph',200,internal+'/view');
  assert.deepEqual(after.edges,before.edges); assert.equal(after.specification.digest,approved.digest);

  const packet = await owner.expect('packet',200,'/internal/welcome-packet');
  let peerHeader;
  const peer = await enrollDevice({...clients,human:r=>{peerHeader=r.headers.getSetCookie()[0];return clients.human(r);}},owner,packet.instanceFingerprint,
    {role:'reviewer',purpose:'human_device',displayName:'Synthetic reviewer'});
  const reviewer = await actorPage(peerHeader);
  await reviewer.getByRole('button',{name:/Write the field guide/i}).waitFor();
  await owner.expect('revoke reviewer',200,`/internal/devices/${peer.me.deviceId}/revoke`,{});
  await reviewer.getByRole('heading',{name:'Session required'}).waitFor({timeout:12000});
  assert.equal(await reviewer.locator('[data-artifact-id], dialog, textarea, .rail').count(),0);
  assert.equal(await reviewer.getByText('Lantern research',{exact:true}).count(),0);
  await page.locator('#connection-status').getByText(/Live · seq/).waitFor();
});
