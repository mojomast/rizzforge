import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {check, fixtureClients} from '../e2e/device-helper.mjs';
import {enrolledCli, verifyLocalSubmission} from './agent-journey.mjs';

test('released work is actionable through the shipped CLI with a real scoped agent', {timeout:90000}, async t=>{
  const {RF_AGENT_CONTAINER:name, RF_AGENT_ORIGIN:origin} = process.env;
  check(/^rizzforge-opt-agent-[a-f0-9-]{36}$/.test(name ?? ''),'disposable fixture required');
  const clients = fixtureClients(origin);
  const docker = (...args) => {
    const r = spawnSync('docker',args,{encoding:'utf8',timeout:15000});
    check(r.status===0,'disposable fixture operation failed');
    return r.stdout;
  };
  const fixture = JSON.parse(docker('inspect',name))[0];
  check(fixture.Config.Labels['org.rizzforge.opt-agent.fixture']===name && fixture.Config.User==='999:999' &&
    fixture.HostConfig.NetworkMode===name && JSON.parse(docker('network','inspect',name))[0].Internal &&
    fixture.Mounts.some(mount=>mount.Destination==='/data' && mount.Type==='volume' && mount.Name===name),
  'refusing to read credentials outside the disposable isolated fixture');
  const setupSecret = clients.remember(docker('exec',name,'cat','/data/setup-token').trim());
  const setup = await clients.anonymous.send('setup','/internal/setup',{setupSecret,displayName:'Synthetic owner',projectName:'Synthetic submission'});
  assert.equal(setup.status,201);
  const owner = clients.human(setup), {workspaceId,projectId} = setup.body.actor;
  const base = `/internal/projects/${projectId}`, api = `/api/v1/projects/${projectId}`;
  const view = () => owner.expect('read project',200,`${base}/view`);
  const edit = async change => owner.expect('edit graph',201,`${base}/graph`,{...change,expectedRevision:(await view()).revision});
  const create = (type,title,text,extra={}) => edit({action:'createArtifact',type,title,text,...extra}).then(r=>r.artifact);
  const requirement = await create('requirement','Record a submitted change','A contributor can record a change summary locally without any review-service credentials.');
  const criterion = await create('acceptance','Validate the submitted summary','A nonblank summary is trimmed and returned as JSON with status submitted. A blank summary exits nonzero and writes no record.');
  const pkg = await create('work_package','Record a change locally','Create record-change.mjs to validate a change summary and return a local JSON submission record.',{work:{
    priority:1, verification:'Run the command with padded text and check the exact JSON. Run it with whitespace only and check exit 1 and empty stdout.',
    handoff:'Record the local file name and both test outcomes in a checkpoint; submit the checkpoint as local-only evidence.',
    ownedPaths:[],resources:[],capabilities:[],effortMinutes:null,gate:null,
  }});
  const dependency = await create('work_package','Summarize submissions','Document the format of submission records.',{work:{
    priority:1,verification:'Check that the schema matches a sample record.',handoff:'Attach the schema review.',
    ownedPaths:[],resources:[],capabilities:[],effortMinutes:null,gate:null,
  }});
  for (const [type,from,to] of [['verifies',criterion.id,requirement.id],['implements',pkg.id,requirement.id],
    ['implements',dependency.id,requirement.id],['depends_on',dependency.id,pkg.id]]) await edit({action:'addEdge',type,from,to});
  const {specification} = await view();
  assert.equal(specification.state,'draft');
  await owner.expect('approve exact revision',201,`${api}/specifications/${specification.id}/approve`,{expectedRevision:specification.revision,snapshotDigest:specification.digest});
  const manifest = await owner.expect('compile approved plan',201,`${base}/plan`,{});
  const [plan] = (await owner.expect('list plans',200,`${api}/plans`)).items;
  assert.deepEqual(manifest.waves.map(w=>w.packages),[[pkg.id],[dependency.id]]);
  const release = (wave,status,code) => owner.expect('release wave',status,`${api}/plans/${plan.id}/batches/wave_${wave}/release`,
    {expectedRevision:plan.revision,planDigest:manifest.planDigest,wave},{code});
  const {instanceFingerprint} = await clients.anonymous.expect('enrollment protocol',200,'/enroll/v1/protocol');
  const implementer = await enrolledCli(t,origin,clients,owner,instanceFingerprint,'implementer');
  const observer = await enrolledCli(t,origin,clients,owner,instanceFingerprint,'observer');
  assert.deepEqual(implementer.cli(['cards','ready'],['--project',projectId]).items,[],'approved is not released');
  await release(1,201);
  const released = await view(); assert.equal(released.cards.length,1);
  const {cardArgs,work,checkpointId} = await verifyLocalSubmission(t,{...implementer,observer,projectId,workspaceId,api,released,
    pkg,submissionReq:requirement,submissionCriterion:criterion});
  await release(2,409,'wave_blocked');
  await edit({action:'updateArtifact',artifactId:criterion.id,title:'Changed draft criterion',text:'The released card must not show this draft.'});
  const draft = (await view()).specification;
  await owner.expect('approve separate specification',201,`${api}/specifications/${draft.id}/approve`,{expectedRevision:draft.revision,snapshotDigest:draft.digest});
  const current = implementer.cli(['card','show'],cardArgs);
  assert.equal(current.state,'local_submitted');
  assert.deepEqual(current.work,work,'released card still uses its own approved revision');
  check(!JSON.stringify(observer.cli(['card','show'],cardArgs)).includes(checkpointId),'read-only card context must not expose checkpoint IDs');
  const logs = spawnSync('docker',['logs',name],{encoding:'utf8',timeout:15000});
  check(logs.status===0,'could not read disposable service logs');
  clients.assertNoSecrets(logs.stdout+logs.stderr);
});
