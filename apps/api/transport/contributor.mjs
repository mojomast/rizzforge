import https from 'node:https';
import {STATUS_CODES} from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
import {chmod,lstat,readFile} from 'node:fs/promises';
import {dirname,isAbsolute,normalize} from 'node:path';
import {body,json} from '../http.mjs';
import {protocol} from '../identity/enrollment.mjs';
import {audit,fail,one} from '../identity/common.mjs';
import {issueCredential} from '../identity/session.mjs';
import {transaction} from '../store.mjs';
import {startContributorEnrollment,confirmContributorEnrollment,nodeKey,ident} from './contributor-enrollment.mjs';
import {contributorRoute} from './contributor-routes.mjs';

const hopHost = 'rizzforge-ingress.invalid';
const pin = /^[a-f0-9]{64}$/;
const spki = /^[A-Za-z0-9_-]{59}$/;
const header = (req,name) => {
  const values = req.headersDistinct[name] ?? [];
  if (values.length > 1) fail(400,'ambiguous_header');
  return values[0];
};
const attested = new WeakMap();
async function binding(client, workspace, peer, lock = false) {
  return one(client,`SELECT b.application_key AS app,d.id AS "deviceId",a.id AS "actorId",a.actor_type AS "actorType",
    b.workspace_id AS "workspaceId",a.project_id AS "projectId",a.role
    FROM identity_contributor_bindings b JOIN identity_devices d ON d.id=b.device_id AND d.workspace_id=b.workspace_id AND d.application_key=b.application_key
    JOIN identity_actors a ON a.id=d.actor_id AND a.workspace_id=d.workspace_id
    WHERE b.workspace_id=$1 AND b.node_key=$2 AND d.activated_at IS NOT NULL AND d.revoked_at IS NULL AND a.revoked_at IS NULL
    AND a.role<>'owner' ${lock ? 'FOR SHARE OF d,a' : ''}`, [workspace,peer]);
}

// Integration point: call after normal authenticate/CSRF in the SAME transaction
// (and at each SSE iteration), before authorizing a read or committing a write.
// Never use client headers to select this branch; only the pinned listener can
// attach attestation, and only for the exact request object passed to dispatch.
export async function requireContributorActor(ctx,actor,transportOnly=false) {
  const proof = attested.get(ctx.req);
  if (!proof) { if(transportOnly)fail(403,'tailcat_binding_required'); return actor; }
  const row = await binding(ctx.client,proof.workspace,proof.peer,true);
  if (!row || row.app !== proof.app || ['actorId','actorType','deviceId','workspaceId','projectId','role'].some(key=>row[key] !== actor[key])) {
    fail(403,'tailcat_binding_required');
  }
  return actor;
}

