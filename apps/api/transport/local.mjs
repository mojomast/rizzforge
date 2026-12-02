// T02 local proof entry point. Do not mount this handler on the public HTTP server.
import https from 'node:https';
import {STATUS_CODES} from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
import {lstat, readFile} from 'node:fs/promises';
import {dirname, isAbsolute, normalize} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import pg from 'pg';
import {authenticate, handleIdentity} from '../identity/index.mjs';
import {json, resolve} from '../http.mjs';
import {scope, transaction, fail} from '../store.mjs';
import {studio} from '../studio.mjs';

const host = 'rizzforge-ingress.invalid';
const id = '[A-Za-z0-9][A-Za-z0-9_-]{0,95}';
const briefing = new RegExp(`^/api/v1/projects/${id}/briefing\\?kind=project$`);
const events = new RegExp(`^/api/v1/projects/${id}/events$`);
const token = /^Bearer [A-Za-z0-9_-]{43}$/;
const nodeKey = /^nodekey:[a-f0-9]{64}$/;
const applicationKey = /^[A-Za-z0-9_-]{59}$/;
const workspace = new RegExp(`^${id}$`);
function single(req, name) {
  const values = req.headersDistinct[name] ?? [];
  if (values.length > 1) fail(400, 'ambiguous_header');
  return values[0];
}

async function boundActor(ctx, client) {
  const actor = await authenticate({...ctx, client});
  if (actor.actorType !== 'agent' || actor.workspaceId !== ctx.binding.workspace || !actor.scopes.includes(ctx.route.scope)) {
    fail(403, 'tailcat_binding_required');
  }
  const {rowCount} = await client.query(`SELECT 1 FROM identity_tailcat_bindings b
    JOIN identity_devices d ON d.workspace_id=b.workspace_id AND d.id=b.device_id AND d.application_key=b.application_key
    WHERE b.node_key=$1 AND b.application_key=$2 AND b.workspace_id=$3 AND b.device_id=$4 AND b.revoked_at IS NULL`,
  [ctx.binding.peer, ctx.binding.app, actor.workspaceId, actor.deviceId]);
  if (rowCount !== 1) fail(403, 'tailcat_binding_required');
  return actor;
}

