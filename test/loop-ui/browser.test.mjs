import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

const {CONTRIBUTOR_PLAYWRIGHT: playwright, CONTRIBUTOR_CHROMIUM: executablePath} = process.env;
const root = new URL('../../', import.meta.url);
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return {promise,resolve}; };

test('Studio and Chat stage, recover and authorize explicitly against current revisions', {skip:!playwright || !executablePath, timeout:35000}, async t => {
  const actor = {workspaceId:'workspace',projectId:'project',actorId:'owner',deviceId:'device',role:'owner',actorType:'human',displayName:'Synthetic owner',scopes:['project:read','proposal:apply']};
  const project = {id:'project',name:'Synthetic garden'}, otherProject = {id:'other-project',name:'Synthetic orchard'};
  const pi = {mode:'go',revision:2,providerId:'opencode-go',modelId:'kimi-k3'};
  const artifacts = [
    {id:'requirement',type:'requirement',title:'Garden path',revision:1,content:{text:'Mark the path'}},
    {id:'acceptance',type:'acceptance',title:'Walk the circuit',revision:1,content:{text:'Walk the circuit without assistance'}},
    {id:'other',type:'note',title:'Unselected note',revision:1,content:{text:'Unselected note text'}},
  ];
  let revision = 1, sequence = 0, proposal = null, turn = null, messages = [], canvasRevision = 1;
  let viewGate, applyGate, canvasGate;
  const legacyGate = deferred(), firstRead = deferred(), initialStatusGate = deferred();
  let planReads = 0, documents = 0, holdRead;
  const otherReads = [];
  const events = new Set(), planWrites = [], applyWrites = [], chatWrites = [], canvasWrites = [];
  const history = '11111111-1111-4111-8111-111111111111';
  const emit = (type = 'project.changed') => {
    const sequenceId = String(++sequence);
    const payload = {workspaceId:'workspace',projectId:'project',sequence:sequenceId,type};
    for (const res of events) res.write(`id: ${sequenceId}\nevent: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);
  };
  const conversation = () => ({revision,messages,interview:null,turn,capabilities:{post:true,facilitate:true}});
  const canvas = () => ({version:1,projectId:'project',workspaceId:'workspace',revision:canvasRevision,graphRevision:1,
    nodes:[],edges:[],elements:[],positions:[],history:[],capabilities:{edit:true,facilitate:true}});
  const observed = deferred();
  const server = createServer(async (req,res) => {
    const path = new URL(req.url,'http://127.0.0.1').pathname;
    const send = (value,status=200) => { res.writeHead(status,{'Content-Type':'application/json'}); res.end(JSON.stringify(value)); };
    try {
      if (path === '/internal/session') return send({csrf:'synthetic',actor});
      if (path === '/api/v1/projects') return send({items:[project,otherProject]});
      const other = path.split('/').includes(otherProject.id);
      if (path.endsWith('/event-snapshot')) {
        res.setHeader('Rizzforge-Event-History',history);
        return send({workspaceId:'workspace',projectId:other ? otherProject.id : project.id,sequence:String(sequence),cards:[],decisions:[]});
      }
      if (path.endsWith('/events')) {
        res.writeHead(200,{'Content-Type':'text/event-stream','Rizzforge-Event-History':history});
        res.write(': loopback fixture\n\n'); events.add(res);
        req.once('close',()=>events.delete(res)); observed.resolve(); return;
      }
      if (path.endsWith('/view')) {
        if (viewGate) await viewGate.promise;
        const config = other ? {mode:'demo',revision:1} : pi;
        return send({project:other ? otherProject : project,pi:config,revision,watermark:String(sequence),artifacts,edges:[],proposals:!other && proposal?[proposal]:[],
          specification:{id:'brief',revision,state:'draft',artifactIds:artifacts.map(a=>a.id)},cards:[],decisions:[],plans:[],
          capabilities:{workspace:'live',pi:config.mode},authority:{...actor,canApplyProposal:true}});
      }
      if (path.endsWith('/mission') || path.endsWith('/decision-inbox')) return send({});
      if (path.endsWith('/pi/invocations')) { await legacyGate.promise; return send({items:[]}); }
      if (path.endsWith('/conversation') && req.method === 'GET') {
        if (other) otherReads.push(path);
        if (++planReads === 1) {
          firstRead.resolve(); await initialStatusGate.promise;
          return send({},503);
        }
        if (holdRead) {
          const { started, release, value } = holdRead;
          holdRead = null;
          started.resolve(); await release.promise;
          return send(value);
        }
        return send(conversation());
      }
      if (path.endsWith('/canvas') && req.method === 'GET') return send(canvas());
      if (req.method === 'POST') {
        let raw = ''; for await (const chunk of req) raw += chunk;
        const body = JSON.parse(raw);
        if (path.endsWith('/conversation/action')) {
          if (body.kind === 'plan') {
            planWrites.push(body);
            if (planWrites.length === 1) return send({code:'stale_revision'},409);
            turn = {kind:'plan',id:'turn',state:'queued',modelId:pi.modelId,proposalId:null};
            return send(conversation());
          }
          chatWrites.push(body);
          if (chatWrites.length === 1) return send({code:'revision_conflict'},409);
          messages = [{id:'msg',kind:'pi',seq:1,authorName:'Pi',text:'Review this local command',at:new Date().toISOString(),canvasRequest:'add note: Synthetic marker'}];
          return send(conversation());
        }
        if (path.endsWith('/proposals/proposal/apply')) {
          applyWrites.push(body); if (applyGate) await applyGate.promise;
          proposal = {...proposal, revision:2, state:'accepted'}; ++revision;
          return send(proposal);
        }
        if (path.endsWith('/canvas/command')) {
          canvasWrites.push(body); if (canvasGate) await canvasGate.promise;
          ++canvasRevision; return send(canvas());
        }
      }
      const asset = path === '/' ? 'apps/web/index.html' : ['/app.js','/style.css'].includes(path) ? `apps/web${path}` :
        /^\/studio-ui\/(?:chunks\/)?[\w.-]+\.(?:js|css)$/.test(path) ? `apps/studio-client/dist/${path.slice('/studio-ui/'.length)}` : null;
      if (!asset) return send({},404);
      const content = await readFile(new URL(asset,root));
      res.writeHead(200,{'Content-Type':asset.endsWith('.js')?'text/javascript':asset.endsWith('.css')?'text/css':'text/html'}).end(content);
    } catch { if (!res.headersSent) send({},500); else res.end(); }
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{legacyGate.resolve(); initialStatusGate.resolve();});
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin = `http://127.0.0.1:${server.address().port}`;
  const {chromium} = await import(pathToFileURL(playwright));
  const browser = await chromium.launch({executablePath,headless:true,args:['--no-sandbox']});
  t.after(()=>browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(6000);
  const errors = [], foreign = [];
  page.on('pageerror',e=>errors.push(String(e)));
  page.on('request',r=>{if(r.isNavigationRequest()) documents++;});
  await page.route('**/*',r=>new URL(r.request().url()).origin === origin ? r.continue() : (foreign.push(r.request().url()),r.abort()));
  viewGate = deferred();
  await page.goto(origin+'/#studio');
  assert.equal(planReads,0);
  viewGate.resolve(); viewGate = null;
  await observed.promise;
  const form = page.getByRole('form',{name:'Plan with OpenCode Go (live)'});
  const sendPlan = form.getByRole('button',{name:'Send to OpenCode Go'});
  const status = page.locator('#pi-planning-status');
  await firstRead.promise;
  await status.getByText('Checking live planning status…',{exact:true}).waitFor();
  assert.equal(await sendPlan.isDisabled(),true);
  initialStatusGate.resolve();
  await sendPlan.click({trial:true});
  assert.deepEqual(planWrites,[]);
  // A GET that started under the old selected profile cannot mark the new
  // profile queued, even if its stale response arrives after the new GET.
  const staleRead = {started:deferred(),release:deferred(),value:{...conversation(),turn:{kind:'plan',id:'old-turn',state:'queued'}}};
  holdRead = staleRead;
  t.after(()=>staleRead.release.resolve());
  await page.getByRole('button',{name:'Reload planning status'}).click();
  await staleRead.started.promise;
  pi.revision++; pi.modelId = 'deepseek-v4.1-flash'; emit();
  await page.getByText(/Active live model: opencode-go \/ deepseek-v4.1-flash/).waitFor();
  await sendPlan.click({trial:true});
  staleRead.release.resolve();
  assert.deepEqual(planWrites,[]);
  await form.getByText(/sends a fixed planning instruction and short excerpts/).waitFor();
  await form.getByText(/1\. Review.*2\. Apply.*3\. Approve/).waitFor();
  await form.getByLabel('Requirement').selectOption('requirement');
  await form.getByLabel(/Walk the circuit/).check();
  await form.getByRole('button',{name:'Send to OpenCode Go'}).click();
  await page.getByText(/selected revision changed.*Nothing was retried/).waitFor();
  const planBody = {kind:'plan',expectedConfigRevision:pi.revision,requirement:{id:'requirement',revision:1},acceptance:[{id:'acceptance',revision:1}]};
  assert.deepEqual(planWrites,[planBody]);
  await page.getByRole('button',{name:'Reload planning status'}).click();
  await page.getByText(/status reloaded. No request was sent/).waitFor().catch(async err => {
    throw new Error(`Reload did not unlock planning (status: ${await status.textContent()}, GETs: ${planReads})`,{cause:err});
  });
  assert.deepEqual(planWrites,[planBody]);
  await form.getByRole('button',{name:'Send to OpenCode Go'}).click();
  await status.getByText(/Live planning: queued/).waitFor();
  assert.deepEqual(planWrites,[planBody,planBody]);
  const bases = [planBody.requirement,...planBody.acceptance];
  proposal = {id:'proposal',revision:1,state:'open',baseRevisions:bases,sourceIds:['requirement','acceptance'],
    changes:[{type:'set_requirement',id:'requirement',value:{statement:'Mark every turn',acceptanceIds:['acceptance']},provenance:{mode:'go',providerId:pi.providerId,modelId:pi.modelId,configRevision:pi.revision,profileId:'profile',profileRevision:1,turnId:'turn'}}]};
  turn = {...turn,state:'completed',proposalId:'proposal'};
  viewGate = deferred();
  await status.getByText(/Live planning: completed/).waitFor();
  await page.getByText('Loading proposals…',{exact:true}).waitFor();
  viewGate.resolve(); viewGate = null;
  await status.getByText(/A staged proposal is available/).waitFor();
  assert.equal(await sendPlan.isEnabled(),true);
  const readsAfterCompletion = planReads;
  await new Promise(resolve=>setTimeout(resolve,2700)); // longer than one pending poll
  assert.equal(planReads,readsAfterCompletion,'completed planning does not keep polling');
  assert.deepEqual(planWrites,[planBody,planBody]);
  legacyGate.resolve();
  const card = page.locator('[data-pi-proposal-id=proposal]');
  await card.getByText('OpenCode Go · live',{exact:true}).waitFor();
  await card.getByText('Mark every turn',{exact:true}).waitFor();
  await card.getByRole('button',{name:'Apply proposal'}).click();
  await page.keyboard.press('Escape'); assert.equal(applyWrites.length,0);
  await card.getByRole('button',{name:'Apply proposal'}).click();
  const modal = page.getByRole('dialog');
  // A live base revision update while reviewing must invalidate authorization.
  artifacts[0].revision = 2; ++revision; emit('artifact.updated');
  await page.locator('#status').getByText('Live update applied (artifact.updated).',{exact:true}).waitFor();
  await modal.getByRole('button',{name:'Apply proposal'}).click();
  await modal.waitFor({state:'hidden'}); assert.equal(applyWrites.length,0);
  await page.getByText(/changed after review/).waitFor();
  proposal = {...proposal,baseRevisions:[{id:'requirement',revision:2},bases[1]]}; ++revision; emit();
  await card.getByRole('button',{name:'Apply proposal'}).click();
  applyGate = deferred();
  await modal.getByRole('button',{name:'Apply proposal'}).click();
  await page.keyboard.press('Escape'); assert.equal(await modal.isVisible(),true);
  applyGate.resolve();
  await modal.waitFor({state:'hidden'}); assert.equal(applyWrites.length,1);

  await page.getByRole('link',{name:'Chat with Pi',exact:true}).first().click();
  const composer = page.getByLabel('Team message');
  await composer.fill('Synthetic draft');
  await page.getByRole('button',{name:'Post to team'}).click();
  await page.getByRole('alert').getByText(/unsent message is preserved/).waitFor();
  assert.equal(await composer.inputValue(),'Synthetic draft');
  await page.getByRole('button',{name:'Refresh chat'}).click();
  await page.getByRole('button',{name:'Post to team'}).click();
  await page.getByRole('button',{name:'Review canvas suggestion'}).click();
  assert.deepEqual(chatWrites,[{kind:'post',text:'Synthetic draft'},{kind:'post',text:'Synthetic draft'}]);
  const authorize = page.getByRole('button',{name:'Authorize and send via Pi'});
  await authorize.waitFor(); assert.equal(canvasWrites.length,0);
  ++canvasRevision; emit();
  await page.getByText(/Preview discarded/).waitFor(); assert.equal(canvasWrites.length,0);
  await page.getByRole('button',{name:'Review canvas suggestion'}).click();
  await authorize.waitFor(); canvasGate = deferred();
  await authorize.dblclick(); canvasGate.resolve();
  await page.getByText('Canvas command accepted.').waitFor();
  assert.equal(canvasWrites.length,1);
  await page.getByRole('link',{name:'Studio',exact:true}).first().click();
  const switcher = page.getByLabel('Switch project');
  await switcher.selectOption(otherProject.id);
  await page.getByText(/Use Request Pi fixture/).waitFor();
  assert.equal(await status.count(),0);
  await switcher.selectOption(project.id);
  await status.getByText(/Live planning: completed/).waitFor();
  assert.deepEqual(otherReads,[],'demo project never reads the Go conversation status');
  assert.deepEqual(planWrites,[planBody,planBody]);
  assert.equal(documents,1);
  assert.deepEqual(foreign,[]); assert.deepEqual(errors,[]);
});