async function ingress(req,res,{pool,workspace,origin,browserHost,enrollSHA256,workSHA256,dispatch}) {
  const requestId = randomUUID();
  try {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    const raw = req.socket.getPeerCertificate()?.raw;
    if (!raw || !req.socket.authorized) fail(403,'hop_client_rejected');
    const cert = createHash('sha256').update(raw).digest('hex');
    const mode = cert === enrollSHA256 ? 'enroll' : cert === workSHA256 ? 'work' : null;
    if (!mode) fail(403,'hop_client_rejected');
    if (header(req,'host') !== hopHost || header(req,'x-rizzforge-net-workspace') !== workspace ||
        req.headers.upgrade !== undefined || req.headers['transfer-encoding'] !== undefined || req.headers['content-encoding'] !== undefined) fail(403,'invalid_ingress_request');
    const peer = header(req,'x-rizzforge-net-peer');
    const app = header(req,'x-rizzforge-net-application');
    if (!nodeKey.test(peer ?? '')) fail(403,'tailcat_peer_required');
    const length = header(req,'content-length');
    if (req.method === 'GET' ? ![undefined,'0'].includes(length) : !/^[1-9][0-9]{0,5}$/.test(length ?? '') || +length > 262144) fail(400,'invalid_request_length');
    const credentials = ['origin','cookie','authorization','x-csrf-token','sec-fetch-site','last-event-id','rizzforge-event-history'];
    const values = Object.fromEntries(credentials.map(name=>[name,header(req,name)]));
    if (mode === 'enroll' || req.url === '/_net/admission') {
      if (app !== undefined || Object.values(values).some(value=>value !== undefined)) fail(403,'invalid_ingress_credentials');
      const route = contributorRoute(mode,null,req.method,req.url);
      if (!route) fail(404,'not_found');
      if (route.type === 'admission') {
        const row = await transaction(pool,client=>binding(client,workspace,peer));
        if (!row) fail(403,'tailcat_binding_required');
        return json(res,200,{application:row.app,kind:row.actorType,project:row.projectId});
      }
      if (req.method === 'POST' && +length > 4096) fail(413,'body_limit');
      const payload = await body(req);
      const reply = await transaction(pool,client=>{
        const ctx = {client,req,body:payload};
        const transport = {workspace,peer};
        if (route.type === 'discovery') return protocol(ctx);
        if (route.type === 'start') return startContributorEnrollment(ctx,transport);
        return confirmContributorEnrollment(ctx,transport,route.attemptId);
      });
      return json(res,reply.status,reply.body,reply.headers);
    }
    if (!spki.test(app ?? '')) fail(403,'application_proof_required');
    const row = await transaction(pool,client=>binding(client,workspace,peer));
    if (!row || row.app !== app) fail(403,'tailcat_binding_required');
    const route = contributorRoute(mode,row.actorType,req.method,req.url,row.projectId);
    if (!route) fail(404,'not_found');
    if (route.type === 'credential') {
      if (Object.values(values).some(value=>value !== undefined) || +length !== 2 || Object.keys(await body(req)).length !== 0) fail(403,'invalid_ingress_credentials');
      const reply = await transaction(pool,async client=>{
        const actor = await binding(client,workspace,peer,true);
        if (!actor || actor.app !== app) fail(403,'tailcat_binding_required');
        const {app:_,...view} = actor;
        await audit(client,workspace,view.actorId,'credential.issue',view.deviceId);
        return issueCredential({client,origin},view);
      });
      return json(res,reply.status,reply.body,reply.headers);
    }
    if (row.actorType === 'human') {
      if (values.authorization !== undefined || ![undefined,'same-origin','none'].includes(values['sec-fetch-site']) ||
          (values.origin !== undefined && values.origin !== origin) || (req.method === 'POST' && values.origin !== origin)) fail(403,'origin_mismatch');
      if (route.type !== 'asset' && !/^rizzforge_session=[A-Za-z0-9_-]{43}$/.test(values.cookie ?? '')) fail(401,'authentication_required');
    } else if ([values.origin,values.cookie,values['x-csrf-token'],values['sec-fetch-site']].some(value=>value !== undefined) ||
        !/^Bearer [A-Za-z0-9_-]{43}$/.test(values.authorization ?? '')) fail(401,'authentication_required');
    if (values['last-event-id'] !== undefined && (!route.events || !/^\d{1,19}$/.test(values['last-event-id']))) fail(400,'invalid_cursor');
    if (values['rizzforge-event-history'] !== undefined && !/^[a-f0-9-]{36}$/.test(values['rizzforge-event-history'])) fail(400,'invalid_history');
    // Literal virtual host only after successful peer-certificate attestation.
    // Browser Origin is never synthesized or rewritten.
    req.headers.host = browserHost;
    for (const name of ['x-rizzforge-net-peer','x-rizzforge-net-workspace','x-rizzforge-net-application']) delete req.headers[name];
    attested.set(req,Object.freeze({workspace,peer,app}));
    return await dispatch(req,res,{origin});
  } catch (error) {
    if (res.headersSent) return res.destroy();
    const known = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 && /^[a-z][a-z0-9_]{0,95}$/.test(error.code);
    const status = known ? error.status : 503;
    json(res,status,{type:'about:blank',title:STATUS_CODES[status],status,code:known ? error.code : 'ingress_unavailable',requestId}, {'Content-Type':'application/problem+json'});
  }
}

// Import only from the opt-in product launcher; never put this handler on TCP.
export async function startContributorIngress({pool,dispatch,configFile}) {
  const bad = () => new Error('invalid contributor ingress configuration');
  if (process.platform !== 'linux' || process.env.RIZZFORGE_CONTRIBUTOR_LOCAL !== '1' || !pool || typeof dispatch !== 'function') throw bad();
  const stat = await lstat(configFile);
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 8192) throw bad();
  const {socket,certFile,keyFile,enrollCertFile,workCertFile,enrollSHA256,workSHA256,workspace,origin} = JSON.parse(await readFile(configFile,'utf8'));
  if (!isAbsolute(socket) || socket !== normalize(socket) || !pin.test(enrollSHA256 ?? '') || !pin.test(workSHA256 ?? '') ||
      enrollSHA256 === workSHA256 || !ident.test(workspace ?? '') || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin ?? '') || new URL(origin).origin !== origin) throw bad();
  const dir = await lstat(dirname(socket));
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o027) || !(dir.mode & 0o200)) throw bad();
  const [cert,key,enrollCert,workCert] = await Promise.all([certFile,keyFile,enrollCertFile,workCertFile].map(path=>readFile(path)));
  await pool.query('SELECT 1 FROM identity_contributor_bindings LIMIT 0');
  const server = https.createServer({cert,key,ca:[enrollCert,workCert],requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.3',
    maxHeaderSize:8192,headersTimeout:3000,requestTimeout:5000,keepAliveTimeout:2000,handshakeTimeout:3000},
    (req,res)=>ingress(req,res,{workspace,origin,browserHost:new URL(origin).host,pool,dispatch,enrollSHA256,workSHA256}));
  server.maxConnections = 64;
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(socket,()=>{server.removeListener('error',reject);resolve();});
  });
  try { await chmod(socket,0o660); } catch(error) { server.close(); throw error; }
  return server;
}

// Run after identity bootstrap and before closing the migration pool.
export async function initContributorSchema(pool,migrations=pool) {
  if (process.env.RIZZFORGE_CONTRIBUTOR_LOCAL !== '1') return;
  await transaction(migrations,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(1938483827, 4)');
    await client.query(await readFile(new URL('contributor-schema.sql',import.meta.url),'utf8'));
    if (migrations !== pool) {
      const {role} = await one(pool,'SELECT current_user AS role');
      const {grantee} = await one(client,'SELECT quote_ident($1) AS grantee',[role]);
      await client.query(`GRANT SELECT,INSERT ON identity_contributor_bindings TO ${grantee}`);
    }
  });
}
