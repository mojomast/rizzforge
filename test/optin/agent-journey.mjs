import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {check, enrollDevice} from '../e2e/device-helper.mjs';

const entry = fileURLToPath(new URL('../../packages/client/rizzforge.mjs', import.meta.url));

export async function enrolledCli(t, origin, clients, owner, fingerprint, role) {
  const dir = mkdtempSync(join(tmpdir(), 'rizzforge-agent-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const tokenFile = join(dir, 'bearer');
  // Use the exact enrolled credential through the CLI's private-file interface;
  // never return it, put it in argv/environment, or print subprocess output.
  const device = await enrollDevice({...clients, agent(token) {
    const client = clients.agent(token);
    writeFileSync(tokenFile, `${token}\n`, {mode:0o600, flag:'wx'});
    return client;
  }}, owner, fingerprint, {role, purpose:'agent_device', displayName:`Synthetic ${role}`});
  function cli(command, args = [], body, expectedExit = 0) {
    const write = body === undefined ? [] : ['--body','-','--idempotency-key',randomUUID()];
    const processResult = spawnSync(process.execPath, [entry,'--origin',origin,'--token-file',tokenFile,'--json',...command,...args,...write], {
      encoding:'utf8', input:body === undefined ? undefined : JSON.stringify(body), timeout:15000,
    });
    assert.equal(processResult.status, expectedExit, `${role} CLI ${command.join(' ')} exit`);
    clients.assertNoSecrets((processResult.stdout ?? '') + (processResult.stderr ?? ''));
    if (expectedExit !== 0) return;
    try { return JSON.parse(processResult.stdout); } catch { check(false, 'CLI did not return JSON'); }
  }
  return {...device, cli};
}

export async function verifyLocalSubmission(t, {cli,me,observer,projectId,workspaceId,api,released,pkg,submissionReq,submissionCriterion}) {
  const identity = cli(['whoami']);
  assert.equal(identity.actorType,'agent');
  assert.equal(identity.actorId,me.actorId);
  assert.equal(identity.workspaceId,workspaceId);
  assert.deepEqual(identity.scopes.slice().sort(), ['card:claim','card:comment','card:submit','decision:request','workspace:read']);
  assert.deepEqual(cli(['projects']).items.map(p=>p.id),[projectId]);
  const projectArgs = ['--project',projectId];
  assert.equal(cli(['briefing','current'],projectArgs).projectId,projectId);
  const candidates = cli(['cards','ready'],projectArgs).items;
  assert.equal(candidates.length,1);
  const cardArgs = [...projectArgs,'--card',candidates[0].id];
  const card = cli(['card','show'],cardArgs);
  assert.equal(card.packageId,pkg.id);
  assert.equal(card.title,pkg.title);
  assert.equal(card.state,'ready');
  assert.deepEqual(card.requirementIds,[submissionReq.id]);
  cli(['card','show'],['--project','not-the-fixture-project','--card',card.id],undefined,3);
  const {work} = card;
  const statement = ({id,revision,title,content:{text}}) => ({id,revision,title,text});
  assert.deepEqual(work,{
    specificationDigest:released.specification.digest,
    goal:pkg.content.text,
    requirements:[statement(submissionReq)],
    acceptance:[statement(submissionCriterion)],
    verification:pkg.content.work.verification,
    handoff:pkg.content.work.handoff,
  });

  observer.cli(['card','claim'],cardArgs,{expectedRevision:card.revision},3);
  const attempt = cli(['card','claim'],cardArgs,{expectedRevision:card.revision});
  assert.equal(attempt.cardId,card.id);
  assert.match(attempt.fence,/^[1-9][0-9]*$/);
  const lease = {expectedRevision:attempt.cardRevision,attemptId:attempt.id,fence:attempt.fence};

  // This deterministic worker stands in for an implementing agent. It writes
  // a real local deliverable and runs both cases in the approved criterion.
  const dir = mkdtempSync(join(tmpdir(),'rizzforge-work-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const deliverable = join(dir,'record-change.mjs');
  writeFileSync(deliverable, `const summary = (process.argv[2] ?? '').trim();
if (!summary) process.exitCode = 1;
else console.log(JSON.stringify({summary,status:'submitted'}));\n`,{mode:0o600});
  const run = summary => spawnSync(process.execPath,[deliverable,summary],{encoding:'utf8',timeout:5000});
  const valid = run('  Fix synthetic documentation  '), blank = run('   ');
  assert.equal(valid.status,0);
  assert.deepEqual(JSON.parse(valid.stdout),{summary:'Fix synthetic documentation',status:'submitted'});
  assert.equal(blank.status,1);
  assert.equal(blank.stdout,'');

  const text = 'Local handoff: record-change.mjs trims and records valid summaries and rejects blanks. Both CLI cases passed. No repository integration.';
  observer.cli(['card','checkpoint'],cardArgs,{...lease,text},3);
  const {checkpointId} = cli(['card','checkpoint'],cardArgs,{...lease,text});
  assert.match(checkpointId,/^checkpoint_/);
  await observer.client.expect('read-only agent cannot fetch private checkpoint',404,`${api}/artifacts/${checkpointId}`);
  const current = cli(['card','show'],cardArgs);
  assert.equal(current.activeAttemptId,attempt.id);
  assert.deepEqual(current.work,work);
  const submission = {...lease,expectedRevision:current.revision,evidence:{mode:'local-only',requirements:current.requirementIds,
    artifactIds:[checkpointId],tests:['  Fix synthetic documentation  ','   '].map(input=>({command:`node record-change.mjs '${input}'`,outcome:'passed',artifactId:checkpointId})),
    risks:['Local fixture only; no repository integration.']}};
  const submitted = cli(['card','submit'],cardArgs,submission);
  assert.equal(submitted.state,'local_submitted');
  assert.equal(submitted.activeAttemptId,null);
  assert.deepEqual(cli(['cards','ready'],projectArgs).items,[]);
  cli(['card','claim'],cardArgs,{expectedRevision:submitted.revision},4);
  return {cardArgs,work,checkpointId};
}
