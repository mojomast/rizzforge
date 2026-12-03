// Private owner bridge: no path/Host rewrites and no contributor socket access.
import {createServer,connect} from 'node:net';
import {chmodSync} from 'node:fs';
import {get} from 'node:http';

const [mode,value] = process.argv.slice(2);
if (mode === 'health') {
  const request = get({host:'127.0.0.1',port:7410,path:'/readyz',headers:{Host:new URL(process.env.RIZZFORGE_ORIGIN).host}},response=>{
    response.resume();
    process.exitCode = response.statusCode === 200 ? 0 : 1;
  });
  request.setTimeout(2000,()=>request.destroy());
  request.once('error',()=>{process.exitCode=1;});
} else {
  const inside = mode === 'container' && value === undefined;
  const dir = !inside && mode === 'host' && value;
  const port = Number(process.argv[4]);
  if (!inside && (!dir || !Number.isInteger(port) || port < 1024 || port > 65535)) process.exit(2);
  const ownerSocket = inside ? '/run/rf-owner/owner.sock' : `${dir}/owner/owner.sock`;
  process.umask(0o077);
  const server = createServer({allowHalfOpen:true}, peer => {
    const upstream = inside ? connect({host:'127.0.0.1',port:7410,allowHalfOpen:true}) : connect({path:ownerSocket,allowHalfOpen:true});
    for (const [a,b] of [[peer,upstream],[upstream,peer]]) {
      a.on('error',()=>{a.destroy(); b.destroy();});
      a.on('close',error=>{if (error) b.destroy();});
      a.setTimeout(30_000,()=>{a.destroy(); b.destroy();});
    }
    peer.pipe(upstream);upstream.pipe(peer);
  });
  server.maxConnections = 32;
  server.on('error',()=>{console.error('owner bridge failed');process.exit(1);});
  if (inside) server.listen(ownerSocket,()=>chmodSync(ownerSocket,0o660));
  else server.listen(port,'127.0.0.1');
}
