import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

const docker = (...args) => execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();

test('C3 shipped: explicit demo ask and human interview through the production entry point', {timeout:90_000}, async t => {
  const {RIZZFORGE_ORIGIN:origin,RIZZFORGE_TEST_CONTAINER:name,CHAT_FIT_PLAYWRIGHT,CHROMIUM_BIN} = process.env;
  assert.ok(origin && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && /^rizzforge-chat-[a-f0-9-]{36}$/.test(name) && CHAT_FIT_PLAYWRIGHT && CHROMIUM_BIN,
    'Use test/chat-fit/run-shipped.sh');
  const verify = docker('inspect','--format','{{json .Mounts}}\n{{json .NetworkSettings.Ports}}',name).split('\n');
  assert.ok(JSON.parse(verify[0]).some(m => m.Name === name && m.Destination === '/data'));
  assert.deepEqual(JSON.parse(verify[1])['7410/tcp'],[{HostIp:'127.0.0.1',HostPort:new URL(origin).port}]);
  const {chromium} = await import(pathToFileURL(CHAT_FIT_PLAYWRIGHT));
  const browser = await chromium.launch({executablePath:CHROMIUM_BIN,args:['--no-sandbox','--disable-dev-shm-usage']});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1360,height:960}});
  page.setDefaultTimeout(10000);
  const external = [], errors = [], violations = [], writes = [], assets = [];
  await page.exposeFunction('recordCsp', directive => violations.push(directive));
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation',e => window.recordCsp(e.violatedDirective)));
  page.on('pageerror',error => errors.push(error.name));
  page.on('request',r => {
    const url = new URL(r.url());
    if (url.origin !== origin) external.push(url.origin);
    if (url.pathname.startsWith('/studio-ui/')) assets.push(url.pathname);
    if (url.pathname.endsWith('/conversation/action') && r.method() === 'POST') writes.push(r.postDataJSON());
  });
  const response = suffix => page.waitForResponse(r => new URL(r.url()).pathname.endsWith(suffix) && r.request().method() === 'POST');
  const setup = await page.goto(`${origin}/setup`);
  assert.equal(setup.headers()['content-security-policy'], "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    await page.locator('[name=setupSecret]').fill(docker('exec',name,'cat','/data/setup-token'));
    await page.locator('[name=displayName]').fill('Synthetic owner');
    await page.locator('[name=projectName]').fill('Synthetic chat proof');
    const setupReply = response('/internal/setup');
    await page.getByRole('button',{name:'Create workspace'}).click();
    assert.equal((await setupReply).status(),201);
  } catch { throw new Error('Disposable browser setup failed'); }
  assert.equal(assets.length,0,'chat assets must not load before opening chat');
  // A new contributor can ask for help on an empty project.
  await page.goto(`${origin}/#chat`);
  await page.getByRole('heading',{name:'Project chat'}).waitFor();
  assert.ok(assets.includes('/studio-ui/chat.js') && assets.includes('/studio-ui/chat.css'));
  assert.equal(assets.includes('/studio-ui/sketch.js'),false);
  assert.equal(assets.includes('/studio-ui/map.js'),false);
  const team = page.getByRole('textbox',{name:'Team message'});
  const prompt = 'Synthetic team post <b>remains plain text</b>';
  await team.fill(prompt);
  await team.press('Enter');
  await page.getByText(prompt,{exact:true}).waitFor();
  assert.deepEqual(writes,[{kind:'post',text:prompt}]);
  await page.getByRole('radio',{name:'Ask Pi',exact:true}).check();
  await page.getByText(/deterministic local demo/).waitFor();
  const ask = page.getByRole('textbox',{name:'Question for Pi'});
  await ask.fill('Describe the synthetic display review.');
  await ask.press('Enter');
  await page.locator('.rf-chat-entry[data-kind=pi]').waitFor();
  assert.deepEqual(writes[1],{kind:'ask',text:'Describe the synthetic display review.'});
  const edits=[]; page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/canvas/command'))edits.push(r.postDataJSON());});
  await ask.fill('add note: First contribution');await ask.press('Enter');
  await page.getByRole('button',{name:'Review canvas suggestion'}).click();
  const authorize=page.getByRole('button',{name:'Authorize and send via Pi'});
  await authorize.waitFor();assert.equal(edits.length,0,'asking and reviewing cannot write the canvas');
  const accepted=response('/canvas/command');await authorize.click();const applied=await accepted;
  assert.equal(applied.status(),200);assert.equal(edits.length,1);assert.equal(edits[0].via,'pi');
  assert.equal((await applied.json()).elements.filter(e=>e.text==='First contribution').length,1);
  await page.getByLabel('Interview topic').fill('Synthetic display requirement');
  await page.getByRole('button',{name:'Start interview'}).click();
  const interview = page.getByRole('region',{name:'Interview',exact:true});
  await interview.getByText('Awaiting answers',{exact:true}).waitFor();
  assert.ok(await page.getByRole('radio',{name:'Ask Pi',exact:true}).isDisabled());
  for (const answer of ['Synthetic team needs a simple display.','Use a small synthetic display.','Review the display with the synthetic team.']) {
    await interview.getByRole('textbox',{name:'Your answer'}).fill(answer);
    await interview.getByRole('button',{name:'Submit answer'}).click();
    const next = interview.getByRole('button',{name:'Advance interview'});
    const selected = interview.getByRole('checkbox',{name:`Synthetic owner ${answer}`});
    await selected.waitFor();
    assert.ok(await next.isDisabled());
    await selected.check();
    const advanced = response('/conversation/action');
    await next.click();
    assert.ok((await advanced).ok(), 'advance question');
    await selected.waitFor({state:'detached'});
  }
  await interview.getByText('Review recap',{exact:true}).waitFor();
  await interview.getByRole('button',{name:'Correct recap'}).click();
  const recap = 'Reviewed synthetic recap with display size and validation.';
  await interview.getByRole('textbox',{name:'Corrected recap'}).fill(recap);
  await interview.getByRole('button',{name:'Save correction'}).click();
  const staged = response('/conversation/action');
  await interview.getByRole('button',{name:'Stage proposal for review'}).click();
  assert.ok((await staged).ok(),'stage sourced proposal');
  await interview.getByText(/Proposal staged for human review/).waitFor();
  await page.reload();
  await interview.getByText(recap,{exact:true}).waitFor();
  assert.deepEqual(writes.map(body => body.kind),['post','ask','ask','start','answer','advance','answer','advance','answer','advance','correct','stage']);
  await interview.getByRole('link',{name:'Open Studio proposal queue'}).click();
  await page.getByRole('heading',{name:'Pi proposal queue'}).waitFor();
  assert.deepEqual(external,[]);
  assert.deepEqual(errors,[]);
  assert.deepEqual(violations,[]);
  assert.equal(await page.evaluate(() => localStorage.length+sessionStorage.length),0);
  t.diagnostic(`Chromium ${browser.version()}, real app under production CSP, ${new Set(assets).size} distinct same-origin lazy assets`);
});
