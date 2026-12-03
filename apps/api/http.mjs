import {readFile} from 'node:fs/promises';
import {routes} from '../../packages/contracts/index.mjs';
import {fail} from './store.mjs';
export function resolve(req,url){
  if(url.searchParams.size>8)fail(400,'invalid_query');
  for(const r of routes){
    if(req.method!==r.method)continue;
    const match=r.regex.exec(url.pathname);if(!match)continue;
    const params=Object.fromEntries(r.names.map((n,i)=>[n,match[i+1]]));
    for(const p of r.parameters){
      let v=p.in==='path'?params[p.name]:p.in==='query'?url.searchParams.get(p.name):req.headers[p.name.toLowerCase()];
      if(v==null){if(p.required)fail(400,'missing_parameter');continue;}
      if(p.in==='query'&&url.searchParams.getAll(p.name).length!==1)fail(400,'invalid_query');
      if(p.schema.type==='integer'){if(!/^\d+$/.test(v))fail(400,'invalid_parameter');v=Number(v);}
      if(!p.valid(v))fail(400,'invalid_parameter');params[p.name]=v;
    }
    return {route:r,params,op:r.op};
  }
  const m=/^\/internal\/projects\/([a-zA-Z0-9_-]{1,96})\/(view|notes|sample|propose|plan|graph|mission|snapshots\/([a-f0-9]{64}))$/.exec(url.pathname);
  if(m){const verb=['view','mission'].includes(m[2])||m[3]?'GET':'POST';if(req.method!==verb)fail(405,'method_not_allowed');
    const op=m[3]?'studioHistory':({view:'studioView',notes:'studioNote',sample:'studioSample',propose:'studioPropose',plan:'studioPlan',graph:'studioGraph',mission:'studioMission'})[m[2]];
    return {params:{projectId:m[1],digest:m[3]},op,route:{scope:'workspace:read',status:verb==='GET'?200:201}};
  }
  const draft=/^\/internal\/projects\/([\w-]{1,96})\/artifacts\/([\w-]{1,96})\/draft$/.exec(url.pathname);
  if(draft&&['GET','POST'].includes(req.method)){
    if(url.searchParams.getAll('stateVector').length>1)fail(400,'invalid_query');
    return {params:{projectId:draft[1],artifactId:draft[2],stateVector:url.searchParams.get('stateVector')??undefined},op:req.method==='GET'?'studioDraftRead':'studioDraftWrite',route:{scope:'workspace:read',status:200}};
  }
  const work=/^\/internal\/projects\/([\w-]{1,96})\/cards\/([\w-]{1,96})\/(checkpoint|assign-review|review|retire)$/.exec(url.pathname);
  if(work&&req.method===(work[3]==='review'?'GET':'POST'))return {params:{projectId:work[1],cardId:work[2]},op:({checkpoint:'checkpoint','assign-review':'assignReview',review:'reviewProjection',retire:'retireCard'})[work[3]],route:{scope:work[3]==='retire'?'batch:release':'workspace:read',status:200}};
  return {params:{},op:undefined,route:{}};
}
export async function body(req){
  if(req.method!=='POST')return;
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))fail(415,'json_required');
  if(!/^[\x21-\x7e]{16,128}$/.test(req.headers['idempotency-key']||''))fail(400,'idempotency_key_required');
  let size=0;const chunks=[];for await(const buf of req){size+=buf.length;if(size>256*1024)fail(413,'body_limit');chunks.push(buf);}
  let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{fail(400,'invalid_json');}
  // Bound recursion before schema validation, canonicalization or server-side JSONB serialization.
  const stack=[[value,0]];while(stack.length){const [n,depth]=stack.pop();if(depth>48)fail(422,'json_depth_limit');if(n&&typeof n==='object')for(const x of Object.values(n))stack.push([x,depth+1]);}
  return value;
}
export function json(res,status,value,headers={}){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8',...headers});res.end(JSON.stringify(value));}
export async function staticPage(req,res,path){
  if(req.method!=='GET')return false;
  const name=({'/':'index.html','/setup':'index.html','/app.js':'app.js','/style.css':'style.css','/connect.html':'connect.html','/connect.js':'connect.js','/graph.html':'graph.html','/graph.js':'graph.js','/draft':'draft.html','/draft.js':'draft.js','/review.html':'review.html','/review.js':'review.js'})[path];
  if(typeof name!=='string')return false;
  const file=await readFile(new URL(`../web/${name}`,import.meta.url));
  res.writeHead(200,{'Content-Type':({'js':'text/javascript','html':'text/html','css':'text/css'})[name.split('.').at(-1)]+'; charset=utf-8'});res.end(file);return true;
}