async function eventStream(ctx, res) {
  let after = BigInt(ctx.cursor ?? '0');
  if (after > 9223372036854775807n) fail(400, 'invalid_cursor');
  // Recheck both the live binding and the T01 credential on each committed
  // batch/heartbeat. A revocation may overlap one already-authorized batch.
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  while (!abort.signal.aborted) {
    const rows = await transaction(ctx.pool, async client => {
      const actor = await boundActor(ctx, client);
      const key = await scope({...ctx, client, actor});
      const seq = BigInt((await client.query('SELECT seq FROM rf_project WHERE w=$1 AND p=$2 FOR SHARE', key)).rows[0]?.seq ?? 0);
      if (after > seq || after < seq - 1000n) fail(410, 'resync_required');
      return (await client.query('SELECT value FROM rf_event WHERE w=$1 AND p=$2 AND seq>$3 ORDER BY seq LIMIT 64', [...key, String(after)])).rows;
    });
    if (abort.signal.aborted) return;
    if (!res.headersSent) res.writeHead(200, {'Content-Type':'text/event-stream'});
    if (!rows.length && !res.write(': heartbeat\n\n')) return res.end();
    for (const {value:e} of rows) {
      if (!res.write(`id: ${e.sequence}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)) return res.end();
      after = BigInt(e.sequence);
    }
    await sleep(700, undefined, {signal:abort.signal}).catch(error => {if (error.name !== 'AbortError') throw error;});
  }
}

function handler(pool, discoveryPin, workPin) {
  return async (req, res) => {
    const requestId = randomUUID();
    try {
      res.setHeader('Cache-Control', 'no-store');
      const raw = req.socket.getPeerCertificate().raw;
      if (!req.socket.authorized || !raw) fail(403, 'hop_client_rejected');
      const clientPin = createHash('sha256').update(raw).digest('hex');
      const target = req.url;
      if (single(req,'host') !== host || req.method !== 'GET' || req.headers['transfer-encoding'] !== undefined ||
          ![undefined, '0'].includes(single(req,'content-length')) || ['cookie','origin','sec-fetch-site','upgrade'].some(h=>h in req.headers)) {
        fail(403, 'invalid_ingress_request');
      }
      const discovery = target === '/enroll/v1/protocol';
      if (!discovery && target !== '/api/v1/me' && !briefing.test(target) && !events.test(target)) fail(404, 'not_found');
      if (clientPin !== (discovery ? discoveryPin : workPin)) fail(403, 'hop_client_rejected');
      const authorization = single(req,'authorization');
      const path = target.split('?')[0];
      const ctx = {method:'GET',path,req,pool,requestId};
      if (discovery) {
        if (['authorization','last-event-id','x-rizzforge-t02-peer','x-rizzforge-t02-application','x-rizzforge-t02-workspace'].some(h=>h in req.headers)) fail(403, 'discovery_is_public');
        const reply = await transaction(pool, client => handleIdentity({...ctx,client}));
        return json(res, reply.status, reply.body);
      }
      if (!token.test(authorization ?? '')) fail(401, 'authentication_required');
      const binding = {peer:single(req,'x-rizzforge-t02-peer'),app:single(req,'x-rizzforge-t02-application'),workspace:single(req,'x-rizzforge-t02-workspace')};
      if (!nodeKey.test(binding.peer ?? '') || !applicationKey.test(binding.app ?? '') || !workspace.test(binding.workspace ?? '')) fail(403, 'tailcat_binding_required');
      const matched = resolve(req,new URL(target,`https://${host}`));
      const {op,route} = matched;
      if (!['getMe','getBriefing','streamEvents'].includes(op) || route.scope !== 'workspace:read') fail(404, 'not_found');
      Object.assign(ctx,matched,{binding,cursor:single(req,'last-event-id')});
      if (ctx.cursor !== undefined && (op !== 'streamEvents' || !/^[1-9][0-9]{0,18}$/.test(ctx.cursor))) fail(400, 'invalid_cursor');
      if (op === 'streamEvents') return await eventStream(ctx,res);
      const value = await transaction(pool, async client => {
        const actor = await boundActor(ctx,client);
        if (op === 'getMe') return (await handleIdentity({...ctx,client})).body;
        const key = await scope({...ctx,client,actor});
        const state = (await client.query('SELECT value FROM rf_project WHERE w=$1 AND p=$2',key)).rows[0]?.value ?? {};
        actor.projectName = (await client.query('SELECT name FROM identity_projects WHERE workspace_id=$1 AND id=$2',key)).rows[0]?.name;
        return studio({...ctx,client,actor,state});
      });
      if (!route.output?.(value)) throw Error('invalid ingress response');
      json(res, 200, value);
    } catch (error) {
      if (res.headersSent) return res.end();
      const known = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 && /^[a-z][a-z0-9_]{0,95}$/.test(error.code);
      const status = known ? error.status : 503;
      json(res,status,{type:'about:blank',title:STATUS_CODES[status],status,code:known ? error.code : 'ingress_unavailable',requestId}, {'Content-Type':'application/problem+json'});
    }
  };
}

async function main() {
  if (process.platform !== 'linux' || process.env.RIZZFORGE_T02_LOCAL !== '1' || process.argv.length !== 3 || !process.env.DATABASE_URL) throw Error();
  const file = process.argv[2];
  const stat = await lstat(file);
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.size > 8192) throw Error();
  const {socket, certFile, keyFile, discoveryCertFile, discoverySHA256, workCertFile, workSHA256} = JSON.parse(await readFile(file,'utf8'));
  const pin = /^[a-f0-9]{64}$/;
  if (!isAbsolute(socket) || socket !== normalize(socket) || !pin.test(discoverySHA256 ?? '') || !pin.test(workSHA256 ?? '') || discoverySHA256 === workSHA256) throw Error();
  const dir = await lstat(dirname(socket));
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077)) throw Error();
  const pool = new pg.Pool({connectionString:process.env.DATABASE_URL,max:8,connectionTimeoutMillis:1800});
  pool.on('error', () => {});
  await pool.query('SELECT 1 FROM identity_tailcat_bindings LIMIT 0');
  const [cert,key,discoveryCert,workCert] = await Promise.all([certFile,keyFile,discoveryCertFile,workCertFile].map(path=>readFile(path)));
  process.umask(0o077);
  const server = https.createServer({cert,key,ca:[discoveryCert,workCert],requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.3',
    maxHeaderSize:8192,headersTimeout:3000,requestTimeout:5000,keepAliveTimeout:2000,handshakeTimeout:3000},handler(pool,discoverySHA256,workSHA256));
  server.maxConnections = 32;
  server.on('error', () => {console.error('local ingress listener failed');process.exit(1);});
  server.listen(socket, () => console.log('t02 ingress ready'));
  for (const signal of ['SIGTERM','SIGINT']) process.once(signal, () => {
    server.close(() => pool.end());
    server.closeAllConnections();
    setTimeout(() => process.exit(1), 4000).unref();
  });
}
main().catch(() => {console.error('local ingress startup failed');process.exit(1);});
