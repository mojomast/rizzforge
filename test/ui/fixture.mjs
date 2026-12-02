// Loopback-only, in-memory browser fixture. Never mount this in the product server.
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const assets = { '/': ['index.html', 'text/html'], '/setup': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
const studio = '/internal/projects/night_garden/';
const api = '/api/v1/projects/night_garden/';
const csrf = randomUUID(), cookie = `ui_fixture=${randomUUID()}`;
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const headSha = '6f391a008914d55b0cc7787bf20de39f779dcd1e';
let actor, revision = 1, project, approved, snapshot, fixture = false;
const artifacts = [], edges = [], proposals = [], plans = [], cards = [], decisions = [], reviews = [];
const spec = () => {
  const hash = digest({revision, artifacts, edges});
  return {id:'brief', state:hash === approved ? 'approved' : 'draft', revision, digest:hash, artifactIds:artifacts.map(a => a.id)};
};
const add = (id, type, title, text, provenanceIds = []) => artifacts.push({id, type, title, revision:1, provenanceIds, content:{text}});

createServer(async (req, res) => {
  const {pathname:path} = new URL(req.url, 'http://localhost');
  const post = req.method === 'POST';
  res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const reply = (value, status = 200) => { res.writeHead(status, {'Content-Type':'application/json'}); res.end(JSON.stringify(value)); };
  const fail = (status, code) => reply({status, code, title:'Fixture request rejected'}, status);
  try {
    if (!post && Object.hasOwn(assets, path)) {
      const [name, type] = assets[path];
      res.writeHead(200, {'Content-Type':`${type}; charset=utf-8`});
      return res.end(readFileSync(new URL(`../../apps/web/${name}`, import.meta.url)));
    }
    let body;
    if (post) {
      assert.match(req.headers['content-type'], /^application\/json/);
      assert.match(req.headers['idempotency-key'], /^[a-z0-9-]{16,128}$/i);
      body = JSON.parse(await Array.fromAsync(req).then(bytes => Buffer.concat(bytes).toString()));
    }
    if (post && path === '/internal/setup') {
      if (actor) return fail(409, 'setup_completed');
      assert.deepEqual(Object.keys(body).sort(), ['displayName','projectName','setupSecret']);
      assert.ok(body.setupSecret && body.displayName && body.projectName);
      actor = {displayName:body.displayName, role:'owner'};
      project = {id:'night_garden',name:body.projectName};
      res.setHeader('Set-Cookie', `${cookie}; Path=/; HttpOnly; SameSite=Strict`);
      return reply({actor, csrf}, 201);
    }
    if (!actor || req.headers.cookie !== cookie) {
      if (path === '/internal/session' && !post) return reply({setupRequired:!actor});
      return fail(401, 'authentication_required');
    }
    if (post) assert.equal(req.headers['x-csrf-token'], csrf);
    if (!post && path === '/internal/session') return reply({actor, csrf});
    if (!post && path === '/api/v1/projects') return reply({items:[project],nextCursor:null});
    if (!post && path === studio + 'view') return reply({
      project, revision, artifacts, edges, proposals, specification:spec(), plans, cards, decisions, mergeReviews:reviews, fixture,
      capabilities:{workspace:'live',pi:'fixture',githubMergeBroker:'disabled',tailcat:'disabled'},
      authority:{role:'owner',actorType:'human',actorId:'fixture-owner',canEditNotes:true,canEditGraph:false,canApplyProposal:true,canApproveSpec:true,canCompilePlan:true,canReleaseBatch:true,canRetireWork:true,canReview:true,canAuthorizeWindow:true,canManagePeople:true},
    });
    if (!post && path === studio + `snapshots/${approved}` && snapshot) return reply(snapshot);
    if (post && path === studio + 'sample') {
      assert.deepEqual(body, {});
      if (artifacts.length) return fail(409, 'project_not_empty');
      fixture = true;
      add('field_note','note','A garden after dusk','Field notes: visitors need a quiet route between pollinator beds.');
      add('quiet_path','requirement','A low-light walking route','Offer a quiet route with clear markers that preserve night vision.',['field_note']);
      add('field_check','acceptance','Walk the route without a torch','A first-time visitor can find every marker on the dusk circuit.');
      add('marker','work_package','Prototype a path marker','Build a low-glare marker prototype.');
      add('guide','work_package','Write the field guide','Draft an accessible field guide.');
      add('pilot','work_package','Verify the dusk circuit','Test the full circuit with the marker and field guide.');
      edges.push(...[['quiet_path','field_note','derived_from'],['field_check','quiet_path','verifies'],['pilot','marker','depends_on'],['pilot','guide','depends_on']].map(([from,to,type]) => ({from,to,type})));
      reviews.push({mode:'fixture', title:'Dusk route marker contrast', repository:'night-garden / field-guide', pullNumber:12, headSha, verifiedBaseSha:'981d23ab88ea6ac9918a169eb29967ddf212431e', reviewer:'Garden reviewer', checks:['Path contrast · passed']});
      return reply({revision:++revision},201);
    }
    if (post && path === studio + 'notes') {
      if (body.expectedRevision !== revision) return fail(409, 'stale_revision');
      add(randomUUID(),'note',body.title,body.text); revision++;
      return reply(artifacts.at(-1),201);
    }
    if (post && path === studio + 'propose') {
      const artifact = artifacts.find(a => a.id === body.artifactId);
      if (!artifact || body.expectedRevision !== revision) return fail(409, 'stale_revision');
      const p = {id:'proposal_'+randomUUID(), revision:1, state:'open', sourceIds:[artifact.id],
        baseRevisions:[{id:artifact.id, revision:artifact.revision},{id:'brief',revision}],
        changes:[{type:'derive_requirement', title:`Clarify: ${artifact.title}`, text:artifact.content.text, provider:'deterministic-fixture'}]};
      proposals.push(p); return reply(p,201);
    }
    const p = proposals.find(p => path === api + `proposals/${p.id}/apply`);
    if (post && p) {
      assert.deepEqual(body,{expectedRevision:p.revision,baseRevisions:p.baseRevisions});
      if (p.baseRevisions[1].revision !== revision) return fail(409,'stale_revision');
      const id = 'derived_'+randomUUID();
      add(id,'requirement',p.changes[0].title,p.changes[0].text,p.sourceIds);
      edges.push({from:id,to:p.sourceIds[0],type:'derived_from'}); revision++; p.revision++; p.state='accepted';
      return reply(p);
    }
    if (post && path === api + 'specifications/brief/approve') {
      assert.deepEqual(body,{expectedRevision:revision,snapshotDigest:spec().digest});
      approved = body.snapshotDigest; snapshot = structuredClone({revision,artifacts,edges,approver:'fixture-owner',approvedAt:'2026-12-02T00:00:00Z'});
      return reply(spec());
    }
    if (post && path === studio + 'plan') {
      assert.equal(spec().state,'approved'); assert.deepEqual(body,{});
      // Deliberately arbitrary wave numbering/order to make hardcoded UI assumptions visible.
      const waves = [{index:1,packages:['guide','marker'],gates:[]},{index:2,packages:['pilot'],gates:[]}];
      const manifest = {compilerVersion:'1', planDigest:digest({approved,waves}), waves};
      if (!plans.length) plans.push({id:'compiled_plan',revision:1,specificationDigest:approved,manifest});
      return reply(manifest,201);
    }
    if (post && /^\/api\/v1\/projects\/night_garden\/plans\/compiled_plan\/batches\/[a-z0-9_]+\/release$/.test(path)) {
      assert.deepEqual(body,{expectedRevision:1,planDigest:plans[0].manifest.planDigest,wave:body.wave});
      if (body.wave !== 1) return fail(409,'wave_blocked');
      for (const pkg of plans[0].manifest.waves[0].packages) cards.push({id:`card_${pkg}`, packageId:pkg, title:artifacts.find(a => a.id === pkg).title, state:'ready', revision:1, planDigest:body.planDigest});
      decisions.push({id:'finish',revision:1,state:'open',request:{kind:'product',title:'Which marker finish should the pilot use?',context:'Choose a finish before the dusk field trial.',affected:[{id:'card_marker',type:'card',revision:1}],blockingCardIds:['card_marker'],options:[{id:'matte',label:'Matte ceramic',consequence:'Minimal glare.'}],evidenceIds:['field_note'],ownerRole:'owner'}});
      return reply({cardIds:cards.map(c => c.id)},201);
    }
    if (post && path === api + 'decisions/finish/answer') {
      assert.deepEqual(body,{expectedRevision:1,choiceId:'matte',scope:'card'});
      decisions[0].state='answered'; decisions[0].revision++; return reply(decisions[0],201);
    }
    return fail(404,'not_found');
  } catch (err) { return fail(400,err instanceof assert.AssertionError ? 'fixture_contract_mismatch' : 'fixture_bad_request'); }
}).listen(Number(process.env.PORT || 7463), '127.0.0.1', () => console.log('Browser fixture listening on loopback.'));
