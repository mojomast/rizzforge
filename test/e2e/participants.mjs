import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, randomUUID, sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

// Destructive: consumes the setup token of a fresh, disposable deployment.
export async function runParticipants({origin, setupFile}) {
  assert.ok(origin && setupFile, 'origin and setupFile are required');
  async function request(path, body, credential = {}, extra = {}) {
    const headers = {origin, ...credential, ...extra};
    if (body !== undefined) Object.assign(headers, {'content-type':'application/json', 'idempotency-key':randomUUID()});
    return fetch(origin + path, {method:body === undefined ? 'GET':'POST', headers, body:body === undefined ? undefined:JSON.stringify(body), redirect:'error'});
  }
  async function ok(path, body, credential, extra) {
    const r = await request(path, body, credential, extra);
    assert.ok(r.ok, `${path}: HTTP ${r.status}`);
    return {body:await r.json(), headers:r.headers};
  }
  const setupSecret = (await readFile(setupFile,'utf8')).trim();
  const setup = await ok('/internal/setup',{setupSecret,displayName:'Synthetic owner',projectName:'Synthetic project'});
  const ownerCookie = setup.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');
  const owner = {cookie:ownerCookie,'x-csrf-token':setup.body.csrf};
  const project = (await ok('/api/v1/projects',undefined,owner)).body.items[0];
  const fingerprint = (await ok('/enroll/v1/protocol')).body.instanceFingerprint;
  async function enroll(purpose) {
    const keys = generateKeyPairSync('ed25519');
    const der = keys.publicKey.export({format:'der',type:'spki'});
    const proof = s => sign(null,Buffer.from(s),keys.privateKey).toString('base64url');
    const invite = (await ok('/api/v1/invitations',{displayName:'Synthetic participant',role:purpose==='human_device'?'observer':'implementer',purpose,expiresAt:new Date(Date.now()+3600000).toISOString()},owner)).body;
    const attempt = (await ok('/enroll/v1/attempts',{inviteId:invite.invitation.id,inviteProof:invite.redeemMaterial,applicationPublicKey:der.toString('base64url'),transportPublicKey:'local-dev'})).body;
    const approval = (await ok(`/internal/enrollment-attempts/${attempt.attemptId}/approve`,{deviceFingerprint:createHash('sha256').update(der).digest('hex')},owner)).body;
    const confirmation = (await ok(`/enroll/v1/attempts/${attempt.attemptId}/confirm`,{possessionProof:proof(attempt.challenge),authorizationReceipt:approval.authorizationReceipt})).body;
    await ok('/api/v1/activation',{activationGrant:confirmation.activationGrant,possessionProof:proof(JSON.stringify(['rizzforge-local-activation-v1',fingerprint,confirmation.deviceId,confirmation.activationGrant]))});
    const challenge = (await ok('/internal/device-challenges',{deviceId:confirmation.deviceId})).body;
    const exchange = {deviceId:confirmation.deviceId,possessionProof:proof(challenge.challenge)};
    const session = await ok(purpose==='human_device'?'/internal/pair':'/internal/agent-credential',exchange);
    assert.equal((await request(purpose==='human_device'?'/internal/pair':'/internal/agent-credential',exchange)).status,401);
    return {deviceId:confirmation.deviceId, credential:purpose==='human_device'?{cookie:session.headers.getSetCookie().map(x=>x.split(';')[0]).join('; '),'x-csrf-token':session.body.csrf}:{authorization:`Bearer ${session.body.accessToken}`}};
  }
  const human = await enroll('human_device');
  const agent = await enroll('agent_device');
  assert.equal((await ok('/api/v1/me',undefined,human.credential)).body.actorType,'human');
  assert.equal((await ok('/api/v1/me',undefined,agent.credential)).body.actorType,'agent');
  assert.equal((await request('/internal/invitations',undefined,human.credential)).status,403);
  assert.equal((await request('/internal/invitations',undefined,agent.credential)).status,403);
  assert.equal((await request('/internal/projects/other/view',undefined,human.credential)).status,404);
  assert.equal((await request(`/internal/devices/${human.deviceId}/revoke`,{}, {cookie:ownerCookie})).status,403);
  const controller = new AbortController();
  const stream = await fetch(`${origin}/api/v1/projects/${project.id}/events`,{headers:{origin,...human.credential},signal:controller.signal});
  assert.equal(stream.status,200);
  const reader = stream.body.getReader();
  try {
    assert.equal((await reader.read()).done,false);
    await ok(`/internal/devices/${human.deviceId}/revoke`,{},owner);
    assert.equal((await request('/api/v1/me',undefined,human.credential)).status,401);
    assert.equal((await ok('/api/v1/me',undefined,agent.credential)).body.actorType,'agent');
    const deadline = setTimeout(()=>controller.abort(),5000);
    try { let result; do { result=await reader.read(); } while(!result.done); }
    finally { clearTimeout(deadline); }
  } finally { controller.abort(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runParticipants({origin:process.env.RIZZFORGE_ORIGIN,setupFile:process.env.RIZZFORGE_SETUP_FILE});
  console.log('Synthetic participant checks passed');
}
