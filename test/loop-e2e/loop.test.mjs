import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { fixtureClients, check } from '../e2e/device-helper.mjs';

const name = process.env.RF_GO_NAME, origin = process.env.RF_GO_ORIGIN;
function docker(args, input) {
  const result = spawnSync('docker', args, { input, encoding: 'utf8', timeout: 30000 });
  check(result.status === 0, 'disposable Docker operation failed');
  return result.stdout;
}
const canvasContent = ({ revision, elements, positions, history }) => ({ revision, elements, positions, history });

test('one synthetic workspace: Go chat, authorized canvas, staged plan, apply, approve, compile', {timeout: 120000}, async () => {
  check(/^rizzforge-go-test-[a-f0-9-]{36}$/.test(name || ''), 'dedicated fixture required');
  const sidecar = JSON.parse(docker(['inspect', `${name}-sidecar`]))[0];
  const worker = JSON.parse(docker(['inspect', `${name}-worker`]))[0];
  const network = JSON.parse(docker(['network', 'inspect', `${name}-net`]))[0];
  assert.equal(sidecar.HostConfig.NetworkMode, 'none');
  assert.equal(worker.HostConfig.NetworkMode, 'none');
  assert.equal(network.Internal, true);
  assert.ok(!worker.Mounts.some(m => ['/run/secrets', '/var/lib/rizzforge-go'].includes(m.Destination)));
  const clients = fixtureClients(origin);
  const secret = clients.remember(execFileSync('docker', ['exec', name, 'cat', '/data/setup-token'], {encoding:'utf8'}).trim());
  const setup = await clients.anonymous.send('setup', '/internal/setup', {setupSecret:secret, displayName:'Synthetic owner', projectName:'Synthetic garden'});
  assert.equal(setup.status, 201);
  const owner = clients.human(setup), {workspaceId, projectId, actorId} = setup.body.actor;
  const base = `/internal/projects/${projectId}`, api = `/api/v1/projects/${projectId}`, pi = `${base}/pi`;
  const call = (label, status, path, body, options) => owner.expect(label, status, path, body, options);
  const view = () => call('Studio view', 200, `${base}/view`);
  const canvas = () => call('canvas', 200, `${base}/canvas`);
  const counts = () => JSON.parse(docker(['exec', `${name}-sidecar`, 'cat', '/test-control/calls.json']));
  const snapshot = async digest => {
    const r = await owner.request('snapshot', `${base}/snapshots/${digest}`);
    assert.equal(r.status, 200); return r.text();
  };
  await call('synthetic sample', 201, `${base}/sample`, {});
  let v = await view();
  const added = await call('create unlinked synthetic criterion', 201, `${base}/graph`, {action:'createArtifact', expectedRevision:v.revision, type:'acceptance', title:'Synthetic dusk check', text:'Visitors can see the path at dusk.'});
  const criterionId = added.artifact.id;
  v = await view();
  const baseline = await call('approve baseline', 201, `${api}/specifications/${v.specification.id}/approve`,
    {expectedRevision:v.specification.revision, snapshotDigest:v.specification.digest});
  const protectedSnapshot = await snapshot(baseline.digest);
  let settings = await call('settings', 200, `${pi}/settings`);
  settings = await call('save Go profile', 200, `${pi}/profiles`, {expectedRevision:settings.revision, providerId:'opencode-go', modelId:'deepseek-v4.1-flash'});
  const profile = settings.profiles.find(p => p.providerId === 'opencode-go'); assert.ok(profile);
  settings = await call('check Go profile', 200, `${pi}/profiles/${profile.id}/check`, {expectedRevision:settings.revision, profileRevision:profile.revision});
  settings = await call('select Go', 200, `${pi}/selection`, {expectedRevision:settings.revision, mode:'go', profileId:profile.id, profileRevision:profile.revision});
  assert.equal(settings.mode, 'go'); assert.deepEqual(counts(), {usage:0, chat:0});
  docker(['exec','-i',`${name}-sidecar`,'node','/opt/go-test/grant.mjs'], JSON.stringify({workspaceId, projectId, actorId,
    profileId:profile.id, profileRevision:profile.revision, configRevision:settings.revision}));
  async function turn(payload) {
    const submitted = await call('start turn', 200, `${base}/conversation/action`, payload, {key:randomUUID()});
    assert.ok(submitted.turn?.id);
    let result;
    for (let i=0; i<150; i++) {
      result = await call('poll turn', 200, `${base}/conversation`);
      if (result.turn?.id === submitted.turn.id && !['queued','running'].includes(result.turn.state)) break;
      await sleep(100);
    }
    assert.equal(result.turn?.id, submitted.turn.id);
    assert.equal(result.turn.state, 'completed', `turn failed: ${result.turn.reason || 'not settled'}`);
    return result;
  }
  const canvasBefore = await canvas(), graphBeforeChat = await view();
  const chat = await turn({kind:'ask', text:'What should the synthetic garden prioritize?'});
  assert.equal(chat.messages.at(-1).kind, 'pi');
  assert.equal(chat.messages.at(-1).text, 'Review the synthetic garden plan.');
  assert.deepEqual(canvasContent(await canvas()), canvasContent(canvasBefore));
  let afterChat = await view();
  assert.deepEqual(afterChat.artifacts, graphBeforeChat.artifacts);
  assert.deepEqual(afterChat.edges, graphBeforeChat.edges);
  assert.deepEqual(afterChat.proposals, graphBeforeChat.proposals);

  const canvasText = 'add note: Synthetic acceptance criterion';
  const suggested = await turn({kind:'ask', text:canvasText});
  const suggestion = suggested.messages.at(-1);
  assert.equal(suggestion.kind, 'pi'); assert.equal(suggestion.canvasRequest, canvasText);
  assert.ok(suggestion.sourceIds.includes(suggested.messages.find(m => m.kind === 'ask' && m.text === canvasText).id));
  assert.deepEqual(canvasContent(await canvas()), canvasContent(canvasBefore), 'suggestion and review do not write canvas');
  const graphBeforeConfirmation = await view();
  assert.deepEqual(graphBeforeConfirmation.artifacts, graphBeforeChat.artifacts);
  assert.deepEqual(graphBeforeConfirmation.edges, graphBeforeChat.edges);
  // This HTTP command stands for an explicit owner authorization, not a browser click.
  const command = {kind:'add', type:'note', text:'Synthetic acceptance criterion', x:0, y:0, width:160, height:96};
  const confirmed = await call('authorize canvas', 200, `${base}/canvas/command`, {expectedRevision:canvasBefore.revision, via:'pi', command});
  assert.equal(confirmed.elements.filter(e => e.text === command.text).length, 1);
  const confirmedCanvas = canvasContent(await canvas());

  v = await view();
  const requirement = v.artifacts.find(a => a.id === 'quiet_path' && a.type === 'requirement');
  const criterion = v.artifacts.find(a => a.id === criterionId && a.type === 'acceptance');
  assert.ok(requirement && criterion);
  const beforePlan = v;
  const refs = {requirement:{id:requirement.id, revision:requirement.revision}, acceptance:[{id:criterion.id, revision:criterion.revision}]};
  const preview = await call('preview exact provider input',200,`${base}/conversation/plan-preview`,refs);
  assert.equal(preview.modelId,'deepseek-v4.1-flash');
  assert.deepEqual(preview.sourceIds,[requirement.id,criterion.id]);
  assert.equal(preview.promptSha256,createHash('sha256').update(preview.text).digest('hex'));
  await call('reject a form from the old config',409,`${base}/conversation/action`,{kind:'plan',expectedConfigRevision:preview.configRevision-1,...refs},{code:'pi_config_changed'});
  assert.deepEqual(counts(),{usage:2,chat:2});
  const planned = await turn({kind:'plan', expectedConfigRevision:preview.configRevision, ...refs});
  assert.equal(planned.turn.kind, 'plan'); assert.ok(planned.turn.proposalId);
  assert.equal(planned.messages.at(-1).kind, 'pi');
  for (const id of [requirement.id, criterion.id]) assert.ok(planned.messages.at(-1).sourceIds.includes(id));
  const staged = await view();
  assert.deepEqual(staged.artifacts, beforePlan.artifacts, 'plan does not alter artifacts');
  assert.deepEqual(staged.edges, beforePlan.edges, 'plan does not alter graph');
  assert.deepEqual(staged.specification, beforePlan.specification, 'plan does not alter specification');
  assert.deepEqual(canvasContent(await canvas()), confirmedCanvas);
  assert.equal(await snapshot(baseline.digest), protectedSnapshot);
  const proposal = staged.proposals.find(p => p.id === planned.turn.proposalId);
  assert.ok(proposal); assert.equal(proposal.state, 'open');
  assert.equal(proposal.changes.length, 1);
  assert.equal(proposal.changes[0].type, 'set_requirement');
  assert.equal(proposal.changes[0].provenance.mode, 'go');
  assert.equal(proposal.changes[0].value.statement, 'The synthetic path must remain visible after dusk.');
  assert.deepEqual(proposal.changes[0].value.acceptanceIds, [criterion.id]);
  assert.ok(proposal.baseRevisions.some(r => r.id === requirement.id && r.revision === requirement.revision));
  assert.ok(proposal.baseRevisions.some(r => r.id === criterion.id && r.revision === criterion.revision));
  // Review the exact graph change independently from canvas authorization.
  const reviewedEdge = {type:'verifies', from:criterion.id, to:requirement.id};
  assert.ok(!staged.edges.some(e => e.from === criterion.id && e.to === requirement.id && e.type === 'verifies'));
  assert.deepEqual(proposal.changes[0].value.acceptanceIds, [criterion.id]);
  const applyBody = {expectedRevision:proposal.revision,baseRevisions:proposal.baseRevisions,expectedGraphRevision:staged.revision};
  await call('reject stale graph review',409,`${api}/proposals/${proposal.id}/apply`,{...applyBody,expectedGraphRevision:staged.revision-1});
  const applied = await call('review and apply plan', 201, `${api}/proposals/${proposal.id}/apply`, applyBody);
  assert.equal(applied.state, 'accepted');
  const revised = await view();
  assert.equal(revised.artifacts.find(a => a.id === requirement.id).content.text, 'The synthetic path must remain visible after dusk.');
  assert.deepEqual(revised.edges, [...staged.edges, reviewedEdge], 'only the separately reviewed relation is added');
  assert.equal(await snapshot(baseline.digest), protectedSnapshot);
  const approved = await call('approve revised specification', 201, `${api}/specifications/${revised.specification.id}/approve`,
    {expectedRevision:revised.specification.revision, snapshotDigest:revised.specification.digest});
  assert.notEqual(approved.digest, baseline.digest);
  const manifest = await call('compile approved plan', 201, `${base}/plan`, {});
  assert.ok(manifest.planDigest); assert.ok(manifest.waves.length > 0);
  assert.equal(await snapshot(baseline.digest), protectedSnapshot);
  // Approval and compile add graph nodes with projected default positions.
  const finalCanvas = canvasContent(await canvas());
  const authored = c => ({...c,positions:c.positions.filter(p=>p.pinned)});
  assert.deepEqual(authored(finalCanvas), authored(confirmedCanvas));
  assert.deepEqual(counts(), {usage:3, chat:3});
});
