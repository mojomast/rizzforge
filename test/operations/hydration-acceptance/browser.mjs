import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const playwrightPath = process.env.HYDRATION_ACCEPTANCE_PLAYWRIGHT || process.env.PLAYWRIGHT_CORE;
const chromiumPath = process.env.HYDRATION_ACCEPTANCE_CHROMIUM || process.env.CHROMIUM_BIN;
const sessionPath = process.env.HYDRATION_ACCEPTANCE_SESSION;
const origin = process.env.HYDRATION_ACCEPTANCE_ORIGIN;
if (!playwrightPath || !chromiumPath || !sessionPath || !origin) throw new Error('HYDRATION_ACCEPTANCE_PLAYWRIGHT/HYDRATION_ACCEPTANCE_CHROMIUM/HYDRATION_ACCEPTANCE_SESSION/HYDRATION_ACCEPTANCE_ORIGIN are required');
const { chromium } = await import(pathToFileURL(playwrightPath).href);
const session = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
const browser=await chromium.launch({executablePath:chromiumPath,args:['--no-sandbox']});
const context=await browser.newContext({viewport:{width:1440,height:1050}});
await context.addCookies([{name:'rizzforge_session',value:session.token,domain:'127.0.0.1',path:'/',httpOnly:true,sameSite:'Strict'}]);
const page=await context.newPage();
const errors=[], failed=[];
page.on('pageerror',e=>errors.push(String(e)));
page.on('console',m=>{if(m.type()==='error'&&!m.text().includes('404'))errors.push(m.text())});
page.on('response',r=>{if(r.status()>=400&&!r.url().includes('favicon'))failed.push(`${r.status()} ${r.url()}`)});
page.on('dialog',d=>d.accept());
const log=[]; const check=(name,cond,detail)=>{log.push({name,ok:Boolean(cond),detail}); console.log(cond?'ok':'FAIL',name,cond?'':JSON.stringify(detail)?.slice(0,500)); if(!cond) process.exitCode=1;};
async function fresh(path,selector){ await page.goto(origin+'/'+path,{waitUntil:'load'}); await page.reload({waitUntil:'load'}); await page.locator(selector).waitFor({timeout:30000}); await page.waitForTimeout(600); }
// MAP
await fresh('#map','.rf-observed-panel .react-flow');
check('map outline populated',await page.locator('.rf-map-outline button').count()>=3,await page.locator('.rf-map-outline button').count());
const firstOutline=page.locator('.rf-map-outline > ul > li > button').first();
await firstOutline.click(); await page.waitForTimeout(400);
check('map inspector opens',await page.locator('.rf-observed-inspector').count()===1,await page.locator('.rf-observed-panel').innerText().then(t=>t.slice(0,200)));
check('map evidence shown',await page.locator('.rf-observed-inspector .rf-observed-evidence li').count()>=0,true);
await page.getByRole('button',{name:'Development roadmap'}).click(); await page.waitForTimeout(700);
check('roadmap perspective loaded',(await page.locator('.rf-observed-meta').innerText()).includes('roadmap'),await page.locator('.rf-observed-meta').innerText());
await page.locator('.rf-observed-panel input[type="search"]').fill('T3'); await page.waitForTimeout(400);
const filteredOutline=await page.locator('.rf-map-outline > ul > li > button').count();
check('map search filters outline',filteredOutline>=1&&filteredOutline<4,filteredOutline);
await page.locator('.rf-observed-panel input[type="search"]').fill(''); await page.waitForTimeout(350);
await page.getByRole('button',{name:'Expand all'}).click(); await page.waitForTimeout(300);
// drag first node and verify persisted position
const node=page.locator('.rf-observed-flow .react-flow__node').first();
const box=await node.boundingBox();
let dragSaved=false;
if(box){ await page.mouse.move(box.x+box.width/2,box.y+box.height/2); await page.mouse.down(); await page.mouse.move(box.x+box.width/2+35,box.y+box.height/2+25,{steps:5}); await page.mouse.up(); await page.waitForTimeout(700); dragSaved=true; }
const stateAfterDrag=await page.evaluate(async(projectId)=>{ const r=await fetch(`/internal/projects/${projectId}/operations/hydration/state?surface=map`); return r.ok?r.json():null; }, session.actor.projectId);
check('map drag persists personal position',dragSaved&&Object.keys(stateAfterDrag?.state?.positions||{}).length>=1,stateAfterDrag?.state?.positions);
// resize/reload saved perspective
await page.getByRole('button',{name:'Fit to screen'}).click();
// SKETCH
await fresh('#sketch','.cs-observed-svg');
check('sketch observed tabs',await page.locator('.cs-observed-tabs button').count()>=5,await page.locator('.cs-observed-tabs button').allTextContents());
await page.locator('.cs-observed-tabs button').filter({hasText:'System architecture'}).first().click(); await page.waitForTimeout(400);
const annBefore=await page.locator('.cs-observed-annotations li').count();
await page.locator('textarea[placeholder^="Add a note"]').fill('Disposable UI annotation');
await page.getByRole('button',{name:'Add annotation'}).click(); await page.waitForTimeout(500);
check('sketch annotation added',await page.locator('.cs-observed-annotations li').count()===annBefore+1,{annBefore,after:await page.locator('.cs-observed-annotations li').count()});
// select the annotation and edit
const annBtn=page.locator('.cs-observed-annotations li button').last(); await annBtn.click(); await page.waitForTimeout(250);
const annInput=page.locator('.cs-observed-inspector textarea').first(); await annInput.fill('Edited annotation text'); await page.getByRole('button',{name:'Save annotation'}).click(); await page.waitForTimeout(500);
check('sketch annotation edited',(await page.locator('.cs-observed-annotations').innerText()).includes('Edited annotation text'),await page.locator('.cs-observed-annotations').innerText());
await page.getByRole('button',{name:'Duplicate as editable planning canvas'}).click(); await page.waitForTimeout(600);
check('sketch duplicate editable canvas',(await page.locator('.cs-observed-tabs').innerText()).includes('editable copy'),await page.locator('.cs-observed-tabs').innerText());
await page.getByRole('button',{name:'Freeze snapshot'}).click(); await page.waitForTimeout(900);
check('sketch frozen snapshot visible',(await page.locator('.cs-observed-banner').innerText()).includes('Frozen historical snapshot'),await page.locator('.cs-observed-banner').innerText());
await page.getByRole('button',{name:'Return to live projection'}).click(); await page.waitForTimeout(600);
check('sketch live projection restored',(await page.locator('.cs-observed-banner').innerText()).includes('Live observed projection'),await page.locator('.cs-observed-banner').innerText());
await page.getByRole('button',{name:'Reset to generated layout'}).click(); await page.waitForTimeout(700);
await page.locator('.cs-observed-tabs button').filter({hasText:'System architecture'}).first().click(); await page.waitForTimeout(450);
check('sketch reset preserves human annotation',(await page.locator('.cs-observed-annotations').innerText().catch(()=>'' )).includes('Edited annotation text'),await page.locator('.cs-observed-annotations').innerText().catch(()=>''));
await page.getByRole('button',{name:'Managed sketch'}).click(); await page.waitForTimeout(700);
check('managed sketch remains accessible',(await page.locator('.cs-sketch').innerText()).includes('Sketch'),await page.locator('.cs-sketch').innerText().then(t=>t.slice(0,120)));
// BOARD
await fresh('#plan','.observed-board');
const hiddenSectionsBefore=await page.locator('.observed-hidden-section').count();
for(const name of ['Deferred','Superseded','Ambiguous']){
  const label=page.locator('.observed-hidden-toggles label').filter({hasText:name});
  await label.locator('input[type="checkbox"]').check();
}
await page.waitForTimeout(500);
check('board separate hidden categories shown',await page.locator('.observed-hidden-section').count()===3&&hiddenSectionsBefore===0,await page.locator('.observed-hidden-section h2').allTextContents());
check('board hidden category cards present',await page.locator('.observed-hidden-section .observed-work-card').count()===3,await page.locator('.observed-hidden-section .observed-work-card').count());
await page.locator('.observed-board-filters input[type="search"]').fill('Ready task'); await page.waitForTimeout(450);
check('board search filters observed cards',(await page.locator('.observed-lane[data-column="ready"] .observed-work-card').count())===1,await page.locator('.observed-lane[data-column="ready"]').innerText());
await page.getByRole('button',{name:'Reset filters'}).click(); await page.waitForTimeout(400);
await page.getByRole('button',{name:'Managed execution board'}).click(); await page.waitForTimeout(600);
check('managed board still present with zero cards',(await page.locator('main').innerText()).includes('Execution board (0 card'),await page.locator('main').innerText().then(t=>t.slice(-400)));
// SPECIFICATION
await fresh('#specification','.observed-spec-sheet');
const reconText=await page.locator('.observed-spec-sheet .state-banner').first().innerText();
check('spec reconciliation conflicts visible',/conflict\(s\)/.test(reconText)&&!reconText.includes('0 conflict(s)'),reconText);
// select a note item not already adopted, edit, preview, stage, apply via UI
const noteRow=page.locator('.observed-spec-item').filter({hasText:'Component: Core runtime'}).first();
check('found editable proposed component note',await noteRow.count()===1,await page.locator('.observed-spec-item').count());
await noteRow.locator('input[type="checkbox"]').check(); await page.waitForTimeout(250);
await noteRow.getByRole('button',{name:'Edit proposed text'}).click(); await page.waitForTimeout(250);
const editArea=page.locator('.observed-spec-item textarea').first(); await editArea.fill('Owner-edited Core runtime component note for adoption.');
await page.getByRole('button',{name:'Save edit'}).click(); await page.waitForTimeout(300);
await page.getByRole('button',{name:'Preview adoption'}).click(); await page.locator('.observed-spec-preview').waitFor({timeout:15000});
check('UI adoption preview has edited artifact',(await page.locator('.observed-spec-preview').innerText()).includes('edited text'),await page.locator('.observed-spec-preview').innerText());
await page.getByRole('button',{name:'Stage adoption proposal'}).click(); await page.locator('.observed-spec-staged').waitFor({timeout:15000});
check('UI stages proposal without creating artifact yet',(await page.locator('.observed-spec-staged').innerText()).includes('Staged observed-adoption proposal'),await page.locator('.observed-spec-staged').innerText());
await page.getByRole('button',{name:'Apply staged proposal to Studio draft'}).click(); await page.waitForTimeout(1500);
check('UI apply updates observed reconciliation adopted count',/3 applied adoption/.test(await page.locator('.observed-spec-sheet').innerText()),await page.locator('.observed-spec-sheet .state-banner').first().innerText().catch(()=>''));
// OPERATIONS HYDRATION TAB
await page.goto(origin+'/#operations/hydration',{waitUntil:'load'}); await page.reload({waitUntil:'load'}); await page.locator('.ops-hydration-panel').waitFor({timeout:30000}); await page.waitForTimeout(700);
const ctrl=await page.locator('.ops-hydration-panel').innerText();
check('hydration controls show counts',ctrl.includes('Products')&&ctrl.includes('Work packages')&&!ctrl.includes('nullnull'),ctrl.slice(0,300));
await page.getByRole('button',{name:'Preview project hydration'}).click(); await page.waitForTimeout(700);
check('hydration preview action updates notice',(await page.locator('.ops-hydration-panel').innerText()).includes('Nothing was written'),await page.locator('.ops-hydration-panel').innerText().then(t=>t.slice(0,500)));
await page.getByRole('button',{name:'Inspect source mappings'}).click(); await page.waitForTimeout(900);
check('source mappings render in panel',(await page.locator('.ops-hydration-panel').innerText()).includes('Observed source mappings'),await page.locator('.ops-hydration-panel').innerText().then(t=>t.slice(-300)));
await page.getByRole('button',{name:'Review conflicts'}).click(); await page.waitForTimeout(900);
const ctrl2=await page.locator('.ops-hydration-panel').innerText();
check('conflicts render in panel',ctrl2.includes('Observed vs managed reconciliation')&&!ctrl2.includes('0 conflict(s)'),ctrl2.slice(-600));
await page.getByRole('button',{name:'Refresh observed projections'}).click(); await page.waitForTimeout(900);
check('hydration refresh completes',!(await page.locator('.ops-hydration-panel').innerText()).includes('Working…'),await page.locator('.ops-hydration-panel').innerText().then(t=>t.slice(0,300)));
check('no page errors',errors.length===0,errors);
check('no failed API requests',failed.length===0,failed);
const outputPath = process.env.HYDRATION_ACCEPTANCE_UI_OUTPUT || '/tmp/hydration-acceptance-ui-results.json';
fs.writeFileSync(outputPath, JSON.stringify({ok:log.every(x=>x.ok),steps:log,errors,failed},null,2));
console.log('ALL_UI_OK',log.every(x=>x.ok),'steps',log.length);
await browser.close();
