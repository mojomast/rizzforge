// Real container only; the secret is read into memory and never printed.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
const chromePath=process.env.CHROMIUM_BIN;
if (!chromePath) throw Error('Set CHROMIUM_BIN');
const origin='http://127.0.0.1:8080';
const until=async(fn,label)=>{for(let i=0;i<150;i++){const x=await fn();if(x)return x;await delay(100)}throw Error(label)};
await until(async()=> (await fetch(origin+'/setup').catch(()=>null))?.ok,'service unavailable');
const secret=execFileSync('docker',['exec','rizzforge-screens-temp','cat','/data/setup-token'],{encoding:'utf8'}).trim();
const profile=await mkdtemp('/tmp/opencode/screens-chrome-');
const chrome=spawn(chromePath,['--headless','--no-sandbox','--disable-dev-shm-usage','--disable-gpu','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore'});
let socket;
try {
 const port=(await until(()=>readFile(`${profile}/DevToolsActivePort`,'utf8').catch(()=>''),'chrome startup')).split('\n')[0];
 const endpoints=await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
 socket=new WebSocket(endpoints.find(e=>e.type==='page').webSocketDebuggerUrl); await once(socket,'open');
 let id=0; const pending=new Map(), exceptions=[];
 socket.addEventListener('message',({data})=>{const m=JSON.parse(data);if(m.method==='Runtime.exceptionThrown')exceptions.push(m.params.exceptionDetails.text);pending.get(m.id)?.(m)});
 const send=(method,params={})=>new Promise((resolve,reject)=>{const n=++id;pending.set(n,m=>{pending.delete(n);m.error?reject(Error(m.error.message)):resolve(m.result)});socket.send(JSON.stringify({id:n,method,params}))});
 await send('Runtime.enable'); await send('Page.enable');
 const run=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value};
 const text=s=>until(()=>run(`document.body?.innerText.includes(${JSON.stringify(s)})`),`missing: ${s}`);
 const click=s=>until(()=>run(`(()=>{const e=[...document.querySelectorAll('button,a,summary')].find(x=>x.checkVisibility()&&x.textContent.trim()===${JSON.stringify(s)});if(!e)return false;e.focus();e.click();return true})()`),`missing control: ${s}`);
 const key=async(key,code,n)=>{for(const type of ['keyDown','keyUp'])await send('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:n,...(type==='keyDown'&&key==='Enter'?{text:'\r'}:{})})};
 const capture=async name=>{await delay(300);const {data}=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(`docs/screenshots/${name}.png`,Buffer.from(data,'base64'))};
 await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1100,deviceScaleFactor:1,mobile:false});
 await send('Page.navigate',{url:origin+'/setup'}); await text('Create your workspace');
 await key('Tab','Tab',9); assert.equal(await run('document.activeElement.textContent'),'Skip to main content'); await key('Enter','Enter',13);assert.equal(await run('document.activeElement.id'),'main');
 await run(`document.querySelector('[name=setupSecret]').value=${JSON.stringify(secret)};document.querySelector('[name=displayName]').value='Garden director';document.querySelector('[name=projectName]').value='Night garden'`);
 await click('Create workspace');await text('Start with a source note');await click('Load Night garden demo');await text('Load synthetic demo');await key('Escape','Escape',27);assert.equal(await run('document.activeElement.textContent'),'Load Night garden demo');await click('Load Night garden demo');await click('Load synthetic demo');await text('Synthetic demo');await text('Semantic canvas');await capture('studio');
 await click('Specification');await click('Approve specification');await click('Approve revision');await text('Specification approved.');await click('Plan & board');await click('Preview plan');await text('Depends on:');assert.deepEqual(await run(`[...document.querySelectorAll('.wave h4')].map(x=>x.textContent)`),['Wave 1','Wave 2']);await capture('plan');
 await click('Release wave 1');await click('Release wave');await text('visible cards');await click('Mission Control');await text('Which marker finish should the pilot use?');await text('Illustrative only.');await capture('mission-control');
 const ax=await send('Accessibility.getFullAXTree');const unnamed=ax.nodes.filter(n=>n.role?.value==='button'&&!n.name?.value&&!n.ignored).length;console.log('AX unnamed buttons:',unnamed);assert.equal(unnamed,0);
 await send('Emulation.setDeviceMetricsOverride',{width:360,height:800,deviceScaleFactor:1,mobile:true});await click('Studio');await text('Semantic canvas');console.log('Mobile widths:',await run('JSON.stringify({viewport:innerWidth,document:document.documentElement.scrollWidth})'));assert.ok(await run('document.documentElement.scrollWidth<=360'));console.log('Runtime exceptions:',exceptions.length);assert.deepEqual(exceptions,[]);
} finally {socket?.close();chrome.kill('SIGTERM');await once(chrome,'exit').catch(()=>{});await rm(profile,{recursive:true,force:true})}
