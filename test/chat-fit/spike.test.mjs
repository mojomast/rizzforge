import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {dirname} from 'node:path';
import test from 'node:test';

async function serve(t, entry) {
  const {CHAT_FIT_PLAYWRIGHT, CHROMIUM_BIN} = process.env;
  assert.ok(CHAT_FIT_PLAYWRIGHT && CHROMIUM_BIN, 'See docs/proofs/studio-chat.md');
  const {chromium} = await import(pathToFileURL(CHAT_FIT_PLAYWRIGHT));
  const nodeModules = process.env.CHAT_FIT_NODE_MODULES ?? fileURLToPath(new URL('../../apps/studio-client/node_modules',import.meta.url));
  const {build} = await import(pathToFileURL(`${nodeModules}/esbuild/lib/main.js`));
  const dir = dirname(fileURLToPath(import.meta.url));
  const {outputFiles} = await build({entryPoints:[`${dir}/${entry}.jsx`], bundle:true, outdir:'out',
    write:false, minify:true, format:'esm', target:'es2022', jsx:'automatic',conditions:['production','browser'],
    define:{'process.env.NODE_ENV':'"production"','process.env.IS_PREACT':'false'}, nodePaths:[nodeModules]});
  const output = outputFiles.find(file => file.path.endsWith('.js'));
  const css = outputFiles.find(file => file.path.endsWith('.css'))?.contents;
  const csp = "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
  const server = createServer((req,res) => {
    res.setHeader('Content-Security-Policy',csp);
    if (req.url === '/') res.writeHead(200,{'Content-Type':'text/html'}).end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Chat fit</title>${css ? '<link rel="stylesheet" href="/chat.css">' : ''}<main></main><script type="module" src="/spike.js"></script>`);
    else if (req.url === '/spike.js') res.writeHead(200,{'Content-Type':'text/javascript'}).end(output.contents);
    else if (req.url === '/chat.css' && css) res.writeHead(200,{'Content-Type':'text/css'}).end(css);
    else res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({executablePath:CHROMIUM_BIN,args:['--no-sandbox']});
  t.after(() => browser.close());
  const page = await browser.newPage();
  const requests = [], errors = [], violations = [];
  await page.exposeFunction('recordViolation', directive => violations.push(directive));
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', e => window.recordViolation(e.violatedDirective)));
  page.on('request',r => requests.push(r.url()));
  page.on('pageerror',e => errors.push(e.message));
  assert.equal((await page.goto(origin)).headers()['content-security-policy'],csp);
  return {page, verify:async () => {
    assert.deepEqual(violations,[]);
    assert.deepEqual(errors,[]);
    assert.deepEqual(requests.sort(),['/','/spike.js',...(css ? ['/chat.css'] : [])].map(path => `${origin}${path}`).sort());
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length),0);
    t.diagnostic(`Chromium ${browser.version()}, production-minified bundle ${output.contents.length} bytes, ${requests.length} same-origin requests`);
  }};
}

test('C0: assistant-ui external store, plain textarea, strict CSP and keyboard', {timeout:30_000}, async t => {
  const {page,verify} = await serve(t,'spike');
  await page.getByText('Synthetic welcome',{exact:true}).waitFor();
  await page.keyboard.press('Tab');
  const input = page.getByRole('textbox',{name:'Synthetic message'});
  assert.ok(await input.evaluate(e => e === document.activeElement));
  await page.keyboard.type('First line');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Second line');
  assert.equal(await input.inputValue(),'First line\nSecond line');
  await page.keyboard.press('Enter');
  await page.getByText('First line Second line',{exact:true}).waitFor();
  assert.equal(await input.inputValue(),'');
  await page.keyboard.type('Send via Tab');
  await page.keyboard.press('Tab');
  assert.ok(await page.getByRole('button',{name:'Send'}).evaluate(e => e === document.activeElement));
  await page.keyboard.press('Space');
  await page.getByText('Send via Tab',{exact:true}).waitFor();
  await verify();
});

test('C3: island request shapes, interview human gate, stale reads and failed draft preservation', {timeout:30_000}, async t => {
  const {page,verify} = await serve(t,'island');
  page.setDefaultTimeout(3500);
  await page.setViewportSize({width:320,height:800});
  const team = page.getByRole('textbox',{name:'Team message'});
  await team.fill('<b>Synthetic team message</b>');
  await page.evaluate(() => window.chatFixture.holdRead());
  await team.press('Enter');
  await page.getByText('<b>Synthetic team message</b>',{exact:true}).waitFor();
  await page.evaluate(() => window.chatFixture.releaseRead());
  await page.getByRole('radio',{name:'Ask Pi',exact:true}).check();
  const ask = page.getByRole('textbox',{name:'Question for Pi'});
  await ask.fill('Synthetic question for Pi');
  await ask.press('Enter');
  await page.getByText('Synthetic local reply',{exact:true}).waitFor();
  await page.getByRole('radio',{name:'Team',exact:true}).check();
  await team.fill('Draft must survive');
  await page.evaluate(() => window.chatFixture.failNext());
  await team.press('Enter');
  await page.getByRole('alert').waitFor();
  assert.equal(await team.inputValue(),'Draft must survive');
  await page.getByLabel('Interview topic').fill('Synthetic display');
  await page.getByRole('button',{name:'Start interview'}).click();
  const answer = page.getByRole('textbox',{name:'Your answer'});
  await answer.waitFor();
  assert.ok(await page.getByRole('radio',{name:'Ask Pi',exact:true}).isDisabled());
  await page.getByRole('button',{name:'Not sure',exact:true}).click();
  await page.getByRole('button',{name:'Update answer'}).waitFor();
  assert.equal(await answer.inputValue(),'Not sure');
  await answer.fill('Use a synthetic blue light');
  await page.getByRole('button',{name:'Update answer'}).click();
  const checkbox = page.getByRole('checkbox',{name:/synthetic blue light/});
  await checkbox.waitFor();
  const advance = page.getByRole('button',{name:'Advance interview'});
  assert.ok(await advance.isDisabled());
  await checkbox.check();
  await advance.click();
  await page.getByRole('button',{name:'Correct recap'}).click();
  await page.getByRole('textbox',{name:'Corrected recap'}).fill('Reviewed synthetic recap');
  await page.getByRole('button',{name:'Save correction'}).click();
  await page.getByRole('button',{name:'Stage proposal for review'}).click();
  await page.getByText('fixture-proposal',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Message 6',exact:true}).click();
  assert.equal(await page.evaluate(() => document.activeElement.id),'rf-chat-msg-message-6');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),320);
  const writes = await page.evaluate(() => window.chatFixture.requests.filter(x => x.body).map(x => [x.suffix,x.body]));
  assert.deepEqual(writes.map(([suffix]) => suffix),Array(writes.length).fill('conversation/action'));
  assert.deepEqual(writes.map(([,body]) => body),[
    {kind:'post',text:'<b>Synthetic team message</b>'}, {kind:'ask',text:'Synthetic question for Pi'}, {kind:'post',text:'Draft must survive'},
    {kind:'start',topic:'Synthetic display',template:'design'}, {kind:'answer',questionId:'message-4',expectedRevision:0,text:'Not sure'},
    {kind:'answer',questionId:'message-4',expectedRevision:1,text:'Use a synthetic blue light'},
    {kind:'advance',questionId:'message-4',expectedRevision:3,answerIds:['message-6']},
    {kind:'correct',expectedRevision:4,text:'Reviewed synthetic recap'}, {kind:'stage',expectedRevision:5},
  ]);
  await page.evaluate(() => window.chatFixture.viewOnly());
  await page.getByText(/Read-only\./).waitFor();
  assert.equal(await team.count(),0);
  assert.equal(await page.getByRole('button',{name:'Start interview'}).count(),0);
  await page.evaluate(() => window.chatFixture.destroy());
  assert.equal(await page.getByRole('heading',{name:'Project chat'}).count(),0);
  await verify();
});
